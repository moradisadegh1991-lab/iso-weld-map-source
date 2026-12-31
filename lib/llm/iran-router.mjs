/**
 * Wave 4 PR-4.4 — Native Iran Dual-Mode AI Router (`AvalAI` + `Air-Gapped Local vLLM`).
 *
 * Security & Supply-Chain Hard Gates:
 *   - ZERO `LiteLLM` dependency (written natively in auditable Node.js)
 *   - ZERO `OpenRouter` as default production route (OFAC compliance)
 *   - API keys (`AVALAI_API_KEY`, `VLLM_API_KEY`) strictly server-side
 *   - `AIR_GAPPED_VLLM_ONLY` guarantees ZERO outbound external HTTP requests
 *
 * Protocol Engineering:
 *   - Stable static prefix (system instructions + JSON schema first) for implicit prompt caching
 *   - Strict `json_schema` (flat object, no root `anyOf`/`allOf`/`if-then-else`, `additionalProperties: false`)
 *     with automatic fallback to `json_object` + server-side schema validator
 *   - Locks `reasoning_effort` to `"low"` / `"none"` for direct ROI reading
 *   - Explicit `refusal` & `finish_reason === "length" | "incomplete"` checks BEFORE `JSON.parse`
 *   - Header-driven rate-limit pacing (`x-ratelimit-remaining-requests`) + Exponential Backoff & Jitter on 429
 *   - Optional `service_tier: "flex"` for non-interactive background jobs with auto fallback to `"default"`
 *   - Circuit Breaker (3 consecutive online failures or monthly budget cap) -> seamless failover to Local vLLM
 *     (Qwen3-VL-8B for T3, Qwen3-VL-32B for T4) or local HITL queue when no GPU node is connected.
 */

export const ROUTING_MODES = Object.freeze({
  HYBRID_ONLINE_AVALAI: "HYBRID_ONLINE_AVALAI",
  AIR_GAPPED_VLLM_ONLY: "AIR_GAPPED_VLLM_ONLY",
  NO_MODEL_LOCAL_ONLY: "NO_MODEL_LOCAL_ONLY",
});

export const DEFAULT_AVALAI_BASE_URL = "https://api.avalai.ir/v1";

/** Strict flat JSON Schema for Tier 3/4 ROI Dimension & Balloon Disambiguation (no root anyOf/allOf/if). */
export const ROI_DISAMBIGUATION_SCHEMA = Object.freeze({
  name: "iso_roi_reading",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["readings", "notes"],
    properties: {
      readings: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["edgeId", "valueMm", "rawText", "confidence"],
          properties: {
            edgeId: { type: "string" },
            valueMm: { type: "number" },
            rawText: { type: "string" },
            confidence: { type: "number" },
          },
        },
      },
      notes: {
        type: "array",
        items: { type: "string" },
      },
    },
  },
});

const STATIC_SYSTEM_PREFIX = [
  "You are an industrial isometric piping ROI text reader.",
  "Read ONLY the printed dimension numbers or weld balloon labels visible inside the cropped ROI image(s).",
  "NEVER invent engineering rules, weld classifications, spool splits, NDT percentages, or approvals.",
  "Return ONLY valid JSON conforming strictly to the iso_roi_reading schema.",
  "Preserve decimal points strictly (e.g. 3.5 must never become 35).",
].join(" ");

/** Validate parsed ROI payload strictly on the server (used both after json_schema and after json_object fallback). */
export function validateRoiResponse(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ok: false, reason: "root must be a JSON object" };
  }
  const allowedTop = new Set(["readings", "notes"]);
  for (const k of Object.keys(obj)) {
    if (!allowedTop.has(k)) return { ok: false, reason: `unexpected top-level key: ${k}` };
  }
  if (!Array.isArray(obj.readings) || !Array.isArray(obj.notes)) {
    return { ok: false, reason: "readings and notes must be arrays" };
  }
  for (const r of obj.readings) {
    if (!r || typeof r !== "object" || Array.isArray(r)) return { ok: false, reason: "reading item must be object" };
    if (typeof r.edgeId !== "string" || !r.edgeId.trim()) return { ok: false, reason: "invalid edgeId" };
    if (typeof r.valueMm !== "number" || !Number.isFinite(r.valueMm)) return { ok: false, reason: "invalid valueMm" };
    if (typeof r.rawText !== "string") return { ok: false, reason: "invalid rawText" };
    if (typeof r.confidence !== "number" || !Number.isFinite(r.confidence) || r.confidence < 0 || r.confidence > 1) {
      return { ok: false, reason: "confidence must be in [0,1]" };
    }
  }
  if (!obj.notes.every((n) => typeof n === "string")) return { ok: false, reason: "notes must be strings" };
  return { ok: true };
}

