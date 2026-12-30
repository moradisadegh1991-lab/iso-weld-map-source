/**
 * Wave 4 PR-4.4 — 5-Tier Cascading Hybrid Isometric Orchestrator (`lib/piping/hybrid-orchestrator.mjs`).
 *
 * Cascade order (Golden Rule: AI NEVER makes engineering decisions — only disambiguates targeted ROIs):
 *   Tier 0 : Native PCF / IDF (`lib/piping/pcf-parser.mjs`)
 *   Tier 1 : Direct CAD Vector PDF (`lib/piping/pdf-vector-extractor.mjs`, Apache 2.0 PDF.js)
 *   Tier 2 : Local No-Model Raster Vision (`lib/piping/raster-geometry.mjs` + `lib/piping/rapidocr-client.mjs`)
 *   Gate   : Mathematical Judge — Robust Cauchy `IRLS` (`lib/piping/solver-3d-irls.mjs`) + BOM cross-check
 *   Tier 3 : 1-3 Redacted Outlier ROIs via Iran Dual-Mode Router (`AvalAI` primary -> `Local vLLM` failover)
 *   Tier 4 : Dual-Family Consensus + HITL Queue ONLY for contradictory fields (HIGH / MEDIUM / MISS badges)
 *   Tier 5 : Deterministic Engineering Engine + Ed25519 Cryptographic Attestation (`lib/security/attestation.mjs`)
 */
import { parsePcf } from "./pcf-parser.mjs";
import { runPcfGeometryChecks } from "./geometry-checks.mjs";
import { extractVectorPdf } from "./pdf-vector-extractor.mjs";
import { extractBomTable, resolveDimensionTouchpoints } from "./raster-geometry.mjs";
import { runRapidOcr } from "./rapidocr-client.mjs";
import { solveIrls3D, checkSpoolTransportEnvelope } from "./solver-3d-irls.mjs";
import { prepareRedactedOutboundRois } from "./title-block-redactor.mjs";
import { createIranDualRouter } from "../llm/iran-router.mjs";
import { signCanonicalPayload } from "../security/attestation.mjs";

