"use client";
import { useEffect, useState } from "react";
import { usePlatform } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import TableKit from "../ui/TableKit";

/**
 * Wave 4 PR-4.4 — Iran Dual-Mode AI Routing Profile (AvalAI + Air-Gapped Local vLLM)
 * and 5-Tier Extraction Token-Savings Panel.
 * Mounted in both `/piping` and `/admin` (usage tab).
 */
export default function HybridRoutingPanel({ projectId: propProjectId = null, canEdit = true }) {
  const platform = usePlatform();
  const projectId = propProjectId || platform.projectId;
  const call = platform.call;
  const { t, num } = usePrefs();

  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(null);

  const load = async () => {
    if (!projectId) return;
    setErr(null);
    try {
      const r = await call(`/api/piping/ai-routing?projectId=${projectId}`);
      setData(r);
      setForm(r.profile);
    } catch (e) {
      setErr(e.message);
    }
  };

  useEffect(() => { load(); }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save(e) {
    e.preventDefault();
    if (!projectId || !form) return;
    setBusy(true);
    setErr(null);
    setOk(null);
    try {
      await call("/api/piping/ai-routing", {
        method: "POST",
        body: JSON.stringify({ projectId, action: "save_profile", patch: form }),
      });
      setOk(t("w4.ai.saved"));
      await load();
    } catch (ex) {
      setErr(ex.message);
    } finally {
      setBusy(false);
    }
  }

  const summary = data?.efficiency?.summary || {
    zeroTokenRuns: 0,
    totalInputTokens: 0,
    totalCachedTokens: 0,
    totalCostUsd: 0,
    totalFailovers: 0,
    totalHitl: 0,
    estimatedTokenSavingsPct: 0,
  };
  const byTier = data?.efficiency?.byTier || [];
  const srv = data?.serverReadiness || {};

  return (
    <div className="card" data-hybrid-routing-panel style={{ marginTop: 12 }}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
        <div>
          <h3 style={{ margin: 0 }}>{t("w4.ai.title")}</h3>
          <p className="sm muted" style={{ margin: "2px 0 0" }}>{t("w4.ai.sub")}</p>
        </div>
        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
          <span className={`pill ${srv.avalaiConfigured ? "ok" : "warn"}`}>AvalAI: {srv.avalaiConfigured ? "ON" : "ENV"}</span>
          <span className={`pill ${srv.vllmConfigured ? "ok" : "warn"}`}>Local vLLM: {srv.vllmConfigured ? "ON" : "STANDBY"}</span>
        </div>
      </div>

      <div className="kpis" style={{ marginBottom: 10 }}>
        <div className="kpi">
          <div className="v mono">{num(summary.estimatedTokenSavingsPct)}%</div>
          <div className="l">{t("w4.ai.savings")}</div>
        </div>
        <div className="kpi">
          <div className="v mono">{num(summary.zeroTokenRuns)}</div>
          <div className="l">{t("w4.ai.zeroTok")}</div>
        </div>
        <div className="kpi">
          <div className="v mono">{num(summary.totalCachedTokens)}</div>
          <div className="l">{t("w4.ai.cached")}</div>
        </div>
        <div className="kpi">
          <div className="v mono">{num(summary.totalFailovers)} / {num(summary.totalHitl)}</div>
          <div className="l">{t("w4.ai.failovers")}</div>
        </div>
        <div className="kpi">
          <div className="v mono">${summary.totalCostUsd}</div>
          <div className="l">{t("w4.ai.cost")}</div>
        </div>
      </div>

      {err && <p className="err" role="alert">{err}</p>}
      {ok && <p className="ok-note" role="status">{ok}</p>}

      {form && canEdit && (
        <form onSubmit={save} style={{ display: "grid", gap: 8, marginBottom: 12 }}>
          <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "end" }}>
            <label className="sm" style={{ flex: "1 1 260px" }}>
              {t("w4.ai.mode")}
              <select
                value={form.routing_mode}
                onChange={(e) => setForm({ ...form, routing_mode: e.target.value })}
              >
                <option value="HYBRID_ONLINE_AVALAI">{t("w4.ai.modeOnline")}</option>
                <option value="AIR_GAPPED_VLLM_ONLY">{t("w4.ai.modeAirGap")}</option>
              </select>
            </label>
            <label className="sm" style={{ width: 150 }}>
              {t("w4.ai.budget")}
              <input
                type="number"
                min="0"
                step="10"
                value={form.monthly_budget_usd}
                onChange={(e) => setForm({ ...form, monthly_budget_usd: Number(e.target.value) })}
              />
            </label>
            <label className="sm" style={{ width: 160 }}>
              {t("w4.ai.irlsTol")}
              <input
                type="number"
                min="0.5"
                step="0.5"
                value={form.irls_residual_threshold_mm}
                onChange={(e) => setForm({ ...form, irls_residual_threshold_mm: Number(e.target.value) })}
              />
            </label>
            <button className="btn" type="submit" disabled={busy}>
              {t("w4.ai.save")}
            </button>
          </div>
          <div className="row" style={{ gap: 16, flexWrap: "wrap" }}>
            <label className="sm" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <input
                type="checkbox"
                checked={Boolean(form.redact_title_block)}
                onChange={(e) => setForm({ ...form, redact_title_block: e.target.checked })}
              />
              {t("w4.ai.redact")}
            </label>
            <label className="sm" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <input
                type="checkbox"
                checked={Boolean(form.use_flex_tier)}
                onChange={(e) => setForm({ ...form, use_flex_tier: e.target.checked })}
              />
              {t("w4.ai.flex")}
            </label>
          </div>
        </form>
      )}

      {byTier.length === 0 ? (
        <p className="empty-note">{t("w4.ai.empty")}</p>
      ) : (
        <TableKit name="ai-tier-efficiency">
          <table className="dtable">
            <thead>
              <tr>
                <th>{t("w4.ai.colTier")}</th>
                <th>{t("w4.ai.colProv")}</th>
                <th>{t("w4.ai.colRuns")}</th>
                <th>{t("w4.ai.colRois")}</th>
                <th>{t("w4.ai.colTokens")}</th>
                <th>{t("w4.ai.colStatus")}</th>
              </tr>
            </thead>
            <tbody>
              {byTier.map((r, i) => (
                <tr key={`${r.tier}-${r.provider}-${i}`}>
                  <td className="mono"><span className={`pill ${["T0", "T1", "T2", "T5"].includes(r.tier) ? "ok" : "warn"}`}>{r.tier}</span></td>
                  <td className="mono sm">{r.provider}</td>
                  <td className="mono">{num(r.run_count)}</td>
                  <td className="mono">{num(r.total_rois)}</td>
                  <td className="mono sm">{num(r.total_input_tokens)} / {num(r.total_cached_tokens)}</td>
                  <td className="mono sm">{num(r.redacted_count)} / {num(r.failover_count)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableKit>
      )}
    </div>
  );
}
