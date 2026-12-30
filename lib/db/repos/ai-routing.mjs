/**
 * Wave 4 PR-4.4 — Repository for Hybrid AI Routing Profile & Append-Only Extraction Audit.
 */

export const DEFAULT_AI_ROUTING_PROFILE = Object.freeze({
  routing_mode: "HYBRID_ONLINE_AVALAI",
  monthly_budget_usd: 250.0,
  redact_title_block: true,
  irls_cauchy_scale_mm: 5.0,
  irls_residual_threshold_mm: 5.0,
  use_flex_tier: true,
  circuit_breaker_threshold: 3,
  avalai_model_t3: "gemini-2.5-flash",
  avalai_model_t4_secondary: "gpt-4.1-mini",
  vllm_model_t3: "Qwen/Qwen3-VL-8B-Instruct",
  vllm_model_t4: "Qwen/Qwen3-VL-32B-Instruct",
});

export async function getAiRoutingProfile(db, { projectId }) {
  const { rows } = await db.query(
    `SELECT * FROM ai_routing_profile WHERE project_id = $1`,
    [projectId],
  );
  const row = rows[0] || null;
  return {
    isDefault: !row,
    profile: row
      ? {
          ...DEFAULT_AI_ROUTING_PROFILE,
          ...row,
          monthly_budget_usd: Number(row.monthly_budget_usd),
          irls_cauchy_scale_mm: Number(row.irls_cauchy_scale_mm),
          irls_residual_threshold_mm: Number(row.irls_residual_threshold_mm),
          circuit_breaker_threshold: Number(row.circuit_breaker_threshold),
        }
      : { ...DEFAULT_AI_ROUTING_PROFILE, project_id: projectId },
  };
}

export async function upsertAiRoutingProfile(db, { projectId, patch = {}, userId = null }) {
  const { profile: cur } = await getAiRoutingProfile(db, { projectId });
  const next = {
    routing_mode: patch.routing_mode === "AIR_GAPPED_VLLM_ONLY" ? "AIR_GAPPED_VLLM_ONLY" : (patch.routing_mode || cur.routing_mode),
    monthly_budget_usd: Math.max(0, Number(patch.monthly_budget_usd ?? cur.monthly_budget_usd)),
    redact_title_block: patch.redact_title_block !== undefined ? Boolean(patch.redact_title_block) : cur.redact_title_block,
    irls_cauchy_scale_mm: Math.max(0.5, Number(patch.irls_cauchy_scale_mm ?? cur.irls_cauchy_scale_mm)),
    irls_residual_threshold_mm: Math.max(0.5, Number(patch.irls_residual_threshold_mm ?? cur.irls_residual_threshold_mm)),
    use_flex_tier: patch.use_flex_tier !== undefined ? Boolean(patch.use_flex_tier) : cur.use_flex_tier,
    circuit_breaker_threshold: Math.max(1, Math.min(20, Math.floor(Number(patch.circuit_breaker_threshold ?? cur.circuit_breaker_threshold)))),
    avalai_model_t3: String(patch.avalai_model_t3 || cur.avalai_model_t3).trim().slice(0, 120),
    avalai_model_t4_secondary: String(patch.avalai_model_t4_secondary || cur.avalai_model_t4_secondary).trim().slice(0, 120),
    vllm_model_t3: String(patch.vllm_model_t3 || cur.vllm_model_t3).trim().slice(0, 120),
    vllm_model_t4: String(patch.vllm_model_t4 || cur.vllm_model_t4).trim().slice(0, 120),
  };

  const { rows: [saved] } = await db.query(
    `INSERT INTO ai_routing_profile (
       project_id, routing_mode, monthly_budget_usd, redact_title_block,
       irls_cauchy_scale_mm, irls_residual_threshold_mm, use_flex_tier,
       circuit_breaker_threshold, avalai_model_t3, avalai_model_t4_secondary,
       vllm_model_t3, vllm_model_t4, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (project_id) DO UPDATE SET
       routing_mode = EXCLUDED.routing_mode,
       monthly_budget_usd = EXCLUDED.monthly_budget_usd,
       redact_title_block = EXCLUDED.redact_title_block,
       irls_cauchy_scale_mm = EXCLUDED.irls_cauchy_scale_mm,
       irls_residual_threshold_mm = EXCLUDED.irls_residual_threshold_mm,
       use_flex_tier = EXCLUDED.use_flex_tier,
       circuit_breaker_threshold = EXCLUDED.circuit_breaker_threshold,
       avalai_model_t3 = EXCLUDED.avalai_model_t3,
       avalai_model_t4_secondary = EXCLUDED.avalai_model_t4_secondary,
       vllm_model_t3 = EXCLUDED.vllm_model_t3,
       vllm_model_t4 = EXCLUDED.vllm_model_t4,
       updated_by = EXCLUDED.updated_by,
       updated_at = now()
     RETURNING *`,
    [
      projectId, next.routing_mode, next.monthly_budget_usd, next.redact_title_block,
      next.irls_cauchy_scale_mm, next.irls_residual_threshold_mm, next.use_flex_tier,
      next.circuit_breaker_threshold, next.avalai_model_t3, next.avalai_model_t4_secondary,
      next.vllm_model_t3, next.vllm_model_t4, userId,
    ],
  );
  return { profile: saved };
}

