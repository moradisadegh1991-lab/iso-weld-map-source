"use client";
import { useState } from "react";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import { can, ACTIONS } from "../../lib/authz.mjs";
import TableKit from "../ui/TableKit";
import Fold from "../ui/Fold";

/**
 * PR-3.3: ASME PCC-1 Flange Integrity Management Register connected to Field QR.
 */
export default function FlangeIntegrityPanel({ onUpdated = null }) {
  const { projectId, role, call } = usePlatform();
  const { t } = usePrefs();
  const mayEdit = can({ role }, ACTIONS.RECORD_COMPLETIONS);
  const { data, error, reload } = useProjectData((id) => `/api/flanges?projectId=${id}`, []);

  const [msg, setMsg] = useState(null);
  const [ok, setOk] = useState(null);
  const [tool, setTool] = useState({ toolSerial: "", toolKind: "torque_wrench", certNo: "", calibratedOn: "", expiresOn: "", rangeMinNm: "50", rangeMaxNm: "1500" });
  const [joint, setJoint] = useState({ flangeJointId: "", lineId: "", testPackageId: "", flangeClass: "300#", nps: "6", flangeType: "WN", gasketBatchNo: "", boltBatchNo: "", isRotatingNozzle: false });
  const [step, setStep] = useState({
    flangeId: "", stageAfter: "face_inspected", performedOn: new Date().toISOString().slice(0, 10),
    lateralMm: "0.8", parallelismMm: "0.4", rotationalMm: "1.2", gapMm: "3.0", serrationsOk: true,
    dialIndicatorMm: "0.02", slipOnOrificeVerified: true,
    method: "torque_wrench", toolId: "", kFactor: "0.18", lubricant: "Molykote P-37", targetTorqueNm: "420",
    pass30Done: true, pass60Done: true, pass100Done: true, clockwisePassDone: true,
    newPermanentGasketUsed: false, newPermanentGasketBatch: "",
  });

  async function post(body, onSuccess) {
    setMsg(null); setOk(null);
    try {
      await call("/api/flanges", { method: "POST", body: JSON.stringify({ projectId, ...body }) });
      setOk(t("w3.flg.saved"));
      reload(); onUpdated?.(); onSuccess?.();
    } catch (e) { setMsg(e.message); }
  }

  const flanges = data?.flanges || [];
  const tools = data?.tools || [];
  const lines = data?.lines || [];
  const packs = data?.testPackages || [];

  return (
    <div className="card">
      <h2>{t("w3.flg.title")}</h2>
      <p className="sm muted">{t("w3.flg.sub")}</p>
      {(error || msg) && <p className="err" role="alert">{error || msg}</p>}
      {ok && <p className="okmsg" role="status">{ok}</p>}

      {flanges.length === 0 ? <p className="empty-note">{t("w3.flg.empty")}</p> : (
        <TableKit name="flange-pcc1">
          <table className="dtable">
            <thead>
              <tr>
                <th>{t("w3.flg.jointId")}</th>
                <th>{t("w3.flg.qr")}</th>
                <th>{t("nat.col.line")}</th>
                <th>{t("w3.flg.classType")}</th>
                <th>{t("w3.flg.gasket")}</th>
                <th>{t("w3.flg.bolts")}</th>
                <th>{t("w3.flg.stage")}</th>
              </tr>
            </thead>
            <tbody>
              {flanges.map((f) => (
                <tr key={f.flange_id}>
                  <td className="mono">{f.flange_joint_id}</td>
                  <td className="mono sm">{f.qr_code}</td>
                  <td className="mono sm">{f.line_no || "—"}</td>
                  <td className="mono sm">{f.flange_class} · {f.flange_type}{f.nps ? ` · ${f.nps}"` : ""}</td>
                  <td className="sm">{f.gasket_type} · <span className="mono">{f.permanent_gasket_batch_no || f.gasket_batch_no || "—"}</span></td>
                  <td className="sm">{f.bolt_spec} · <span className="mono">{f.bolt_batch_no || "—"}</span></td>
                  <td><span className={`pill ${f.stage === "reinstated" ? "ok" : f.stage === "torqued" ? "warn" : ""}`}>{f.stage}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableKit>
      )}

      {mayEdit && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
          <Fold title={t("w3.flg.addJoint")}>
            <form onSubmit={(e) => {
              e.preventDefault();
              post({ kind: "flange-upsert", ...joint, lineId: joint.lineId || null, testPackageId: joint.testPackageId || null, nps: joint.nps ? Number(joint.nps) : null },
                () => setJoint({ ...joint, flangeJointId: "" }));
            }}>
              <div className="grid3">
                <div className="field"><label>{t("w3.flg.jointId")}</label><input dir="ltr" value={joint.flangeJointId} onChange={(e) => setJoint({ ...joint, flangeJointId: e.target.value })} required /></div>
                <div className="field"><label>{t("nat.col.line")}</label>
                  <select value={joint.lineId} onChange={(e) => setJoint({ ...joint, lineId: e.target.value })}>
                    <option value="">—</option>
                    {lines.map((l) => <option key={l.id} value={l.id}>{l.line_no}</option>)}
                  </select></div>
                <div className="field"><label>Test Pack</label>
                  <select value={joint.testPackageId} onChange={(e) => setJoint({ ...joint, testPackageId: e.target.value })}>
                    <option value="">—</option>
                    {packs.map((p) => <option key={p.id} value={p.id}>{p.pack_no}</option>)}
                  </select></div>
                <div className="field"><label>{t("w3.flg.classType")}</label>
                  <select value={joint.flangeType} onChange={(e) => setJoint({ ...joint, flangeType: e.target.value })}>
                    {["WN", "SO", "BLIND", "ORIFICE", "RTJ", "ROTATING_NOZZLE"].map((k) => <option key={k} value={k}>{k}</option>)}
                  </select></div>
                <div className="field"><label>Gasket Batch</label><input dir="ltr" value={joint.gasketBatchNo} onChange={(e) => setJoint({ ...joint, gasketBatchNo: e.target.value })} /></div>
                <div className="field"><label>Bolt Batch</label><input dir="ltr" value={joint.boltBatchNo} onChange={(e) => setJoint({ ...joint, boltBatchNo: e.target.value })} /></div>
              </div>
              <button type="submit" className="btn" style={{ marginTop: 8 }}>{t("w3.flg.addJoint")}</button>
            </form>
          </Fold>

          <Fold title={t("w3.flg.addTool")}>
            <form onSubmit={(e) => {
              e.preventDefault();
              post({ kind: "tool-upsert", ...tool, rangeMinNm: Number(tool.rangeMinNm), rangeMaxNm: Number(tool.rangeMaxNm) },
                () => setTool({ ...tool, toolSerial: "", certNo: "" }));
            }}>
              <div className="grid3">
                <div className="field"><label>Tool Serial</label><input dir="ltr" value={tool.toolSerial} onChange={(e) => setTool({ ...tool, toolSerial: e.target.value })} required /></div>
                <div className="field"><label>Kind</label>
                  <select value={tool.toolKind} onChange={(e) => setTool({ ...tool, toolKind: e.target.value })}>
                    <option value="torque_wrench">Torque Wrench</option>
                    <option value="hydraulic_tensioner">Hydraulic Tensioner</option>
                    <option value="ultrasonic">Ultrasonic</option>
                  </select></div>
                <div className="field"><label>Cal Cert No</label><input dir="ltr" value={tool.certNo} onChange={(e) => setTool({ ...tool, certNo: e.target.value })} required /></div>
                <div className="field"><label>Calibrated On</label><input type="date" value={tool.calibratedOn} onChange={(e) => setTool({ ...tool, calibratedOn: e.target.value })} required /></div>
                <div className="field"><label>Expires On</label><input type="date" value={tool.expiresOn} onChange={(e) => setTool({ ...tool, expiresOn: e.target.value })} required /></div>
              </div>
              <button type="submit" className="btn" style={{ marginTop: 8 }}>{t("w3.flg.addTool")}</button>
            </form>
          </Fold>

          <Fold title={t("w3.flg.stepFold")}>
            <form onSubmit={(e) => {
              e.preventDefault();
              post({
                kind: "flange-step",
                ...step,
                lateralMm: Number(step.lateralMm), parallelismMm: Number(step.parallelismMm),
                rotationalMm: Number(step.rotationalMm), gapMm: Number(step.gapMm),
                dialIndicatorMm: Number(step.dialIndicatorMm),
                kFactor: Number(step.kFactor), targetTorqueNm: Number(step.targetTorqueNm),
                toolId: step.toolId || null,
              });
            }}>
              <div className="grid3">
                <div className="field"><label>{t("w3.flg.jointId")}</label>
                  <select value={step.flangeId} onChange={(e) => setStep({ ...step, flangeId: e.target.value })} required>
                    <option value="">—</option>
                    {flanges.map((f) => <option key={f.flange_id} value={f.flange_id}>{f.flange_joint_id} ({f.stage})</option>)}
                  </select></div>
                <div className="field"><label>{t("w3.flg.stage")}</label>
                  <select value={step.stageAfter} onChange={(e) => setStep({ ...step, stageAfter: e.target.value })}>
                    <option value="face_inspected">face_inspected</option>
                    <option value="gasket_installed">gasket_installed</option>
                    <option value="torqued">torqued</option>
                    <option value="reinstated">reinstated</option>
                  </select></div>
                <div className="field"><label>Date</label><input type="date" value={step.performedOn} onChange={(e) => setStep({ ...step, performedOn: e.target.value })} required /></div>
                {(step.stageAfter === "torqued" || step.stageAfter === "reinstated") && (
                  <>
                    <div className="field"><label>Calibrated Tool</label>
                      <select value={step.toolId} onChange={(e) => setStep({ ...step, toolId: e.target.value })} required>
                        <option value="">—</option>
                        {tools.map((tl) => <option key={tl.id} value={tl.id}>{tl.tool_serial} (exp {String(tl.expires_on).slice(0, 10)})</option>)}
                      </select></div>
                    <div className="field"><label>Torque (N·m)</label><input type="number" value={step.targetTorqueNm} onChange={(e) => setStep({ ...step, targetTorqueNm: e.target.value })} /></div>
                    <div className="field"><label>New Perm Gasket Batch</label><input dir="ltr" value={step.newPermanentGasketBatch} onChange={(e) => setStep({ ...step, newPermanentGasketBatch: e.target.value, newPermanentGasketUsed: !!e.target.value })} /></div>
                  </>
                )}
              </div>
              <button type="submit" className="btn" style={{ marginTop: 8 }}>{t("w3.flg.stepFold")}</button>
            </form>
          </Fold>
        </div>
      )}
    </div>
  );
}
