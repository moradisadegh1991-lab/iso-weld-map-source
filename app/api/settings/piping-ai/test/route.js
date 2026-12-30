export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../../lib/server/session.mjs";
import { assertCan, ACTIONS } from "../../../../../lib/authz.mjs";
import { withProject } from "../../../../../lib/db/scope.mjs";
import {
  resolveRuntimeAiRouterConfig,
  recordSettingsAudit,
} from "../../../../../lib/db/repos/ai-routing.mjs";
import { probeRapidOcr } from "../../../../../lib/piping/rapidocr-client.mjs";
import { validateServiceUrl } from "../../../../../lib/security/secret-vault.mjs";

const trimUrl = (u) => String(u || "").replace(/\/+$/, "");

async function checkOpenAiCompatModels({ name, baseUrl, apiKey, allowInternal, fetchImpl = fetch }) {
  const t0 = Date.now();
  if (!baseUrl) {
    return { name, status: "warn", latencyMs: 0, configured: false, detail: "آدرس سرور تنظیم نشده است." };
  }
  const v = validateServiceUrl(baseUrl, { allowInternal, allowEmpty: false });
  if (v.error) {
    return { name, status: "error", latencyMs: 0, configured: false, detail: v.error };
  }
  if (!allowInternal && !apiKey) {
    return { name, status: "warn", latencyMs: 0, configured: false, detail: "کلید API ثبت نشده است (نه در تنظیمات پروژه و نه در ENV سرور)." };
  }
  try {
    const res = await fetchImpl(`${trimUrl(v.url)}/models`, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
    });
    const latencyMs = Date.now() - t0;
    if (!res.ok) {
      return {
        name,
        status: "error",
        latencyMs,
        configured: true,
        httpStatus: res.status,
        detail: `پاسخ ناموفق سرور (HTTP ${res.status})`,
      };
    }
    const body = await res.json().catch(() => ({}));
    const models = Array.isArray(body?.data) ? body.data.map((m) => m.id).filter(Boolean).slice(0, 20) : [];
    return {
      name,
      status: "ok",
      latencyMs,
      configured: true,
      httpStatus: res.status,
      modelCount: models.length,
      models,
      detail: `متصل (${models.length} مدل در دسترس)`,
    };
  } catch (e) {
    return {
      name,
      status: "error",
      latencyMs: Date.now() - t0,
      configured: true,
      detail: `خطای اتصال/تایم‌اوت: ${String(e?.message || e).slice(0, 140)}`,
    };
  }
}

