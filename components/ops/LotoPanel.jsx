"use client";
import { useState } from "react";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import TableKit from "../ui/TableKit";
import Fold from "../ui/Fold";

const LOTO_TONE = { draft: "", isolated: "warn", isolated_verified: "ok", deisolated: "" };

export default function LotoPanel({ onUpdated = null }) {
  const { projectId, call } = usePlatform();
  const { t, num } = usePrefs();
  const { data, error, reload } = useProjectData((id) => `/api/preservation?projectId=${id}`, []);
  const [form, setForm] = useState({
    certNo: "", isolationType: "electrical", status: "isolated", subsystemId: "", tagId: "",
    pointTag: "", lockNo: "", notes: "",
  });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [err, setErr] = useState(null);

  const lotos = data?.lotos || [];
  const tags = data?.catalog?.tags || [];
  const subsystems = data?.catalog?.subsystems || [];
  const mayLoto = !!data?.permissions?.canLoto;
  const mayVerify = !!data?.permissions?.canVerifyLoto;

  const verifiedCount = lotos.filter((c) => c.status === "isolated_verified").length;
  const pendingCount = lotos.filter((c) => c.status === "isolated").length;

  async function saveLoto(e) {
    e.preventDefault();
    setBusy(true); setErr(null); setMsg(null);
    try {
      const points = form.pointTag && form.lockNo ? [{ pointTag: form.pointTag, lockNo: form.lockNo, state: "locked" }] : [];
      await call("/api/preservation", {
        method: "POST",
        body: JSON.stringify({
          projectId,
          op: "save_loto",
          certNo: form.certNo,
          isolationType: form.isolationType,
          status: form.status,
          subsystemId: form.subsystemId || null,
          tagId: form.tagId || null,
          points,
          notes: form.notes || null,
        }),
      });
      setForm({ certNo: "", isolationType: "electrical", status: "isolated", subsystemId: "", tagId: "", pointTag: "", lockNo: "", notes: "" });
      setMsg(t("ops.loto.saved"));
      reload();
      onUpdated?.();
    } catch (e2) { setErr(e2.message); } finally { setBusy(false); }
  }

  async function verifyLoto(c) {
    if (!window.confirm(t("ops.loto.verifyAsk", { no: c.cert_no }))) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      await call("/api/preservation", {
        method: "POST",
        body: JSON.stringify({ projectId, op: "verify_loto", certId: c.id }),
      });
      setMsg(t("ops.loto.verified"));
      reload();
      onUpdated?.();
    } catch (e2) { setErr(e2.message); } finally { setBusy(false); }
  }

  async function releaseLoto(c) {
    const reason = window.prompt(t("ops.loto.releaseAsk", { no: c.cert_no }));
    if (reason === null) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      await call("/api/preservation", {
        method: "POST",
        body: JSON.stringify({ projectId, op: "deisolate_loto", certId: c.id, reason: reason.trim() || null }),
      });
      setMsg(t("ops.loto.released"));
      reload();
      onUpdated?.();
    } catch (e2) { setErr(e2.message); } finally { setBusy(false); }
  }

  return (
    <div className="card" data-badge={pendingCount || undefined} data-tone="warn" data-loto-panel>
      <h2>{t("ops.loto.title")}</h2>
      <p className="sm muted">{t("ops.loto.sub")}</p>
      {error && <p className="err">{error}</p>}
      {err && <p className="err" role="alert">{err}</p>}
      {msg && <p className="okmsg" role="status">{msg}</p>}

      <div className="kpis" style={{ marginBottom: 10 }}>
        <div className="kpi ok"><span className="v">{num(verifiedCount)}</span><span className="l">{t("ops.loto.st.isolated_verified")}</span></div>
        <div className={`kpi ${pendingCount ? "warn" : ""}`}><span className="v">{num(pendingCount)}</span><span className="l">{t("ops.loto.st.isolated")}</span></div>
        <div className="kpi"><span className="v">{num(lotos.length)}</span><span className="l">{t("ops.pres.all")}</span></div>
      </div>

      {!data ? <p className="muted">{t("common.loading")}</p> : lotos.length === 0 ? (
        <p className="empty-note">{t("ops.loto.empty")}</p>
      ) : (
        <TableKit name="loto-certificates">
          <table className="dtable">
            <thead>
              <tr>
                <th>{t("ops.loto.certNo")}</th>
                <th>{t("ops.loto.type")}</th>
                <th>{t("ops.pres.tag")}</th>
                <th>{t("ops.loto.points")}</th>
                <th>{t("xer.col.status")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lotos.map((c) => (
                <tr key={c.id}>
                  <td className="mono">{c.cert_no}</td>
                  <td className="sm">{t(`ops.loto.type.${c.isolation_type}`)}</td>
                  <td className="mono sm">{c.tag_no || c.subsystem_code || "—"}</td>
                  <td className="sm">
                    {(c.points || []).length === 0 ? "—" : c.points.map((pt) => (
                      <span key={pt.id} className="pill" style={{ marginInlineEnd: 4 }}>{pt.point_tag} · #{pt.lock_no} ({pt.state})</span>
                    ))}
                  </td>
                  <td>
                    <span className={`pill ${LOTO_TONE[c.status] || ""}`}>{t(`ops.loto.st.${c.status}`)}</span>
                    {c.verified_by_name && <div className="sm muted">{c.verified_by_name}</div>}
                  </td>
                  <td>
                    <div className="row" style={{ gap: 6 }}>
                      {mayVerify && c.status === "isolated" && (
                        <button type="button" className="btn sm" disabled={busy} onClick={() => verifyLoto(c)}>{t("ops.loto.verifyBtn")}</button>
                      )}
                      {mayVerify && ["isolated", "isolated_verified"].includes(c.status) && (
                        <button type="button" className="btn ghost sm" disabled={busy} onClick={() => releaseLoto(c)}>{t("ops.loto.releaseBtn")}</button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableKit>
      )}

      {mayLoto && (
        <div style={{ marginTop: 12 }}>
          <Fold title={t("ops.loto.addFold")}>
            <form onSubmit={saveLoto} className="grid2">
              <label className="field"><span>{t("ops.loto.certNo")}</span>
                <input dir="ltr" required value={form.certNo} placeholder="LOTO-10-001" onChange={(e) => setForm({ ...form, certNo: e.target.value.toUpperCase() })} /></label>
              <label className="field"><span>{t("ops.loto.type")}</span>
                <select value={form.isolationType} onChange={(e) => setForm({ ...form, isolationType: e.target.value })}>
                  <option value="electrical">{t("ops.loto.type.electrical")}</option>
                  <option value="process">{t("ops.loto.type.process")}</option>
                  <option value="mechanical_blind">{t("ops.loto.type.mechanical_blind")}</option>
                </select></label>
              <label className="field"><span>{t("ops.pres.tag")}</span>
                <select value={form.tagId} onChange={(e) => setForm({ ...form, tagId: e.target.value })}>
                  <option value="">—</option>
                  {tags.map((tg) => <option key={tg.id} value={tg.id}>{tg.tag_no}</option>)}
                </select></label>
              <label className="field"><span>{t("nat.pcf.subsystem")}</span>
                <select value={form.subsystemId} onChange={(e) => setForm({ ...form, subsystemId: e.target.value })}>
                  <option value="">—</option>
                  {subsystems.map((s) => <option key={s.id} value={s.id}>{s.code} — {s.name}</option>)}
                </select></label>
              <label className="field"><span>{t("ops.loto.pointTag")}</span>
                <input dir="ltr" value={form.pointTag} placeholder="MCC-B12" onChange={(e) => setForm({ ...form, pointTag: e.target.value })} /></label>
              <label className="field"><span>{t("ops.loto.lockNo")}</span>
                <input dir="ltr" value={form.lockNo} placeholder="LK-104" onChange={(e) => setForm({ ...form, lockNo: e.target.value })} /></label>
              <label className="field"><span>{t("ops.pres.note")}</span>
                <input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
              <div style={{ alignSelf: "end" }}><button type="submit" className="btn" disabled={busy}>{t("ops.save")}</button></div>
            </form>
          </Fold>
        </div>
      )}
    </div>
  );
}
