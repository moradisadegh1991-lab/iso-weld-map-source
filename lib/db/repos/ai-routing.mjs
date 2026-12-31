/**
 * Wave 4 PR-4.4 & PR-4.6 — Repository for Project Piping, AI Dual-Router, OCR & 3D Settings
 * and Append-Only Extraction & Settings Audit Trails.
 *
 * Security Guarantees:
 *   - Encrypted API keys (`avalai_api_key_enc`, `vllm_api_key_enc`) are NEVER returned to HTTP callers.
 *   - `getProjectPipingAiSettings` exposes only `{ hasKey, maskedKey, source: "db" | "env" | "none" }`.
 *   - `resolveRuntimeAiRouterConfig` (server-only) resolves DB encrypted secret -> ENV fallback live
 *     without requiring service restarts.
 *   - Every settings change records ONLY changed field names in Append-Only `project_ai_settings_audit`.
 */
import { encryptSecret, decryptSecret, maskSecret, validateServiceUrl } from "../../security/secret-vault.mjs";
import { getPipingStandards, upsertPipingStandards } from "./piping-standards.mjs";

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_SETTINGS" });

export const DEFAULT_AI_ROUTING_PROFILE = Object.freeze({
  routing_mode: "HYBRID_ONLINE_AVALAI",
  quality_profile: "MAX_ACCURACY",
  vision_detail: "high",
  max_output_tokens: 8192,
  request_timeout_sec: 240,
  auto_repair_rounds: 2,
  redact_logo_only: true,
  monthly_budget_usd: 250.0,
  redact_title_block: true,
  irls_cauchy_scale_mm: 5.0,
  irls_residual_threshold_mm: 5.0,
  use_flex_tier: true,
  circuit_breaker_threshold: 3,
  circuit_cooldown_sec: 60,
  reasoning_effort: "medium",
  avalai_base_url: "https://api.avalai.ir/v1",
  avalai_model_stage1: "gemini-4-hydrogen",
  avalai_model_stage2: "gpt-6.2-sol",
  avalai_model_stage3_escalation: "claude-opus-5-6",
  avalai_model_t3: "gpt-6.2-sol",
  avalai_model_t4_secondary: "claude-opus-5-6",
  vllm_base_url: "",
  vllm_model_t3: "Qwen/Qwen3-VL-32B-Instruct",
  vllm_model_t4: "Qwen/Qwen3-VL-8B-Instruct",
  symbol_legend_uri: "",
  enable_dual_consensus: false,
  title_block_width_pct: 28.0,
  title_block_height_pct: 22.0,
  ocr_engine_mode: "rapidocr_onnx",
  enable_vector_first: true,
  enable_shx_clustering: true,
  ocr_bypass_confidence: 0.88,
  max_t3_rois: 3,
  max_repair_cycles_same_spot: 2,
  spool_envelope_length_m: 12.0,
  spool_envelope_width_m: 2.4,
  spool_envelope_height_m: 2.4,
  renderer_mode: "auto_webgpu",
  renderer_max_dpr: 2.0,
  lod_near_m: 12.0,
  lod_far_m: 35.0,
  default_export_format: "pcf",
  default_color_mode: "spool",
});

// In-process live breaker status registry keyed by projectId
const liveBreakers = new Map();

export function recordProjectBreakerState(projectId, state) {
  if (!projectId) return;
  liveBreakers.set(projectId, { ...state, updatedAt: new Date().toISOString() });
}

export function getProjectBreakerState(projectId) {
  return liveBreakers.get(projectId) || {
    state: "CLOSED",
    breakerOpen: false,
    consecutiveFailures: 0,
    openedReason: null,
    totalFailovers: 0,
    updatedAt: null,
  };
}

export function resetProjectBreakerState(projectId) {
  const fresh = {
    state: "CLOSED",
    breakerOpen: false,
    consecutiveFailures: 0,
    openedReason: null,
    totalFailovers: 0,
    updatedAt: new Date().toISOString(),
  };
  if (projectId) liveBreakers.set(projectId, fresh);
  return fresh;
}

