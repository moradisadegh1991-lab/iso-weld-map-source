"use client";
import { useState } from "react";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import { can, ACTIONS } from "../../lib/authz.mjs";
import TableKit from "../ui/TableKit";
import Fold from "../ui/Fold";

/**
 * PR-3.2: Deterministic Weld Repair Governance (R1/R2/C1) & Metallurgy Gates
 * (PWHT B31.3 Table 331.1.1, NACE MR0175 Hardness, API RP 578 PMI, Ferrite).
 */
export default function WeldingGovernancePanel({ welds = [], welders = [], onUpdated = null }) {
  const { projectId, role, call } = usePlatform();
  const { t, num } = usePrefs();
  const mayNdt = can({ role }, ACTIONS.RECORD_NDT);
  const { data, error, reload } = useProjectData((id) => `/api/piping/metallurgy?projectId=${id}`, []);

  const [msg, setMsg] = useState(null);
  const [ok, setOk] = useState(null);
  const [rep, setRep] = useState({
    weldUid: "", defectPass: "root", repairWelderId: "", clockFromHr: "3", clockToHr: "5",
    defectType: "", penaltyWeldsRequired: "2",
  });
  const [met, setMet] = useState({
    weldUid: "", gateType: "hardness", value: "", scale: "HRC", sourService: true,
    electrodeNiPct: "0.8", method: "XRF", result: "pass", reportNo: "",
    pwhtTempC: "620", pwhtSoakMin: "60", chartUri: "", ferritePct: "6.5",
  });

  async function submitRepair(e) {
    e.preventDefault();
    setMsg(null); setOk(null);
    try {
      await call("/api/piping/metallurgy", {
        method: "POST",
        body: JSON.stringify({
          projectId, kind: "repair-register",
          weldUid: rep.weldUid, defectPass: rep.defectPass,
          repairWelderId: rep.repairWelderId || null,
          clockFromHr: Number(rep.clockFromHr), clockToHr: Number(rep.clockToHr),
          defectType: rep.defectType || null,
          penaltyWeldsRequired: Number(rep.penaltyWeldsRequired || 0),
        }),
      });
      reload(); onUpdated?.();
    } catch (ex) { setMsg(ex.message); }
  }

  async function closeRepair(r) {
    setMsg(null); setOk(null);
    try {
      await call("/api/piping/metallurgy", {
        method: "POST",
        body: JSON.stringify({
          projectId, kind: "repair-close", repairId: r.id,
          reNdtAccepted: true, penaltyWeldsAccepted: r.penalty_welds_required, newFitupVerified: true,
        }),
      });
      reload(); onUpdated?.();
    } catch (ex) { setMsg(ex.message); }
  }

  async function submitMetallurgy(e) {
    e.preventDefault();
    setMsg(null); setOk(null);
    try {
      const payload = met.gateType === "pwht"
        ? { pNumber: "P-1", pwhtTempC: Number(met.pwhtTempC), pwhtSoakMin: Number(met.pwhtSoakMin), chartUri: met.chartUri, reportNo: met.reportNo, sourService: met.sourService }
        : met.gateType === "hardness"
          ? { value: Number(met.value), scale: met.scale, sourService: met.sourService, electrodeNiPct: Number(met.electrodeNiPct) }
          : met.gateType === "pmi"
            ? { method: met.method, result: met.result, reportNo: met.reportNo }
            : { ferritePct: Number(met.ferritePct), materialGroup: "AUSTENITIC_SS" };
      await call("/api/piping/metallurgy", {
        method: "POST",
        body: JSON.stringify({ projectId, kind: "metallurgy", weldUid: met.weldUid, gateType: met.gateType, payload }),
      });
      setOk(t("w3.met.saved"));
      reload(); onUpdated?.();
    } catch (ex) { setMsg(ex.message); }
  }

  const repairs = data?.repairs || [];

  return (
    <div className="card">
      <h2>{t("w3.rep.title")}</h2>
      <p className="sm muted">{t("w3.rep.sub")}</p>
      {(error || msg) && <p className="err" role="alert">{error || msg}</p>}
      {ok && <p className="okmsg" role="status">{ok}</p>}

      {repairs.length === 0 ? <p className="empty-note">{t("w3.rep.empty")}</p> : (
        <TableKit name="weld-repairs-w3">
          <table className="dtable">
            <thead>
              <tr>
                <th>{t("pi.weld")}</th>
                <th>{t("w3.rep.suffix")}</th>
                <th>{t("w3.rep.clock")}</th>
                <th>{t("w3.rep.resp")}</th>
                <th>{t("w3.rep.penalty")}</th>
                <th>{t("w3.rep.postPwht")}</th>
                <th>{t("w3.ifc.status")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {repairs.map((r) => (
                <tr key={r.id}>
                  <td className="mono">{r.weld_uid}</td>
                  <td className="mono"><span className={`pill ${r.repair_kind === "cutout" ? "bad" : "warn"}`}>{r.repair_suffix}</span></td>
                  <td className="mono">{r.clock_from_hr}–{r.clock_to_hr}</td>
                  <td className="mono sm">{r.responsible_stamp || "—"} ({r.defect_pass})</td>
                  <td className="mono">{num(r.penalty_welds_accepted)}/{num(r.penalty_welds_required)}</td>
                  <td>{r.triggered_post_pwht ? <span className="pill bad">PWHT</span> : "—"}</td>
                  <td><span className={`pill ${r.status === "closed" ? "ok" : "warn"}`}>{r.status}</span></td>
                  <td>
                    {mayNdt && r.status === "open" && (
                      <button type="button" className="btn ghost" onClick={() => closeRepair(r)}>{t("w3.rep.closeBtn")}</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableKit>
      )}

      {mayNdt && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
          <Fold title={t("w3.rep.register")}>
            <form onSubmit={submitRepair}>
              <div className="grid3">
                <div className="field">
                  <label>{t("pi.weld")}</label>
                  <select value={rep.weldUid} onChange={(e) => setRep({ ...rep, weldUid: e.target.value })} required>
                    <option value="">—</option>
                    {welds.map((w) => <option key={w.weld_uid} value={w.weld_uid}>{w.weld_no} ({w.line_no || "—"})</option>)}
                  </select>
                </div>
                <div className="field">
                  <label>{t("w3.wd.defectPass")}</label>
                  <select value={rep.defectPass} onChange={(e) => setRep({ ...rep, defectPass: e.target.value })}>
                    <option value="root">{t("w3.wd.passRoot")}</option>
                    <option value="fill_cap">{t("w3.wd.passFill")}</option>
                    <option value="full">{t("w3.wd.passFull")}</option>
                  </select>
                </div>
                <div className="field">
                  <label>{t("pi.welder")}</label>
                  <select value={rep.repairWelderId} onChange={(e) => setRep({ ...rep, repairWelderId: e.target.value })}>
                    <option value="">—</option>
                    {welders.map((w) => <option key={w.id} value={w.id}>{w.stamp_no} — {w.name}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label>{t("w3.rep.clockFrom")}</label>
                  <input type="number" step="0.5" min={0} max={12} value={rep.clockFromHr} onChange={(e) => setRep({ ...rep, clockFromHr: e.target.value })} required />
                </div>
                <div className="field">
                  <label>{t("w3.rep.clockTo")}</label>
                  <input type="number" step="0.5" min={0} max={12} value={rep.clockToHr} onChange={(e) => setRep({ ...rep, clockToHr: e.target.value })} required />
                </div>
                <div className="field">
                  <label>{t("w3.rep.penaltyReq")}</label>
                  <input type="number" min={0} value={rep.penaltyWeldsRequired} onChange={(e) => setRep({ ...rep, penaltyWeldsRequired: e.target.value })} />
                </div>
              </div>
              <button type="submit" className="btn" style={{ marginTop: 8 }}>{t("w3.rep.register")}</button>
            </form>
          </Fold>

          <Fold title={t("w3.met.fold")}>
            <form onSubmit={submitMetallurgy}>
              <div className="grid3">
                <div className="field">
                  <label>{t("pi.weld")}</label>
                  <select value={met.weldUid} onChange={(e) => setMet({ ...met, weldUid: e.target.value })} required>
                    <option value="">—</option>
                    {welds.map((w) => <option key={w.weld_uid} value={w.weld_uid}>{w.weld_no} ({w.line_no || "—"})</option>)}
                  </select>
                </div>
                <div className="field">
                  <label>{t("w3.met.gateType")}</label>
                  <select value={met.gateType} onChange={(e) => setMet({ ...met, gateType: e.target.value })}>
                    <option value="hardness">Hardness (NACE MR0175)</option>
                    <option value="pwht">PWHT (B31.3 331.1.1)</option>
                    <option value="pmi">PMI (API RP 578)</option>
                    <option value="ferrite">Ferrite (IPS-C-PI-240 / ISO 17781)</option>
                  </select>
                </div>
                {met.gateType === "hardness" && (
                  <div className="field">
                    <label>{t("w3.met.value")} (HRC)</label>
                    <input type="number" step="0.1" value={met.value} onChange={(e) => setMet({ ...met, value: e.target.value })} required />
                  </div>
                )}
                {met.gateType === "pwht" && (
                  <>
                    <div className="field"><label>Temp (°C)</label><input type="number" value={met.pwhtTempC} onChange={(e) => setMet({ ...met, pwhtTempC: e.target.value })} required /></div>
                    <div className="field"><label>Chart URI</label><input dir="ltr" value={met.chartUri} onChange={(e) => setMet({ ...met, chartUri: e.target.value })} required /></div>
                  </>
                )}
                {met.gateType === "pmi" && (
                  <div className="field"><label>PMI Report No</label><input dir="ltr" value={met.reportNo} onChange={(e) => setMet({ ...met, reportNo: e.target.value })} required /></div>
                )}
                {met.gateType === "ferrite" && (
                  <div className="field"><label>Ferrite (%)</label><input type="number" step="0.1" value={met.ferritePct} onChange={(e) => setMet({ ...met, ferritePct: e.target.value })} required /></div>
                )}
              </div>
              <button type="submit" className="btn" style={{ marginTop: 8 }}>{t("w3.met.saveBtn")}</button>
            </form>
          </Fold>
        </div>
      )}
    </div>
  );
}