export async function runHybridIsoCascade({
  pcfText = null,
  pdfBytes = null,
  pageNumber = 1,
  rasterGraph = null, // { nodes, edges, dimensions, pipeSegments, thinLines, ocrItems, bomZone }
  profile = {},
  router = null,
  onAuditEvent = null,
} = {}) {
  const auditEvents = [];
  const recordAudit = async (ev) => {
    auditEvents.push(ev);
    if (typeof onAuditEvent === "function") await onAuditEvent(ev);
  };

  // ── TIER 0: Native PCF / IDF (Zero OCR, Zero VLM, 100% Exact) ───────────
  if (pcfText && typeof pcfText === "string" && pcfText.trim()) {
    const parsed = parsePcf(pcfText);
    const geom = runPcfGeometryChecks(parsed);
    const spools3D = parsed.spools.map((sp) => ({
      spoolNo: sp.spoolNo,
      points: parsed.components
        .filter((c) => (c.spoolNo || parsed.spools[0]?.spoolNo) === sp.spoolNo)
        .flatMap((c) => c.endPoints.map((pt) => ({ E: pt.e, N: pt.n, EL: pt.el }))),
    }));
    const envelope = checkSpoolTransportEnvelope(spools3D);

    await recordAudit({
      tier: "T0",
      provider: "native_pcf",
      model: null,
      roiCount: 0,
      titleBlockRedacted: false,
      redactedSha256: null,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      estimatedCostUsd: 0,
      status: "ok",
      meta: { welds: parsed.welds.length, spools: parsed.spools.length, idf55: parsed.fabricationSummary.idfRecord55Count },
    });

    const attestation = signCanonicalPayload({
      tier: "T0",
      pipeline: parsed.header.pipelineReference,
      welds: parsed.welds.map((w) => w.weldUid),
      bomCount: parsed.bom.length,
    });
    await recordAudit({
      tier: "T5",
      provider: "deterministic_engine",
      model: "Ed25519",
      roiCount: 0,
      status: "ok",
      meta: { verificationCode: attestation.verificationCode, payloadSha256: attestation.payloadSha256 },
    });

    return {
      resolvedAtTier: "T0",
      parsed,
      geometryChecks: geom,
      transportEnvelope: envelope,
      irls: null,
      hitlQueue: [],
      attestation,
      auditEvents,
    };
  }

  // ── TIER 1: Direct PDF.js Vector-First Extraction ───────────────────────
  let vectorResult = null;
  if (pdfBytes) {
    vectorResult = await extractVectorPdf(pdfBytes, { pageNumber });
    await recordAudit({
      tier: "T1",
      provider: "pdfjs_vector",
      model: null,
      roiCount: vectorResult.shxTextClusters.length,
      status: "ok",
      meta: { tierDecision: vectorResult.tierDecision, stats: vectorResult.stats },
    });

    if (vectorResult.tierDecision === "TIER_1_VECTOR_COMPLETE" && !rasterGraph) {
      const attestation = signCanonicalPayload({
        tier: "T1",
        stats: vectorResult.stats,
        pdfShxCount: vectorResult.pdfShxTexts.length,
      });
      await recordAudit({
        tier: "T5",
        provider: "deterministic_engine",
        model: "Ed25519",
        roiCount: 0,
        status: "ok",
        meta: { verificationCode: attestation.verificationCode },
      });
      return {
        resolvedAtTier: "T1",
        vectorResult,
        irls: null,
        hitlQueue: [],
        attestation,
        auditEvents,
      };
    }
  }

  // ── TIER 2: Local No-Model Vision (LSD + Touchpoint + RapidOCR ONNX) ────
  const tier2Ocr = await runRapidOcr({
    fallbackItems: rasterGraph?.ocrItems || [],
    allowLegacyFallback: true,
  });
  const bomRows = extractBomTable(tier2Ocr.items, rasterGraph?.bomZone || null);
  const touchpoints = rasterGraph?.dimensions
    ? resolveDimensionTouchpoints(rasterGraph.dimensions, rasterGraph.pipeSegments || [], rasterGraph.thinLines || [])
    : [];

  await recordAudit({
    tier: "T2",
    provider: "rapidocr_lsd",
    model: tier2Ocr.metadata.ocrEngine,
    roiCount: vectorResult?.shxTextClusters?.length || 0,
    status: "ok",
    meta: { ocrMeta: tier2Ocr.metadata, bomRows: bomRows.length, touchpoints: touchpoints.length },
  });

  // ── MATHEMATICAL GATE: Cauchy IRLS 3D Solver ────────────────────────────
  const cauchyScaleMm = Number(profile.irls_cauchy_scale_mm ?? 5.0);
  const residualThresholdMm = Number(profile.irls_residual_threshold_mm ?? 5.0);
  let irls = rasterGraph?.nodes?.length && rasterGraph?.edges?.length
    ? solveIrls3D({ nodes: rasterGraph.nodes, edges: rasterGraph.edges }, { cauchyScaleMm, residualThresholdMm })
    : null;

  let resolvedAtTier = "T2";
  const hitlQueue = [];
  let tier3Result = null;
  let tier4Result = null;

  // ── TIER 3 & TIER 4: Escalate ONLY targeted IRLS outlier ROIs (1-3 crops) ──
  if (irls && irls.needsTier3Escalation) {
    const activeRouter = router || createIranDualRouter({
      routingMode: profile.routing_mode,
      monthlyBudgetUsd: Number(profile.monthly_budget_usd ?? 250),
      useFlexTier: profile.use_flex_tier ?? true,
      circuitBreakerThreshold: Number(profile.circuit_breaker_threshold ?? 3),
      avalaiModelT3: profile.avalai_model_t3 || "gemini-2.5-flash",
      avalaiModelT4Secondary: profile.avalai_model_t4_secondary || "gpt-4.1-mini",
      vllmModelT3: profile.vllm_model_t3 || "Qwen/Qwen3-VL-8B-Instruct",
      vllmModelT4: profile.vllm_model_t4 || "Qwen/Qwen3-VL-32B-Instruct",
    });

    const outlierRois = irls.tier3Rois.slice(0, 3);
    const redacted = prepareRedactedOutboundRois({
      rois: outlierRois,
      redactTitleBlock: profile.redact_title_block !== false,
    });

    tier3Result = await activeRouter.readRois({
      tier: "T3",
      rois: redacted.rois,
      images: redacted.rois.map((r) => ({
        label: r.edgeId,
        base64: r.base64 || null,
        redactedSha256: r.redactedSha256,
      })),
      background: true,
    });

    await recordAudit({
      tier: "T3",
      provider: tier3Result.provider,
      model: tier3Result.model,
      roiCount: redacted.rois.length,
      titleBlockRedacted: redacted.titleBlockRedacted,
      redactedSha256: redacted.redactedSha256,
      inputTokens: tier3Result.usage?.inputTokens || 0,
      outputTokens: tier3Result.usage?.outputTokens || 0,
      cachedTokens: tier3Result.usage?.cachedTokens || 0,
      estimatedCostUsd: tier3Result.usage?.estimatedCostUsd || 0,
      failoverReason: tier3Result.failoverReason || null,
      status: tier3Result.status,
      meta: { usedJsonSchema: tier3Result.usedJsonSchema, usedFlexTier: tier3Result.usedFlexTier },
    });

    // Apply Tier 3 ROI corrections back into IRLS mathematical judge!
    const t3ByEdge = new Map((tier3Result.parsed?.readings || []).map((r) => [r.edgeId, r]));
    const updatedEdges = rasterGraph.edges.map((e) => {
      const fix = t3ByEdge.get(e.id);
      if (fix && Number.isFinite(fix.valueMm) && fix.confidence >= 0.8) {
        return { ...e, ocrLengthMm: fix.valueMm, confidence: fix.confidence };
      }
      return e;
    });
    irls = solveIrls3D({ nodes: rasterGraph.nodes, edges: updatedEdges }, { cauchyScaleMm, residualThresholdMm });
    resolvedAtTier = "T3";

    // If IRLS STILL flags an outlier or Tier 3 returned hitl_queued -> escalate to Tier 4 Dual-Family Consensus
    if (irls.needsTier3Escalation || tier3Result.status === "hitl_queued") {
      tier4Result = await activeRouter.runDualFamilyConsensus({
        rois: redacted.rois,
        images: redacted.rois.map((r) => ({
          label: r.edgeId,
          base64: r.base64 || null,
          redactedSha256: r.redactedSha256,
        })),
        background: true,
      });
      await recordAudit({
        tier: "T4",
        provider: tier4Result.providers.join("+"),
        model: tier4Result.models.filter(Boolean).join(" | ") || null,
        roiCount: redacted.rois.length,
        titleBlockRedacted: redacted.titleBlockRedacted,
        redactedSha256: redacted.redactedSha256,
        inputTokens: tier4Result.totalUsage.inputTokens,
        outputTokens: tier4Result.totalUsage.outputTokens,
        cachedTokens: tier4Result.totalUsage.cachedTokens,
        estimatedCostUsd: tier4Result.totalUsage.estimatedCostUsd,
        failoverReason: tier4Result.failoverReason,
        status: tier4Result.status,
        meta: { agreed: tier4Result.agreed.length, hitl: tier4Result.hitlItems.length },
      });
      hitlQueue.push(...tier4Result.hitlItems);
      resolvedAtTier = "T4";
    }
  }

  // ── TIER 5: Deterministic Envelope Check + Ed25519 Cryptographic Attestation ──
  const envelope = irls
    ? checkSpoolTransportEnvelope([{ spoolNo: "LINE-SP01", points: irls.nodes }])
    : null;
  const attestation = signCanonicalPayload({
    resolvedAtTier,
    nodes: irls?.nodes || [],
    edges: (irls?.edges || []).map((e) => ({ id: e.id, len: e.solvedLengthMm, res: e.residualMm })),
    bomCount: bomRows.length,
    hitlCount: hitlQueue.length,
  });

  await recordAudit({
    tier: "T5",
    provider: "deterministic_engine",
    model: "Ed25519",
    roiCount: 0,
    status: hitlQueue.length ? "hitl_queued" : "ok",
    meta: { verificationCode: attestation.verificationCode, payloadSha256: attestation.payloadSha256 },
  });

  return {
    resolvedAtTier,
    vectorResult,
    bomRows,
    touchpoints,
    irls,
    transportEnvelope: envelope,
    tier3Result,
    tier4Result,
    hitlQueue,
    attestation,
    auditEvents,
  };
}