/** Strip encrypted blobs from any DB row and build safe display object. */
function sanitizeProfileRow(row, projectId, env = process.env) {
  const base = { ...DEFAULT_AI_ROUTING_PROFILE, project_id: projectId };
  if (row) {
    for (const k of Object.keys(DEFAULT_AI_ROUTING_PROFILE)) {
      if (row[k] !== undefined && row[k] !== null) {
        const def = DEFAULT_AI_ROUTING_PROFILE[k];
        base[k] = typeof def === "boolean" ? Boolean(row[k]) : typeof def === "number" ? Number(row[k]) : row[k];
      }
    }
    base.id = row.id;
    base.updated_at = row.updated_at || null;
  }

  const hasDbAvalai = Boolean(row?.avalai_api_key_enc);
  const hasEnvAvalai = Boolean(env.AVALAI_API_KEY);
  const hasDbVllmKey = Boolean(row?.vllm_api_key_enc);
  const hasEnvVllmKey = Boolean(env.VLLM_API_KEY);
  const effVllmUrl = row?.vllm_base_url || env.VLLM_BASE_URL || "";

  const secrets = {
    avalaiApiKey: {
      hasKey: hasDbAvalai || hasEnvAvalai,
      maskedKey: hasDbAvalai ? (row.avalai_api_key_hint || "••••••") : (hasEnvAvalai ? maskSecret(env.AVALAI_API_KEY) : null),
      source: hasDbAvalai ? "db" : (hasEnvAvalai ? "env" : "none"),
    },
    vllmApiKey: {
      hasKey: hasDbVllmKey || hasEnvVllmKey,
      maskedKey: hasDbVllmKey ? (row.vllm_api_key_hint || "••••••") : (hasEnvVllmKey ? maskSecret(env.VLLM_API_KEY) : null),
      source: hasDbVllmKey ? "db" : (hasEnvVllmKey ? "env" : "none"),
    },
    vllmBaseUrlSource: row?.vllm_base_url ? "db" : (env.VLLM_BASE_URL ? "env" : "none"),
    effectiveVllmConfigured: Boolean(effVllmUrl),
  };

  return { profile: base, secrets };
}

export async function getAiRoutingProfile(db, { projectId, env = process.env }) {
  const { rows } = await db.query(`SELECT * FROM ai_routing_profile WHERE project_id = $1`, [projectId]);
  const row = rows[0] || null;
  const { profile, secrets } = sanitizeProfileRow(row, projectId, env);
  return { isDefault: !row, profile, secrets };
}

/**
 * SERVER-ONLY: resolve runtime credentials & routing profile with exact priority:
 *   1. Encrypted Project Settings (DB)
 *   2. Server Environment Fallback (AVALAI_API_KEY, AVALAI_BASE_URL, VLLM_BASE_URL, VLLM_API_KEY)
 * NEVER return this object from an HTTP endpoint!
 */