/** Insert an immutable Append-Only extraction audit row. */
export async function recordAiExtractionAudit(db, {
  projectId,
  contractId = null,
  documentId = null,
  tier,
  provider,
  model = null,
  roiCount = 0,
  titleBlockRedacted = false,
  redactedSha256 = null,
  inputTokens = 0,
  outputTokens = 0,
  cachedTokens = 0,
  estimatedCostUsd = 0,
  failoverReason = null,
  status = "ok",
  meta = {},
  userId = null,
}) {
  const { rows: [row] } = await db.query(
    `INSERT INTO ai_extraction_audit (
       project_id, contract_id, document_id, tier, provider, model,
       roi_count, title_block_redacted, redacted_sha256,
       input_tokens, output_tokens, cached_tokens, estimated_cost_usd,
       failover_reason, status, meta, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17)
     RETURNING *`,
    [
      projectId, contractId, documentId, tier, provider, model,
      Math.max(0, Number(roiCount) || 0),
      Boolean(titleBlockRedacted),
      redactedSha256 || null,
      Math.max(0, Math.round(Number(inputTokens) || 0)),
      Math.max(0, Math.round(Number(outputTokens) || 0)),
      Math.max(0, Math.round(Number(cachedTokens) || 0)),
      Math.max(0, Number(estimatedCostUsd) || 0),
      failoverReason || null,
      status,
      JSON.stringify(meta || {}),
      userId,
    ],
  );
  return row;
}

/** Efficiency report across T0..T5 including token savings vs full-sheet VLM baseline (~12,000 tokens/sheet). */
export async function getAiEfficiencyReport(db, { projectId, limit = 30 }) {
  const { rows: byTier } = await db.query(
    `SELECT * FROM reporting.v_ai_extraction_efficiency WHERE project_id = $1 ORDER BY tier ASC, provider ASC`,
    [projectId],
  );
  const { rows: recent } = await db.query(
    `SELECT id, tier, provider, model, roi_count, title_block_redacted, redacted_sha256,
            input_tokens, output_tokens, cached_tokens, estimated_cost_usd, failover_reason, status, created_at
       FROM ai_extraction_audit
      WHERE project_id = $1
      ORDER BY created_at DESC
      LIMIT $2`,
    [projectId, Math.max(1, Math.min(100, Number(limit) || 30))],
  );

  const tierCounts = { T0: 0, T1: 0, T2: 0, T3: 0, T4: 0, T5: 0 };
  let totalInput = 0, totalCached = 0, totalCostUsd = 0, totalFailovers = 0, totalHitl = 0;
  for (const r of byTier) {
    if (tierCounts[r.tier] !== undefined) tierCounts[r.tier] += Number(r.run_count || 0);
    totalInput += Number(r.total_input_tokens || 0);
    totalCached += Number(r.total_cached_tokens || 0);
    totalCostUsd += Number(r.total_cost_usd || 0);
    totalFailovers += Number(r.failover_count || 0);
    totalHitl += Number(r.hitl_count || 0);
  }
  const zeroTokenRuns = tierCounts.T0 + tierCounts.T1 + tierCounts.T2;
  const totalSheets = Math.max(1, zeroTokenRuns + tierCounts.T3 + tierCounts.T4);
  const baselineFullVlmTokens = totalSheets * 12000;
  const estimatedTokenSavingsPct = totalSheets > 0
    ? Math.max(0, Math.min(100, Math.round((1 - totalInput / baselineFullVlmTokens) * 1000) / 10))
    : 0;

  return {
    byTier,
    tierCounts,
    summary: {
      zeroTokenRuns,
      totalInputTokens: totalInput,
      totalCachedTokens: totalCached,
      totalCostUsd: Math.round(totalCostUsd * 1e6) / 1e6,
      totalFailovers,
      totalHitl,
      estimatedTokenSavingsPct,
    },
    recent,
  };
}