async function checkWorkerAndQueue(db, projectId) {
  const t0 = Date.now();
  try {
    const { rows: [stats] } = await db.query(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'queued')::int AS queued,
         COUNT(*) FILTER (WHERE status = 'running')::int AS running,
         COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
         MAX(finished_at) AS last_done_at
       FROM job_queue
       WHERE project_id = $1`,
      [projectId],
    );
    const { rows: [outbox] } = await db.query(
      `SELECT COUNT(*) FILTER (WHERE processed_at IS NULL)::int AS pending_outbox
         FROM domain_outbox
        WHERE project_id = $1`,
      [projectId],
    );
    const failed = Number(stats?.failed || 0);
    return {
      name: "worker_queue",
      status: failed > 5 ? "warn" : "ok",
      latencyMs: Date.now() - t0,
      queued: Number(stats?.queued || 0),
      running: Number(stats?.running || 0),
      failed,
      pendingOutbox: Number(outbox?.pending_outbox || 0),
      lastDoneAt: stats?.last_done_at || null,
      detail: `صف کار آماده (در صف: ${stats?.queued || 0}، ناموفق: ${failed}، Outbox: ${outbox?.pending_outbox || 0})`,
    };
  } catch (e) {
    return {
      name: "worker_queue",
      status: "error",
      latencyMs: Date.now() - t0,
      detail: String(e?.message || e).slice(0, 140),
    };
  }
}

async function checkStorageS3() {
  const t0 = Date.now();
  const bucket = process.env.S3_BUCKET || process.env.MINIO_BUCKET || "";
  const endpoint = process.env.S3_ENDPOINT || process.env.MINIO_ENDPOINT || "";
  if (!bucket && !endpoint) {
    return {
      name: "storage_s3",
      status: "ok",
      latencyMs: Date.now() - t0,
      mode: "local_disk",
      detail: "ذخیره‌سازی فایل محلی فعال است (MinIO/S3 اختیاری تنظیم نشده).",
    };
  }
  const v = validateServiceUrl(endpoint, { allowInternal: true, allowEmpty: true });
  if (v.error) {
    return { name: "storage_s3", status: "error", latencyMs: Date.now() - t0, detail: v.error };
  }
  try {
    const res = await fetch(`${trimUrl(v.url)}/minio/health/live`, {
      method: "GET",
      signal: AbortSignal.timeout(5000),
    });
    return {
      name: "storage_s3",
      status: res.ok ? "ok" : "warn",
      latencyMs: Date.now() - t0,
      mode: "s3_minio",
      detail: res.ok ? `MinIO/S3 متصل (bucket=${bucket || "default"})` : `MinIO پاسخ داد (HTTP ${res.status})`,
    };
  } catch (e) {
    return {
      name: "storage_s3",
      status: "warn",
      latencyMs: Date.now() - t0,
      mode: "s3_minio",
      detail: `عدم دسترسی مستقیم به health MinIO: ${String(e?.message || e).slice(0, 100)}`,
    };
  }
}

/**
 * POST /api/settings/piping-ai/test
 * Executes live health & connection diagnostics for AvalAI, Air-Gapped Local vLLM,
 * RapidOCR ONNX CPU, Worker/job_queue, and MinIO S3 (NEVER returns raw API keys).
 */
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, contractId = null, targets = ["avalai", "vllm", "rapidocr", "worker", "storage"] } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.MANAGE_MEMBERS);

    const { runtime, secretsMeta } = await withProject(db, projectId, () =>
      resolveRuntimeAiRouterConfig(db, { projectId }),
    );

    const want = new Set(Array.isArray(targets) ? targets : ["avalai", "vllm", "rapidocr", "worker", "storage"]);
    const checks = {};

    if (want.has("avalai")) {
      if (runtime.routingMode === "AIR_GAPPED_VLLM_ONLY") {
        checks.avalai = {
          name: "avalai",
          status: "warn",
          latencyMs: 0,
          configured: secretsMeta.avalaiApiKey.hasKey,
          detail: "حالت AIR_GAPPED_VLLM_ONLY فعال است — هیچ درخواست بیرونی ارسال نشد.",
        };
      } else {
        checks.avalai = await checkOpenAiCompatModels({
          name: "avalai",
          baseUrl: runtime.avalaiBaseUrl,
          apiKey: runtime.avalaiApiKey,
          allowInternal: false,
        });
      }
    }

    if (want.has("vllm")) {
      checks.vllm = await checkOpenAiCompatModels({
        name: "vllm",
        baseUrl: runtime.vllmBaseUrl,
        apiKey: runtime.vllmApiKey,
        allowInternal: true,
      });
    }

    if (want.has("rapidocr")) {
      const t0 = Date.now();
      const probe = await probeRapidOcr({ force: true });
      checks.rapidocr = {
        name: "rapidocr",
        status: probe.available ? "ok" : "warn",
        latencyMs: Date.now() - t0,
        available: probe.available,
        engine: probe.available ? probe.engine : "tesseract-fallback",
        license: probe.license || "Apache-2.0",
        onnxruntime: probe.onnxruntime || null,
        detail: probe.available
          ? `RapidOCR ONNX فعال (${probe.engine}, ORT ${probe.onnxruntime || "?"})`
          : `وزن/بسته rapidocr_onnxruntime روی سرور نصب نیست — روی فال‌بک Tesseract قرار دارد (${probe.reason || ""})`,
      };
    }

    if (want.has("worker")) {
      checks.worker = await withProject(db, projectId, () => checkWorkerAndQueue(db, projectId));
    }

    if (want.has("storage")) {
      checks.storage = await checkStorageS3();
    }

    await withProject(db, projectId, () =>
      recordSettingsAudit(db, {
        projectId,
        contractId,
        action: "diagnostics_run",
        changedFields: Object.keys(checks),
        summary: Object.entries(checks).map(([k, v]) => `${k}:${v.status}`).join(", "),
        userId: user.id,
      }),
    );

    return Response.json({
      ok: true,
      checkedAt: new Date().toISOString(),
      routingMode: runtime.routingMode,
      checks,
    });
  } catch (e) {
    return errorResponse(e);
  }
}