export async function resolveRuntimeAiRouterConfig(db, { projectId, env = process.env }) {
  const { rows } = await db.query(`SELECT * FROM ai_routing_profile WHERE project_id = $1`, [projectId]);
  const row = rows[0] || null;
  const { profile, secrets } = sanitizeProfileRow(row, projectId, env);

  let avalaiApiKey = "";
  if (row?.avalai_api_key_enc) {
    avalaiApiKey = decryptSecret(row.avalai_api_key_enc, { aad: `${projectId}:avalai`, env }) || "";
  } else if (env.AVALAI_API_KEY) {
    avalaiApiKey = env.AVALAI_API_KEY;
  }

  let vllmApiKey = "";
  if (row?.vllm_api_key_enc) {
    vllmApiKey = decryptSecret(row.vllm_api_key_enc, { aad: `${projectId}:vllm`, env }) || "";
  } else if (env.VLLM_API_KEY) {
    vllmApiKey = env.VLLM_API_KEY;
  }

  const avalaiBaseUrl = row?.avalai_base_url || env.AVALAI_BASE_URL || DEFAULT_AI_ROUTING_PROFILE.avalai_base_url;
  const vllmBaseUrl = row?.vllm_base_url || env.VLLM_BASE_URL || "";

  const requestTimeoutSec = Number(profile.request_timeout_sec)
    || (profile.quality_profile === "MAX_ACCURACY" ? 240 : 90);

  return {
    profile,
    secretsMeta: secrets,
    runtime: {
      routingMode: profile.routing_mode,
      qualityProfile: profile.quality_profile || "MAX_ACCURACY",
      visionDetail: profile.vision_detail || "high",
      maxOutputTokens: Number(profile.max_output_tokens) || 8192,
      requestTimeoutSec,
      timeoutMs: requestTimeoutSec * 1000,
      autoRepairRounds: Number.isFinite(Number(profile.auto_repair_rounds)) ? Number(profile.auto_repair_rounds) : 2,
      redactLogoOnly: profile.redact_logo_only !== false,
      avalaiBaseUrl,
      avalaiApiKey,
      vllmBaseUrl,
      vllmApiKey,
      avalaiModelStage1: profile.avalai_model_stage1 || "gemini-4-hydrogen",
      avalaiModelStage2: profile.avalai_model_stage2 || profile.avalai_model_t3 || "gpt-6.2-sol",
      avalaiModelStage3Escalation: profile.avalai_model_stage3_escalation || profile.avalai_model_t4_secondary || "claude-opus-5-6",
      avalaiModelT3: profile.avalai_model_t3 || profile.avalai_model_stage2 || "gpt-6.2-sol",
      avalaiModelT4Secondary: profile.avalai_model_t4_secondary || profile.avalai_model_stage3_escalation || "claude-opus-5-6",
      vllmModelT3: profile.vllm_model_t3 || "Qwen/Qwen3-VL-32B-Instruct",
      vllmModelT4: profile.vllm_model_t4 || "Qwen/Qwen3-VL-8B-Instruct",
      symbolLegendUri: profile.symbol_legend_uri || "",
      enableDualConsensus: Boolean(profile.enable_dual_consensus),
      monthlyBudgetUsd: profile.monthly_budget_usd,
      useFlexTier: profile.use_flex_tier,
      reasoningEffort: profile.reasoning_effort,
      circuitBreakerThreshold: profile.circuit_breaker_threshold,
      circuitCooldownSec: profile.circuit_cooldown_sec,
    },
  };
}

export async function recordSettingsAudit(db, {
  projectId,
  contractId = null,
  action = "updated",
  changedFields = [],
  summary = null,
  userId = null,
}) {
  const { rows: [row] } = await db.query(
    `INSERT INTO project_ai_settings_audit (project_id, contract_id, action, changed_fields, summary, changed_by)
     VALUES ($1, $2, $3, $4::text[], $5, $6)
     RETURNING *`,
    [projectId, contractId, action, changedFields, summary, userId],
  );
  return row;
}

