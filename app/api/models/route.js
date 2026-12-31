export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { createLlmRouter } from "../../../lib/llm/index.mjs";
import { fetchRemoteModels, ROUTING_MODES } from "../../../lib/llm/iran-router.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { resolveEndpoints } from "../../../lib/db/repos/llm-endpoints.mjs";
import { resolveRuntimeAiRouterConfig } from "../../../lib/db/repos/ai-routing.mjs";

const CHAT_VISION_MODEL_RE = /^(gemini|gpt-4|gpt-5|gpt-6|o1|o3|o4|claude|qwen|llama|mistral|pixtral|deepseek|grok)/i;
const FRONTIER_VISION_RE = /^(gpt-6\.2-sol|claude-opus-5-6|claude-sonnet-5-6|gemini-4-hydrogen|gemini-4-carbon|claude-sonnet-4|claude-opus-4|gemini-2\.5-pro|gemini-3|gpt-5(?!-mini|-nano)|gpt-4\.1(?!-mini|-nano)|gpt-4o(?!-mini)|qwen.*vl-32b|qwen.*vl-72b)/i;
const NON_CHAT_MODEL_RE = /(embed|embedding|whisper|tts|dall-e|imagen|moderation|rerank|audio|realtime|transcribe)/i;

function buildModelEntries(ids, { provider, primaryId, secondaryId, notePrimary, noteSecondary, maxAccuracy = true }) {
  const ordered = [];
  const seen = new Set();
  const push = (id, note = "") => {
    const clean = String(id || "").trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    ordered.push({ id: clean, label: clean, note, provider, configured: true, frontier: FRONTIER_VISION_RE.test(clean) });
  };
  if (primaryId) push(primaryId, notePrimary);
  if (secondaryId && secondaryId !== primaryId) push(secondaryId, noteSecondary);

  const candidates = (Array.isArray(ids) ? ids : [])
    .filter((id) => !NON_CHAT_MODEL_RE.test(id))
    .filter((id) => provider === "local_vllm" || CHAT_VISION_MODEL_RE.test(id));
  // Sort frontier vision models ahead of mini/lite variants in MAX_ACCURACY mode
  if (maxAccuracy) {
    candidates.sort((a, b) => Number(FRONTIER_VISION_RE.test(b)) - Number(FRONTIER_VISION_RE.test(a)));
  }
  for (const id of candidates.slice(0, 40)) {
    push(id, FRONTIER_VISION_RE.test(id) ? "مدل پرچم‌دار بینایی (حداکثر دقت)" : "");
  }
  return ordered;
}

/**
 * GET /api/models[?projectId=...]
 *
 * Unified model catalogue:
 *   1. When a project has `ai_routing_profile` credentials (`AvalAI` or `Local vLLM`
 *      from `/project#piping-ai` DB vault or ENV), queries live `/v1/models` on the
 *      active gateway(s) and prioritizes the project's Iran Dual-Router with its
 *      configured default T3 extraction & T4 repair models preselected.
 *   2. Preserves legacy `llm_endpoints` & environment providers for backwards
 *      compatibility and multi-provider setups.
 */