/** Build stable-prefix messages so AvalAI / OpenAI / Gemini implicit prefix cache hits on repeated ROI calls. */
export function buildStablePrefixMessages({ rois = [], images = [], extraInstruction = "" }) {
  const userContent = [];
  for (const im of images) {
    userContent.push({
      type: "text",
      text: `ROI_LABEL=${im.label || "ROI"} REDACTED_SHA256=${im.redactedSha256 || "none"}`,
    });
    if (im.base64) {
      userContent.push({
        type: "image_url",
        image_url: { url: `data:${im.mediaType || "image/png"};base64,${im.base64}` },
      });
    }
  }
  userContent.push({
    type: "text",
    text: `ROIS_CONTEXT=${JSON.stringify(rois)}${extraInstruction ? `\n${extraInstruction}` : ""}`,
  });

  return [
    // Static prefix first -> maximizes implicit KV/prompt cache hits
    { role: "system", content: STATIC_SYSTEM_PREFIX },
    { role: "user", content: userContent },
  ];
}

/** Estimate USD cost for audit accounting (conservative public rates; Local vLLM = $0). */
export function estimateCostUsd({ provider, inputTokens = 0, outputTokens = 0, cachedTokens = 0 }) {
  if (provider === "local_vllm" || provider === "hitl_queue") return 0;
  const uncachedIn = Math.max(0, inputTokens - cachedTokens);
  // ~$0.15/1M uncached input, ~$0.0375/1M cached input, ~$0.60/1M output (flash-tier)
  const usd = (uncachedIn * 0.15 + cachedTokens * 0.0375 + outputTokens * 0.60) / 1_000_000;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const trimUrl = (u) => String(u || "").replace(/\/+$/, "");

/**
 * Fetch available model IDs from an OpenAI-compatible `/v1/models` endpoint
 * (AvalAI or Air-Gapped Local vLLM). Returns `{ ok, models, error }` and never throws.
 */
export async function fetchRemoteModels({
  baseUrl,
  apiKey = "",
  timeoutMs = 7_000,
  fetchImpl = fetch,
} = {}) {
  const clean = trimUrl(baseUrl);
  if (!clean) return { ok: false, models: [], error: "baseUrl is empty" };
  try {
    const res = await fetchImpl(`${clean}/models`, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
    });
    if (!res.ok) {
      return { ok: false, models: [], error: `HTTP ${res.status}` };
    }
    const body = await res.json().catch(() => ({}));
    const list = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
    const ids = list
      .map((m) => (typeof m === "string" ? m : String(m?.id || "").trim()))
      .filter(Boolean);
    return { ok: true, models: [...new Set(ids)], error: null };
  } catch (err) {
    return { ok: false, models: [], error: String(err?.message || err) };
  }
}

/**
 * Stateful Dual-Mode Iran Router with Circuit Breaker, Rate-Limit Pacing, Flex fallback & Air-Gapped lock.
 */
