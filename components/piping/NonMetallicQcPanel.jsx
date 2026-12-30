"use client";
import { useState } from "react";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import { can, ACTIONS } from "../../lib/authz.mjs";
import TableKit from "../ui/TableKit";
import Fold from "../ui/Fold";

/**
 * PR-3.5: Non-Metallic Piping QC Profiles (GRE/GRP ISO 14692-4 & HDPE ASTM F2620 / F3124)
 * powered by `lib/forms/conditional-engine.mjs` and linked to Line, Test Pack & Dossier.
 */
export default function NonMetallicQcPanel({ onUpdated = null }) {
  const { projectId, role, call } = usePlatform();
  const { t } = usePrefs();
  const mayQual = can({ role }, ACTIONS.MANAGE_WELDERS);
  const mayQc = can({ role }, ACTIONS.RECORD_NDT);
  const { data, error, reload } = useProjectData((id) => `/api/piping/nonmetallic?projectId=${id}`, []);

  const [msg, setMsg] = useState(null);
  const [ok, setOk] = useState(null);
  const today = new Date().toISOString().slice(0, 10);
  const [qual, setQual] = useState({ materialFamily: "GRE_GRP", cardNo: "", personName: "", employer: "", qualifiedOn: today, expiresOn: "2028-01-01" });
  const [qc, setQc] = useState({
    materialFamily: "GRE_GRP", jointId: "", lineId: "", subsystemId: "", qualificationId: "", inspectedOn: today,
    ambientTempC: "25", relativeHumidityPct: "50", barcolHardness: "40", barcolMinRequired: "35",
    hydroDesignBarg: "10", hydroAchievedBarg: "15.5", hydroHoldHours: "4",
    fusionKind: "butt_fusion", dataloggerUri: "", doubleBeadOk: true, vNotchOk: true,
    destructiveTestKind: "none", destructiveTestResult: "pass",
  });

  async function post(body, cb) {
    setMsg(null); setOk(null);
    try {
      await call("/api/piping/nonmetallic", { method: "POST", body: JSON.stringify({ projectId, ...body }) });
      setOk(t("w3.nm.saved"));
      reload(); onUpdated?.(); cb?.();
    } catch (e) { setMsg(e.message); }
  }

  const quals = data?.qualifications || [];
  const joints = data?.joints || [];
  const lines = data?.lines || [];
  const subs = data?.subsystems || [];

  return (
    <div className="card">
      <h2>{t("w3.nm.title")}</h2>
      <p className="sm muted">{t("w3.nm.sub")}</p>
      {(error || msg) && <p className="err" role="alert">{error || msg}</p>}
      {ok && <p className="okmsg" role="status">{ok}</p>}

      {joints.length === 0 ? <p className="empty-note">{t("w3.nm.empty")}</p> : (
        <TableKit name="nonmetallic-qc">
          <table className="dtable">
            <thead>
              <tr><th>Family</th><th>Joint ID</th><th>Line / Sub</th><th>Operator</th><th>Key QC Metric</th><th>Verdict</th></tr>
            </thead>
            <tbody>
              {joints.map((j) => (
                <tr key={j.id}>
                  <td className="mono sm">{j.material_family}</td>
                  <td className="mono">{j.joint_id}#{j.attempt_no}</td>
                  <td className="mono sm">{j.line_no || "—"} / {j.subsystem_code || "—"}</td>
                  <td className="sm">{j.operator_card_no || "—"} {j.operator_name || ""}</td>
                  <td className="mono sm">
                    {j.material_family === "GRE_GRP"
                      ? `Barcol=${j.barcol_hardness ?? "—"} · Hydro=${j.hydro_achieved_barg ?? "—"}b/${j.hydro_hold_hours ?? "—"}h`
                      : `${j.fusion_kind || "—"} · DL=${j.datalogger_uri ? "✓" : "✗"} · V-Notch=${j.v_notch_ok ? "✓" : "✗"}`}
                  </td>
                  <td><span className={`pill ${j.verdict === "pass" ? "ok" : "bad"}`}>{j.verdict}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableKit>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
        {mayQual && (
          <Fold title={t("w3.nm.addQual")}>
            <form onSubmit={(e) => { e.preventDefault(); post({ kind: "qualification", ...qual }, () => setQual({ ...qual, cardNo: "", personName: "" })); }}>
              <div className="grid3">
                <div className="field"><label>Family</label>
                  <select value={qual.materialFamily} onChange={(e) => setQual({ ...qual, materialFamily: e.target.value })}>
                    <option value="GRE_GRP">GRE / GRP (ISO 14692-4 Bonder)</option>
                    <option value="HDPE">HDPE (ASTM F3190 Fusion Operator)</option>
                  </select></div>
                <div className="field"><label>Card No</label><input dir="ltr" value={qual.cardNo} onChange={(e) => setQual({ ...qual, cardNo: e.target.value })} required /></div>
                <div className="field"><label>Name</label><input value={qual.personName} onChange={(e) => setQual({ ...qual, personName: e.target.value })} required /></div>
                <div className="field"><label>Qualified On</label><input type="date" value={qual.qualifiedOn} onChange={(e) => setQual({ ...qual, qualifiedOn: e.target.value })} required /></div>
                <div className="field"><label>Expires On</label><input type="date" value={qual.expiresOn} onChange={(e) => setQual({ ...qual, expiresOn: e.target.value })} required /></div>
              </div>
              <button type="submit" className="btn" style={{ marginTop: 8 }}>{t("w3.nm.addQual")}</button>
            </form>
          </Fold>
        )}

        {mayQc && (
          <Fold title={t("w3.nm.addQc")}>
            <form onSubmit={(e) => {
              e.preventDefault();
              const dataPayload = qc.materialFamily === "GRE_GRP"
                ? {
                    ambientTempC: Number(qc.ambientTempC), relativeHumidityPct: Number(qc.relativeHumidityPct),
                    barcolHardness: Number(qc.barcolHardness), barcolMinRequired: Number(qc.barcolMinRequired),
                    hydroDesignBarg: Number(qc.hydroDesignBarg), hydroAchievedBarg: Number(qc.hydroAchievedBarg), hydroHoldHours: Number(qc.hydroHoldHours),
                  }
                : {
                    fusionKind: qc.fusionKind, dataloggerUri: qc.dataloggerUri,
                    doubleBeadOk: qc.doubleBeadOk, vNotchOk: qc.vNotchOk,
                    destructiveTestKind: qc.destructiveTestKind,
                    destructiveTestResult: qc.destructiveTestKind === "none" ? null : qc.destructiveTestResult,
                  };
              post({
                kind: "joint-qc", materialFamily: qc.materialFamily, jointId: qc.jointId,
                lineId: qc.lineId || null, subsystemId: qc.subsystemId || null,
                qualificationId: qc.qualificationId || null, inspectedOn: qc.inspectedOn, data: dataPayload,
              }, () => setQc({ ...qc, jointId: "" }));
            }}>
              <div className="grid3">
                <div className="field"><label>Family</label>
                  <select value={qc.materialFamily} onChange={(e) => setQc({ ...qc, materialFamily: e.target.value })}>
                    <option value="GRE_GRP">GRE / GRP (ISO 14692-4)</option>
                    <option value="HDPE">HDPE (ASTM F2620 / F3124)</option>
                  </select></div>
                <div className="field"><label>Joint ID</label><input dir="ltr" value={qc.jointId} onChange={(e) => setQc({ ...qc, jointId: e.target.value })} required /></div>
                <div className="field"><label>Qualification Card</label>
                  <select value={qc.qualificationId} onChange={(e) => setQc({ ...qc, qualificationId: e.target.value })} required>
                    <option value="">—</option>
                    {quals.filter((x) => x.material_family === qc.materialFamily).map((x) => (
                      <option key={x.id} value={x.id}>{x.card_no} — {x.person_name}</option>
                    ))}
                  </select></div>
                <div className="field"><label>Line</label>
                  <select value={qc.lineId} onChange={(e) => setQc({ ...qc, lineId: e.target.value })}>
                    <option value="">—</option>{lines.map((l) => <option key={l.id} value={l.id}>{l.line_no}</option>)}
                  </select></div>
                <div className="field"><label>Subsystem</label>
                  <select value={qc.subsystemId} onChange={(e) => setQc({ ...qc, subsystemId: e.target.value })}>
                    <option value="">—</option>{subs.map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}
                  </select></div>
                {qc.materialFamily === "GRE_GRP" ? (
                  <>
                    <div className="field"><label>Barcol Hardness</label><input type="number" step="0.5" value={qc.barcolHardness} onChange={(e) => setQc({ ...qc, barcolHardness: e.target.value })} /></div>
                    <div className="field"><label>Hydro Achieved (barg)</label><input type="number" step="0.1" value={qc.hydroAchievedBarg} onChange={(e) => setQc({ ...qc, hydroAchievedBarg: e.target.value })} /></div>
                    <div className="field"><label>Hold Hours (≥4h)</label><input type="number" step="0.5" value={qc.hydroHoldHours} onChange={(e) => setQc({ ...qc, hydroHoldHours: e.target.value })} /></div>
                  </>
                ) : (
                  <>
                    <div className="field"><label>ASTM F3124 Datalogger URI</label><input dir="ltr" value={qc.dataloggerUri} onChange={(e) => setQc({ ...qc, dataloggerUri: e.target.value })} required /></div>
                    <div className="field"><label>Destructive Sample</label>
                      <select value={qc.destructiveTestKind} onChange={(e) => setQc({ ...qc, destructiveTestKind: e.target.value })}>
                        <option value="none">none</option>
                        <option value="bend_back">bend_back</option>
                        <option value="guided_side_bend">guided_side_bend</option>
                        <option value="decohesion">decohesion</option>
                      </select></div>
                  </>
                )}
              </div>
              <button type="submit" className="btn" style={{ marginTop: 8 }}>{t("w3.nm.addQc")}</button>
            </form>
          </Fold>
        )}
      </div>
    </div>
  );
}