export async function GET(request) {
  try {
    const projectId = new URL(request.url).searchParams.get("projectId") || undefined;
    const { db, membership } = await authenticate(request, { projectId });

    let endpoints = {};
    let projectAi = null;
    if (projectId && membership) {
      ({ endpoints, projectAi } = await withProject(db, projectId, async () => {
        const [epRes, aiRes] = await Promise.all([
          resolveEndpoints(db, { projectId }),
          resolveRuntimeAiRouterConfig(db, { projectId }),
        ]);
        return { endpoints: epRes.endpoints, projectAi: aiRes };
      }));
    }

    const legacy = createLlmRouter({ endpoints }).catalogue();
    if (!projectAi) return Response.json(legacy);

    const { profile, secretsMeta, runtime: rt } = projectAi;
    const mode = profile.routing_mode;
    const avalaiConfigured = Boolean(rt.avalaiApiKey) && mode !== ROUTING_MODES.AIR_GAPPED_VLLM_ONLY && mode !== ROUTING_MODES.NO_MODEL_LOCAL_ONLY;
    const vllmConfigured = Boolean(rt.vllmBaseUrl) && mode !== ROUTING_MODES.NO_MODEL_LOCAL_ONLY;

    const routingProfile = {
      routing_mode: mode,
      quality_profile: profile.quality_profile || "MAX_ACCURACY",
      vision_detail: profile.vision_detail || "high",
      max_output_tokens: Number(profile.max_output_tokens) || 8192,
      auto_repair_rounds: Number.isFinite(Number(profile.auto_repair_rounds)) ? Number(profile.auto_repair_rounds) : 2,
      reasoning_effort: profile.reasoning_effort || "medium",
      redact_title_block: Boolean(profile.redact_title_block),
      redact_logo_only: profile.redact_logo_only !== false,
      avalai_base_url: rt.avalaiBaseUrl,
      avalai_model_stage1: rt.avalaiModelStage1,
      avalai_model_stage2: rt.avalaiModelStage2,
      avalai_model_stage3_escalation: rt.avalaiModelStage3Escalation,
      avalai_model_t3: rt.avalaiModelT3,
      avalai_model_t4_secondary: rt.avalaiModelT4Secondary,
      vllm_base_url: rt.vllmBaseUrl,
      vllm_model_t3: rt.vllmModelT3,
      vllm_model_t4: rt.vllmModelT4,
      enable_dual_consensus: rt.enableDualConsensus,
      symbol_legend_uri: rt.symbolLegendUri || "",
      avalaiConfigured,
      vllmConfigured,
      avalaiSource: secretsMeta.avalaiApiKey.source,
      avalaiMasked: secretsMeta.avalaiApiKey.maskedKey,
      vllmSource: secretsMeta.vllmBaseUrlSource,
    };

    if (!avalaiConfigured && !vllmConfigured) {
      return Response.json({ ...legacy, routingProfile });
    }

    // Fetch live model catalogues from configured project gateways in parallel
    const [avalaiRemote, vllmRemote] = await Promise.all([
      avalaiConfigured
        ? fetchRemoteModels({ baseUrl: rt.avalaiBaseUrl, apiKey: rt.avalaiApiKey })
        : Promise.resolve({ ok: false, models: [], error: null }),
      vllmConfigured
        ? fetchRemoteModels({ baseUrl: rt.vllmBaseUrl, apiKey: rt.vllmApiKey })
        : Promise.resolve({ ok: false, models: [], error: null }),
    ]);

    const projectProviders = [];
    const projectModels = [];

    if (avalaiConfigured) {
      projectProviders.push({
        id: "avalai",
        label: "AvalAI (خزانه پروژه)",
        configured: true,
        via: "iran-router",
        own: secretsMeta.avalaiApiKey.source === "db",
        liveModels: avalaiRemote.ok,
        liveCount: avalaiRemote.models.length,
        liveError: avalaiRemote.ok ? null : avalaiRemote.error,
      });
      projectModels.push(
        ...buildModelEntries([rt.avalaiModelStage1, ...avalaiRemote.models], {
          provider: "avalai",
          primaryId: rt.avalaiModelStage2 || rt.avalaiModelT3,
          secondaryId: rt.avalaiModelStage3Escalation || rt.avalaiModelT4Secondary,
          notePrimary: "مرحله ۲: سرجوش‌گذاری و هندسه (پیش‌فرض ۲۰۲۶)",
          noteSecondary: "مرحله ۳/۴: تشدید خوداصلاحی و اجماع دوگانه",
        }),
      );
    }

    if (vllmConfigured) {
      projectProviders.push({
        id: "local_vllm",
        label: "Local vLLM (درون‌سازمانی)",
        configured: true,
        via: "air-gapped",
        own: secretsMeta.vllmBaseUrlSource === "db",
        liveModels: vllmRemote.ok,
        liveCount: vllmRemote.models.length,
        liveError: vllmRemote.ok ? null : vllmRemote.error,
      });
      projectModels.push(
        ...buildModelEntries(vllmRemote.models, {
          provider: "local_vllm",
          primaryId: rt.vllmModelT3,
          secondaryId: rt.vllmModelT4,
          notePrimary: "مدل پیش‌فرض محلی پروژه (T3)",
          noteSecondary: "مدل سنگین‌تر محلی پروژه (T4)",
        }),
      );
    }

    const useVllmAsPrimary = mode === ROUTING_MODES.AIR_GAPPED_VLLM_ONLY || (!avalaiConfigured && vllmConfigured);
    const primaryProvider = useVllmAsPrimary ? "local_vllm" : "avalai";
    const defaultModel = useVllmAsPrimary ? rt.vllmModelT3 : (rt.avalaiModelStage2 || rt.avalaiModelT3);
    const repairModel = useVllmAsPrimary ? (rt.vllmModelT3 || rt.vllmModelT4) : (rt.avalaiModelStage3Escalation || rt.avalaiModelT4Secondary || rt.avalaiModelT3);

    // Keep legacy providers visible (configured ones first) without overriding project router defaults
    const legacyProviders = legacy.providers.filter((p) => !projectProviders.some((pp) => pp.id === p.id));
    const legacyModels = legacy.models;

    return Response.json({
      provider: primaryProvider,
      configured: true,
      defaultModel,
      repairModel,
      providers: [...projectProviders, ...legacyProviders],
      models: [...projectModels, ...legacyModels],
      routingProfile,
    });
  } catch (e) {
    return errorResponse(e);
  }
}
