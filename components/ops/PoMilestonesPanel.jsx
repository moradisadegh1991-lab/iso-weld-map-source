"use client";
import { useState } from "react";
import Link from "next/link";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import TableKit from "../ui/TableKit";
import Fold from "../ui/Fold";

const MS_TONE = { pending: "", delayed: "bad", done: "ok" };
const PRESET_CODES = ["ENGINEERING_VDRL", "RAW_MATERIAL", "FABRICATION", "FAT", "SHIPMENT", "SITE_DELIVERY"];

export default function PoMilestonesPanel({ bar = null }) {
  const { projectId, call } = usePlatform();
  const { t, num, date } = usePrefs();
  const { data, error, reload } = useProjectData((id) => `/api/preservation?projectId=${id}`, []);
  const [form, setForm] = useState({
    poId: "", milestoneCode: "FAT", title: "Factory Acceptance Test", weightPct: "20",
    plannedOn: "", forecastOn: "", actualOn: "", note: "",
  });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [err, setErr] = useState(null);

  const milestones = data?.milestones || [];
  const orders = data?.catalog?.orders || [];
  const mayEdit = !!data?.permissions?.canMilestone;
  const delayedCount = milestones.filter((m) => m.status === "delayed").length;
  const doneCount = milestones.filter((m) => m.status === "done").length;

  async function saveMilestone(e) {
    e.preventDefault();
    setBusy(true); setErr(null); setMsg(null);
    try {
      await call("/api/preservation", {
        method: "POST",
        body: JSON.stringify({
          projectId,
          op: "save_milestone",
          poId: form.poId,
          milestoneCode: form.milestoneCode,
          title: form.title,
          weightPct: Number(form.weightPct || 0),
          plannedOn: form.plannedOn || null,
          forecastOn: form.forecastOn || null,
          actualOn: form.actualOn || null,
          note: form.note || null,
        }),
      });
      setMsg(t("ops.ms.saved"));
      reload();
    } catch (e2) { setErr(e2.message); } finally { setBusy(false); }
  }

  async function releaseMilestone(m) {
    if (!window.confirm(t("ops.ms.releaseAsk", { code: m.milestone_code, po: m.po_no }))) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      await call("/api/preservation", {
        method: "POST",
        body: JSON.stringify({
          projectId,
          op: "save_milestone",
          poId: m.po_id,
          milestoneCode: m.milestone_code,
          title: m.title,
          weightPct: m.weight_pct,
          plannedOn: m.planned_on ? String(m.planned_on).slice(0, 10) : null,
          forecastOn: m.forecast_on ? String(m.forecast_on).slice(0, 10) : null,
          actualOn: new Date().toISOString().slice(0, 10),
          status: "done",
          note: m.note || "Released via PO Milestones UI",
        }),
      });
      setMsg(t("ops.ms.saved"));
      reload();
    } catch (e2) { setErr(e2.message); } finally { setBusy(false); }
  }

  return (
    <div className="page" data-po-milestones-panel>
      <div className="pagehead">
        <div>
          <h1>{t("ops.ms.title")}</h1>
          <span className="sub">{t("ops.ms.sub")}</span>
        </div>
        <Link className="btn ghost sm" href="/intelligence">{t("ops.ms.openIntel")}</Link>
      </div>
      {bar}
      {error && <p className="err">{error}</p>}
      {err && <p className="err" role="alert">{err}</p>}
      {msg && <p className="okmsg" role="status">{msg}</p>}

      <div className="kpis">
        <div className="kpi"><span className="v">{num(milestones.length)}</span><span className="l">{t("ops.pres.all")}</span></div>
        <div className="kpi ok"><span className="v">{num(doneCount)}</span><span className="l">{t("ops.ms.st.done")}</span></div>
        <div className={`kpi ${delayedCount ? "bad" : "ok"}`}><span className="v">{num(delayedCount)}</span><span className="l">{t("ops.ms.st.delayed")}</span></div>
        <div className="kpi"><span className="v">{num(milestones.length - doneCount - delayedCount)}</span><span className="l">{t("ops.ms.st.pending")}</span></div>
      </div>

      <div className="card">
        {!data ? <p className="muted">{t("common.loading")}</p> : milestones.length === 0 ? (
          <p className="empty-note">{t("ops.ms.empty")}</p>
        ) : (
          <TableKit name="po-milestones">
            <table className="dtable">
              <thead>
                <tr>
                  <th>{t("ops.ms.po")}</th>
                  <th>{t("ops.ms.code")}</th>
                  <th>{t("ops.ms.weight")}</th>
                  <th>{t("ops.ms.planned")}</th>
                  <th>{t("ops.ms.forecast")}</th>
                  <th>{t("ops.ms.actual")}</th>
                  <th>{t("xer.col.status")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {milestones.map((m) => (
                  <tr key={m.id}>
                    <td className="mono">{m.po_no}</td>
                    <td><span className="mono">{m.milestone_code}</span> — {m.title}</td>
                    <td className="mono">{num(m.weight_pct)}%</td>
                    <td className="mono sm">{date(m.planned_on)}</td>
                    <td className="mono sm">{date(m.forecast_on)}</td>
                    <td className="mono sm">{date(m.actual_on)}</td>
                    <td><span className={`pill ${MS_TONE[m.status] || ""}`}>{t(`ops.ms.st.${m.status}`)}</span></td>
                    <td>
                      {mayEdit && m.status !== "done" && (
                        <button type="button" className="btn ghost sm" disabled={busy} onClick={() => releaseMilestone(m)}>
                          {t("ops.ms.releaseBtn")}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableKit>
        )}

        {mayEdit && (
          <div style={{ marginTop: 12 }}>
            <Fold title={t("ops.ms.addFold")}>
              <form onSubmit={saveMilestone} className="grid2">
                <label className="field"><span>{t("ops.ms.po")}</span>
                  <select required value={form.poId} onChange={(e) => setForm({ ...form, poId: e.target.value })}>
                    <option value="">—</option>
                    {orders.map((po) => <option key={po.id} value={po.id}>{po.po_no} — {po.title}</option>)}
                  </select></label>
                <label className="field"><span>{t("ops.ms.code")}</span>
                  <select value={form.milestoneCode} onChange={(e) => setForm({ ...form, milestoneCode: e.target.value, title: e.target.value.replace(/_/g, " ") })}>
                    {PRESET_CODES.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select></label>
                <label className="field"><span>{t("ops.pres.actTitle")}</span>
                  <input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
                <label className="field"><span>{t("ops.ms.weight")}</span>
                  <input type="number" min={0} max={100} value={form.weightPct} onChange={(e) => setForm({ ...form, weightPct: e.target.value })} /></label>
                <label className="field"><span>{t("ops.ms.planned")}</span>
                  <input type="date" value={form.plannedOn} onChange={(e) => setForm({ ...form, plannedOn: e.target.value })} /></label>
                <label className="field"><span>{t("ops.ms.forecast")}</span>
                  <input type="date" value={form.forecastOn} onChange={(e) => setForm({ ...form, forecastOn: e.target.value })} /></label>
                <label className="field"><span>{t("ops.ms.actual")}</span>
                  <input type="date" value={form.actualOn} onChange={(e) => setForm({ ...form, actualOn: e.target.value })} /></label>
                <label className="field"><span>{t("ops.pres.note")}</span>
                  <input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></label>
                <div><button type="submit" className="btn" disabled={busy}>{t("ops.save")}</button></div>
              </form>
            </Fold>
          </div>
        )}
      </div>
    </div>
  );
}
