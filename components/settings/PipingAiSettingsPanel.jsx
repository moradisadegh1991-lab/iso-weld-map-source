"use client";
import { useEffect, useState } from "react";
import { usePlatform } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import TableKit from "../ui/TableKit";
import Fold from "../ui/Fold";

/**
 * Wave 4 PR-4.6 — Project Settings Center for Piping, Iran AI Dual-Router (AvalAI + Air-Gapped Local vLLM),
 * Title-Block Redaction, RapidOCR/IRLS, Piping Engineering Standards & WebGPU 3D Engine.
 *
 * Security: API keys are write-only, encrypted server-side with AES-256-GCM, and displayed only as
 * masked hints (`••••••a9f2` + Configured / Env Fallback / Not Set).
 */
export default function PipingAiSettingsPanel({ projectId: propProjectId = null, ...rest }) {
  const platform = usePlatform();
  const projectId = propProjectId || platform.projectId;
  const contractId = platform.contractId || null;
  const call = platform.call;
  const { t, num, dateTime } = usePrefs();

  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [stdForm, setStdForm] = useState(null);
  const [newAvalaiKey, setNewAvalaiKey] = useState("");
  const [newVllmKey, setNewVllmKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [diagBusy, setDiagBusy] = useState(false);
  const [diagResult, setDiagResult] = useState(null);
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(null);

  const load = async () => {
    if (!projectId) return;
    setErr(null);
    try {
      const r = await call(`/api/settings/piping-ai?projectId=${projectId}`);
      setData(r);
      setForm(r.profile);
      setStdForm(r.standards);
    } catch (e) {
      setErr(e.message);
    }
  };

  useEffect(() => { load(); }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  const editable = Boolean(data?.canEdit);
  const secrets = data?.secrets || {};
  const breaker = data?.breaker || { state: "CLOSED", breakerOpen: false, consecutiveFailures: 0 };
  const rapidOcr = data?.rapidOcr || {};
  const eff = data?.efficiency || { summary: {}, byTier: [] };
  const audit = data?.settingsAudit || [];

  async function saveAll(extra = {}) {
    if (!projectId || !form || !editable) return;
    setBusy(true);
    setErr(null);
    setOk(null);
    try {
      const patch = {
        ...form,
        ...(newAvalaiKey.trim() ? { avalaiApiKey: newAvalaiKey.trim() } : {}),
        ...(newVllmKey.trim() ? { vllmApiKey: newVllmKey.trim() } : {}),
        ...extra,
        standards: stdForm,
      };
      const r = await call("/api/settings/piping-ai", {
        method: "PUT",
        body: JSON.stringify({ projectId, contractId, patch }),
      });
      setData((prev) => ({ ...prev, ...r }));
      setForm(r.profile);
      setStdForm(r.standards);
      setNewAvalaiKey("");
      setNewVllmKey("");
      setOk(t("w4.set.savedOk"));
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function resetBreaker() {
    if (!projectId || !editable) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await call("/api/settings/piping-ai", {
        method: "POST",
        body: JSON.stringify({ projectId, contractId, action: "reset_breaker" }),
      });
      setData((prev) => ({ ...prev, breaker: r.breaker }));
      setOk("Circuit Breaker -> CLOSED");
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function runDiagnostics() {
    if (!projectId || !editable) return;
    setDiagBusy(true);
    setErr(null);
    try {
      const r = await call("/api/settings/piping-ai/test", {
        method: "POST",
        body: JSON.stringify({ projectId, contractId }),
      });
      setDiagResult(r);
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setDiagBusy(false);
    }
  }

  const secretBadge = (meta) => {
    if (!meta || meta.source === "none") return <span className="pill warn">{t("w4.set.srcNone")}</span>;
    if (meta.source === "db") return <span className="pill ok mono">{t("w4.set.srcDb")} ({meta.maskedKey})</span>;
    return <span className="pill mono">{t("w4.set.srcEnv")} ({meta.maskedKey})</span>;
  };

  const applyPreset = (code) => {
    if (code === "ASME_BASE") {
      setStdForm((s) => ({
        ...s,
        profile_code: "ASME_BASE",
        hydro_hold_min: 10,
        pneumatic_hold_min: 10,
        normal_rt_pct: 5,
        category_m_rt_pct: 20,
      }));
    } else if (code === "IPS_NACE") {
      setStdForm((s) => ({
        ...s,
        profile_code: "IPS_NACE",
        hydro_hold_min: 60,
        pneumatic_hold_min: 60,
        normal_rt_pct: 10,
        category_m_rt_pct: 100,
        austenitic_chloride_max_ppm: 50,
        sour_max_hrc: 22,
        sour_max_hv10: 248,
        sour_max_hbw: 200,
      }));
    } else {
      setStdForm((s) => ({ ...s, profile_code: "CUSTOM" }));
    }
  };

  return (
    <div className="card" data-piping-ai-settings {...rest}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
        <div>
          <h2 style={{ margin: 0 }}>{t("w4.set.tabTitle")}</h2>
          <p className="sm muted" style={{ margin: "2px 0 0" }}>{t("w4.set.sub")}</p>
        </div>
        {editable && form && (
          <button className="btn" type="button" disabled={busy} onClick={() => saveAll()}>
            {t("w4.set.saveAll")}
          </button>
        )}
      </div>

      {!editable && data && <p className="muted sm">{t("w4.set.readOnly")}</p>}
      {err && <p className="err" role="alert">{err}</p>}
      {ok && <p className="ok-note" role="status">{ok}</p>}

      {!form || !stdForm ? (
        <p className="muted">{t("common.loading")}</p>
      ) : (
        <div style={{ display: "grid", gap: 10 }}>
          {/* CARD 1: Iran Dual-Mode AI Router & Write-Only Encrypted Keys */}
          <Fold title={t("w4.set.card1")} open>
            <div className="grid2" style={{ gap: 10 }}>
              <div className="field">
                <label>{t("w4.ai.mode")}</label>
                <select disabled={!editable} value={form.routing_mode} onChange={(e) => setForm({ ...form, routing_mode: e.target.value })}>
                  <option value="HYBRID_ONLINE_AVALAI">{t("w4.ai.modeOnline")}</option>
                  <option value="AIR_GAPPED_VLLM_ONLY">{t("w4.ai.modeAirGap")}</option>
                  <option value="NO_MODEL_LOCAL_ONLY">{t("w4.ai.modeNoModel")}</option>
                </select>
              </div>
              <div className="field">
                <label>{t("w4.set.qualityProfile")}</label>
                <select
                  disabled={!editable}
                  value={form.quality_profile || "MAX_ACCURACY"}
                  onChange={(e) => {
                    const qp = e.target.value;
                    setForm({
                      ...form,
                      quality_profile: qp,
                      ...(qp === "MAX_ACCURACY"
                        ? { vision_detail: "high", max_output_tokens: Math.max(8192, Number(form.max_output_tokens) || 8192), request_timeout_sec: Math.max(240, Number(form.request_timeout_sec) || 240), reasoning_effort: "medium", auto_repair_rounds: Math.max(2, Number(form.auto_repair_rounds) || 2), redact_logo_only: true }
                        : { vision_detail: "auto", request_timeout_sec: 90, reasoning_effort: "low" }),
                    });
                  }}
                >
                  <option value="MAX_ACCURACY">{t("w4.set.qualityMax")}</option>
                  <option value="BALANCED">{t("w4.set.qualityBalanced")}</option>
                </select>
              </div>
              <div className="field">
                <label>{t("w4.set.reasoning")}</label>
                <select disabled={!editable} value={form.reasoning_effort || "medium"} onChange={(e) => setForm({ ...form, reasoning_effort: e.target.value })}>
                  <option value="none">none</option>
                  <option value="low">low</option>
                  <option value="medium">medium (MAX_ACCURACY)</option>
                  <option value="high">high</option>
                </select>
              </div>
              <div className="field">
                <label>{t("w4.set.visionDetail")}</label>
                <select disabled={!editable} value={form.vision_detail || "high"} onChange={(e) => setForm({ ...form, vision_detail: e.target.value })}>
                  <option value="high">high (Recommended)</option>
                  <option value="auto">auto</option>
                  <option value="low">low</option>
                </select>
              </div>
              <div className="field">
                <label>{t("w4.set.maxTokens")}</label>
                <input type="number" min="2048" max="32768" step="1024" disabled={!editable} value={form.max_output_tokens ?? 8192} onChange={(e) => setForm({ ...form, max_output_tokens: Number(e.target.value) })} />
              </div>
              <div className="field">
                <label>{t("w4.set.reqTimeout")}</label>
                <input type="number" dir="ltr" min="30" max="600" step="10" disabled={!editable} value={form.request_timeout_sec ?? (form.quality_profile === "MAX_ACCURACY" ? 240 : 90)} onChange={(e) => setForm({ ...form, request_timeout_sec: Number(e.target.value) })} />
              </div>
              <div className="field">
                <label>{t("w4.set.autoRepair")}</label>
                <input type="number" min="0" max="3" disabled={!editable} value={form.auto_repair_rounds ?? 2} onChange={(e) => setForm({ ...form, auto_repair_rounds: Number(e.target.value) })} />
              </div>

              <div className="field">
                <label>{t("w4.set.avalaiUrl")}</label>
                <input dir="ltr" disabled={!editable} value={form.avalai_base_url} onChange={(e) => setForm({ ...form, avalai_base_url: e.target.value })} />
              </div>
              <div className="field">
                <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                  <span>{t("w4.set.avalaiKey")}</span>
                  {secretBadge(secrets.avalaiApiKey)}
                </label>
                <div className="row" style={{ gap: 6 }}>
                  <input
                    type="password"
                    dir="ltr"
                    autoComplete="new-password"
                    disabled={!editable}
                    placeholder={t("w4.set.keyPlaceholder")}
                    value={newAvalaiKey}
                    onChange={(e) => setNewAvalaiKey(e.target.value)}
                    style={{ flex: 1 }}
                  />
                  {editable && secrets.avalaiApiKey?.source === "db" && (
                    <button type="button" className="btn ghost sm" disabled={busy} onClick={() => saveAll({ clearAvalaiApiKey: true })}>
                      {t("w4.set.clearKey")}
                    </button>
                  )}
                </div>
              </div>

              <div className="field">
                <label>Stage 1 Model — BOM &amp; Title Block (AvalAI)</label>
                <input dir="ltr" disabled={!editable} value={form.avalai_model_stage1 || "gemini-4-hydrogen"} onChange={(e) => setForm({ ...form, avalai_model_stage1: e.target.value })} />
              </div>
              <div className="field">
                <label>Stage 2 Model — SoM Geometry &amp; Welds (AvalAI)</label>
                <input dir="ltr" disabled={!editable} value={form.avalai_model_stage2 || form.avalai_model_t3 || "gpt-6.2-sol"} onChange={(e) => setForm({ ...form, avalai_model_stage2: e.target.value, avalai_model_t3: e.target.value })} />
              </div>
              <div className="field">
                <label>Stage 3/4 Model — Escalation &amp; Dual Consensus (AvalAI)</label>
                <input dir="ltr" disabled={!editable} value={form.avalai_model_stage3_escalation || form.avalai_model_t4_secondary || "claude-opus-5-6"} onChange={(e) => setForm({ ...form, avalai_model_stage3_escalation: e.target.value, avalai_model_t4_secondary: e.target.value })} />
              </div>
              <div className="field">
                <label>ICMAP 1-Shot Symbol Legend URI (اختیاری)</label>
                <input dir="ltr" disabled={!editable} placeholder="/legend/icmap-iso-legend.png یا data:image/png;base64,..." value={form.symbol_legend_uri || ""} onChange={(e) => setForm({ ...form, symbol_legend_uri: e.target.value })} />
              </div>

              <div className="field">
                <label>{t("w4.set.vllmUrl")}</label>
                <input dir="ltr" disabled={!editable} placeholder="http://10.0.0.20:8000/v1" value={form.vllm_base_url || ""} onChange={(e) => setForm({ ...form, vllm_base_url: e.target.value })} />
              </div>
              <div className="field">
                <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                  <span>{t("w4.set.vllmKey")}</span>
                  {secretBadge(secrets.vllmApiKey)}
                </label>
                <div className="row" style={{ gap: 6 }}>
                  <input
                    type="password"
                    dir="ltr"
                    autoComplete="new-password"
                    disabled={!editable}
                    placeholder={t("w4.set.keyPlaceholder")}
                    value={newVllmKey}
                    onChange={(e) => setNewVllmKey(e.target.value)}
                    style={{ flex: 1 }}
                  />
                  {editable && secrets.vllmApiKey?.source === "db" && (
                    <button type="button" className="btn ghost sm" disabled={busy} onClick={() => saveAll({ clearVllmApiKey: true })}>
                      {t("w4.set.clearKey")}
                    </button>
                  )}
                </div>
              </div>

              <div className="field">
                <label>Local vLLM High-Accuracy (Primary)</label>
                <input dir="ltr" disabled={!editable} value={form.vllm_model_t3 || "Qwen/Qwen3-VL-32B-Instruct"} onChange={(e) => setForm({ ...form, vllm_model_t3: e.target.value })} />
              </div>
              <div className="field">
                <label>Local vLLM Compact 24GB GPU (Secondary)</label>
                <input dir="ltr" disabled={!editable} value={form.vllm_model_t4 || "Qwen/Qwen3-VL-8B-Instruct"} onChange={(e) => setForm({ ...form, vllm_model_t4: e.target.value })} />
              </div>

              <div className="field">
                <label>{t("w4.set.breakerThr")}</label>
                <input type="number" dir="ltr" min="1" max="20" disabled={!editable} value={form.circuit_breaker_threshold} onChange={(e) => setForm({ ...form, circuit_breaker_threshold: Number(e.target.value) })} />
              </div>
              <div className="field">
                <label>{t("w4.set.breakerCool")}</label>
                <input type="number" dir="ltr" min="10" max="86400" disabled={!editable} value={form.circuit_cooldown_sec} onChange={(e) => setForm({ ...form, circuit_cooldown_sec: Number(e.target.value) })} />
              </div>
              <div className="field">
                <label>{t("w4.ai.budget")}</label>
                <input type="number" dir="ltr" min="0" step="10" disabled={!editable} value={form.monthly_budget_usd} onChange={(e) => setForm({ ...form, monthly_budget_usd: Number(e.target.value) })} />
              </div>
              <div className="field" style={{ justifyContent: "end" }}>
                <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <span className={`pill mono ${breaker.breakerOpen ? "bad" : "ok"}`}>
                    Circuit Breaker: {breaker.breakerOpen ? "OPEN" : (breaker.state || "CLOSED")}
                  </span>
                  {editable && (
                    <button type="button" className="btn ghost sm" disabled={busy} onClick={resetBreaker}>
                      {t("w4.set.breakerReset")}
                    </button>
                  )}
                </div>
              </div>
            </div>
            <div className="row" style={{ gap: 14, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
              <label className="sm" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                <input type="checkbox" disabled={!editable} checked={Boolean(form.use_flex_tier)} onChange={(e) => setForm({ ...form, use_flex_tier: e.target.checked })} />
                {t("w4.ai.flex")}
              </label>
              <label className="sm" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                <input type="checkbox" disabled={!editable} checked={Boolean(form.enable_dual_consensus)} onChange={(e) => setForm({ ...form, enable_dual_consensus: e.target.checked })} />
                اجماع دوخانواده‌ای خودکار روی برگ‌های با اطمینان پایین (Dual-Family Consensus)
              </label>
              {editable && (
                <button
                  type="button"
                  className="btn ghost sm"
                  onClick={() => setForm({
                    ...form,
                    quality_profile: "MAX_ACCURACY",
                    vision_detail: "high",
                    max_output_tokens: 12288,
                    request_timeout_sec: 240,
                    reasoning_effort: "medium",
                    auto_repair_rounds: 2,
                    redact_logo_only: true,
                    avalai_model_stage1: "gemini-4-hydrogen",
                    avalai_model_stage2: "gpt-6.2-sol",
                    avalai_model_stage3_escalation: "claude-opus-5-6",
                    avalai_model_t3: "gpt-6.2-sol",
                    avalai_model_t4_secondary: "claude-opus-5-6",
                    vllm_model_t3: "Qwen/Qwen3-VL-32B-Instruct",
                    vllm_model_t4: "Qwen/Qwen3-VL-8B-Instruct",
                  })}
                >
                  بازنشانی به مدل‌های ۲۰۲۶ (Late-2026 Defaults)
                </button>
              )}
            </div>
          </Fold>

          {/* CARD 2: Data Sovereignty & Title-Block Redaction */}
          <Fold title={t("w4.set.card2")}>
            <div style={{ display: "grid", gap: 6, marginBottom: 10 }}>
              <label className="sm" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                <input type="checkbox" disabled={!editable} checked={Boolean(form.redact_title_block)} onChange={(e) => setForm({ ...form, redact_title_block: e.target.checked })} />
                {t("w4.ai.redact")}
              </label>
              <label className="sm" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                <input type="checkbox" disabled={!editable || !form.redact_title_block} checked={form.redact_logo_only !== false} onChange={(e) => setForm({ ...form, redact_logo_only: e.target.checked })} />
                {t("w4.set.redactLogoOnly")}
              </label>
            </div>
            <div className="grid2" style={{ gap: 10 }}>
              <div className="field">
                <label>{t("w4.set.tbWidth")}</label>
                <input type="number" dir="ltr" min="5" max="60" step="1" disabled={!editable} value={form.title_block_width_pct} onChange={(e) => setForm({ ...form, title_block_width_pct: Number(e.target.value) })} />
              </div>
              <div className="field">
                <label>{t("w4.set.tbHeight")}</label>
                <input type="number" dir="ltr" min="5" max="60" step="1" disabled={!editable} value={form.title_block_height_pct} onChange={(e) => setForm({ ...form, title_block_height_pct: Number(e.target.value) })} />
              </div>
            </div>
          </Fold>

          {/* CARD 3: OCR Engine, PDF.js Vector & Cauchy IRLS */}
          <Fold title={t("w4.set.card3")}>
            <div className="row" style={{ gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
              <span className={`pill mono ${rapidOcr.available ? "ok" : "warn"}`}>
                RapidOCR ONNX: {rapidOcr.available ? rapidOcr.engine : "Tesseract Fallback"}
              </span>
              <span className="pill ok mono">PDF.js Vector-First (Apache-2.0)</span>
            </div>
            <div className="grid2" style={{ gap: 10 }}>
              <div className="field">
                <label>{t("w4.set.ocrMode")}</label>
                <select disabled={!editable} value={form.ocr_engine_mode} onChange={(e) => setForm({ ...form, ocr_engine_mode: e.target.value })}>
                  <option value="rapidocr_onnx">RapidOCR ONNX (PP-OCRv5/v6, Apache-2.0)</option>
                  <option value="tesseract_legacy">Tesseract (Legacy)</option>
                  <option value="off">Off</option>
                </select>
              </div>
              <div className="field">
                <label>{t("w4.set.irlsScale")}</label>
                <input type="number" dir="ltr" min="0.5" max="50" step="0.5" disabled={!editable} value={form.irls_cauchy_scale_mm} onChange={(e) => setForm({ ...form, irls_cauchy_scale_mm: Number(e.target.value) })} />
              </div>
              <div className="field">
                <label>{t("w4.ai.irlsTol")}</label>
                <input type="number" dir="ltr" min="0.5" max="50" step="0.5" disabled={!editable} value={form.irls_residual_threshold_mm} onChange={(e) => setForm({ ...form, irls_residual_threshold_mm: Number(e.target.value) })} />
              </div>
              <div className="field">
                <label>{t("w4.set.ocrBypass")}</label>
                <input type="number" dir="ltr" min="0.5" max="0.99" step="0.01" disabled={!editable} value={form.ocr_bypass_confidence} onChange={(e) => setForm({ ...form, ocr_bypass_confidence: Number(e.target.value) })} />
              </div>
              <div className="field">
                <label>{t("w4.set.maxRois")}</label>
                <input type="number" dir="ltr" min="1" max="10" disabled={!editable} value={form.max_t3_rois} onChange={(e) => setForm({ ...form, max_t3_rois: Number(e.target.value) })} />
              </div>
            </div>
            <div className="row" style={{ gap: 16, marginTop: 8, flexWrap: "wrap" }}>
              <label className="sm" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                <input type="checkbox" disabled={!editable} checked={Boolean(form.enable_vector_first)} onChange={(e) => setForm({ ...form, enable_vector_first: e.target.checked })} />
                {t("w4.set.vecFirst")}
              </label>
              <label className="sm" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                <input type="checkbox" disabled={!editable} checked={Boolean(form.enable_shx_clustering)} onChange={(e) => setForm({ ...form, enable_shx_clustering: e.target.checked })} />
                {t("w4.set.shxClust")}
              </label>
            </div>
          </Fold>

          {/* CARD 4: Project Piping Engineering Standards (project_piping_standards + Spool Envelope) */}
          <Fold title={t("w4.set.card4")}>
            <div className="row" style={{ gap: 6, marginBottom: 10, flexWrap: "wrap" }}>
              {["IPS_NACE", "ASME_BASE", "CUSTOM"].map((code) => (
                <button
                  key={code}
                  type="button"
                  disabled={!editable}
                  className={`btn sm ${stdForm.profile_code === code ? "" : "ghost"}`}
                  onClick={() => applyPreset(code)}
                >
                  {code}
                </button>
              ))}
            </div>
            <div className="grid2" style={{ gap: 10 }}>
              <div className="field">
                <label>Hydrotest Hold (min)</label>
                <input type="number" dir="ltr" disabled={!editable} value={stdForm.hydro_hold_min} onChange={(e) => setStdForm({ ...stdForm, profile_code: "CUSTOM", hydro_hold_min: Number(e.target.value) })} />
              </div>
              <div className="field">
                <label>Austenitic Water Cl⁻ Max (ppm)</label>
                <input type="number" dir="ltr" disabled={!editable} value={stdForm.austenitic_chloride_max_ppm} onChange={(e) => setStdForm({ ...stdForm, profile_code: "CUSTOM", austenitic_chloride_max_ppm: Number(e.target.value) })} />
              </div>
              <div className="field">
                <label>Normal / Category M RT (%)</label>
                <div className="row" style={{ gap: 6 }}>
                  <input type="number" dir="ltr" disabled={!editable} value={stdForm.normal_rt_pct} onChange={(e) => setStdForm({ ...stdForm, profile_code: "CUSTOM", normal_rt_pct: Number(e.target.value) })} />
                  <input type="number" dir="ltr" disabled={!editable} value={stdForm.category_m_rt_pct} onChange={(e) => setStdForm({ ...stdForm, profile_code: "CUSTOM", category_m_rt_pct: Number(e.target.value) })} />
                </div>
              </div>
              <div className="field">
                <label>Min Weld Spacing CS / Alloy (mm)</label>
                <div className="row" style={{ gap: 6 }}>
                  <input type="number" dir="ltr" disabled={!editable} value={stdForm.min_weld_spacing_mm} onChange={(e) => setStdForm({ ...stdForm, profile_code: "CUSTOM", min_weld_spacing_mm: Number(e.target.value) })} />
                  <input type="number" dir="ltr" disabled={!editable} value={stdForm.alloy_weld_spacing_mm} onChange={(e) => setStdForm({ ...stdForm, profile_code: "CUSTOM", alloy_weld_spacing_mm: Number(e.target.value) })} />
                </div>
              </div>
              <div className="field">
                <label>Sour NACE Max HRC / HV10 / HBW</label>
                <div className="row" style={{ gap: 6 }}>
                  <input type="number" dir="ltr" disabled={!editable} value={stdForm.sour_max_hrc} onChange={(e) => setStdForm({ ...stdForm, profile_code: "CUSTOM", sour_max_hrc: Number(e.target.value) })} />
                  <input type="number" dir="ltr" disabled={!editable} value={stdForm.sour_max_hv10} onChange={(e) => setStdForm({ ...stdForm, profile_code: "CUSTOM", sour_max_hv10: Number(e.target.value) })} />
                  <input type="number" dir="ltr" disabled={!editable} value={stdForm.sour_max_hbw} onChange={(e) => setStdForm({ ...stdForm, profile_code: "CUSTOM", sour_max_hbw: Number(e.target.value) })} />
                </div>
              </div>
              <div className="field">
                <label>FFW Trim Allowance (mm) / {t("w4.set.maxRepairs")}</label>
                <div className="row" style={{ gap: 6 }}>
                  <input type="number" dir="ltr" disabled={!editable} value={stdForm.field_trim_allowance_mm} onChange={(e) => setStdForm({ ...stdForm, profile_code: "CUSTOM", field_trim_allowance_mm: Number(e.target.value) })} />
                  <input type="number" dir="ltr" min="1" max="5" disabled={!editable} value={form.max_repair_cycles_same_spot} onChange={(e) => setForm({ ...form, max_repair_cycles_same_spot: Number(e.target.value) })} />
                </div>
              </div>
              <div className="field">
                <label>{t("w4.set.envLen")} × {t("w4.set.envWid")} × {t("w4.set.envHgt")}</label>
                <div className="row" style={{ gap: 6 }}>
                  <input type="number" dir="ltr" step="0.1" disabled={!editable} value={form.spool_envelope_length_m} onChange={(e) => setForm({ ...form, spool_envelope_length_m: Number(e.target.value) })} />
                  <input type="number" dir="ltr" step="0.1" disabled={!editable} value={form.spool_envelope_width_m} onChange={(e) => setForm({ ...form, spool_envelope_width_m: Number(e.target.value) })} />
                  <input type="number" dir="ltr" step="0.1" disabled={!editable} value={form.spool_envelope_height_m} onChange={(e) => setForm({ ...form, spool_envelope_height_m: Number(e.target.value) })} />
                </div>
              </div>
            </div>
          </Fold>

          {/* CARD 5: 3D Engine (WebGPU / LOD) & Export Defaults */}
          <Fold title={t("w4.set.card5")}>
            <div className="grid2" style={{ gap: 10 }}>
              <div className="field">
                <label>{t("w4.set.renderer")}</label>
                <select disabled={!editable} value={form.renderer_mode} onChange={(e) => setForm({ ...form, renderer_mode: e.target.value })}>
                  <option value="auto_webgpu">Auto WebGPU → WebGL2</option>
                  <option value="force_webgl2">Force WebGL2</option>
                </select>
              </div>
              <div className="field">
                <label>{t("w4.set.maxDpr")}</label>
                <input type="number" dir="ltr" min="1" max="3" step="0.5" disabled={!editable} value={form.renderer_max_dpr} onChange={(e) => setForm({ ...form, renderer_max_dpr: Number(e.target.value) })} />
              </div>
              <div className="field">
                <label>{t("w4.set.lodNear")}</label>
                <input type="number" dir="ltr" min="2" max="100" step="1" disabled={!editable} value={form.lod_near_m} onChange={(e) => setForm({ ...form, lod_near_m: Number(e.target.value) })} />
              </div>
              <div className="field">
                <label>{t("w4.set.lodFar")}</label>
                <input type="number" dir="ltr" min="5" max="200" step="1" disabled={!editable} value={form.lod_far_m} onChange={(e) => setForm({ ...form, lod_far_m: Number(e.target.value) })} />
              </div>
              <div className="field">
                <label>{t("w4.set.defExport")}</label>
                <select disabled={!editable} value={form.default_export_format} onChange={(e) => setForm({ ...form, default_export_format: e.target.value })}>
                  <option value="pcf">PCF (ISOGEN / Spoolgen)</option>
                  <option value="glb">GLB (Meshopt)</option>
                  <option value="ifc43">IFC 4.3 (CFIHOS 1.5)</option>
                </select>
              </div>
              <div className="field">
                <label>{t("w4.set.defColor")}</label>
                <select disabled={!editable} value={form.default_color_mode} onChange={(e) => setForm({ ...form, default_color_mode: e.target.value })}>
                  <option value="spool">{t("w4.v3d.colorSpool")}</option>
                  <option value="ndt">{t("w4.v3d.colorNdt")}</option>
                  <option value="hold">{t("w4.v3d.colorHold")}</option>
                  <option value="testpack">{t("w4.v3d.colorTestpack")}</option>
                </select>
              </div>
            </div>
          </Fold>

          {/* CARD 6: Live Diagnostics & Token Efficiency Audit */}
          <Fold title={t("w4.set.card6")} open>
            <div className="row" style={{ gap: 8, alignItems: "center", marginBottom: 10, flexWrap: "wrap" }}>
              {editable && (
                <button type="button" className="btn" disabled={diagBusy} onClick={runDiagnostics}>
                  {diagBusy ? "..." : t("w4.set.runDiag")}
                </button>
              )}
              <span className="pill ok mono">{t("w4.ai.savings")}: {num(eff.summary?.estimatedTokenSavingsPct || 0)}%</span>
              <span className="pill mono">{t("w4.ai.zeroTok")}: {num(eff.summary?.zeroTokenRuns || 0)}</span>
              <span className="pill mono">{t("w4.ai.cost")}: ${eff.summary?.totalCostUsd || 0}</span>
            </div>

            {diagResult?.checks && (
              <div className="grid2" style={{ gap: 8, marginBottom: 12 }}>
                {Object.entries(diagResult.checks).map(([k, v]) => {
                  const tone = v.status === "ok" ? "ok" : v.status === "warn" ? "warn" : "bad";
                  return (
                    <div key={k} style={{ padding: "8px 10px", border: "1px solid var(--rule)", borderRadius: 8 }}>
                      <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
                        <strong className="mono">{k}</strong>
                        <span className={`pill ${tone} mono`}>{v.status.toUpperCase()} · {v.latencyMs}ms</span>
                      </div>
                      <p className="sm muted" style={{ margin: "4px 0 0" }}>{v.detail}</p>
                    </div>
                  );
                })}
              </div>
            )}

            {audit.length > 0 && (
              <>
                <h4 style={{ margin: "8px 0 6px" }}>{t("w4.set.auditTitle")}</h4>
                <TableKit name="piping-ai-settings-audit">
                  <table className="dtable">
                    <thead>
                      <tr>
                        <th>{t("xer.col.time")}</th>
                        <th>Action</th>
                        <th>Fields</th>
                        <th>Summary</th>
                      </tr>
                    </thead>
                    <tbody>
                      {audit.map((a) => (
                        <tr key={a.id}>
                          <td className="sm">{dateTime(a.created_at)}</td>
                          <td className="mono sm">{a.action}</td>
                          <td className="mono sm">{(a.changed_fields || []).join(", ")}</td>
                          <td className="sm">{a.summary || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableKit>
              </>
            )}
          </Fold>
        </div>
      )}
    </div>
  );
}
