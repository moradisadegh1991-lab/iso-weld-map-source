export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Self-hosted Node + SSE streaming supports long multi-stage MAX_ACCURACY runs.
export const maxDuration = 600;

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { ELL90, ELL45, TEE_C } from "../../../lib/standards";
import {
  createIranDualRouter,
  ROUTING_MODES,
  DEFAULT_AVALAI_STAGE1_MODEL,
  DEFAULT_AVALAI_STAGE2_MODEL,
  DEFAULT_AVALAI_STAGE3_MODEL,
} from "../../../lib/llm/iran-router.mjs";
import {
  resolveRuntimeAiRouterConfig,
  recordAiExtractionAudit,
  recordProjectBreakerState,
} from "../../../lib/db/repos/ai-routing.mjs";
import { redactOutboundImagesForExternalApi } from "../../../lib/piping/title-block-redactor.mjs";
import { detectLineMaterialFamily } from "../../../lib/piping/bom-reconciliation.mjs";
import { extractVectorPdf } from "../../../lib/piping/pdf-vector-extractor.mjs";
import { probeRapidOcr, runRapidOcr } from "../../../lib/piping/rapidocr-client.mjs";
import { buildSomAnchors, overlaySomOnDrawingImages, cropEvidenceRoi } from "../../../lib/piping/som-grounding.mjs";
import {
  STAGE1_BOM_JSON_SCHEMA,
  STAGE2_GEOMETRY_JSON_SCHEMA,
  validateStage1Bom,
  validateStage2Geometry,
} from "../../../lib/piping/extraction-schemas.mjs";
import { createStaging, evaluateStagingPayload } from "../../../lib/db/repos/piping-staging.mjs";
import { sanitize, acceptQualityRepair } from "../../../lib/extraction/sanitize.mjs";
import { mergePasses } from "../../../lib/extraction/merge.mjs";
import { parseLoose, cleanJsonText } from "../../../lib/llm/parse.mjs";
import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { assertIsometricDocument } from "../../../lib/db/run-scope.mjs";
import { assertCan, ACTIONS } from "../../../lib/authz.mjs";
import { recordUsage, monthTokens, monthlyLimit } from "../../../lib/llm/accounting.mjs";

const TAKEOUT_TABLE = (() => {
  const sizes = Object.keys(ELL90).map(Number).sort((a, b) => a - b);
  return sizes
    .map((n) => `  ${String(n).padStart(2)}"  ELL90 ${String(ELL90[n]).padStart(4)}   ELL45 ${String(ELL45[n]).padStart(4)}   TEE ${String(TEE_C[n]).padStart(4)}`)
    .join("\n");
})();

const STAGE1_BOM_PROMPT = `You are a senior petrochemical piping engineer performing STAGE 1 — EXACT TITLE BLOCK, MATERIAL SPEC & COMPLETE BILL OF MATERIAL (BOM) EXTRACTION.

Do NOT output pipe routing geometry yet. Focus 100% of attention on reading EVERY SINGLE ROW of the BOM (both FABRICATION MATERIALS and ERECTION MATERIALS), the Title Block, and any CUT PIPE LENGTH table with ZERO digit mistakes.

ALL LENGTHS IN MILLIMETRES (except BOM pipe lengthMeters / CL LENGTH in metres).
If a field is genuinely illegible, set it to null and add { "field": "...", "uncertaintyReason": "..." } to "uncertainties". NEVER invent a value.
If CAD PDF VECTOR_TEXT_HINTS or LOCAL_OCR_HINTS are provided, cross-verify every digit against the high-resolution BOM and Title Block crops.

Return ONLY a JSON object matching the iso_stage1_bom_lock schema:
- Separate FABRICATION vs ERECTION rows and distinguish PIPE (lengthMeters) vs FITTINGS/FLANGES/VALVES (integer qty) vs GASKETS/BOLTS.
- Set materialFamily strictly to "METALLIC", "GRE_GRP", or "HDPE" based strictly on material specs/descriptions (never plant name).
- Extract CL LENGTH (clLengthM), Line No (lineNo), Piping Class, Rev, Test Pressure, Insulation, and pupLength if printed.`;

const STAGE2_SOM_GEOMETRY_PROMPT = `You are a senior petrochemical piping engineer performing STAGE 2 — SET-OF-MARK (SoM) & BOM-LOCKED TOPOLOGY AND WELD MAPPING.

You are given:
  1. High-resolution DRAWING AREA crop(s) annotated with Set-of-Mark junction/fitting anchor tags (J1, J2, ...) plus FULL SHEET overview
  2. Optional 1-shot ICMAP project symbol legend (when configured)
  3. The AUTHORITATIVE Stage 1 BOM table (LOCKED)
  4. CAD PDF vector/OCR text hints

ASME B16.9 centre-to-face reference (mm; TEE keyed on RUN size):
${TAKEOUT_TABLE}

NON-NEGOTIABLE ENGINEERING GROUNDING RULES:
1. BOM-TO-GRAPH LOCK: Every fitting, flange, valve, olet, reducer, spacer, cap node MUST cite its exact integer "bomItemNo" (matching Stage 1 BOM itemNo/pt) and its nearest Set-of-Mark "anchorId" (e.g. "J1") when visible.
2. EXACT FITTING COUNT: Every welded/bolted component listed in Stage 1 BOM (excluding pipe, gaskets, bolts) drawn on this sheet MUST appear in "nodes".
3. FITTING-TO-FITTING DIRECT JOINTS: When two fittings join directly with ZERO straight pipe between them, set "fittingToFitting": true on the edge AND joint so the deterministic engine emits ONE joint instead of double-counting.
4. JOINT EVIDENCE CITATION: Every entry in "joints" MUST cite:
   - "anchorId" (e.g. "J1")
   - "bomItemNoA" and "bomItemNoB" (integer BOM item numbers joined, or null for pipe/tie-in)
   - "weldCategory": "SW" | "FW" | "FFW" | "FLANGED" | "THREADED" | "BONDED" | "FUSED"
   - "fittingToFitting": boolean
   - "evidenceBox": [ymin, xmin, ymax, xmax] normalized 0..1000 on FULL SHEET
   - "confidence": number in [0, 1]
5. NEVER invent weld numbers or spool splits — the deterministic engine computes them downstream.
6. NEVER refuse or emit prose. Return ONLY valid JSON conforming strictly to iso_stage2_som_topology.`;

