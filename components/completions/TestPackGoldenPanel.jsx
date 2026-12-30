"use client";
import { useState } from "react";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import { can, ACTIONS } from "../../lib/authz.mjs";
import TableKit from "../ui/TableKit";
import Fold from "../ui/Fold";

/**
 * PR-3.4: Blind/Spade List, Reinstatement Hard Gate, ASME B31.3 §345.2.3(c)
 * Golden Weld Protocol (17-step Travel Sheet), Steam Blowing (DF > 1.4) & N2 Preservation.
 */
export default function TestPackGoldenPanel({ onUpdated = null }) {
  const { projectId, role, call } = usePlatform();
  const { t, num } = usePrefs();
  const mayRec = can({ role }, ACTIONS.RECORD_COMPLETIONS);
  const maySign = can({ role }, ACTIONS.SIGN_MC);
  const { data, error, reload } = useProjectData((id) => `/api/completions/golden?projectId=${id}`, []);

  const [msg, setMsg] = useState(null);
  const [ok, setOk] = useState(null);
  const today = new Date().toISOString().slice(0, 10);
  const [blind, setBlind] = useState({ packageId: "", blindTag: "", kind: "spade", locationDesc: "", installedOn: today });
  const [gw, setGw] = useState({ weldUid: "", subsystemId: "", justification: "", pipeOdMm: "168.3", wallThicknessMm: "11", distanceToNextGoldenMm: "1500", internalMisalignmentMm: "1.2" });
  const [cl, setCl] = useState({ subsystemId: "", kind: "steam_blowing", inspectedOn: today, disturbanceFactor: "1.6", targetPlateAccepted: true, targetPlateReportNo: "", dewPointC: "-45", blindMaterial: "Carbon Steel", blindThicknessMm: "6", plasticCapsAbsent: true });

  async function post(body, cb) {
    setMsg(null); setOk(null);
    try {
      await call("/api/completions/golden", { method: "POST", body: JSON.stringify({ projectId, ...body }) });
      setOk(t("w3.gw.saved"));
      reload(); onUpdated?.(); cb?.();
    } catch (e) { setMsg(e.message); }
  }

  const blinds = data?.blinds || [];
  const goldenWelds = data?.goldenWelds || [];
  const cleaning = data?.cleaning || [];
  const packs = data?.testPackages || [];
  const subs = data?.subsystems || [];

  async function exportPack(format) {
    if (!projectId) return;
    setMsg(null);
    try {
      const sampleModel = {
        lineNo: packs[0]?.pack_no || "TP-001",
        pipingSpec: "A1A",
        nodes: [{ id: "N0", E: 0, N: 0, EL: 3000 }, { id: "N1", E: 3000, N: 0, EL: 3000 }],
        edges: [{ id: "SEG-1", from: "N0", to: "N1", spoolNo: `${packs[0]?.pack_no || "TP-001"}-SP01`, nps: 6 }],
      };
      const res = await fetch("/api/piping/export", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId, format, model: sampleModel, lineNo: sampleModel.lineNo, subsystemCode: subs[0]?.code || "SYS-01" }),
      });
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${sampleModel.lineNo}.${format === "ifc43" ? "ifc" : format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) { setMsg(e.message); }
  }

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <div>
          <h2 style={{ margin: 0 }}>{t("w3.gw.title")}</h2>
          <p className="sm muted" style={{ margin: "2px 0 0" }}>{t("w3.gw.sub")}</p>
        </div>
        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
          <button type="button" className="btn ghost sm" onClick={() => exportPack("pcf")}>{t("w4.v3d.exportPcf")}</button>
          <button type="button" className="btn ghost sm" onClick={() => exportPack("glb")}>{t("w4.v3d.exportGlb")}</button>
          <button type="button" className="btn ghost sm" onClick={() => exportPack("ifc43")}>{t("w4.v3d.exportIfc")}</button>
        </div>
      </div>
      {(error || msg) && <p className="err" role="alert">{error || msg}</p>}
      {ok && <p className="okmsg" role="status">{ok}</p>}

      <h3>{t("w3.gw.blinds")}</h3>
      {blinds.length > 0 && (
        <TableKit name="blinds-list-w3">
          <table className="dtable">
            <thead>
              <tr><th>Test Pack</th><th>Blind Tag</th><th>Kind</th><th>Installed</th><th>Status</th><th /></tr>
            </thead>
            <tbody>
              {blinds.map((b) => (
                <tr key={b.id}>
                  <td className="mono">{b.pack_no}</td>
                  <td className="mono">{b.blind_tag}</td>
                  <td className="sm">{b.kind}</td>
                  <td className="mono sm">{String(b.installed_on).slice(0, 10)}</td>
                  <td><span className={`pill ${b.status === "removed" ? "ok" : "bad"}`}>{b.status}</span></td>
                  <td>
                    {mayRec && b.status === "installed" && (
                      <button type="button" className="btn ghost" onClick={() => post({ kind: "blind-remove", blindId: b.id, removedOn: today })}>
                        {t("w3.gw.removeBlind")}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableKit>
      )}
      {mayRec && (
        <Fold title={t("w3.gw.installBlind")}>
          <form onSubmit={(e) => { e.preventDefault(); post({ kind: "blind-install", ...blind }, () => setBlind({ ...blind, blindTag: "" })); }}>
            <div className="grid3">
              <div className="field"><label>Test Pack</label>
                <select value={blind.packageId} onChange={(e) => setBlind({ ...blind, packageId: e.target.value })} required>
                  <option value="">—</option>
                  {packs.map((p) => <option key={p.id} value={p.id}>{p.pack_no}</option>)}
                </select></div>
              <div className="field"><label>Blind Tag</label><input dir="ltr" value={blind.blindTag} onChange={(e) => setBlind({ ...blind, blindTag: e.target.value })} required /></div>
              <div className="field"><label>Kind</label>
                <select value={blind.kind} onChange={(e) => setBlind({ ...blind, kind: e.target.value })}>
                  {["spade", "spectacle_blind", "blind_flange", "temporary_plug"].map((k) => <option key={k} value={k}>{k}</option>)}
                </select></div>
            </div>
            <button type="submit" className="btn" style={{ marginTop: 8 }}>{t("w3.gw.installBlind")}</button>
          </form>
        </Fold>
      )}

      <div style={{ borderTop: "1px solid var(--rule)", marginTop: 14, paddingTop: 12 }}>
        <h3>{t("w3.gw.goldenList")}</h3>
        {goldenWelds.length > 0 && (
          <TableKit name="golden-welds-w3">
            <table className="dtable">
              <thead>
                <tr><th>Weld UID</th><th>Subsystem</th><th>Travel Sheet</th><th>NDT (Root/RT/Final)</th><th>Status</th><th /></tr>
              </thead>
              <tbody>
                {goldenWelds.map((g) => (
                  <tr key={g.id}>
                    <td className="mono">{g.weld_uid}</td>
                    <td className="mono sm">{g.subsystem_code || "—"}</td>
                    <td className="mono">{num(g.travel_steps_completed)}/17</td>
                    <td className="mono sm">{g.root_mt_pt_passed ? "✓" : "✗"} / {g.final_rt_ut_passed ? "✓" : "✗"} / {g.final_mt_pt_passed ? "✓" : "✗"}</td>
                    <td><span className={`pill ${g.status === "accepted" ? "ok" : "warn"}`}>{g.status}</span></td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      {maySign && !g.chief_inspector_signed_at && (
                        <button type="button" className="btn ghost" onClick={() => post({ kind: "golden-preapprove", goldenId: g.id, roleSlot: "chief_inspector" })}>Chief Insp</button>
                      )}
                      {maySign && !g.designer_signed_at && (
                        <button type="button" className="btn ghost" onClick={() => post({ kind: "golden-preapprove", goldenId: g.id, roleSlot: "designer" })}>Designer</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableKit>
        )}
        {mayRec && (
          <Fold title={t("w3.gw.addGolden")}>
            <form onSubmit={(e) => {
              e.preventDefault();
              post({
                kind: "golden-create", ...gw, subsystemId: gw.subsystemId || null,
                straightToStraight: true,
                pipeOdMm: Number(gw.pipeOdMm), wallThicknessMm: Number(gw.wallThicknessMm),
                distanceToNextGoldenMm: Number(gw.distanceToNextGoldenMm), internalMisalignmentMm: Number(gw.internalMisalignmentMm),
              }, () => setGw({ ...gw, weldUid: "", justification: "" }));
            }}>
              <div className="grid3">
                <div className="field"><label>Weld UID</label><input dir="ltr" value={gw.weldUid} onChange={(e) => setGw({ ...gw, weldUid: e.target.value })} required /></div>
                <div className="field"><label>Subsystem</label>
                  <select value={gw.subsystemId} onChange={(e) => setGw({ ...gw, subsystemId: e.target.value })}>
                    <option value="">—</option>
                    {subs.map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}
                  </select></div>
                <div className="field"><label>Justification (§345.2.3(c))</label><input value={gw.justification} onChange={(e) => setGw({ ...gw, justification: e.target.value })} required /></div>
              </div>
              <button type="submit" className="btn" style={{ marginTop: 8 }}>{t("w3.gw.addGolden")}</button>
            </form>
          </Fold>
        )}
      </div>

      <div style={{ borderTop: "1px solid var(--rule)", marginTop: 14, paddingTop: 12 }}>
        <h3>{t("w3.gw.cleanTitle")}</h3>
        {cleaning.length > 0 && (
          <TableKit name="cleaning-n2-w3">
            <table className="dtable">
              <thead><tr><th>Kind</th><th>Subsystem</th><th>Metric</th><th>Date</th><th>Verdict</th></tr></thead>
              <tbody>
                {cleaning.map((c) => (
                  <tr key={c.id}>
                    <td className="mono sm">{c.kind}</td>
                    <td className="mono sm">{c.subsystem_code || "—"}</td>
                    <td className="mono sm">{c.kind === "steam_blowing" ? `DF=${c.disturbance_factor}` : `Dew=${c.dew_point_c}°C · ${c.blind_thickness_mm}mm`}</td>
                    <td className="mono sm">{String(c.inspected_on).slice(0, 10)}</td>
                    <td><span className={`pill ${c.verdict === "pass" ? "ok" : "bad"}`}>{c.verdict}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableKit>
        )}
        {mayRec && (
          <Fold title={t("w3.gw.addClean")}>
            <form onSubmit={(e) => {
              e.preventDefault();
              post({
                kind: "cleaning-preservation", ...cl, subsystemId: cl.subsystemId || null,
                disturbanceFactor: cl.kind === "steam_blowing" ? Number(cl.disturbanceFactor) : null,
                dewPointC: cl.kind === "n2_preservation" ? Number(cl.dewPointC) : null,
                blindThicknessMm: cl.kind === "n2_preservation" ? Number(cl.blindThicknessMm) : null,
              });
            }}>
              <div className="grid3">
                <div className="field"><label>Kind</label>
                  <select value={cl.kind} onChange={(e) => setCl({ ...cl, kind: e.target.value })}>
                    <option value="steam_blowing">Steam Blowing (DF &gt; 1.4)</option>
                    <option value="n2_preservation">N2 Preservation (≤ -40°C)</option>
                  </select></div>
                <div className="field"><label>Subsystem</label>
                  <select value={cl.subsystemId} onChange={(e) => setCl({ ...cl, subsystemId: e.target.value })}>
                    <option value="">—</option>
                    {subs.map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}
                  </select></div>
                {cl.kind === "steam_blowing" ? (
                  <>
                    <div className="field"><label>Disturbance Factor (DF)</label><input type="number" step="0.05" value={cl.disturbanceFactor} onChange={(e) => setCl({ ...cl, disturbanceFactor: e.target.value })} /></div>
                    <div className="field"><label>Target Plate Report</label><input dir="ltr" value={cl.targetPlateReportNo} onChange={(e) => setCl({ ...cl, targetPlateReportNo: e.target.value })} required /></div>
                  </>
                ) : (
                  <>
                    <div className="field"><label>Dew Point (°C)</label><input type="number" step="0.5" value={cl.dewPointC} onChange={(e) => setCl({ ...cl, dewPointC: e.target.value })} /></div>
                    <div className="field"><label>Metallic Blind (mm)</label><input type="number" step="0.5" value={cl.blindThicknessMm} onChange={(e) => setCl({ ...cl, blindThicknessMm: e.target.value })} /></div>
                  </>
                )}
              </div>
              <button type="submit" className="btn" style={{ marginTop: 8 }}>{t("w3.gw.addClean")}</button>
            </form>
          </Fold>
        )}
      </div>
    </div>
  );
}