export async function upsertAiRoutingProfile(db, {
  projectId,
  contractId = null,
  patch = {},
  userId = null,
  env = process.env,
}) {
  const { rows } = await db.query(`SELECT * FROM ai_routing_profile WHERE project_id = $1`, [projectId]);
  const existing = rows[0] || null;
  const { profile: cur } = sanitizeProfileRow(existing, projectId, env);

  const validModes = new Set(["HYBRID_ONLINE_AVALAI", "AIR_GAPPED_VLLM_ONLY", "NO_MODEL_LOCAL_ONLY"]);
  const routingMode = validModes.has(patch.routing_mode) ? patch.routing_mode : cur.routing_mode;

  // SSRF-safe URL validation
  const avalaiUrlCheck = validateServiceUrl(
    patch.avalai_base_url !== undefined ? patch.avalai_base_url : cur.avalai_base_url,
    { allowInternal: false, allowEmpty: false },
  );
  if (avalaiUrlCheck.error) throw bad(`AvalAI URL: ${avalaiUrlCheck.error}`);

  const vllmUrlRaw = patch.vllm_base_url !== undefined ? patch.vllm_base_url : (cur.vllm_base_url || "");
  const vllmUrlCheck = validateServiceUrl(vllmUrlRaw, { allowInternal: true, allowEmpty: true });
  if (vllmUrlCheck.error) throw bad(`Local vLLM URL: ${vllmUrlCheck.error}`);

  // Handle write-only encrypted secrets (never overwrite existing key unless new key provided or explicitly cleared)
  let avalaiEnc = existing?.avalai_api_key_enc || null;
  let avalaiHint = existing?.avalai_api_key_hint || null;
  let vllmEnc = existing?.vllm_api_key_enc || null;
  let vllmHint = existing?.vllm_api_key_hint || null;
  const changedFields = [];
  let auditAction = "updated";

  if (patch.clearAvalaiApiKey) {
    avalaiEnc = null;
    avalaiHint = null;
    changedFields.push("avalai_api_key (cleared)");
    auditAction = "secret_cleared";
  } else if (typeof patch.avalaiApiKey === "string" && patch.avalaiApiKey.trim()) {
    avalaiEnc = encryptSecret(patch.avalaiApiKey.trim(), { aad: `${projectId}:avalai`, env });
    avalaiHint = maskSecret(patch.avalaiApiKey.trim());
    changedFields.push("avalai_api_key (rotated)");
    auditAction = "secret_rotated";
  }

  if (patch.clearVllmApiKey) {
    vllmEnc = null;
    vllmHint = null;
    changedFields.push("vllm_api_key (cleared)");
    if (auditAction === "updated") auditAction = "secret_cleared";
  } else if (typeof patch.vllmApiKey === "string" && patch.vllmApiKey.trim()) {
    vllmEnc = encryptSecret(patch.vllmApiKey.trim(), { aad: `${projectId}:vllm`, env });
    vllmHint = maskSecret(patch.vllmApiKey.trim());
    changedFields.push("vllm_api_key (rotated)");
    if (auditAction === "updated") auditAction = "secret_rotated";
  }

  const clamp = (v, min, max, fallback) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  };

  const nextQualityProfile = patch.quality_profile === "BALANCED" ? "BALANCED" : (patch.quality_profile === "MAX_ACCURACY" ? "MAX_ACCURACY" : cur.quality_profile);
  const defaultTimeoutForProfile = nextQualityProfile === "MAX_ACCURACY" ? 240 : 90;
  const rawTimeoutSec = patch.request_timeout_sec !== undefined
    ? patch.request_timeout_sec
    : (patch.quality_profile && patch.quality_profile !== cur.quality_profile ? defaultTimeoutForProfile : (cur.request_timeout_sec ?? defaultTimeoutForProfile));

  const validReasoning = new Set(["none", "low", "medium", "high"]);
  const next = {
    routing_mode: routingMode,
    quality_profile: nextQualityProfile,
    vision_detail: ["high", "auto", "low"].includes(patch.vision_detail) ? patch.vision_detail : cur.vision_detail,
    max_output_tokens: Math.floor(clamp(patch.max_output_tokens ?? cur.max_output_tokens, 2048, 32768, cur.max_output_tokens)),
    request_timeout_sec: Math.floor(clamp(rawTimeoutSec, 30, 600, defaultTimeoutForProfile)),
    auto_repair_rounds: Math.floor(clamp(patch.auto_repair_rounds ?? cur.auto_repair_rounds, 0, 3, cur.auto_repair_rounds)),
    redact_logo_only: patch.redact_logo_only !== undefined ? Boolean(patch.redact_logo_only) : cur.redact_logo_only,
    monthly_budget_usd: clamp(patch.monthly_budget_usd ?? cur.monthly_budget_usd, 0, 1_000_000, cur.monthly_budget_usd),
    redact_title_block: patch.redact_title_block !== undefined ? Boolean(patch.redact_title_block) : cur.redact_title_block,
    irls_cauchy_scale_mm: clamp(patch.irls_cauchy_scale_mm ?? cur.irls_cauchy_scale_mm, 0.5, 50, cur.irls_cauchy_scale_mm),
    irls_residual_threshold_mm: clamp(patch.irls_residual_threshold_mm ?? cur.irls_residual_threshold_mm, 0.5, 50, cur.irls_residual_threshold_mm),
    use_flex_tier: patch.use_flex_tier !== undefined ? Boolean(patch.use_flex_tier) : cur.use_flex_tier,
    circuit_breaker_threshold: Math.floor(clamp(patch.circuit_breaker_threshold ?? cur.circuit_breaker_threshold, 1, 20, cur.circuit_breaker_threshold)),
    circuit_cooldown_sec: Math.floor(clamp(patch.circuit_cooldown_sec ?? cur.circuit_cooldown_sec, 10, 86400, cur.circuit_cooldown_sec)),
    reasoning_effort: validReasoning.has(patch.reasoning_effort) ? patch.reasoning_effort : cur.reasoning_effort,
    avalai_base_url: avalaiUrlCheck.url,
    avalai_model_stage1: String(patch.avalai_model_stage1 || cur.avalai_model_stage1).trim().slice(0, 120),
    avalai_model_stage2: String(patch.avalai_model_stage2 || patch.avalai_model_t3 || cur.avalai_model_stage2).trim().slice(0, 120),
    avalai_model_stage3_escalation: String(patch.avalai_model_stage3_escalation || patch.avalai_model_t4_secondary || cur.avalai_model_stage3_escalation).trim().slice(0, 120),
    avalai_model_t3: String(patch.avalai_model_t3 || patch.avalai_model_stage2 || cur.avalai_model_t3).trim().slice(0, 120),
    avalai_model_t4_secondary: String(patch.avalai_model_t4_secondary || patch.avalai_model_stage3_escalation || cur.avalai_model_t4_secondary).trim().slice(0, 120),
    vllm_base_url: vllmUrlCheck.url || null,
    vllm_model_t3: String(patch.vllm_model_t3 || cur.vllm_model_t3).trim().slice(0, 120),
    vllm_model_t4: String(patch.vllm_model_t4 || cur.vllm_model_t4).trim().slice(0, 120),
    symbol_legend_uri: patch.symbol_legend_uri !== undefined ? (String(patch.symbol_legend_uri || "").trim().slice(0, 400) || null) : (cur.symbol_legend_uri || null),
    enable_dual_consensus: patch.enable_dual_consensus !== undefined ? Boolean(patch.enable_dual_consensus) : Boolean(cur.enable_dual_consensus),
    title_block_width_pct: clamp(patch.title_block_width_pct ?? cur.title_block_width_pct, 5, 60, cur.title_block_width_pct),
    title_block_height_pct: clamp(patch.title_block_height_pct ?? cur.title_block_height_pct, 5, 60, cur.title_block_height_pct),
    ocr_engine_mode: ["rapidocr_onnx", "tesseract_legacy", "off"].includes(patch.ocr_engine_mode) ? patch.ocr_engine_mode : cur.ocr_engine_mode,
    enable_vector_first: patch.enable_vector_first !== undefined ? Boolean(patch.enable_vector_first) : cur.enable_vector_first,
    enable_shx_clustering: patch.enable_shx_clustering !== undefined ? Boolean(patch.enable_shx_clustering) : cur.enable_shx_clustering,
    ocr_bypass_confidence: clamp(patch.ocr_bypass_confidence ?? cur.ocr_bypass_confidence, 0.5, 0.99, cur.ocr_bypass_confidence),
    max_t3_rois: Math.floor(clamp(patch.max_t3_rois ?? cur.max_t3_rois, 1, 10, cur.max_t3_rois)),
    max_repair_cycles_same_spot: Math.floor(clamp(patch.max_repair_cycles_same_spot ?? cur.max_repair_cycles_same_spot, 1, 5, cur.max_repair_cycles_same_spot)),
    spool_envelope_length_m: clamp(patch.spool_envelope_length_m ?? cur.spool_envelope_length_m, 1, 40, cur.spool_envelope_length_m),
    spool_envelope_width_m: clamp(patch.spool_envelope_width_m ?? cur.spool_envelope_width_m, 0.5, 10, cur.spool_envelope_width_m),
    spool_envelope_height_m: clamp(patch.spool_envelope_height_m ?? cur.spool_envelope_height_m, 0.5, 10, cur.spool_envelope_height_m),
    renderer_mode: ["auto_webgpu", "force_webgl2"].includes(patch.renderer_mode) ? patch.renderer_mode : cur.renderer_mode,
    renderer_max_dpr: clamp(patch.renderer_max_dpr ?? cur.renderer_max_dpr, 1, 3, cur.renderer_max_dpr),
    lod_near_m: clamp(patch.lod_near_m ?? cur.lod_near_m, 2, 100, cur.lod_near_m),
    lod_far_m: clamp(patch.lod_far_m ?? cur.lod_far_m, 5, 200, cur.lod_far_m),
    default_export_format: ["pcf", "glb", "ifc43"].includes(patch.default_export_format) ? patch.default_export_format : cur.default_export_format,
    default_color_mode: ["spool", "ndt", "hold", "testpack"].includes(patch.default_color_mode) ? patch.default_color_mode : cur.default_color_mode,
  };

  for (const k of Object.keys(next)) {
    if (String(next[k] ?? "") !== String(cur[k] ?? "")) changedFields.push(k);
  }

  const { rows: [saved] } = await db.query(
    `INSERT INTO ai_routing_profile (
       project_id, routing_mode, quality_profile, vision_detail, max_output_tokens, request_timeout_sec, auto_repair_rounds, redact_logo_only,
       monthly_budget_usd, redact_title_block,
       irls_cauchy_scale_mm, irls_residual_threshold_mm, use_flex_tier,
       circuit_breaker_threshold, circuit_cooldown_sec, reasoning_effort,
       avalai_base_url, avalai_api_key_enc, avalai_api_key_hint,
       avalai_model_stage1, avalai_model_stage2, avalai_model_stage3_escalation,
       avalai_model_t3, avalai_model_t4_secondary,
       vllm_base_url, vllm_api_key_enc, vllm_api_key_hint,
       vllm_model_t3, vllm_model_t4,
       symbol_legend_uri, enable_dual_consensus,
       title_block_width_pct, title_block_height_pct,
       ocr_engine_mode, enable_vector_first, enable_shx_clustering,
       ocr_bypass_confidence, max_t3_rois, max_repair_cycles_same_spot,
       spool_envelope_length_m, spool_envelope_width_m, spool_envelope_height_m,
       renderer_mode, renderer_max_dpr, lod_near_m, lod_far_m,
       default_export_format, default_color_mode, updated_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,
       $21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41,$42,$43,$44,$45,$46,$47,$48,$49
     )
     ON CONFLICT (project_id) DO UPDATE SET
       routing_mode = EXCLUDED.routing_mode,
       quality_profile = EXCLUDED.quality_profile,
       vision_detail = EXCLUDED.vision_detail,
       max_output_tokens = EXCLUDED.max_output_tokens,
       request_timeout_sec = EXCLUDED.request_timeout_sec,
       auto_repair_rounds = EXCLUDED.auto_repair_rounds,
       redact_logo_only = EXCLUDED.redact_logo_only,
       monthly_budget_usd = EXCLUDED.monthly_budget_usd,
       redact_title_block = EXCLUDED.redact_title_block,
       irls_cauchy_scale_mm = EXCLUDED.irls_cauchy_scale_mm,
       irls_residual_threshold_mm = EXCLUDED.irls_residual_threshold_mm,
       use_flex_tier = EXCLUDED.use_flex_tier,
       circuit_breaker_threshold = EXCLUDED.circuit_breaker_threshold,
       circuit_cooldown_sec = EXCLUDED.circuit_cooldown_sec,
       reasoning_effort = EXCLUDED.reasoning_effort,
       avalai_base_url = EXCLUDED.avalai_base_url,
       avalai_api_key_enc = EXCLUDED.avalai_api_key_enc,
       avalai_api_key_hint = EXCLUDED.avalai_api_key_hint,
       avalai_model_stage1 = EXCLUDED.avalai_model_stage1,
       avalai_model_stage2 = EXCLUDED.avalai_model_stage2,
       avalai_model_stage3_escalation = EXCLUDED.avalai_model_stage3_escalation,
       avalai_model_t3 = EXCLUDED.avalai_model_t3,
       avalai_model_t4_secondary = EXCLUDED.avalai_model_t4_secondary,
       vllm_base_url = EXCLUDED.vllm_base_url,
       vllm_api_key_enc = EXCLUDED.vllm_api_key_enc,
       vllm_api_key_hint = EXCLUDED.vllm_api_key_hint,
       vllm_model_t3 = EXCLUDED.vllm_model_t3,
       vllm_model_t4 = EXCLUDED.vllm_model_t4,
       symbol_legend_uri = EXCLUDED.symbol_legend_uri,
       enable_dual_consensus = EXCLUDED.enable_dual_consensus,
       title_block_width_pct = EXCLUDED.title_block_width_pct,
       title_block_height_pct = EXCLUDED.title_block_height_pct,
       ocr_engine_mode = EXCLUDED.ocr_engine_mode,
       enable_vector_first = EXCLUDED.enable_vector_first,
       enable_shx_clustering = EXCLUDED.enable_shx_clustering,
       ocr_bypass_confidence = EXCLUDED.ocr_bypass_confidence,
       max_t3_rois = EXCLUDED.max_t3_rois,
       max_repair_cycles_same_spot = EXCLUDED.max_repair_cycles_same_spot,
       spool_envelope_length_m = EXCLUDED.spool_envelope_length_m,
       spool_envelope_width_m = EXCLUDED.spool_envelope_width_m,
       spool_envelope_height_m = EXCLUDED.spool_envelope_height_m,
       renderer_mode = EXCLUDED.renderer_mode,
       renderer_max_dpr = EXCLUDED.renderer_max_dpr,
       lod_near_m = EXCLUDED.lod_near_m,
       lod_far_m = EXCLUDED.lod_far_m,
       default_export_format = EXCLUDED.default_export_format,
       default_color_mode = EXCLUDED.default_color_mode,
       updated_by = EXCLUDED.updated_by,
       updated_at = now()
     RETURNING *`,
    [
      projectId, next.routing_mode, next.quality_profile, next.vision_detail, next.max_output_tokens, next.request_timeout_sec, next.auto_repair_rounds, next.redact_logo_only,
      next.monthly_budget_usd, next.redact_title_block,
      next.irls_cauchy_scale_mm, next.irls_residual_threshold_mm, next.use_flex_tier,
      next.circuit_breaker_threshold, next.circuit_cooldown_sec, next.reasoning_effort,
      next.avalai_base_url, avalaiEnc, avalaiHint,
      next.avalai_model_stage1, next.avalai_model_stage2, next.avalai_model_stage3_escalation,
      next.avalai_model_t3, next.avalai_model_t4_secondary,
      next.vllm_base_url, vllmEnc, vllmHint,
      next.vllm_model_t3, next.vllm_model_t4,
      next.symbol_legend_uri, next.enable_dual_consensus,
      next.title_block_width_pct, next.title_block_height_pct,
      next.ocr_engine_mode, next.enable_vector_first, next.enable_shx_clustering,
      next.ocr_bypass_confidence, next.max_t3_rois, next.max_repair_cycles_same_spot,
      next.spool_envelope_length_m, next.spool_envelope_width_m, next.spool_envelope_height_m,
      next.renderer_mode, next.renderer_max_dpr, next.lod_near_m, next.lod_far_m,
      next.default_export_format, next.default_color_mode, userId,
    ],
  );

  // Optionally update unified project_piping_standards in the same save call
  let standardsResult = null;
  if (patch.standards && typeof patch.standards === "object") {
    standardsResult = await upsertPipingStandards(db, { projectId, patch: patch.standards, userId });
    changedFields.push("project_piping_standards");
  }

  // Record Append-Only audit log (strictly field names only — NEVER secret values!)
  await recordSettingsAudit(db, {
    projectId,
    contractId,
    action: auditAction,
    changedFields: changedFields.length ? changedFields : ["no_op_save"],
    summary: `mode=${next.routing_mode}, redact=${next.redact_title_block}, ocr=${next.ocr_engine_mode}`,
    userId,
  });

  const sanitized = sanitizeProfileRow(saved, projectId, env);
  return {
    ...sanitized,
    standards: standardsResult?.standards || null,
    changedFields,
  };
}

/** Load complete Project Settings Center payload (masked secrets, piping standards, breaker state, audit & efficiency). */
export async function getProjectPipingAiSettings(db, { projectId, env = process.env }) {
  const { isDefault, profile, secrets } = await getAiRoutingProfile(db, { projectId, env });
  const { standards, persisted: standardsPersisted } = await getPipingStandards(db, { projectId });
  const efficiency = await getAiEfficiencyReport(db, { projectId, limit: 20 });
  const { rows: settingsAudit } = await db.query(
    `SELECT * FROM reporting.v_project_ai_settings_audit
      WHERE project_id = $1
      ORDER BY created_at DESC
      LIMIT 20`,
    [projectId],
  );
  return {
    isDefault,
    profile,
    secrets,
    standards,
    standardsPersisted,
    breaker: getProjectBreakerState(projectId),
    efficiency,
    settingsAudit,
  };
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