const STAGE3_AUTO_REPAIR_PROMPT = `You are a senior petrochemical piping engineer performing STAGE 3 — TARGETED MATHEMATICAL RECONCILIATION & AUTO-REPAIR.

Our deterministic piping engine (ASME B31.3 / B16.9 + Cauchy IRLS 3D solver) checked Stage 2 against the locked Stage 1 BOM, pipe length balance, and 3D coordinate closure (ΔE, ΔN, ΔEL) and found SPECIFIC DISCREPANCIES listed under RECONCILIATION MISMATCHES.

Inspect the zoomed ROI crop(s) and drawing carefully and fix ONLY the failing items:
- Add any BOM fitting missing from "nodes" with its exact "bomItemNo", "anchorId", coordinates (E, N, EL), and connected edges.
- Fix any misread running dimension or coordinate digit flagged by Cauchy IRLS.
- Set "fittingToFitting": true wherever two fittings weld directly without straight pipe.
- NEVER delete valid tie-ins or collapse geometry to silence a check.

Return ONLY valid JSON with keys: "meta", "bom", "cutLengths", "nodes", "edges", "joints", "notes", "unreadable", "repairNotes".`;

const EQUIPMENT_PROMPT = `You are transcribing an EQUIPMENT LIST from a scanned document.
Return ONLY a JSON object: {"headers":[string],"rows":[[string]],"unreadable":[string]}.
Copy every cell exactly as printed; never classify rotating vs static; never invent tag numbers.`;

const MAX_IMAGE_BYTES = 14_000_000;
const UPLOAD_CACHE_TTL_MS = 10 * 60 * 1000;
const UPLOAD_CACHE_MAX = 24;
const UPLOAD_CACHE = new Map();

function pruneUploadCache(now = Date.now()) {
  for (const [k, v] of UPLOAD_CACHE) {
    if (v.expiresAt <= now) UPLOAD_CACHE.delete(k);
  }
  while (UPLOAD_CACHE.size > UPLOAD_CACHE_MAX) {
    const oldest = UPLOAD_CACHE.keys().next().value;
    if (oldest) UPLOAD_CACHE.delete(oldest);
    else break;
  }
}

function storeUpload({ projectId, userId, images, bytes }) {
  pruneUploadCache();
  const id = crypto.randomUUID();
  UPLOAD_CACHE.set(id, { projectId, userId: userId || "anon", images, bytes, expiresAt: Date.now() + UPLOAD_CACHE_TTL_MS });
  return id;
}

function loadUpload(uploadId, { projectId, userId }) {
  pruneUploadCache();
  const entry = UPLOAD_CACHE.get(String(uploadId || ""));
  if (!entry || entry.projectId !== projectId || entry.userId !== (userId || "anon")) return null;
  entry.expiresAt = Date.now() + UPLOAD_CACHE_TTL_MS;
  return entry;
}

async function parseExtractRequest(req) {
  const ct = String(req.headers.get("content-type") || "").toLowerCase();
  if (ct.includes("multipart/form-data")) {
    const fd = await req.formData();
    const projectId = String(fd.get("projectId") || "").trim();
    const contractId = fd.get("contractId") ? String(fd.get("contractId")).trim() : null;
    const documentId = fd.get("documentId") ? String(fd.get("documentId")).trim() : null;
    const pass = fd.get("pass") ? String(fd.get("pass")) : undefined;
    const model = fd.get("model") ? String(fd.get("model")) : undefined;
    const provider = fd.get("provider") ? String(fd.get("provider")) : undefined;
    const repairModel = fd.get("repairModel") ? String(fd.get("repairModel")) : undefined;
    const secondModel = fd.get("secondModel") ? String(fd.get("secondModel")) : undefined;
    const uploadId = fd.get("uploadId") ? String(fd.get("uploadId")) : undefined;
    const vectorTextHints = fd.get("vectorTextHints") ? JSON.parse(String(fd.get("vectorTextHints"))) : undefined;
    const labels = fd.get("labels") ? JSON.parse(String(fd.get("labels"))) : [];
    const cropRects = fd.get("cropRects") ? JSON.parse(String(fd.get("cropRects"))) : [];
    const streamProgress = fd.get("streamProgress") === "true" || fd.get("streamProgress") === "1";
    const autoStage = fd.get("autoStage") !== "false" && fd.get("autoStage") !== "0";
    const pageNumber = Math.max(1, Math.floor(Number(fd.get("page")) || 1));

    const pdfBlob = fd.get("pdfFile");
    const pdfBytes = pdfBlob && typeof pdfBlob !== "string" && typeof pdfBlob.arrayBuffer === "function"
      ? Buffer.from(await pdfBlob.arrayBuffer())
      : null;

    const files = fd.getAll("image").filter((f) => f && typeof f !== "string" && typeof f.arrayBuffer === "function");
    let wireBytes = pdfBytes?.length || 0;
    const images = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const buf = Buffer.from(await f.arrayBuffer());
      wireBytes += buf.length;
      images.push({
        label: String(labels[i] || f.name || (i === 0 ? "FULL SHEET" : `CROP ${i}`)),
        cropRect: cropRects[i] || null,
        mediaType: f.type || "image/jpeg",
        data: buf.toString("base64"),
      });
    }
    return {
      body: {
        projectId, contractId, documentId, pass, model, provider, repairModel, secondModel,
        uploadId, vectorTextHints, streamProgress, autoStage, pageNumber, pdfBytes, images,
      },
      transport: "multipart",
      wireBytes,
    };
  }

  const body = await req.json();
  return { body, transport: "json", wireBytes: null };
}

function wantsProgressStream(req, body) {
  const accept = String(req.headers.get("accept") || "").toLowerCase();
  if (accept.includes("text/event-stream")) return true;
  if (body?.streamProgress === true || body?.streamProgress === 1 || body?.streamProgress === "1" || body?.streamProgress === "true") return true;
  try {
    const sp = new URL(req.url).searchParams.get("streamProgress");
    if (sp === "1" || sp === "true") return true;
  } catch { /* ignore */ }
  return false;
}

function formatVectorHints(hints, zone = "all") {
  const items = Array.isArray(hints?.items) ? hints.items : (Array.isArray(hints) ? hints : []);
  if (!items.length) return "";
  const filtered = items
    .filter((it) => {
      const x = Number(it?.x ?? 0.5);
      const y = Number(it?.y ?? 0.5);
      if (zone === "bom_title") return x >= 0.56 || y >= 0.74;
      if (zone === "drawing") return x <= 0.74 && y <= 0.86;
      return true;
    })
    .slice(0, 480);
  if (!filtered.length) return "";
  const lines = filtered.map((it) => `(${Number(it.x).toFixed(2)},${Number(it.y).toFixed(2)}) ${String(it.text).slice(0, 120)}`);
  return `CAD PDF VECTOR_TEXT_HINTS / LOCAL OCR HINTS (normalized x,y):\n${lines.join("\n")}`;
}

