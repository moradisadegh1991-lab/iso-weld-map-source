"use client";
import { useState } from "react";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import TableKit from "../ui/TableKit";
import Fold from "../ui/Fold";

const STATE_TONE = { overdue: "bad", due: "warn", completed: "ok" };

export default function PreservationPanel({ onUpdated = null }) {
  const { projectId, call } = usePlatform();
  const { t, num, date } = usePrefs();
  const { data, error, reload } = useProjectData((id) => `/api/preservation?projectId=${id}`, []);
  const [filter, setFilter] = useState("all");
  const [checking, setChecking] = useState(null);
  const [checkForm, setCheckForm] = useState({ performedOn: new Date().toISOString().slice(0, 10), conditionOk: true, note: "" });
  const [planForm, setPlanForm] = useState({ tagId: "", subsystemId: "", activityCode: "", title: "", intervalDays: "30", nextDueOn: new Date().toISOString().slice(0, 10) });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [err, setErr] = useState(null);

  const plans = data?.plans || [];
  const tags = data?.catalog?.tags || [];
  const subsystems = data?.catalog?.subsystems || [];
  const mayEdit = !!data?.permissions?.canPreservation;

  const shown = filter === "all" ? plans : plans.filter((p) => p.state === filter);
  const overdueCount = plans.filter((p) => p.state === "overdue").length;
  const dueCount = plans.filter((p) => p.state === "due").length;
  const okCount = plans.filter((p) => p.state === "completed").length;

  async function submitPlan(e) {
    e.preventDefault();
    setBusy(true); setErr(null); setMsg(null);
    try {
      await call("/api/preservation", {
        method: "POST",
        body: JSON.stringify({
          projectId,
          op: "save_preservation_plan",
          tagId: planForm.tagId,
          subsystemId: planForm.subsystemId || null,
          activityCode: planForm.activityCode,
          title: planForm.title,
          intervalDays: Number(planForm.intervalDays || 30),
          nextDueOn: planForm.nextDueOn,
        }),
      });
      setPlanForm({ tagId: "", subsystemId: "", activityCode: "", title: "", intervalDays: "30", nextDueOn: new Date().toISOString().slice(0, 10) });
      setMsg(t("ops.pres.saved"));
      reload();
      onUpdated?.();
    } catch (e2) { setErr(e2.message); } finally { setBusy(false); }
  }

  async function submitCheck(e) {
    e.preventDefault();
    if (!checking) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      await call("/api/preservation", {
        method: "POST",
        body: JSON.stringify({
          projectId,
          op: "record_preservation",
          planId: checking.id,
          performedOn: checkForm.performedOn,
          conditionOk: checkForm.conditionOk,
          note: checkForm.note || null,
        }),
      });
      setChecking(null);
      setMsg(t("ops.pres.checked"));
      reload();
      onUpdated?.();
    } catch (e2) { setErr(e2.message); } finally { setBusy(false); }
  }

  return (
    <div className="card" data-badge={overdueCount || undefined} data-tone="bad" data-preservation-panel>
      <h2>{t("ops.pres.title")}</h2>
      <p className="sm muted">{t("ops.pres.sub")}</p>
      {error && <p className="err">{error}</p>}
      {err && <p className="err" role="alert">{err}</p>}
      {msg && <p className="okmsg" role="status">{msg}</p>}

      <div className="kpis" style={{ marginBottom: 10 }}>
        <div className="kpi"><span className="v">{num(plans.length)}</span><span className="l">{t("ops.pres.all")}</span></div>
        <div className={`kpi ${overdueCount ? "bad" : "ok"}`}><span className="v">{num(overdueCount)}</span><span className="l">{t("ops.pres.overdue")}</span></div>
        <div className={`kpi ${dueCount ? "warn" : ""}`}><span className="v">{num(dueCount)}</span><span className="l">{t("ops.pres.due")}</span></div>
        <div className="kpi ok"><span className="v">{num(okCount)}</span><span className="l">{t("ops.pres.completed")}</span></div>
      </div>

      <div className="row" style={{ gap: 6, marginBottom: 10, flexWrap: "wrap" }}>
        {["all", "overdue", "due", "completed"].map((st) => (
          <button key={st} type="button" className={filter === st ? "btn sm" : "btn ghost sm"} onClick={() => setFilter(st)}>
            {t(`ops.pres.${st}`)}
          </button>
        ))}
      </div>

      {!data ? <p className="muted">{t("common.loading")}</p> : shown.length === 0 ? (
        <p className="empty-note">{t("ops.pres.empty")}</p>
      ) : (
        <TableKit name="preservation-plans">
          <table className="dtable">
            <thead>
              <tr>
                <th>{t("ops.pres.tag")}</th>
                <th>{t("nat.pcf.subsystem")}</th>
                <th>{t("ops.pres.code")}</th>
                <th>{t("ops.pres.actTitle")}</th>
                <th>{t("ops.pres.interval")}</th>
                <th>{t("ops.pres.nextDue")}</th>
                <th>{t("ops.pres.mcImpact")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => (
                <tr key={p.id}>
                  <td className="mono">{p.tag_no}</td>
                  <td className="mono sm">{p.subsystem_code || "—"}</td>
                  <td className="mono">{p.activity_code}</td>
                  <td>{p.title}</td>
                  <td className="mono sm">{num(p.interval_days)}</td>
                  <td className="mono sm">{date(p.next_due_on)}</td>
                  <td>
                    <span className={`pill ${STATE_TONE[p.state] || ""}`}>{t(`ops.pres.${p.state}`)}</span>{" "}
                    <span className={`pill ${p.blocksMc ? "bad" : "ok"}`}>{t(p.blocksMc ? "ops.pres.blocksMc" : "ops.pres.mcClear")}</span>
                  </td>
                  <td>
                    {mayEdit && (
                      <button type="button" className="btn ghost sm" onClick={() => {
                        setChecking(p);
                        setCheckForm({ performedOn: new Date().toISOString().slice(0, 10), conditionOk: true, note: "" });
                      }}>{t("ops.pres.recordBtn")}</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableKit>
      )}

      {checking && (
        <form onSubmit={submitCheck} className="card" style={{ borderColor: "var(--warn)", marginTop: 10 }}>
          <h3>{t("ops.pres.recordBtn")} — <span className="mono">{checking.tag_no} / {checking.activity_code}</span></h3>
          <div className="grid2">
            <label className="field"><span>{t("ops.pres.performedOn")}</span>
              <input type="date" required value={checkForm.performedOn} onChange={(e) => setCheckForm({ ...checkForm, performedOn: e.target.value })} /></label>
            <label className="field"><span>{t("ops.pres.note")}</span>
              <input value={checkForm.note} onChange={(e) => setCheckForm({ ...checkForm, note: e.target.value })} /></label>
          </div>
          <label className="sm" style={{ display: "inline-flex", gap: 6, alignItems: "center", margin: "8px 0" }}>
            <input type="checkbox" checked={checkForm.conditionOk} onChange={(e) => setCheckForm({ ...checkForm, conditionOk: e.target.checked })} />
            {t("ops.pres.condOk")}
          </label>
          <div className="row" style={{ gap: 8 }}>
            <button type="submit" className="btn sm" disabled={busy}>{t("ops.save")}</button>
            <button type="button" className="btn ghost sm" onClick={() => setChecking(null)}>{t("ep.cancel")}</button>
          </div>
        </form>
      )}

      {mayEdit && (
        <div style={{ marginTop: 12 }}>
          <Fold title={t("ops.pres.addFold")}>
            <form onSubmit={submitPlan} className="grid2">
              <label className="field"><span>{t("ops.pres.tag")}</span>
                <select required value={planForm.tagId} onChange={(e) => setPlanForm({ ...planForm, tagId: e.target.value })}>
                  <option value="">—</option>
                  {tags.map((tg) => <option key={tg.id} value={tg.id}>{tg.tag_no}{tg.description ? ` — ${tg.description}` : ""}</option>)}
                </select></label>
              <label className="field"><span>{t("nat.pcf.subsystem")}</span>
                <select value={planForm.subsystemId} onChange={(e) => setPlanForm({ ...planForm, subsystemId: e.target.value })}>
                  <option value="">—</option>
                  {subsystems.map((s) => <option key={s.id} value={s.id}>{s.code} — {s.name}</option>)}
                </select></label>
              <label className="field"><span>{t("ops.pres.code")}</span>
                <input dir="ltr" required value={planForm.activityCode} placeholder="SHAFT-ROT" onChange={(e) => setPlanForm({ ...planForm, activityCode: e.target.value.toUpperCase() })} /></label>
              <label className="field"><span>{t("ops.pres.actTitle")}</span>
                <input required value={planForm.title} onChange={(e) => setPlanForm({ ...planForm, title: e.target.value })} /></label>
              <label className="field"><span>{t("ops.pres.interval")}</span>
                <input type="number" min={1} required value={planForm.intervalDays} onChange={(e) => setPlanForm({ ...planForm, intervalDays: e.target.value })} /></label>
              <label className="field"><span>{t("ops.pres.nextDue")}</span>
                <input type="date" required value={planForm.nextDueOn} onChange={(e) => setPlanForm({ ...planForm, nextDueOn: e.target.value })} /></label>
              <div><button type="submit" className="btn" disabled={busy}>{t("ops.save")}</button></div>
            </form>
          </Fold>
        </div>
      )}
    </div>
  );
}
