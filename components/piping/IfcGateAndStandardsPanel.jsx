"use client";
import { useEffect, useState } from "react";
import { usePlatform } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import { can, ACTIONS } from "../../lib/authz.mjs";
import TableKit from "../ui/TableKit";
import Fold from "../ui/Fold";

/**
 * Project Piping Standards Profile (IPS + NACE / ASME Base) &
 * 4-Way IFC Pre-Release Gate (P&ID, Line List, IPS-E-PI-221 Class, Stress/GA).
 */
export default function IfcGateAndStandardsPanel({ projectId: propProjectId = null }) {
  const platform = usePlatform();
  const projectId = propProjectId || platform.projectId;
  const { role, call } = platform;
  const { t, num } = usePrefs();

  const mayManage = can({ role }, ACTIONS.MANAGE_PROJECT);
  const mayApprove = can({ role }, ACTIONS.APPROVE_EXTRACTION);

  const [std, setStd] = useState(null);
  const [checklists, setChecklists] = useState([]);
  const [drafts, setDrafts] = useState({});
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(null);

  const load = async () => {
    if (!projectId) return;
    try {
      const r = await call(`/api/piping/standards?projectId=${projectId}`);
      setStd(r.standards || null);
      const list = r.checklists || [];
      setChecklists(list);
      const next = {};
      for (const row of list) {
        next[row.document_id] = {
          pidChecked: !!row.pid_checked,
          pidRef: row.pid_ref || "",
          lineListChecked: !!row.line_list_checked,
          lineListRef: row.line_list_ref || "",
          pipingClassChecked: !!row.piping_class_checked,
          pipingClassRef: row.piping_class_ref || "",
          stressGaChecked: !!row.stress_ga_checked,
          stressGaRef: row.stress_ga_ref || "",
        };
      }
      setDrafts(next);
    } catch (e) {
      setErr(e.message);
    }
  };

  useEffect(() => { load(); }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function saveStandards(e) {
    e.preventDefault();
    if (!projectId || !std) return;
    setBusy("std"); setErr(null); setOk(null);
    try {
      await call("/api/piping/standards", {
        method: "POST",
        body: JSON.stringify({ projectId, kind: "standards", standards: std }),
      });
      setOk(t("w3.std.saved"));
      await load();
    } catch (ex) { setErr(ex.message); } finally { setBusy(""); }
  }

  async function saveIfc(docId) {
    const d = drafts[docId];
    if (!projectId || !d) return;
    setBusy(`save:${docId}`); setErr(null); setOk(null);
    try {
      await call("/api/piping/standards", {
        method: "POST",
        body: JSON.stringify({ projectId, kind: "ifc-check", documentId: docId, ...d }),
      });
      await load();
    } catch (ex) { setErr(ex.message); } finally { setBusy(""); }
  }

  async function releaseIfc(docId) {
    if (!projectId) return;
    setBusy(`rel:${docId}`); setErr(null); setOk(null);
    try {
      await call("/api/piping/standards", {
        method: "POST",
        body: JSON.stringify({ projectId, kind: "ifc-release", documentId: docId }),
      });
      await load();
    } catch (ex) { setErr(ex.message); } finally { setBusy(""); }
  }

  const upd = (docId, key, val) => setDrafts((m) => ({ ...m, [docId]: { ...(m[docId] || {}), [key]: val } }));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
      {err && <p className="err" role="alert">{err}</p>}
      {ok && <p className="okmsg" role="status">{ok}</p>}

      {std && (
        <div className="card">
          <Fold title={`${t("w3.std.title")} — ${std.profile_code}`}>
            <p className="sm muted">{t("w3.std.sub")}</p>
            <form onSubmit={saveStandards}>
              <div className="grid3" style={{ gap: 10 }}>
                <div className="field">
                  <label>{t("w3.std.profile")}</label>
                  <select value={std.profile_code} disabled={!mayManage}
                    onChange={(e) => setStd({ ...std, profile_code: e.target.value })}>
                    <option value="IPS_NACE">IPS + NACE (Iran Petrochemical)</option>
                    <option value="ASME_BASE">ASME B31.3 Base</option>
                    <option value="CUSTOM">CUSTOM</option>
                  </select>
                </div>
                <div className="field">
                  <label>{t("w3.std.hydroHold")}</label>
                  <input type="number" min={10} disabled={!mayManage} value={std.hydro_hold_min}
                    onChange={(e) => setStd({ ...std, hydro_hold_min: Number(e.target.value) })} />
                </div>
                <div className="field">
                  <label>{t("w3.std.normalRt")}</label>
                  <input type="number" min={5} max={100} disabled={!mayManage} value={std.normal_rt_pct}
                    onChange={(e) => setStd({ ...std, normal_rt_pct: Number(e.target.value) })} />
                </div>
                <div className="field">
                  <label>{t("w3.std.catMRt")}</label>
                  <input type="number" min={20} max={100} disabled={!mayManage} value={std.category_m_rt_pct}
                    onChange={(e) => setStd({ ...std, category_m_rt_pct: Number(e.target.value) })} />
                </div>
                <div className="field">
                  <label>{t("w3.std.chloride")}</label>
                  <input type="number" min={1} disabled={!mayManage} value={std.austenitic_chloride_max_ppm}
                    onChange={(e) => setStd({ ...std, austenitic_chloride_max_ppm: Number(e.target.value) })} />
                </div>
                <div className="field">
                  <label>{t("w3.std.minSpacing")}</label>
                  <input type="number" min={25} disabled={!mayManage} value={std.min_weld_spacing_mm}
                    onChange={(e) => setStd({ ...std, min_weld_spacing_mm: Number(e.target.value) })} />
                </div>
                <div className="field">
                  <label>{t("w3.std.alloySpacing")}</label>
                  <input type="number" min={50} disabled={!mayManage} value={std.alloy_weld_spacing_mm}
                    onChange={(e) => setStd({ ...std, alloy_weld_spacing_mm: Number(e.target.value) })} />
                </div>
                <div className="field">
                  <label>{t("w3.std.swGap")}</label>
                  <input type="number" step="0.1" min={0.5} disabled={!mayManage} value={std.socket_weld_gap_mm}
                    onChange={(e) => setStd({ ...std, socket_weld_gap_mm: Number(e.target.value) })} />
                </div>
                <div className="field">
                  <label>{t("w3.std.ffwTrim")}</label>
                  <input type="number" min={50} max={150} disabled={!mayManage} value={std.field_trim_allowance_mm}
                    onChange={(e) => setStd({ ...std, field_trim_allowance_mm: Number(e.target.value) })} />
                </div>
                <div className="field">
                  <label>{t("w3.std.sourHrc")}</label>
                  <input type="number" step="0.5" min={10} disabled={!mayManage} value={std.sour_max_hrc}
                    onChange={(e) => setStd({ ...std, sour_max_hrc: Number(e.target.value) })} />
                </div>
              </div>
              {mayManage && (
                <button type="submit" className="btn" style={{ marginTop: 10 }} disabled={busy === "std"}>
                  {t("w3.std.saveBtn")}
                </button>
              )}
            </form>
          </Fold>
        </div>
      )}

      <div className="card">
        <h2>{t("w3.ifc.title")}</h2>
        <p className="sm muted">{t("w3.ifc.sub")}</p>
        {checklists.length === 0 ? (
          <p className="empty-note">{t("w3.ifc.empty")}</p>
        ) : (
          <TableKit name="ifc-gate">
            <table className="dtable">
              <thead>
                <tr>
                  <th>{t("nat.col.doc")}</th>
                  <th>{t("w3.ifc.pid")}</th>
                  <th>{t("w3.ifc.lineList")}</th>
                  <th>{t("w3.ifc.class")}</th>
                  <th>{t("w3.ifc.stress")}</th>
                  <th>{t("w3.ifc.status")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {checklists.map((row) => {
                  const d = drafts[row.document_id] || {};
                  const locked = !!row.released_for_shop;
                  const ready = !!(d.pidChecked && d.lineListChecked && d.pipingClassChecked && d.stressGaChecked);
                  const missingCount = [d.pidChecked, d.lineListChecked, d.pipingClassChecked, d.stressGaChecked].filter((v) => !v).length;
                  return (
                    <tr key={row.document_id}>
                      <td className="mono">{row.doc_no} · R{row.revision} ({row.sheet_no})</td>
                      <td>
                        <input type="checkbox" disabled={locked || !mayApprove} checked={!!d.pidChecked}
                          onChange={(e) => upd(row.document_id, "pidChecked", e.target.checked)} />
                      </td>
                      <td>
                        <input type="checkbox" disabled={locked || !mayApprove} checked={!!d.lineListChecked}
                          onChange={(e) => upd(row.document_id, "lineListChecked", e.target.checked)} />
                      </td>
                      <td>
                        <input type="checkbox" disabled={locked || !mayApprove} checked={!!d.pipingClassChecked}
                          onChange={(e) => upd(row.document_id, "pipingClassChecked", e.target.checked)} />
                      </td>
                      <td>
                        <input type="checkbox" disabled={locked || !mayApprove} checked={!!d.stressGaChecked}
                          onChange={(e) => upd(row.document_id, "stressGaChecked", e.target.checked)} />
                      </td>
                      <td>
                        {locked ? <span className="pill ok">{t("w3.ifc.released")}</span>
                          : ready ? <span className="pill warn">{t("w3.ifc.ready")}</span>
                          : <span className="pill bad">{t("w3.ifc.blocked", { n: num(missingCount) })}</span>}
                      </td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        {!locked && mayApprove && (
                          <span style={{ display: "inline-flex", gap: 6 }}>
                            <button type="button" className="btn ghost" disabled={!!busy} onClick={() => saveIfc(row.document_id)}>
                              {t("w3.ifc.saveRow")}
                            </button>
                            <button type="button" className="btn" disabled={!row.gate?.ready || !!busy} onClick={() => releaseIfc(row.document_id)}>
                              {t("w3.ifc.releaseBtn")}
                            </button>
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableKit>
        )}
      </div>
    </div>
  );
}