function selectImagesForStage(list, stage) {
  if (!Array.isArray(list) || list.length <= 2) return list;
  const full = list.filter((im) => /FULL\s*SHEET/i.test(im.label || ""));
  const bomTitle = list.filter((im) => /BOM|TITLE\s*BLOCK/i.test(im.label || ""));
  const drawing = list.filter((im) => /DRAWING/i.test(im.label || ""));
  if (stage === "bom" && bomTitle.length) return [...bomTitle, ...full];
  if (stage === "drawing" && drawing.length) return [...drawing, ...full];
  return list;
}

async function loadOptionalLegendImage(uri) {
  const clean = String(uri || "").trim();
  if (!clean) return null;
  if (clean.startsWith("data:image/")) {
    const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(clean);
    if (!m) return null;
    return { label: "PROJECT ICMAP SYMBOL LEGEND (1-SHOT REFERENCE)", mediaType: m[1], data: m[2] };
  }
  // Safe local public asset path (prevent directory traversal)
  if (clean.startsWith("/") && !clean.includes("..")) {
    try {
      const abs = path.join(process.cwd(), "public", clean);
      const buf = await fs.readFile(abs);
      const mediaType = /\.png$/i.test(clean) ? "image/png" : "image/jpeg";
      return { label: "PROJECT ICMAP SYMBOL LEGEND (1-SHOT REFERENCE)", mediaType, data: buf.toString("base64") };
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Deterministic Pre-Grounding:
 *   1. Tier 1 CAD Vector extraction (when 1-page PDF attached)
 *   2. Tier 2 RapidOCR ONNX on FULL SHEET when PDF has zero native text items (e.g. exploded .SHX CAD)
 *   3. Set-of-Mark (`J1..Jn`) anchor synthesis + clean overlay on DRAWING AREA crops
 */
async function runDeterministicPreGrounding({ pdfBytes, pageNumber, list, vectorTextHints }) {
  let vector = null;
  if (pdfBytes && pdfBytes.length > 100) {
    vector = await extractVectorPdf(pdfBytes, { pageNumber }).catch(() => null);
  }

  let hintsItems = Array.isArray(vectorTextHints?.items) ? [...vectorTextHints.items] : [];
  let ocrItems = [];
  let ocrW = 2400;
  let ocrH = 1700;

  // If CAD PDF had exploded .SHX strokes (0 native text items), run RapidOCR ONNX on FULL SHEET for numeric hints
  if (hintsItems.length < 8) {
    const fullImg = list.find((im) => /FULL\s*SHEET/i.test(im.label || "")) || list[0];
    if (fullImg?.data) {
      const probe = await probeRapidOcr().catch(() => ({ available: false }));
      if (probe.available) {
        let dir = null;
        try {
          dir = await fs.mkdtemp(path.join(tmpdir(), "som-ocr-"));
          const imgPath = path.join(dir, (fullImg.mediaType || "").includes("png") ? "sheet.png" : "sheet.jpg");
          await fs.writeFile(imgPath, Buffer.from(fullImg.data, "base64"));
          const res = await runRapidOcr({ imagePath: imgPath, allowLegacyFallback: false });
          ocrItems = Array.isArray(res?.items) ? res.items : [];
          for (const it of ocrItems) {
            if (Array.isArray(it.bbox) && it.bbox.length >= 4) {
              ocrW = Math.max(ocrW, Number(it.bbox[2]) || 0);
              ocrH = Math.max(ocrH, Number(it.bbox[3]) || 0);
            }
          }
          for (const it of ocrItems.slice(0, 450)) {
            if (!Array.isArray(it.bbox) || it.bbox.length < 4) continue;
            hintsItems.push({
              text: String(it.text || "").trim(),
              x: Math.round((((Number(it.bbox[0]) + Number(it.bbox[2])) / 2) / ocrW) * 1000) / 1000,
              y: Math.round((((Number(it.bbox[1]) + Number(it.bbox[3])) / 2) / ocrH) * 1000) / 1000,
              ocr: true,
            });
          }
        } catch {
          /* non-fatal: vision stage still runs cleanly */
        } finally {
          if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        }
      }
    }
  }

  const somAnchors = buildSomAnchors({ vector, ocrItems, pageWidth: ocrW, pageHeight: ocrH });
  const overlaid = await overlaySomOnDrawingImages(list, somAnchors);

  return {
    vectorSummary: vector
      ? {
          pipeSegments: vector.pipeSegments?.length || 0,
          circles: vector.circles?.length || 0,
          shxClusters: vector.shxTextClusters?.length || 0,
        }
      : null,
    mergedHints: { count: hintsItems.length, items: hintsItems },
    somAnchors,
    imagesWithSom: overlaid.images,
    somOverlaidCrops: overlaid.overlaidCount,
  };
}

async function runProjectVisionStage({
  db, user, projectId, contractId, iranRouter, projectAi, images,
  passName, prompt, extraText, modelName, providerName, maxTokens,
  reasoningEffortOverride, responseSchema, tierTag = "T3",
}) {
  const started = Date.now();
  const limit = monthlyLimit();
  if (limit != null) {
    const spent = await withProject(db, projectId, () => monthTokens(db, { projectId }));
    if (spent >= limit) {
      return {
        ok: false,
        status: 429,
        payload: {
          error: `سهمیهٔ توکن این ماه پروژه تمام شده است (${spent.toLocaleString("en-US")} از ${limit.toLocaleString("en-US")}).`,
          code: "LLM_MONTHLY_LIMIT",
        },
      };
    }
  }

  const prof = projectAi.profile;
  const rt = projectAi.runtime;
  const providerPreference = providerName === "local_vllm" || prof.routing_mode === ROUTING_MODES.AIR_GAPPED_VLLM_ONLY
    ? "local_vllm"
    : (providerName === "avalai" ? "avalai" : null);
  const isExternalTarget = providerPreference !== "local_vllm"
    && prof.routing_mode !== ROUTING_MODES.AIR_GAPPED_VLLM_ONLY
    && Boolean(rt.avalaiApiKey);

  // Server-side Logo-Only Redaction Shield before external AvalAI egress
  let outboundImages = images;
  let redactionInfo = { titleBlockRedacted: false, redactedSha256: null, maskedTileCount: 0 };
  if (isExternalTarget && prof.redact_title_block) {
    const redacted = await redactOutboundImagesForExternalApi(images, {
      redactTitleBlock: true,
      logoOnly: prof.redact_logo_only !== false,
      widthPct: prof.title_block_width_pct ?? 28,
      heightPct: prof.title_block_height_pct ?? 22,
    });
    outboundImages = redacted.images;
    redactionInfo = {
      titleBlockRedacted: redacted.titleBlockRedacted,
      redactedSha256: redacted.redactedSha256,
      maskedTileCount: redacted.maskedTileCount,
    };
  }

  const recordAudit = async (fields) => {
    const usageObj = fields.usage || {};
    const auditProvider = fields.provider || (isExternalTarget ? "avalai" : "local_vllm");
    await withProject(db, projectId, async () => {
      await recordUsage(db, {
        projectId, userId: user?.id, provider: auditProvider, via: "iran-router",
        model: fields.model || modelName || rt.avalaiModelStage2, pass: passName, ms: Date.now() - started,
        ok: fields.ok, usage: usageObj, stopReason: fields.stopReason, errorCode: fields.errorCode,
      });
      await recordAiExtractionAudit(db, {
        projectId,
        contractId,
        tier: tierTag,
        provider: auditProvider,
        model: fields.model || modelName || rt.avalaiModelStage2,
        roiCount: outboundImages.length,
        titleBlockRedacted: redactionInfo.titleBlockRedacted,
        redactedSha256: redactionInfo.redactedSha256,
        inputTokens: Number(usageObj.input_tokens || 0),
        outputTokens: Number(usageObj.output_tokens || 0),
        cachedTokens: Number(usageObj.cached_tokens || 0),
        estimatedCostUsd: Number(usageObj.estimatedCostUsd || 0),
        failoverReason: fields.failoverReason || null,
        status: !fields.ok ? "error" : (fields.failoverReason ? "failover" : "ok"),
        meta: { pass: passName, route: "/api/extract", maskedTileCount: redactionInfo.maskedTileCount },
        userId: user?.id || null,
      });
    }, { contractId }).catch((e) => console.error("project ai audit failed:", e.message));
  };

  let out;
  try {
    out = await iranRouter.completeVision({
      model: modelName || null,
      maxTokens,
      temperature: 0,
      images: outboundImages,
      prompt,
      extraText,
      background: false,
      providerPreference,
      passName,
      reasoningEffortOverride,
      responseSchema,
    });
    recordProjectBreakerState(projectId, iranRouter.getState());
  } catch (e) {
    recordProjectBreakerState(projectId, iranRouter.getState());
    await recordAudit({ ok: false, errorCode: e.code || "LLM_ERROR", model: e.model || modelName });
    return {
      ok: false,
      status: e.status || 502,
      payload: {
        error: hint(e),
        code: e.code || "LLM_ERROR",
        rateLimitAdvisory: e.rateLimitAdvisory || null,
      },
    };
  }

  if (!out.text.trim()) {
    await recordAudit({ ok: false, provider: out.provider, usage: out.usage, model: out.model, stopReason: out.stopReason, errorCode: "LLM_EMPTY" });
    return {
      ok: false,
      status: 502,
      payload: { error: `مرحله «${passName}»: مدل هیچ متنی برنگرداند (stop_reason: ${out.stopReason || "نامشخص"}).` },
    };
  }

  const cleaned = cleanJsonText(out.text);
  const parsed = parseLoose(cleaned);
  await recordAudit({
    ok: !!parsed,
    provider: out.provider,
    usage: out.usage,
    model: out.model,
    stopReason: out.stopReason,
    failoverReason: out.failoverReason,
    errorCode: parsed ? null : "LLM_BAD_JSON",
  });

  if (!parsed) {
    return {
      ok: false,
      status: 502,
      payload: {
        error: `مرحله «${passName}»: خروجی مدل JSON معتبری نبود` + (out.stopReason === "max_tokens" ? " (به سقف توکن خورد)." : "."),
        raw: cleaned.slice(0, 800),
        stopReason: out.stopReason,
      },
    };
  }

  return {
    ok: true,
    status: 200,
    payload: {
      data: parsed,
      usage: Object.keys(out.usage || {}).length ? out.usage : null,
      model: out.model,
      provider: out.provider,
      via: "iran-router",
      usedJsonSchema: Boolean(out.usedJsonSchema),
      titleBlockRedacted: redactionInfo.titleBlockRedacted,
      redactedSha256: redactionInfo.redactedSha256,
      failoverReason: out.failoverReason || null,
      rateLimitAdvisory: out.rateLimitAdvisory || null,
      ms: Date.now() - started,
      pass: passName,
      stopReason: out.stopReason,
      truncated: out.stopReason === "max_tokens",
    },
  };
}

/**
 * POST /api/extract
 *
 * ONE Unified Quality-First Grounded Hybrid Pipeline backed exclusively by `lib/llm/iran-router.mjs`
 * and `/project#piping-ai` encrypted vault (AES-256-GCM, DB -> ENV fallback).
 *
 *   - Piping isometric sheets: Pre-Grounding (Tier 1 Vector + RapidOCR + SoM) ->
 *     Stage 1 BOM Lock (`gemini-4-hydrogen`, Zod) -> Stage 2 SoM/ICMAP Topology (`gpt-6.2-sol`, Zod) ->
 *     Stage 3 Deterministic Judge (`lib/engine.js` + Cauchy IRLS) + 2-Round Targeted ROI Auto-Repair
 *     (escalating Round 2 / low-confidence to `claude-opus-5-6`) -> `piping_extraction_staging` (`STAGING_DRAFT`).
 *   - Scanned equipment lists (`pass === "equipment"`): single structured transcription pass via `iran-router.mjs`.
 */
export async function POST(req) {
  const started = Date.now();
  try {
    let body, transport, wireBytes;
    try {
      ({ body, transport, wireBytes } = await parseExtractRequest(req));
    } catch {
      try { await authenticate(req); } catch (e) { return errorResponse(e); }
      return Response.json({ error: "بدنهٔ درخواست خوانده نشد. قالب و حجم درخواست را بررسی کنید." }, { status: 413 });
    }

    const {
      images, imageBase64, mediaType, pass, model, provider, repairModel, secondModel,
      uploadId, projectId, contractId = null, documentId = null,
      vectorTextHints, pageNumber = 1, pdfBytes = null, autoStage = true,
    } = body || {};

    let db, user, membership;
    try {
      ({ db, user, membership } = await authenticate(req, { projectId: projectId || undefined }));
    } catch (e) {
      return errorResponse(e);
    }
    if (!projectId) return Response.json({ error: "projectId لازم است: مصرف مدل به حساب پروژه نوشته می‌شود." }, { status: 400 });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    try { assertCan(membership, ACTIONS.RUN_EXTRACTION); } catch (e) { return errorResponse(e); }
    if (documentId && pass !== "equipment") {
      try {
        await withProject(db, projectId, () => assertIsometricDocument(db, { projectId, documentId }), { contractId });
      } catch (e) {
        return errorResponse(e);
      }
    }

    let list = Array.isArray(images) && images.length
      ? images
      : imageBase64
        ? [{ label: "FULL SHEET", data: imageBase64, mediaType: mediaType || "image/jpeg" }]
        : [];
    let resolvedUploadId = uploadId || null;

    if (!list.length && uploadId) {
      const cached = loadUpload(uploadId, { projectId, userId: user?.id });
      if (!cached) {
        return Response.json(
          { error: "تصویر ذخیره‌شدهٔ موقت منقضی شده است؛ لطفاً نقشه را دوباره ارسال کنید.", code: "UPLOAD_EXPIRED" },
          { status: 410 },
        );
      }
      list = cached.images;
    }
    if (!list.length) return Response.json({ error: "تصویری دریافت نشد." }, { status: 400 });

    const bytes = list.reduce((a, i) => a + (i.data ? i.data.length : 0), 0);
    if (bytes > MAX_IMAGE_BYTES) {
      return Response.json({ error: `حجم ارسالی ${(bytes / 1e6).toFixed(1)} MB و از سقف درخواست بیشتر است.` }, { status: 413 });
    }
    if (!resolvedUploadId) {
      resolvedUploadId = storeUpload({ projectId, userId: user?.id, images: list, bytes });
    }

    const projectAi = await withProject(db, projectId, () => resolveRuntimeAiRouterConfig(db, { projectId }), { contractId });
    const iranRouter = createIranDualRouter(projectAi.runtime);

    // Scanned Equipment List transcription (called by components/EquipmentBar.jsx)
    if (pass === "equipment") {
      const eqRes = await runProjectVisionStage({
        db, user, projectId, contractId, iranRouter, projectAi,
        images: list,
        passName: "equipment",
        prompt: EQUIPMENT_PROMPT,
        extraText: null,
        modelName: model || projectAi.runtime.avalaiModelStage1,
        providerName: provider,
        maxTokens: 8000,
        reasoningEffortOverride: "low",
        responseSchema: null,
        tierTag: "T3",
      });
      if (!eqRes.ok) return Response.json(eqRes.payload, { status: eqRes.status });
      return Response.json({ ...eqRes.payload, uploadId: resolvedUploadId });
    }

    const streamEnabled = wantsProgressStream(req, body);

    const runUnifiedGroundedPipeline = async (emit = () => {}) => {
      const rt = projectAi.runtime;
      const prof = projectAi.profile;
      const advisories = [];

      // ── STEP 0: Deterministic Pre-Grounding (Tier 1 Vector + RapidOCR + SoM Anchors) ──
      emit({
        type: "preground_start",
        stage: "preground",
        message: "گام ۰: پیش‌زمینه قطعی (برداری PDF / RapidOCR / برچسب‌گذاری SoM)…",
        elapsedMs: Date.now() - started,
      });
      const pre = await runDeterministicPreGrounding({ pdfBytes, pageNumber, list, vectorTextHints });
      emit({
        type: "preground_done",
        stage: "preground",
        somCount: pre.somAnchors.length,
        somOverlaidCrops: pre.somOverlaidCrops,
        hintsCount: pre.mergedHints.count,
        vector: pre.vectorSummary,
        elapsedMs: Date.now() - started,
      });

      const bomImages = selectImagesForStage(list, "bom");
      const drawingImages = selectImagesForStage(pre.imagesWithSom, "drawing");
      const fullSheetImage = list.find((im) => /FULL\s*SHEET/i.test(im.label || "")) || list[0];
      const bomHints = formatVectorHints(pre.mergedHints, "bom_title");
      const drawingHints = formatVectorHints(pre.mergedHints, "drawing");

      // ── STAGE 1: BOM + Title Block Lock (`gemini-4-hydrogen`, low reasoning, 4096 tokens, Zod) ──
      const stage1Model = model || (prof.routing_mode === ROUTING_MODES.AIR_GAPPED_VLLM_ONLY
        ? rt.vllmModelT3
        : (rt.avalaiModelStage1 || DEFAULT_AVALAI_STAGE1_MODEL));

      emit({
        type: "stage1_start",
        stage: "stage1_bom",
        model: stage1Model,
        imageCount: bomImages.length,
        message: `مرحله ۱/۳: قفل‌کردن جدول BOM و تایتل‌بلاک (${stage1Model})…`,
        elapsedMs: Date.now() - started,
      });

      const stage1 = await runProjectVisionStage({
        db, user, projectId, contractId, iranRouter, projectAi,
        images: bomImages,
        passName: "stage1_bom",
        prompt: STAGE1_BOM_PROMPT,
        extraText: bomHints || null,
        modelName: stage1Model,
        providerName: provider,
        maxTokens: 4096,
        reasoningEffortOverride: prof.reasoning_effort === "none" ? "none" : "low",
        responseSchema: STAGE1_BOM_JSON_SCHEMA,
        tierTag: "T3",
      });
      if (!stage1.ok) {
        return { ok: false, status: stage1.status || 502, payload: { ...stage1.payload, uploadId: resolvedUploadId, stage: "stage1_bom" } };
      }
      if (stage1.payload.rateLimitAdvisory) advisories.push(stage1.payload.rateLimitAdvisory);

      const s1Check = validateStage1Bom(stage1.payload.data);
      const bomData = s1Check.ok ? s1Check.data : (stage1.payload.data || {});
      const matFamily = detectLineMaterialFamily(bomData.meta, bomData.bom);
      const lineNo = bomData.meta?.lineNo || bomData.meta?.drawingNo || "";

      emit({
        type: "stage1_done",
        stage: "stage1_bom",
        zodValid: s1Check.ok,
        zodWarnings: s1Check.errors,
        bomCount: Array.isArray(bomData.bom) ? bomData.bom.length : 0,
        lineNo,
        drawingNo: bomData.meta?.drawingNo || "",
        materialFamily: matFamily.family,
        model: stage1.payload.model,
        provider: stage1.payload.provider,
        ms: stage1.payload.ms,
        elapsedMs: Date.now() - started,
      });

      // ── STAGE 2: SoM + ICMAP Legend Topology & Weld Mapping (`gpt-6.2-sol`, Zod) ──
      const stage2Model = model || (prof.routing_mode === ROUTING_MODES.AIR_GAPPED_VLLM_ONLY
        ? rt.vllmModelT3
        : (rt.avalaiModelStage2 || rt.avalaiModelT3 || DEFAULT_AVALAI_STAGE2_MODEL));

      const legendImg = await loadOptionalLegendImage(rt.symbolLegendUri);
      const stage2Images = legendImg ? [legendImg, ...drawingImages] : drawingImages;
      const stage2Context = [
        `STAGE 1 AUTHORITATIVE BOM TABLE (LOCKED — ${(bomData.bom || []).length} items — EVERY fitting MUST cite its exact "bomItemNo"/"pt"):`,
        JSON.stringify({ meta: bomData.meta || {}, bom: bomData.bom || [], cutLengths: bomData.cutLengths || [] }),
        pre.somAnchors.length
          ? `SET-OF-MARK (SoM) CANDIDATE ANCHORS ON DRAWING:\n${JSON.stringify(pre.somAnchors.map(({ anchorId, xNorm, yNorm, kindHint, textHint }) => ({ anchorId, xNorm, yNorm, kindHint, textHint })))}`
          : "",
        matFamily.isNonMetallic
          ? `DETECTED NON-METALLIC LINE: ${matFamily.family} (${matFamily.defaultJointKind}) — cite weldCategory BONDED or FUSED, NEVER metallic butt weld.`
          : "",
        drawingHints,
      ].filter(Boolean).join("\n\n");

      emit({
        type: "stage2_start",
        stage: "stage2_geometry",
        model: stage2Model,
        imageCount: stage2Images.length,
        somCount: pre.somAnchors.length,
        hasLegend: Boolean(legendImg),
        message: `مرحله ۲/۳: سرجوش‌گذاری و هندسه قفل‌شده به BOM + SoM (${stage2Model})…`,
        elapsedMs: Date.now() - started,
      });

      const stage2 = await runProjectVisionStage({
        db, user, projectId, contractId, iranRouter, projectAi,
        images: stage2Images,
        passName: "stage2_geometry",
        prompt: STAGE2_SOM_GEOMETRY_PROMPT,
        extraText: stage2Context,
        modelName: stage2Model,
        providerName: provider,
        maxTokens: 12288,
        reasoningEffortOverride: prof.quality_profile === "MAX_ACCURACY"
          ? (prof.reasoning_effort === "high" ? "high" : "medium")
          : "low",
        responseSchema: STAGE2_GEOMETRY_JSON_SCHEMA,
        tierTag: "T3",
      });
      if (!stage2.ok) {
        return {
          ok: false,
          status: stage2.status || 502,
          payload: {
            ...stage2.payload,
            uploadId: resolvedUploadId,
            stage: "stage2_geometry",
            partialStage1: bomData,
          },
        };
      }
      if (stage2.payload.rateLimitAdvisory) advisories.push(stage2.payload.rateLimitAdvisory);

      const s2Check = validateStage2Geometry(stage2.payload.data);
      const geomData = s2Check.ok ? s2Check.data : (stage2.payload.data || {});
      const stage2Joints = Array.isArray(geomData.joints) ? geomData.joints : [];

      let merged = mergePasses({ data: bomData }, { data: geomData });
      merged.joints = stage2Joints;
      merged.somAnchors = pre.somAnchors;
      sanitize(merged);

      let evalState = evaluateStagingPayload(merged, {
        strictBom: true,
        cauchyScaleMm: Number(prof.irls_cauchy_scale_mm ?? 5),
        residualThresholdMm: Number(prof.irls_residual_threshold_mm ?? 5),
      });

      emit({
        type: "stage2_done",
        stage: "stage2_geometry",
        zodValid: s2Check.ok,
        zodWarnings: s2Check.errors,
        nodeCount: Array.isArray(merged.nodes) ? merged.nodes.length : 0,
        edgeCount: Array.isArray(merged.edges) ? merged.edges.length : 0,
        jointCount: stage2Joints.length,
        weldCount: evalState.reconciliationReport?.summary?.weldCount || 0,
        model: stage2.payload.model,
        provider: stage2.payload.provider,
        ms: stage2.payload.ms,
        elapsedMs: Date.now() - started,
      });

      emit({
        type: "reconcile_done",
        stage: "reconcile",
        allPassed: Boolean(evalState.reconciliationReport.allPassed),
        needsAutoRepair: Boolean(evalState.reconciliationReport.needsAutoRepair || evalState.irlsReport.needsTier3Escalation),
        mismatchCount: (evalState.reconciliationReport.repairFeedbackLines || []).length,
        irlsMaxResidualMm: evalState.irlsReport.maxResidualMm,
        weldCount: evalState.reconciliationReport?.summary?.weldCount || 0,
        gates: evalState.reconciliationReport.gates || [],
        elapsedMs: Date.now() - started,
      });

      // ── STAGE 3: Deterministic Judge + Up to 2 Targeted ROI Auto-Repair Rounds + Escalation ──
      const maxRounds = Math.max(0, Math.min(2, Number(rt.autoRepairRounds ?? 2)));
      const escalationModel = repairModel || secondModel || (prof.routing_mode === ROUTING_MODES.AIR_GAPPED_VLLM_ONLY
        ? rt.vllmModelT3
        : (rt.avalaiModelStage3Escalation || rt.avalaiModelT4Secondary || DEFAULT_AVALAI_STAGE3_MODEL));
      const repairHistory = [];

      for (let round = 1; round <= maxRounds && (evalState.reconciliationReport.needsAutoRepair || evalState.irlsReport.needsTier3Escalation); round++) {
        const roundModel = round >= 2 ? escalationModel : stage2Model;
        const roundEvent = `repair_round_${round}`;

        // Crop zoomed ROI around lowest-confidence joint or IRLS outlier if available
        const roiCrops = [];
        const lowConfJoints = (Array.isArray(merged.joints) ? merged.joints : [])
          .filter((j) => Array.isArray(j.evidenceBox) && j.evidenceBox.length === 4)
          .sort((a, b) => (a.confidence ?? 1) - (b.confidence ?? 1))
          .slice(0, 2);
        for (const j of lowConfJoints) {
          const crop = await cropEvidenceRoi(fullSheetImage, j.evidenceBox, `REPAIR ROI ${j.anchorId}`);
          if (crop) roiCrops.push(crop);
        }

        emit({
          type: roundEvent,
          stage: roundEvent,
          round,
          maxRounds,
          phase: "start",
          model: roundModel,
          roiCount: roiCrops.length,
          mismatchCount: (evalState.reconciliationReport.repairFeedbackLines || []).length,
          message: `مرحله ۳/۳: اصلاح هدفمند دور ${round}/${maxRounds} (${roundModel})…`,
          elapsedMs: Date.now() - started,
        });

        const repairDiscrepancies = [
          ...(evalState.reconciliationReport.repairFeedbackLines || []),
          ...(evalState.irlsReport.outliers || []).map((o) => `IRLS outlier edge ${o.edgeId}: residual=${o.residualMm}mm (OCR=${o.ocrLengthMm}mm vs solved=${o.solvedLengthMm}mm)`),
        ];

        const repairContext = [
          `TARGETED AUTO-REPAIR ROUND ${round}/${maxRounds}`,
          `LOCKED STAGE 1 BOM:\n${JSON.stringify(merged.bom || [])}`,
          `CURRENT EXTRACTION TO FIX:\n${JSON.stringify({ meta: merged.meta, nodes: merged.nodes, edges: merged.edges, joints: merged.joints, cutLengths: merged.cutLengths })}`,
          `MATHEMATICAL DISCREPANCIES (FIX ONLY THESE):\n${repairDiscrepancies.map((l) => `- ${l}`).join("\n")}`,
          drawingHints,
        ].filter(Boolean).join("\n\n");

        const repImages = roiCrops.length
          ? [...roiCrops, ...bomImages.filter((im) => /BOM/i.test(im.label || "")).slice(0, 1)]
          : [...drawingImages.slice(0, 1), ...bomImages.filter((im) => /BOM/i.test(im.label || "")).slice(0, 1)];

        const repRes = await runProjectVisionStage({
          db, user, projectId, contractId, iranRouter, projectAi,
          images: repImages,
          passName: "stage3_repair",
          prompt: STAGE3_AUTO_REPAIR_PROMPT,
          extraText: repairContext,
          modelName: roundModel,
          providerName: provider,
          maxTokens: 12288,
          reasoningEffortOverride: round >= 2 ? "high" : "medium",
          responseSchema: null,
          tierTag: round >= 2 ? "T4" : "T3",
        });

        if (!repRes.ok) {
          if (repRes.payload?.rateLimitAdvisory) advisories.push(repRes.payload.rateLimitAdvisory);
          repairHistory.push({ round, model: roundModel, accepted: false, reason: repRes.payload?.error || "repair call failed" });
          emit({
            type: roundEvent,
            stage: roundEvent,
            round,
            maxRounds,
            phase: "done",
            accepted: false,
            model: roundModel,
            reason: repRes.payload?.error || "repair call failed",
            elapsedMs: Date.now() - started,
          });
          break;
        }
        if (repRes.payload.rateLimitAdvisory) advisories.push(repRes.payload.rateLimitAdvisory);

        const candidate = {
          ...merged,
          ...repRes.payload.data,
          bom: Array.isArray(repRes.payload.data?.bom) && repRes.payload.data.bom.length ? repRes.payload.data.bom : merged.bom,
          meta: { ...(merged.meta || {}), ...(repRes.payload.data?.meta || {}) },
          joints: Array.isArray(repRes.payload.data?.joints) && repRes.payload.data.joints.length ? repRes.payload.data.joints : merged.joints,
        };
        sanitize(candidate);
        const candEval = evaluateStagingPayload(candidate, {
          strictBom: true,
          cauchyScaleMm: Number(prof.irls_cauchy_scale_mm ?? 5),
          residualThresholdMm: Number(prof.irls_residual_threshold_mm ?? 5),
        });

        const verdict = acceptQualityRepair(
          evalState.model,
          candEval.model,
          merged,
          candidate,
          evalState.reconciliationReport,
          candEval.reconciliationReport,
        );
        const entry = {
          round,
          model: repRes.payload.model,
          accepted: verdict.accept,
          reason: verdict.why || "مغایرت‌های ریاضی برطرف یا کاهش یافت",
          notes: repRes.payload.data?.repairNotes || [],
          beforeMismatchCount: evalState.reconciliationReport.repairFeedbackLines.length,
          afterMismatchCount: candEval.reconciliationReport.repairFeedbackLines.length,
        };
        repairHistory.push(entry);

        if (verdict.accept) {
          merged = candidate;
          evalState = candEval;
        }

        emit({
          type: roundEvent,
          stage: roundEvent,
          round,
          maxRounds,
          phase: "done",
          accepted: entry.accepted,
          model: entry.model,
          reason: entry.reason,
          beforeMismatchCount: entry.beforeMismatchCount,
          afterMismatchCount: entry.afterMismatchCount,
          weldCount: evalState.reconciliationReport?.summary?.weldCount || 0,
          allPassed: Boolean(evalState.reconciliationReport.allPassed),
          elapsedMs: Date.now() - started,
        });

        if (!verdict.accept) break;
      }

      // Optional Dual-Family Consensus on low-confidence sheets or when explicitly enabled
      const hasLowConfidenceJoint = (merged.joints || []).some((j) => Number(j.confidence ?? 1) < 0.75);
      let consensusSummary = null;
      if ((rt.enableDualConsensus || secondModel) && (hasLowConfidenceJoint || !evalState.reconciliationReport.allPassed) && escalationModel !== stage2Model) {
        emit({
          type: "consensus_start",
          stage: "consensus",
          model: escalationModel,
          message: `اجماع دوخانواده‌ای روی گره‌های کم‌اطمینان (${escalationModel})…`,
          elapsedMs: Date.now() - started,
        });
        const consRes = await runProjectVisionStage({
          db, user, projectId, contractId, iranRouter, projectAi,
          images: drawingImages,
          passName: "stage2_geometry",
          prompt: STAGE2_SOM_GEOMETRY_PROMPT,
          extraText: stage2Context,
          modelName: escalationModel,
          providerName: provider,
          maxTokens: 12288,
          reasoningEffortOverride: "medium",
          responseSchema: STAGE2_GEOMETRY_JSON_SCHEMA,
          tierTag: "T4",
        });
        if (consRes.ok) {
          if (consRes.payload.rateLimitAdvisory) advisories.push(consRes.payload.rateLimitAdvisory);
          const secondNodes = Array.isArray(consRes.payload.data?.nodes) ? consRes.payload.data.nodes : [];
          const primaryCount = (merged.nodes || []).length;
          const agreed = Math.abs(secondNodes.length - primaryCount) === 0;
          consensusSummary = {
            model: consRes.payload.model,
            primaryNodes: primaryCount,
            secondaryNodes: secondNodes.length,
            badge: agreed ? "HIGH" : "MEDIUM",
          };
        } else if (consRes.payload?.rateLimitAdvisory) {
          advisories.push(consRes.payload.rateLimitAdvisory);
        }
        emit({ type: "consensus_done", stage: "consensus", consensus: consensusSummary, elapsedMs: Date.now() - started });
      }

      // Enrich SoM anchors with joint confidence & HIGH/MEDIUM/MISS badges for the 2D Review Overlay
      const jointByAnchor = new Map((merged.joints || []).map((j) => [j.anchorId, j]));
      const enrichedAnchors = pre.somAnchors.map((a) => {
        const j = jointByAnchor.get(a.anchorId);
        if (!j) return { ...a, badge: "HIGH" };
        return {
          ...a,
          weldCategory: j.weldCategory,
          bomItemNoA: j.bomItemNoA ?? null,
          bomItemNoB: j.bomItemNoB ?? null,
          fittingToFitting: Boolean(j.fittingToFitting),
          evidenceBox: j.evidenceBox || null,
          confidence: j.confidence,
          badge: j.confidence >= 0.85 ? "HIGH" : j.confidence >= 0.6 ? "MEDIUM" : "MISS",
        };
      });

      // Mandatory Staging Persistence: raw AI outputs NEVER write to production weld/spool/bom tables!
      let stagedRow = null;
      if (autoStage) {
        stagedRow = await withProject(
          db,
          projectId,
          () => createStaging(db, {
            projectId,
            contractId,
            documentId,
            sourceTrack: "GROUNDED_AI",
            payload: merged,
            somAnchors: enrichedAnchors,
            extractionMeta: {
              stage1Model: stage1.payload.model,
              stage2Model: stage2.payload.model,
              escalationModel,
              repairRounds: repairHistory,
              consensus: consensusSummary,
              zodValid: { stage1: s1Check.ok, stage2: s2Check.ok },
              titleBlockRedacted: Boolean(stage1.payload.titleBlockRedacted || stage2.payload.titleBlockRedacted),
              redactedSha256: stage2.payload.redactedSha256 || stage1.payload.redactedSha256 || null,
              rateLimitAdvisories: [...new Set(advisories)],
              ms: Date.now() - started,
            },
            strictBom: true,
            userId: user.id,
          }),
          { contractId },
        );
        emit({
          type: "staged_saved",
          stage: "staging",
          stagingId: stagedRow.id,
          status: stagedRow.status,
          version: stagedRow.version,
          elapsedMs: Date.now() - started,
        });
      }

      return {
        ok: true,
        status: 200,
        payload: {
          uploadId: resolvedUploadId,
          mode: "quality_grounded_hybrid",
          stagingId: stagedRow?.id || null,
          stagingStatus: stagedRow?.status || "STAGING_DRAFT",
          stagingVersion: stagedRow?.version || 1,
          data: merged,
          somAnchors: enrichedAnchors,
          reconciliation: evalState.reconciliationReport,
          reconciliationReport: evalState.reconciliationReport,
          irlsReport: evalState.irlsReport,
          repairRounds: repairHistory,
          consensus: consensusSummary,
          rateLimitAdvisories: [...new Set(advisories)],
          zodValidation: {
            stage1Ok: s1Check.ok,
            stage1Warnings: s1Check.errors,
            stage2Ok: s2Check.ok,
            stage2Warnings: s2Check.errors,
          },
          vectorTextHintsCount: pre.mergedHints.count,
          stages: {
            preground: { somCount: pre.somAnchors.length, hintsCount: pre.mergedHints.count, vector: pre.vectorSummary },
            bom: { ok: true, model: stage1.payload.model, provider: stage1.payload.provider, ms: stage1.payload.ms, usage: stage1.payload.usage },
            geometry: { ok: true, model: stage2.payload.model, provider: stage2.payload.provider, ms: stage2.payload.ms, usage: stage2.payload.usage },
          },
          transport,
          uploadBytes: wireBytes ?? bytes,
          ms: Date.now() - started,
        },
      };
    };

    if (streamEnabled) {
      const enc = new TextEncoder();
      const heartbeatMs = Math.max(50, Math.min(30_000, Number(process.env.EXTRACT_SSE_HEARTBEAT_MS) || 10_000));
      const stream = new ReadableStream({
        async start(controller) {
          let closed = false;
          let currentStage = "init";
          const sendEvent = (ev) => {
            if (closed) return;
            const eventName = ev?.type || "message";
            if (eventName !== "heartbeat") currentStage = eventName;
            try {
              controller.enqueue(enc.encode(`event: ${eventName}\ndata: ${JSON.stringify(ev)}\n\n`));
            } catch {
              closed = true;
            }
          };

          const hbTimer = setInterval(() => {
            sendEvent({ type: "heartbeat", stage: currentStage, elapsedMs: Date.now() - started, ts: Date.now() });
          }, heartbeatMs);

          try {
            const outcome = await runUnifiedGroundedPipeline(sendEvent);
            if (!outcome.ok) {
              sendEvent({
                type: "error",
                status: outcome.status || 502,
                stage: outcome.payload?.stage || currentStage,
                error: outcome.payload?.error || "خطا در استخراج نقشه.",
                code: outcome.payload?.code || "EXTRACT_FAILED",
                rateLimitAdvisory: outcome.payload?.rateLimitAdvisory || null,
                payload: outcome.payload,
                elapsedMs: Date.now() - started,
              });
            } else {
              sendEvent({
                type: "final_result",
                result: outcome.payload,
                reconciliationReport: outcome.payload.reconciliationReport || null,
                elapsedMs: Date.now() - started,
              });
            }
          } catch (err) {
            sendEvent({
              type: "error",
              status: 500,
              stage: currentStage,
              error: "خطای داخلی: " + String(err?.message || err),
              code: "INTERNAL_ERROR",
              elapsedMs: Date.now() - started,
            });
          } finally {
            clearInterval(hbTimer);
            if (!closed) {
              closed = true;
              try { controller.close(); } catch { /* ignore */ }
            }
          }
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    }

    const outcome = await runUnifiedGroundedPipeline();
    return Response.json(outcome.payload, { status: outcome.status });
  } catch (err) {
    return Response.json({ error: "خطای داخلی: " + String(err?.message || err) }, { status: 500 });
  }
}

function hint(e) {
  if (e.code === "LLM_NOT_CONFIGURED" || e.code === "NO_MODEL_LOCAL_ONLY") return e.message;
  const s = e.upstreamStatus;
  if (s === 401 || s === 403) return e.message + " — کلید API نامعتبر است.";
  if (s === 429) return e.message + " — محدودیت نرخ؛ کمی بعد دوباره تلاش کنید.";
  if (/model/i.test(e.raw || "")) return e.message + ` — نام مدل «${e.model}» پذیرفته نشد.`;
  return e.message;
}
