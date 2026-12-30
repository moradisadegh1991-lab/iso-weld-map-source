"use client";
import { useEffect, useState } from "react";
import { usePlatform } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import TableKit from "../ui/TableKit";
import IfcGateAndStandardsPanel from "./IfcGateAndStandardsPanel";
import HybridRoutingPanel from "./HybridRoutingPanel";

/**
 * Native PCF / IDF Isometric Importer (PR-2.2).
 *
 * All parsing, run-scope enforcement, revision diffing, and Rework Alarm
 * detection run strictly on the backend (`GET/POST /api/piping/pcf`).
 */
export default function PcfImportPanel({ projectId: propProjectId = null, onCommitted = null }) {
  const platform = usePlatform();
  const projectId = propProjectId || platform.projectId;
  const call = platform.call;
  const { t, num, dateTime } = usePrefs();

  const [files, setFiles] = useState([]); // [{ name, text }]
  const [subsystemId, setSubsystemId] = useState("");
  const [approve, setApprove] = useState(true);
  const [subsystems, setSubsystems] = useState([]);
  const [imports, setImports] = useState([]);
  const [previews, setPreviews] = useState([]);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(null);

  const loadMeta = async () => {
    if (!projectId) return;
    try {
      const r = await call(`/api/piping/pcf?projectId=${projectId}`);
      setImports(r.imports || []);
      setSubsystems(r.subsystems || []);
    } catch { /* non-blocking */ }
  };

  useEffect(() => { loadMeta(); }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function onPickFiles(e) {
    const picked = [...(e.target.files || [])];
    setPreviews([]);
    setErr(null);
    setOk(null);
    const loaded = [];
    for (const f of picked) {
      loaded.push({ name: f.name, text: await f.text() });
    }
    setFiles(loaded);
  }

  async function runPreview() {
    if (!projectId || !files.length) return;
    setBusy("preview");
    setErr(null);
    setOk(null);
    try {
      const out = [];
      for (const f of files) {
        const res = await call("/api/piping/pcf", {
          method: "POST",
          body: JSON.stringify({ projectId, dryRun: true, pcfText: f.text }),
        });
        out.push({ fileName: f.name, pcfText: f.text, ...res });
      }
      setPreviews(out);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  async function runCommit() {
    if (!projectId || !previews.length) return;
    if (!window.confirm(t("nat.pcf.confirmAsk", { files: num(previews.length) }))) return;
    setBusy("commit");
    setErr(null);
    setOk(null);
    try {
      const results = [];
      for (const p of previews) {
        const r = await call("/api/piping/pcf", {
          method: "POST",
          body: JSON.stringify({
            projectId,
            dryRun: false,
            pcfText: p.pcfText,
            docNo: p.docNo,
            revision: p.revision,
            subsystemId: subsystemId || null,
            approve,
          }),
        });
        results.push(r);
      }
      setOk(t("nat.pcf.done", { n: num(results.length) }));
      setPreviews([]);
      setFiles([]);
      await loadMeta();
      onCommitted?.(results);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  const totalAlarms = previews.reduce((a, p) => a + (p.diff?.reworkAlarms?.length || 0), 0);

  return (
    <div className="card" data-pcf-panel style={{ marginTop: 12 }}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <div>
          <h2 style={{ margin: 0 }}>{t("nat.pcf.title")}</h2>
          <p className="sm muted" style={{ margin: "2px 0 0" }}>{t("nat.pcf.sub")}</p>
        </div>
        <span className="pill ok">Native PCF/IDF</span>
      </div>

      {err && <p className="err" role="alert">{err}</p>}
      {ok && <p className="okmsg" role="status">{ok}</p>}

      <div className="grid2" style={{ marginBottom: 10 }}>
        <div className="field">
          <label htmlFor="pcf-file-input">{t("nat.pcf.files")}</label>
          <input id="pcf-file-input" type="file" multiple accept=".pcf,.idf,.txt" onChange={onPickFiles} />
          {files.length > 0 && <small className="mono muted">{files.map((f) => f.name).join(", ")}</small>}
        </div>
        <div className="field">
          <label htmlFor="pcf-subsystem">{t("nat.pcf.subsystem")}</label>
          <select id="pcf-subsystem" value={subsystemId} onChange={(e) => setSubsystemId(e.target.value)}>
            <option value="">—</option>
            {subsystems.map((s) => <option key={s.id} value={s.id}>{s.code} — {s.name}</option>)}
          </select>
        </div>
      </div>

      <label className="sm" style={{ display: "inline-flex", gap: 6, alignItems: "center", marginBottom: 10 }}>
        <input type="checkbox" checked={approve} onChange={(e) => setApprove(e.target.checked)} />
        {t("nat.pcf.approve")}
      </label>

      <div className="row" style={{ gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        <button type="button" className="btn" disabled={!files.length || !!busy} onClick={runPreview} data-pcf-preview>
          {t("nat.pcf.previewBtn")}
        </button>
        {previews.length > 0 && (
          <button type="button" className="btn" disabled={!!busy} onClick={runCommit} data-pcf-commit>
            {t("nat.pcf.commitBtn")}
          </button>
        )}
      </div>

      {previews.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 14 }}>
          {previews.some((p) => (p.diff?.preservedWelds?.length || 0) > 0) && (
            <p className="pill ok" style={{ alignSelf: "flex-start" }}>
              {t("w3.geom.preserved", { n: num(previews.reduce((a, p) => a + (p.diff?.preservedWelds?.length || 0), 0)) })}
            </p>
          )}
          {previews.some((p) => (p.geometryChecks?.findings?.length || 0) > 0) ? (
            <div className="card" style={{ borderColor: "var(--warn)" }}>
              <b>{t("w3.geom.issues", { n: num(previews.reduce((a, p) => a + (p.geometryChecks?.findings?.length || 0), 0)) })}</b>
              <ul className="sm" style={{ margin: "6px 0 0", paddingInlineStart: 18 }}>
                {previews.flatMap((p) => (p.geometryChecks?.findings || []).map((f, i) => (
                  <li key={`${p.docNo}-g-${i}`}>
                    <span className="mono">{p.docNo} · {f.clause}</span> — {f.message}
                  </li>
                )))}
              </ul>
            </div>
          ) : (
            <p className="pill ok" style={{ alignSelf: "flex-start" }}>{t("w3.geom.clean")}</p>
          )}
          {totalAlarms > 0 ? (
            <div className="card" style={{ borderColor: "var(--bad)" }}>
              <b style={{ color: "var(--bad)" }}>{t("nat.pcf.reworkAlarm", { n: num(totalAlarms) })}</b>
              <ul className="sm" style={{ margin: "6px 0 0", paddingInlineStart: 18 }}>
                {previews.flatMap((p) => (p.diff?.reworkAlarms || []).map((a, i) => (
                  <li key={`${p.docNo}-${i}`} style={{ color: "var(--bad)" }}>
                    <span className="mono">{p.docNo} · {a.weldNo}</span> — {a.reason}
                  </li>
                )))}
              </ul>
            </div>
          ) : (
            <p className="pill ok" style={{ alignSelf: "flex-start" }}>{t("nat.pcf.noAlarm")}</p>
          )}

          <TableKit name="pcf-preview">
            <table className="dtable">
              <thead>
                <tr>
                  <th>{t("nat.col.doc")}</th>
                  <th>{t("nat.col.line")}</th>
                  <th>{t("nat.col.spools")}</th>
                  <th>{t("nat.col.welds")}</th>
                  <th>{t("nat.col.diff")}</th>
                  <th>{t("nat.col.source")}</th>
                </tr>
              </thead>
              <tbody>
                {previews.map((p) => (
                  <tr key={p.fileName}>
                    <td className="mono">{p.docNo} · R{p.revision}</td>
                    <td className="mono">{p.header?.pipelineReference || "—"}</td>
                    <td className="mono">{num(p.spools?.length || 0)}</td>
                    <td className="mono">{num(p.welds?.length || 0)}</td>
                    <td className="sm">
                      +{num(p.diff?.addedWelds?.length || 0)} / -{num(p.diff?.removedWelds?.length || 0)} / ={num(p.diff?.unchangedWelds?.length || 0)}
                      {(p.diff?.reworkAlarms?.length || 0) > 0 && (
                        <span className="pill bad" style={{ marginInlineStart: 6 }}>! {num(p.diff.reworkAlarms.length)}</span>
                      )}
                    </td>
                    <td><span className="pill ok">{p.extractionSource}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableKit>
        </div>
      )}

      <div style={{ borderTop: "1px solid var(--rule)", paddingTop: 10 }}>
        <h3 style={{ margin: "0 0 6px" }}>{t("nat.pcf.recent")}</h3>
        {imports.length === 0 ? (
          <p className="empty-note">{t("nat.pcf.empty")}</p>
        ) : (
          <TableKit name="pcf-imports-history">
            <table className="dtable">
              <thead>
                <tr>
                  <th>{t("xer.col.time")}</th>
                  <th>{t("nat.col.doc")}</th>
                  <th>{t("nat.col.line")}</th>
                  <th>{t("nat.col.spools")}</th>
                  <th>{t("nat.col.welds")}</th>
                  <th>{t("nat.col.source")}</th>
                </tr>
              </thead>
              <tbody>
                {imports.map((r) => (
                  <tr key={r.run_id}>
                    <td className="sm">{dateTime(r.created_at)}</td>
                    <td className="mono">{r.doc_no} · R{r.revision}</td>
                    <td className="mono">{r.line_no || "—"}</td>
                    <td className="mono">{num(r.spool_count)}</td>
                    <td className="mono">{num(r.weld_count)}</td>
                    <td><span className="pill ok">{r.extractionSource}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableKit>
        )}
      </div>
      <IfcGateAndStandardsPanel projectId={projectId} />
      <HybridRoutingPanel projectId={projectId} />
    </div>
  );
}
