"use client";
import { useState } from "react";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import { can, ACTIONS } from "../../lib/authz.mjs";
import TableKit from "../ui/TableKit";
import Fold from "../ui/Fold";

/**
 * PR-3.2: Welding Consumables (Batch / Oven / Max-2 Re-Bake) &
 * Pipe Offcut Heat-Number Transfer Register (IPS-C-PI-240 §7.1.4).
 */
export default function ConsumablesOffcutsPanel({ lots = [] }) {
  const { projectId, role, call } = usePlatform();
  const { t, num } = usePrefs();
  const mayEdit = can({ role }, ACTIONS.ASSIGN_WELD);
  const { data, error, reload } = useProjectData((id) => `/api/piping/metallurgy?projectId=${id}`, []);

  const [msg, setMsg] = useState(null);
  const [batch, setBatch] = useState({ batchNo: "", classification: "E7018-1", heatNo: "", niPct: "0.5", bakeTempC: "350" });
  const [off, setOff] = useState({ offcutTag: "", sourceLotId: "", heatNo: "", pipingSpec: "", nps: "6", lengthMm: "1200", location: "" });

  async function saveBatch(e) {
    e.preventDefault(); setMsg(null);
    try {
      await call("/api/piping/metallurgy", {
        method: "POST",
        body: JSON.stringify({
          projectId, kind: "consumable-upsert", ...batch,
          niPct: batch.niPct ? Number(batch.niPct) : null, bakeTempC: Number(batch.bakeTempC),
        }),
      });
      setBatch({ batchNo: "", classification: "E7018-1", heatNo: "", niPct: "0.5", bakeTempC: "350" });
      reload();
    } catch (ex) { setMsg(ex.message); }
  }

  async function doRebake(b) {
    setMsg(null);
    try {
      await call("/api/piping/metallurgy", {
        method: "POST",
        body: JSON.stringify({ projectId, kind: "consumable-rebake", batchId: b.id, bakeTempC: Number(b.bake_temp_c || 350) }),
      });
      reload();
    } catch (ex) { setMsg(ex.message); reload(); }
  }

  async function saveOffcut(e) {
    e.preventDefault(); setMsg(null);
    try {
      await call("/api/piping/metallurgy", {
        method: "POST",
        body: JSON.stringify({
          projectId, kind: "offcut-register",
          ...off, sourceLotId: off.sourceLotId || null,
          nps: off.nps ? Number(off.nps) : null, lengthMm: Number(off.lengthMm),
        }),
      });
      setOff({ offcutTag: "", sourceLotId: "", heatNo: "", pipingSpec: "", nps: "6", lengthMm: "1200", location: "" });
      reload();
    } catch (ex) { setMsg(ex.message); }
  }

  const consumables = data?.consumables || [];
  const offcuts = data?.offcuts || [];

  return (
    <div className="card">
      <h2>{t("w3.cons.title")}</h2>
      <p className="sm muted">{t("w3.cons.sub")}</p>
      {(error || msg) && <p className="err" role="alert">{error || msg}</p>}

      {consumables.length === 0 ? <p className="empty-note">{t("w3.cons.empty")}</p> : (
        <TableKit name="consumables-oven">
          <table className="dtable">
            <thead>
              <tr>
                <th>{t("w3.cons.batch")}</th>
                <th>{t("w3.cons.class")}</th>
                <th>Heat</th>
                <th>{t("w3.cons.bakeTemp")}</th>
                <th>{t("w3.cons.rebakes")}</th>
                <th>{t("w3.ifc.status")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {consumables.map((b) => (
                <tr key={b.id}>
                  <td className="mono">{b.batch_no}</td>
                  <td className="mono">{b.classification}</td>
                  <td className="mono sm">{b.heat_no || "—"}</td>
                  <td className="mono">{b.bake_temp_c}°C</td>
                  <td className="mono"><span className={`pill ${b.rebake_count >= 2 ? "bad" : "ok"}`}>{num(b.rebake_count)}/2</span></td>
                  <td><span className={`pill ${b.status === "active" ? "ok" : "bad"}`}>{b.status}</span></td>
                  <td>
                    {mayEdit && b.status === "active" && (
                      <button type="button" className="btn ghost" onClick={() => doRebake(b)}>{t("w3.cons.rebakeBtn")}</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableKit>
      )}

      {mayEdit && (
        <Fold title={t("w3.cons.add")}>
          <form onSubmit={saveBatch}>
            <div className="grid3">
              <div className="field"><label>{t("w3.cons.batch")}</label><input dir="ltr" value={batch.batchNo} onChange={(e) => setBatch({ ...batch, batchNo: e.target.value })} required /></div>
              <div className="field"><label>{t("w3.cons.class")}</label><input dir="ltr" value={batch.classification} onChange={(e) => setBatch({ ...batch, classification: e.target.value })} required /></div>
              <div className="field"><label>Heat No</label><input dir="ltr" value={batch.heatNo} onChange={(e) => setBatch({ ...batch, heatNo: e.target.value })} /></div>
              <div className="field"><label>Ni (%)</label><input type="number" step="0.1" value={batch.niPct} onChange={(e) => setBatch({ ...batch, niPct: e.target.value })} /></div>
              <div className="field"><label>{t("w3.cons.bakeTemp")}</label><input type="number" value={batch.bakeTempC} onChange={(e) => setBatch({ ...batch, bakeTempC: e.target.value })} required /></div>
            </div>
            <button type="submit" className="btn" style={{ marginTop: 8 }}>{t("w3.cons.add")}</button>
          </form>
        </Fold>
      )}

      <div style={{ borderTop: "1px solid var(--rule)", marginTop: 14, paddingTop: 12 }}>
        <h3>{t("w3.off.title")}</h3>
        {offcuts.length === 0 ? <p className="empty-note">{t("w3.off.empty")}</p> : (
          <TableKit name="pipe-offcuts">
            <table className="dtable">
              <thead>
                <tr>
                  <th>{t("w3.off.tag")}</th>
                  <th>Heat</th>
                  <th>NPS</th>
                  <th>{t("w3.off.len")}</th>
                  <th>{t("w3.ifc.status")}</th>
                </tr>
              </thead>
              <tbody>
                {offcuts.map((o) => (
                  <tr key={o.id}>
                    <td className="mono">{o.offcut_tag}</td>
                    <td className="mono">{o.heat_no}</td>
                    <td className="mono">{o.nps ? `${o.nps}"` : "—"}</td>
                    <td className="mono">{num(o.length_mm)} mm</td>
                    <td><span className="pill ok">{o.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableKit>
        )}
        {mayEdit && (
          <Fold title={t("w3.off.add")}>
            <form onSubmit={saveOffcut}>
              <div className="grid3">
                <div className="field"><label>{t("w3.off.tag")}</label><input dir="ltr" value={off.offcutTag} onChange={(e) => setOff({ ...off, offcutTag: e.target.value })} required /></div>
                <div className="field">
                  <label>Source Lot</label>
                  <select value={off.sourceLotId} onChange={(e) => setOff({ ...off, sourceLotId: e.target.value })}>
                    <option value="">—</option>
                    {lots.map((l) => <option key={l.id} value={l.id}>{l.receipt_no || l.id} · {l.heat_no || "—"}</option>)}
                  </select>
                </div>
                <div className="field"><label>Heat No</label><input dir="ltr" value={off.heatNo} onChange={(e) => setOff({ ...off, heatNo: e.target.value })} /></div>
                <div className="field"><label>NPS</label><input type="number" step="0.5" value={off.nps} onChange={(e) => setOff({ ...off, nps: e.target.value })} /></div>
                <div className="field"><label>{t("w3.off.len")}</label><input type="number" value={off.lengthMm} onChange={(e) => setOff({ ...off, lengthMm: e.target.value })} required /></div>
              </div>
              <button type="submit" className="btn" style={{ marginTop: 8 }}>{t("w3.off.add")}</button>
            </form>
          </Fold>
        )}
      </div>
    </div>
  );
}
