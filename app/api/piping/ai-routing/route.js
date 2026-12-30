export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import {
  getAiRoutingProfile,
  upsertAiRoutingProfile,
  getAiEfficiencyReport,
  recordAiExtractionAudit,
  resolveRuntimeAiRouterConfig,
  recordProjectBreakerState,
} from "../../../../lib/db/repos/ai-routing.mjs";
import { runHybridIsoCascade } from "../../../../lib/piping/hybrid-orchestrator.mjs";
import { createIranDualRouter } from "../../../../lib/llm/iran-router.mjs";
import { enqueueJob } from "../../../../lib/jobs/queue.mjs";

/**
 * GET /api/piping/ai-routing?projectId=...
 * Returns the project's Iran Dual-Mode routing profile, T0-T5 efficiency report,
 * and server-side endpoint readiness flags (NEVER returns API keys).
 */
export async function GET(request) {
  try {
    const url = new URL(request.url);
    const projectId = url.searchParams.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const data = await withProject(db, projectId, async () => {
      const prof = await getAiRoutingProfile(db, { projectId });
      const efficiency = await getAiEfficiencyReport(db, { projectId });
      return { ...prof, efficiency };
    });

    return Response.json({
      ...data,
      serverReadiness: {
        avalaiConfigured: Boolean(process.env.AVALAI_API_KEY),
        avalaiBaseUrl: process.env.AVALAI_BASE_URL || "https://api.avalai.ir/v1",
        vllmConfigured: Boolean(process.env.VLLM_BASE_URL),
        vllmBaseUrl: process.env.VLLM_BASE_URL ? "(configured)" : null,
      },
    });
  } catch (e) {
    return errorResponse(e);
  }
}

/**
 * POST /api/piping/ai-routing
 *   action = "save_profile" | "run_cascade" | "enqueue_cascade"
 */
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, contractId = null, action = "save_profile" } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });

    if (action === "save_profile") {
      assertCan(membership, ACTIONS.MANAGE_MEMBERS);
      const saved = await withProject(db, projectId, () =>
        upsertAiRoutingProfile(db, { projectId, patch: body.patch || body, userId: user.id }),
      );
      return Response.json(saved);
    }

    if (action === "enqueue_cascade") {
      assertCan(membership, ACTIONS.RUN_EXTRACTION);
      const queued = await withProject(db, projectId, () =>
        enqueueJob(db, {
          projectId,
          contractId,
          kind: "iso_ocr",
          dedupeKey: body.dedupeKey || null,
          priority: 40,
          payload: {
            mode: "hybrid_5tier",
            pcfText: body.pcfText || null,
            pdfBase64: body.pdfBase64 || null,
            pageNumber: body.pageNumber || 1,
            rasterGraph: body.rasterGraph || null,
          },
          userId: user.id,
        }),
      );
      return Response.json(queued, { status: 202 });
    }

    if (action === "run_cascade") {
      assertCan(membership, ACTIONS.RUN_EXTRACTION);
      const res = await withProject(db, projectId, async () => {
        const { profile, runtime } = await resolveRuntimeAiRouterConfig(db, { projectId });
        const router = createIranDualRouter(runtime);
        const pdfBytes = body.pdfBase64 ? Buffer.from(String(body.pdfBase64), "base64") : null;
        const out = await runHybridIsoCascade({
          pcfText: body.pcfText || null,
          pdfBytes,
          pageNumber: body.pageNumber || 1,
          rasterGraph: body.rasterGraph || null,
          profile,
          router,
          onAuditEvent: (ev) =>
            recordAiExtractionAudit(db, {
              projectId,
              contractId,
              tier: ev.tier,
              provider: ev.provider,
              model: ev.model,
              roiCount: ev.roiCount,
              titleBlockRedacted: ev.titleBlockRedacted,
              redactedSha256: ev.redactedSha256,
              inputTokens: ev.inputTokens,
              outputTokens: ev.outputTokens,
              cachedTokens: ev.cachedTokens,
              estimatedCostUsd: ev.estimatedCostUsd,
              failoverReason: ev.failoverReason,
              status: ev.status,
              meta: ev.meta,
              userId: user.id,
            }),
        });
        recordProjectBreakerState(projectId, router.getState());
        return out;
      }, { contractId });
      return Response.json(res);
    }

    return Response.json({ error: `unsupported action: ${action}` }, { status: 400 });
  } catch (e) {
    return errorResponse(e);
  }
}