export function createIranDualRouter({
  routingMode = process.env.AI_ROUTING_MODE || ROUTING_MODES.HYBRID_ONLINE_AVALAI,
  avalaiBaseUrl = process.env.AVALAI_BASE_URL || DEFAULT_AVALAI_BASE_URL,
  avalaiApiKey = process.env.AVALAI_API_KEY || "",
  vllmBaseUrl = process.env.VLLM_BASE_URL || "",
  vllmApiKey = process.env.VLLM_API_KEY || "",
  avalaiModelT3 = "gemini-2.5-flash",
  avalaiModelT4Secondary = "gpt-4.1-mini",
  vllmModelT3 = "Qwen/Qwen3-VL-8B-Instruct",
  vllmModelT4 = "Qwen/Qwen3-VL-32B-Instruct",
  qualityProfile = "MAX_ACCURACY",
  visionDetail = "high",
  maxOutputTokens = 8192,
  monthlyBudgetUsd = 250,
  spentUsd = 0,
  useFlexTier = true,
  circuitBreakerThreshold = 3,
  reasoningEffort = "low",
  maxRetries429 = 3,
  baseBackoffMs = 50,
  timeoutMs = 30_000,
  fetchImpl = fetch,
} = {}) {
  const breaker = {
    consecutiveFailures: 0,
    open: false,
    openedReason: null,
    totalFailovers: 0,
  };
  let currentSpentUsd = Number(spentUsd) || 0;
  let remainingRequestsHeader = null;

  const isAirGapped = () => routingMode === ROUTING_MODES.AIR_GAPPED_VLLM_ONLY;
  const isNoModelLocal = () => routingMode === ROUTING_MODES.NO_MODEL_LOCAL_ONLY;
  const budgetExceeded = () => monthlyBudgetUsd > 0 && currentSpentUsd >= monthlyBudgetUsd;

  async function callOpenAiCompatEndpoint({
    provider,
    baseUrl,
    apiKey,
    model,
    messages,
    schema = ROI_DISAMBIGUATION_SCHEMA,
    background = true,
    maxTokens = 800,
  }) {
    if (!baseUrl) {
      throw Object.assign(new Error(`${provider} base URL not configured`), { code: "ENDPOINT_UNCONFIGURED", retryable: false });
    }

    let useSchemaMode = true;
    let tryFlex = Boolean(useFlexTier && background && provider === "avalai");

    for (let attempt = 0; attempt <= maxRetries429; attempt++) {
      // Header-driven rate-limit pacing when remaining requests drop low
      if (remainingRequestsHeader !== null && remainingRequestsHeader <= 2 && attempt === 0) {
        await sleep(Math.min(500, baseBackoffMs * 2));
      }

      const body = {
        model,
        temperature: 0,
        max_tokens: maxTokens,
        reasoning_effort: reasoningEffort,
        response_format: useSchemaMode
          ? { type: "json_schema", json_schema: schema }
          : { type: "json_object" },
        ...(tryFlex ? { service_tier: "flex" } : {}),
        messages,
      };

      let res;
      try {
        res = await fetchImpl(`${trimUrl(baseUrl)}/chat/completions`, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            "content-type": "application/json",
            ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
          },
          body: JSON.stringify(body),
        });
      } catch (err) {
        throw Object.assign(new Error(`${provider} network/timeout error: ${err?.message || err}`), {
          code: "UPSTREAM_NETWORK",
          retryable: true,
        });
      }

      const remHdr = res.headers?.get?.("x-ratelimit-remaining-requests");
      if (remHdr != null && Number.isFinite(Number(remHdr))) {
        remainingRequestsHeader = Number(remHdr);
      }

      if (res.status === 429 && attempt < maxRetries429) {
        const jitter = Math.floor(Math.random() * baseBackoffMs);
        await sleep(baseBackoffMs * (2 ** attempt) + jitter);
        continue;
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        // Automatic fallback from service_tier:"flex" to default
        if ((res.status === 400 || res.status === 422) && tryFlex && /service_tier|flex/i.test(errText)) {
          tryFlex = false;
          continue;
        }
        // Automatic fallback from strict json_schema to json_object + server validator
        if ((res.status === 400 || res.status === 422) && useSchemaMode && /json_schema|response_format|schema/i.test(errText)) {
          useSchemaMode = false;
          continue;
        }
        throw Object.assign(new Error(`${provider} HTTP ${res.status}: ${errText.slice(0, 240)}`), {
          code: res.status >= 500 || res.status === 429 ? "UPSTREAM_TRANSIENT" : "UPSTREAM_REJECTED",
          status: res.status,
          retryable: res.status >= 500 || res.status === 429,
        });
      }

      const data = await res.json();
      const choice = data?.choices?.[0];
      const msg = choice?.message || {};
      const finishReason = choice?.finish_reason || data?.status || "stop";

      // Explicit refusal check BEFORE JSON.parse
      if (msg.refusal) {
        throw Object.assign(new Error(`${provider} refusal: ${String(msg.refusal).slice(0, 200)}`), {
          code: "LLM_REFUSAL",
          retryable: false,
        });
      }
      // Explicit truncation / incomplete check BEFORE JSON.parse
      if (finishReason === "length" || finishReason === "incomplete") {
        throw Object.assign(new Error(`${provider} truncated output (finish_reason=${finishReason})`), {
          code: "LLM_TRUNCATED",
          retryable: false,
        });
      }

      const rawText = String(msg.content || "").trim();
      const cleaned = rawText.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
      let parsed;
      try {
        parsed = JSON.parse(cleaned);
      } catch {
        throw Object.assign(new Error(`${provider} returned invalid JSON`), { code: "LLM_BAD_JSON", retryable: false });
      }

      const valid = validateRoiResponse(parsed);
      if (!valid.ok) {
        throw Object.assign(new Error(`${provider} schema validation failed: ${valid.reason}`), {
          code: "LLM_SCHEMA_INVALID",
          retryable: false,
        });
      }

      const inputTokens = Number(data?.usage?.prompt_tokens || 0);
      const outputTokens = Number(data?.usage?.completion_tokens || 0);
      const cachedTokens = Number(
        data?.usage?.prompt_tokens_details?.cached_tokens
        ?? data?.usage?.cached_tokens
        ?? 0,
      );
      const estimatedCostUsd = estimateCostUsd({ provider, inputTokens, outputTokens, cachedTokens });
      currentSpentUsd += estimatedCostUsd;

      return {
        provider,
        model: data?.model || model,
        parsed,
        usedJsonSchema: useSchemaMode,
        usedFlexTier: tryFlex,
        finishReason,
        usage: { inputTokens, outputTokens, cachedTokens, estimatedCostUsd },
        rateLimitRemaining: remainingRequestsHeader,
      };
    }

    throw Object.assign(new Error(`${provider} exhausted 429 retries`), { code: "UPSTREAM_RATE_LIMIT", retryable: true });
  }

  /**
   * Invoke Tier 3 or Tier 4 ROI reading with automatic Circuit Breaker & Air-Gapped enforcement.
   * Never drops a job: if both AvalAI and Local vLLM are unavailable, returns `{ status: "hitl_queued" }`.
   */
  async function readRois({ tier = "T3", rois = [], images = [], extraInstruction = "", background = true, modelOverride = null } = {}) {
    const messages = buildStablePrefixMessages({ rois, images, extraInstruction });

    // Strict No-Model Local Only mode: ZERO LLM calls (PCF + Vector + RapidOCR + IRLS -> local HITL)
    if (isNoModelLocal()) {
      return {
        status: "hitl_queued",
        provider: "hitl_queue",
        model: null,
        failoverReason: "NO_MODEL_LOCAL_ONLY_POLICY",
        parsed: { readings: [], notes: ["NO_MODEL_LOCAL_ONLY active; ROI queued for local engineer review without LLM."] },
        usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, estimatedCostUsd: 0 },
      };
    }

    // Strict Air-Gapped mode: NEVER touch AvalAI or any external network
    if (isAirGapped()) {
      const model = modelOverride || (tier === "T4" ? vllmModelT4 : vllmModelT3);
      if (!vllmBaseUrl) {
        return {
          status: "hitl_queued",
          provider: "hitl_queue",
          model: null,
          failoverReason: "AIR_GAPPED_NO_GPU_NODE",
          parsed: { readings: [], notes: ["Air-gapped mode active without VLLM_BASE_URL; queued for local engineer HITL."] },
          usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, estimatedCostUsd: 0 },
        };
      }
      const res = await callOpenAiCompatEndpoint({
        provider: "local_vllm",
        baseUrl: vllmBaseUrl,
        apiKey: vllmApiKey,
        model,
        messages,
        background,
      });
      return { status: "ok", failoverReason: null, ...res };
    }

    // Check monthly budget cap BEFORE making an online call
    if (budgetExceeded() && !breaker.open) {
      breaker.open = true;
      breaker.openedReason = "MONTHLY_BUDGET_CAP_REACHED";
    }

    // Try Online AvalAI when breaker is closed and key is present
    if (!breaker.open && avalaiApiKey) {
      const model = modelOverride || (tier === "T4" ? avalaiModelT4Secondary : avalaiModelT3);
      try {
        const res = await callOpenAiCompatEndpoint({
          provider: "avalai",
          baseUrl: avalaiBaseUrl,
          apiKey: avalaiApiKey,
          model,
          messages,
          background,
        });
        breaker.consecutiveFailures = 0;
        return { status: "ok", failoverReason: null, ...res };
      } catch (err) {
        if (err.retryable !== false) {
          breaker.consecutiveFailures += 1;
          if (breaker.consecutiveFailures >= circuitBreakerThreshold) {
            breaker.open = true;
            breaker.openedReason = `CIRCUIT_OPEN_AFTER_${breaker.consecutiveFailures}_FAILURES (${err.code || "ERR"})`;
          }
        }
        // Failover transparently to Local vLLM or Local HITL Queue
        return await failoverToLocal({
          tier,
          messages,
          background,
          reason: breaker.open ? breaker.openedReason : `AVALAI_ERROR:${err.code || err.message}`,
        });
      }
    }

    // Breaker already open or no AvalAI key configured -> route directly to Local vLLM / HITL
    return await failoverToLocal({
      tier,
      messages,
      background,
      reason: breaker.openedReason || "AVALAI_UNCONFIGURED",
    });
  }

  async function failoverToLocal({ tier, messages, background, reason }) {
    breaker.totalFailovers += 1;
    if (vllmBaseUrl) {
      const model = tier === "T4" ? vllmModelT4 : vllmModelT3;
      try {
        const res = await callOpenAiCompatEndpoint({
          provider: "local_vllm",
          baseUrl: vllmBaseUrl,
          apiKey: vllmApiKey,
          model,
          messages,
          background,
        });
        return { status: "failover", failoverReason: reason, ...res };
      } catch (vllmErr) {
        return {
          status: "hitl_queued",
          provider: "hitl_queue",
          model: null,
          failoverReason: `${reason} -> VLLM_UNAVAILABLE:${vllmErr.code || vllmErr.message}`,
          parsed: { readings: [], notes: ["Both online AvalAI and Local vLLM unavailable; queued for HITL review."] },
          usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, estimatedCostUsd: 0 },
        };
      }
    }
    return {
      status: "hitl_queued",
      provider: "hitl_queue",
      model: null,
      failoverReason: `${reason} -> NO_LOCAL_GPU_NODE`,
      parsed: { readings: [], notes: ["Routed to local HITL review queue (no GPU vLLM node attached)."] },
      usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, estimatedCostUsd: 0 },
    };
  }

  /**
   * Tier 4 Dual-Family Consensus: runs two distinct model families (e.g. Gemini + GPT on AvalAI,
   * or Qwen3-VL-8B + Qwen3-VL-32B on Local vLLM) and returns ONLY contradictory fields for HITL
   * with HIGH / MEDIUM / MISS badges.
   */
  async function runDualFamilyConsensus({ rois = [], images = [], background = true } = {}) {
    const firstModel = isAirGapped() || breaker.open ? vllmModelT3 : avalaiModelT3;
    const secondModel = isAirGapped() || breaker.open ? vllmModelT4 : avalaiModelT4Secondary;

    const r1 = await readRois({ tier: "T3", rois, images, background, modelOverride: firstModel });
    const r2 = await readRois({ tier: "T4", rois, images, background, modelOverride: secondModel });

    const map1 = new Map((r1.parsed?.readings || []).map((x) => [x.edgeId, x]));
    const map2 = new Map((r2.parsed?.readings || []).map((x) => [x.edgeId, x]));

    const agreed = [];
    const hitlItems = [];

    for (const roi of rois) {
      const a = map1.get(roi.edgeId) || null;
      const b = map2.get(roi.edgeId) || null;

      if (!a && !b) {
        hitlItems.push({
          edgeId: roi.edgeId,
          badge: "MISS",
          roiBox: roi.roiBox || null,
          modelA: null,
          modelB: null,
          reason: "هر دو مدل موفق به خوانش کادر نشدند.",
        });
      } else if (a && b && Math.abs(a.valueMm - b.valueMm) <= 1.0) {
        const minConf = Math.min(a.confidence, b.confidence);
        if (minConf >= 0.85) {
          agreed.push({
            edgeId: roi.edgeId,
            valueMm: Math.round(((a.valueMm + b.valueMm) / 2) * 100) / 100,
            badge: "HIGH",
            confidence: minConf,
          });
        } else {
          hitlItems.push({
            edgeId: roi.edgeId,
            badge: "MEDIUM",
            roiBox: roi.roiBox || null,
            modelA: a,
            modelB: b,
            reason: "توافق دو مدل با اطمینان متوسط — نیازمند تایید سریع مهندس.",
          });
        }
      } else {
        hitlItems.push({
          edgeId: roi.edgeId,
          badge: a && b ? "MEDIUM" : "MISS",
          roiBox: roi.roiBox || null,
          modelA: a,
          modelB: b,
          reason: "تعارض بین دو خانواده مدل در خوانش عدد کادر.",
        });
      }
    }

    return {
      models: [r1.model, r2.model],
      providers: [r1.provider, r2.provider],
      agreed,
      hitlItems,
      totalUsage: {
        inputTokens: (r1.usage?.inputTokens || 0) + (r2.usage?.inputTokens || 0),
        outputTokens: (r1.usage?.outputTokens || 0) + (r2.usage?.outputTokens || 0),
        cachedTokens: (r1.usage?.cachedTokens || 0) + (r2.usage?.cachedTokens || 0),
        estimatedCostUsd: Math.round(((r1.usage?.estimatedCostUsd || 0) + (r2.usage?.estimatedCostUsd || 0)) * 1e6) / 1e6,
      },
      failoverReason: r1.failoverReason || r2.failoverReason || null,
      status: hitlItems.length ? "hitl_queued" : (r1.status === "failover" || r2.status === "failover" ? "failover" : "ok"),
    };
  }

  async function callVisionCompletionEndpoint({
    provider,
    baseUrl,
    apiKey,
    model,
    messages,
    maxTokens = 4000,
    temperature = 0,
    background = false,
  }) {
    if (!baseUrl) {
      throw Object.assign(new Error(`${provider} base URL not configured`), { code: "ENDPOINT_UNCONFIGURED", retryable: false, status: 400 });
    }

    let useJsonObject = true;
    const effectiveReasoning = qualityProfile === "MAX_ACCURACY" && reasoningEffort === "low" ? "medium" : reasoningEffort;
    let useReasoningEffort = Boolean(effectiveReasoning && effectiveReasoning !== "none");
    let tryFlex = Boolean(useFlexTier && background && provider === "avalai");
    // Reserve ample token budget when reasoning is enabled (medium/high) so thinking tokens never truncate JSON output
    const baseMax = Math.max(Number(maxTokens) || 8192, Number(maxOutputTokens) || 8192);
    const effectiveMaxTokens = useReasoningEffort && (effectiveReasoning === "medium" || effectiveReasoning === "high")
      ? Math.max(baseMax, 12288)
      : baseMax;

    for (let attempt = 0; attempt <= maxRetries429; attempt++) {
      if (remainingRequestsHeader !== null && remainingRequestsHeader <= 2 && attempt === 0) {
        await sleep(Math.min(500, baseBackoffMs * 2));
      }

      const body = {
        model,
        temperature,
        max_tokens: effectiveMaxTokens,
        ...(useReasoningEffort ? { reasoning_effort: effectiveReasoning } : {}),
        ...(useJsonObject ? { response_format: { type: "json_object" } } : {}),
        ...(tryFlex ? { service_tier: "flex" } : {}),
        messages,
      };

      let res;
      try {
        res = await fetchImpl(`${trimUrl(baseUrl)}/chat/completions`, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(Math.max(timeoutMs, 120_000)),
          headers: {
            "content-type": "application/json",
            ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
          },
          body: JSON.stringify(body),
        });
      } catch (err) {
        throw Object.assign(new Error(`${provider} network/timeout error: ${err?.message || err}`), {
          code: "UPSTREAM_NETWORK",
          status: 502,
          retryable: true,
        });
      }

      const remHdr = res.headers?.get?.("x-ratelimit-remaining-requests");
      if (remHdr != null && Number.isFinite(Number(remHdr))) {
        remainingRequestsHeader = Number(remHdr);
      }

      if (res.status === 429 && attempt < maxRetries429) {
        const jitter = Math.floor(Math.random() * baseBackoffMs);
        await sleep(baseBackoffMs * (2 ** attempt) + jitter);
        continue;
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        if ((res.status === 400 || res.status === 422) && tryFlex && /service_tier|flex/i.test(errText)) {
          tryFlex = false;
          continue;
        }
        if ((res.status === 400 || res.status === 422) && useReasoningEffort && /reasoning_effort|unsupported|unknown/i.test(errText)) {
          useReasoningEffort = false;
          continue;
        }
        if ((res.status === 400 || res.status === 422) && useJsonObject && /response_format|json_object/i.test(errText)) {
          useJsonObject = false;
          continue;
        }
        throw Object.assign(new Error(`${provider} HTTP ${res.status}: ${errText.slice(0, 260)}`), {
          code: res.status >= 500 || res.status === 429 ? "UPSTREAM_TRANSIENT" : "UPSTREAM_REJECTED",
          status: res.status >= 500 ? 502 : res.status,
          upstreamStatus: res.status,
          raw: errText.slice(0, 300),
          model,
          retryable: res.status >= 500 || res.status === 429,
        });
      }

      const data = await res.json();
      const choice = data?.choices?.[0];
      const msg = choice?.message || {};
      const finishReason = choice?.finish_reason || data?.status || "stop";

      if (msg.refusal) {
        throw Object.assign(new Error(`${provider} refusal: ${String(msg.refusal).slice(0, 200)}`), {
          code: "LLM_REFUSAL",
          status: 502,
          retryable: false,
        });
      }

      const rawContent = Array.isArray(msg.content)
        ? msg.content.map((p) => (typeof p === "string" ? p : p?.text || "")).join("")
        : String(msg.content || "");

      const inputTokens = Number(data?.usage?.prompt_tokens || 0);
      const outputTokens = Number(data?.usage?.completion_tokens || 0);
      const cachedTokens = Number(
        data?.usage?.prompt_tokens_details?.cached_tokens
        ?? data?.usage?.cached_tokens
        ?? 0,
      );
      const estimatedCostUsd = estimateCostUsd({ provider, inputTokens, outputTokens, cachedTokens });
      currentSpentUsd += estimatedCostUsd;

      return {
        provider,
        model: data?.model || model,
        text: rawContent,
        stopReason: finishReason === "length" ? "max_tokens" : finishReason,
        usedFlexTier: tryFlex,
        usage: {
          input_tokens: inputTokens,
          output_tokens: outputTokens,
          cached_tokens: cachedTokens,
          estimatedCostUsd,
        },
        failoverReason: null,
      };
    }

    throw Object.assign(new Error(`${provider} exhausted 429 retries`), { code: "UPSTREAM_RATE_LIMIT", status: 429, retryable: true });
  }

  /**
   * General vision extraction pass (`meta`, `nodes`, `welds`, `sheetmarks`, `repair`, `ocr_review`)
   * routed through the project's Iran Dual-Router (AvalAI <-> Air-Gapped Local vLLM)
   * with Circuit Breaker, monthly budget guard, and automatic failover.
   */
  async function completeVision({
    model = null,
    maxTokens = 4000,
    temperature = 0,
    images = [],
    prompt = "",
    extraText = null,
    background = false,
    providerPreference = null,
  } = {}) {
    if (isNoModelLocal()) {
      throw Object.assign(
        new Error("پروفایل پروژه روی «بدون مدل (محلی)» تنظیم شده است؛ برای استخراج با مدل، حالت AvalAI یا Local vLLM را در /project#piping-ai فعال کنید."),
        { code: "NO_MODEL_LOCAL_ONLY", status: 400 },
      );
    }

    const effectiveDetail = visionDetail || (qualityProfile === "MAX_ACCURACY" ? "high" : "auto");
    const userContent = [];
    for (const im of images) {
      userContent.push({ type: "text", text: `--- ${im.label || "IMAGE"} ---` });
      userContent.push({
        type: "image_url",
        image_url: {
          url: `data:${im.mediaType || "image/jpeg"};base64,${im.data}`,
          detail: effectiveDetail,
        },
      });
    }
    if (extraText) userContent.push({ type: "text", text: extraText });
    else userContent.push({ type: "text", text: "Extract the requested structured JSON from the isometric sheet image(s)." });

    // Static system prompt first -> implicit KV/prompt prefix cache hit across parallel passes
    const messages = [
      { role: "system", content: prompt },
      { role: "user", content: userContent },
    ];

    if (isAirGapped() || providerPreference === "local_vllm") {
      if (!vllmBaseUrl) {
        throw Object.assign(
          new Error("آدرس سرور Local vLLM در تنظیمات پروژه (/project#piping-ai) ثبت نشده است."),
          { code: "LLM_NOT_CONFIGURED", status: 400 },
        );
      }
      return await callVisionCompletionEndpoint({
        provider: "local_vllm",
        baseUrl: vllmBaseUrl,
        apiKey: vllmApiKey,
        model: model || vllmModelT3,
        messages,
        maxTokens,
        temperature,
        background,
      });
    }

    if (budgetExceeded() && !breaker.open) {
      breaker.open = true;
      breaker.openedReason = "MONTHLY_BUDGET_CAP_REACHED";
    }

    if (!breaker.open && avalaiApiKey) {
      const targetModel = model || avalaiModelT3;
      try {
        const res = await callVisionCompletionEndpoint({
          provider: "avalai",
          baseUrl: avalaiBaseUrl,
          apiKey: avalaiApiKey,
          model: targetModel,
          messages,
          maxTokens,
          temperature,
          background,
        });
        breaker.consecutiveFailures = 0;
        return res;
      } catch (err) {
        if (err.retryable !== false) {
          breaker.consecutiveFailures += 1;
          if (breaker.consecutiveFailures >= circuitBreakerThreshold) {
            breaker.open = true;
            breaker.openedReason = `CIRCUIT_OPEN_AFTER_${breaker.consecutiveFailures}_FAILURES (${err.code || "ERR"})`;
          }
        }
        if (vllmBaseUrl) {
          breaker.totalFailovers += 1;
          const fallbackRes = await callVisionCompletionEndpoint({
            provider: "local_vllm",
            baseUrl: vllmBaseUrl,
            apiKey: vllmApiKey,
            model: vllmModelT3,
            messages,
            maxTokens,
            temperature,
            background,
          });
          return {
            ...fallbackRes,
            failoverReason: breaker.open ? breaker.openedReason : `AVALAI_ERROR:${err.code || err.message}`,
          };
        }
        throw err;
      }
    }

    if (vllmBaseUrl) {
      breaker.totalFailovers += 1;
      const fallbackRes = await callVisionCompletionEndpoint({
        provider: "local_vllm",
        baseUrl: vllmBaseUrl,
        apiKey: vllmApiKey,
        model: model || vllmModelT3,
        messages,
        maxTokens,
        temperature,
        background,
      });
      return {
        ...fallbackRes,
        failoverReason: breaker.openedReason || "AVALAI_UNCONFIGURED",
      };
    }

    throw Object.assign(
      new Error("هیچ کلید AvalAI یا آدرس Local vLLM در تنظیمات پروژه (/project#piping-ai) پیکربندی نشده است."),
      { code: "LLM_NOT_CONFIGURED", status: 400 },
    );
  }

  return {
    routingMode,
    getState: () => ({
      routingMode,
      breakerOpen: breaker.open,
      consecutiveFailures: breaker.consecutiveFailures,
      openedReason: breaker.openedReason,
      totalFailovers: breaker.totalFailovers,
      spentUsd: Math.round(currentSpentUsd * 1e6) / 1e6,
      monthlyBudgetUsd,
      remainingRequestsHeader,
    }),
    resetBreaker: () => {
      breaker.consecutiveFailures = 0;
      breaker.open = false;
      breaker.openedReason = null;
    },
    readRois,
    completeVision,
    runDualFamilyConsensus,
  };
}
