"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePrefs } from "../../lib/client/prefs.mjs";
import TableKit from "../ui/TableKit";

/**
 * Primavera P6 (.xer) Import & Export Wizard (PR-2.1).
 *
 * All parsing, CPM float verification, and warning detection happen on the
 * backend (`POST /api/eps/xer` with `dryRun: true` for preview and `dryRun: false`
 * for commit). Zero engineering rules are duplicated in the browser.
 */
export default function XerWizard({ projectId, contractId, call, onImported, onClose }) {
  const { t, num, dateTime } = usePrefs();
  const [xerText, setXerText] = useState("");
  const [fileName, setFileName] = useState("");
  const [pmsCode, setPmsCode] = useState("");
  const [pmsTitle, setPmsTitle] = useState("");
  const [preview, setPreview] = useState(null);
  const [committed, setCommitted] = useState(null);
  const [history, setHistory] = useState([]);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState(null);

  const loadHistory = async () => {
    if (!projectId) return;
    try {
      const r = await call(`/api/eps/xer?projectId=${projectId}&history=1`);
      setHistory(r.history || []);
    } catch { /* non-blocking */ }
  };

  useEffect(() => { loadHistory(); }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function onPickFile(e) {
    const file = e.target.files?.[0];
    setPreview(null);
    setCommitted(null);
    setErr(null);
    if (!file) { setXerText(""); setFileName(""); return; }
    setFileName(file.name);
    const text = await file.text();
    setXerText(text);
  }

  async function runPreview() {
    if (!xerText) return;
    setBusy("preview");
    setErr(null);
    setCommitted(null);
    try {
      const r = await call("/api/eps/xer", {
        method: "POST",
        body: JSON.stringify({ projectId, contractId, dryRun: true, xerText }),
      });
      setPreview(r);
      if (!pmsCode && r.project?.shortName) setPmsCode(r.project.shortName);
      if (!pmsTitle && r.project?.title) setPmsTitle(r.project.title);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  async function runCommit() {
    if (!xerText || !preview) return;
    const code = (pmsCode || preview.project?.shortName || "P6IMP").trim();
    const okConfirm = window.confirm(
      t("xer.confirmAsk", {
        code,
        wbs: num(preview.counts?.wbs || 0),
        acts: num(preview.counts?.activities || 0),
        rels: num(preview.counts?.relations || 0),
      }),
    );
    if (!okConfirm) return;
    setBusy("commit");
    setErr(null);
    try {
      const r = await call("/api/eps/xer", {
        method: "POST",
        body: JSON.stringify({
          projectId,
          contractId,
          dryRun: false,
          xerText,
          pmsCode: code,
          pmsTitle: pmsTitle.trim() || preview.project?.title || null,
        }),
      });
      setCommitted(r);
      await loadHistory();
      onImported?.(r);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  const hasHardError = (preview?.warnings || []).some((w) => w.severity === "error");

  return (
    <div className="card" data-xer-wizard>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <div>
          <h2 style={{ margin: 0 }}>{t("xer.title")}</h2>
          <p className="sm muted" style={{ margin: "2px 0 0" }}>{t("xer.sub")}</p>
        </div>
        {onClose && <button type="button" className="btn ghost sm" onClick={onClose}>{t("ep.close")}</button>}
      </div>

      {err && <p className="err" role="alert">{err}</p>}

      {committed && (
        <div className="card" style={{ borderColor: "var(--ok)", marginBottom: 12 }}>
          <p className="okmsg" style={{ margin: "0 0 8px" }}>
            {t("xer.done", {
              code: committed.pms?.code || "",
              wbs: num(committed.counts?.wbs || 0),
              acts: num(committed.counts?.activities || 0),
              rels: num(committed.counts?.relations || 0),
              crit: num(committed.cpmSummary?.criticalCount || 0),
            })}
          </p>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <Link className="btn sm" href={`/eps/wbs?pms=${committed.pms?.id}`}>{t("xer.openWbs")}</Link>
            <Link className="btn sm" href={`/eps/activities?pms=${committed.pms?.id}`}>{t("xer.openActivities")}</Link>
            <Link className="btn ghost sm" href={`/eps/planning?pms=${committed.pms?.id}`}>{t("xer.openPlanning")}</Link>
            <a className="btn ghost sm" href={`/api/eps/xer?projectId=${projectId}&pmsId=${committed.pms?.id}`} download>{t("xer.exportBtn")}</a>
          </div>
        </div>
      )}

      <div className="grid2" style={{ marginBottom: 10 }}>
        <div className="field">
          <label htmlFor="xer-file-input">{t("xer.file")}</label>
          <input id="xer-file-input" type="file" accept=".xer,.txt" onChange={onPickFile} />
          {fileName && <small className="mono muted">{fileName}</small>}
        </div>
        <div className="field">
          <label htmlFor="xer-pms-code">{t("xer.pmsCode")}</label>
          <input id="xer-pms-code" dir="ltr" value={pmsCode} placeholder="P6-BL01" onChange={(e) => setPmsCode(e.target.value.toUpperCase())} />
        </div>
        <div className="field">
          <label htmlFor="xer-pms-title">{t("xer.pmsTitle")}</label>
          <input id="xer-pms-title" value={pmsTitle} onChange={(e) => setPmsTitle(e.target.value)} />
        </div>
      </div>

      <div className="row" style={{ gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        <button type="button" className="btn" disabled={!xerText || !!busy} onClick={runPreview} data-xer-preview>
          {busy === "preview" ? t("xer.busy") : t("xer.previewBtn")}
        </button>
        {preview && (
          <button type="button" className="btn" disabled={!!busy || hasHardError} onClick={runCommit} data-xer-commit>
            {busy === "commit" ? t("xer.busy") : t("xer.importBtn")}
          </button>
        )}
      </div>

      {preview && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 14 }}>
          <div className="kpis">
            <div className="kpi"><span className="v">{num(preview.counts?.wbs)}</span><span className="l">{t("xer.kpi.wbs")}</span></div>
            <div className="kpi"><span className="v">{num(preview.counts?.activities)}</span><span className="l">{t("xer.kpi.acts")}</span></div>
            <div className="kpi"><span className="v">{num(preview.counts?.relations)}</span><span className="l">{t("xer.kpi.rels")}</span></div>
            <div className="kpi"><span className="v">{num(preview.cpmSummary?.projectDurationDays)}</span><span className="l">{t("xer.kpi.dur")}</span></div>
            <div className="kpi warn"><span className="v">{num(preview.cpmSummary?.criticalCount)}</span><span className="l">{t("xer.kpi.crit")}</span></div>
            <div className={`kpi ${preview.cpmSummary?.floatDiffCount ? "warn" : "ok"}`}>
              <span className="v">{num(preview.cpmSummary?.floatDiffCount)}</span><span className="l">{t("xer.kpi.floatDiff")}</span>
            </div>
          </div>

          {(preview.warnings || []).length === 0 ? (
            <p className="pill ok" style={{ alignSelf: "flex-start" }}>{t("xer.noWarnings")}</p>
          ) : (
            <div className="card" style={{ borderColor: hasHardError ? "var(--bad)" : "var(--warn)" }}>
              <h3 style={{ margin: "0 0 6px" }}>{t("xer.warningsTitle", { n: num(preview.warnings.length) })}</h3>
              <ul className="sm" style={{ margin: 0, paddingInlineStart: 18 }}>
                {preview.warnings.map((w, i) => (
                  <li key={i} style={{ color: w.severity === "error" ? "var(--bad)" : "var(--warn)" }}>
                    <span className="mono">[{w.severity}]</span> {w.message}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {(preview.sampleTasks || []).length > 0 && (
            <div>
              <h3 className="sm" style={{ margin: "4px 0" }}>{t("xer.sampleTitle")}</h3>
              <TableKit name="xer-preview-tasks">
                <table className="dtable">
                  <thead>
                    <tr>
                      <th>{t("xer.col.code")}</th>
                      <th>{t("xer.col.name")}</th>
                      <th>{t("xer.col.wbs")}</th>
                      <th>{t("xer.col.start")}</th>
                      <th>{t("xer.col.finish")}</th>
                      <th>{t("xer.col.dur")}</th>
                      <th>{t("xer.col.float")}</th>
                      <th>{t("xer.col.status")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.sampleTasks.map((tk) => (
                      <tr key={tk.code}>
                        <td className="mono">{tk.code}</td>
                        <td>{tk.name}</td>
                        <td className="mono sm">{tk.wbsCode}</td>
                        <td className="mono sm">{tk.planStart || "—"}</td>
                        <td className="mono sm">{tk.planEnd || "—"}</td>
                        <td className="mono">{num(tk.durationDays)}</td>
                        <td className="mono">{num(tk.totalFloatDays)}</td>
                        <td><span className={`pill ${tk.isCritical ? "bad" : "ok"}`}>{t(tk.isCritical ? "xer.path.crit" : "xer.path.norm")}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableKit>
            </div>
          )}
        </div>
      )}

      <div style={{ borderTop: "1px solid var(--rule)", paddingTop: 10 }}>
        <h3 style={{ margin: "0 0 6px" }}>{t("xer.historyTitle")}</h3>
        {history.length === 0 ? (
          <p className="empty-note">{t("xer.historyEmpty")}</p>
        ) : (
          <TableKit name="xer-history">
            <table className="dtable">
              <thead>
                <tr>
                  <th>{t("xer.col.time")}</th>
                  <th>{t("xer.pmsCode")}</th>
                  <th>{t("xer.col.actor")}</th>
                  <th>{t("xer.col.detail")}</th>
                  <th>{t("xer.col.links")}</th>
                </tr>
              </thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id}>
                    <td className="sm">{dateTime(h.created_at)}</td>
                    <td className="mono">{h.pms_code || h.label}</td>
                    <td className="sm">{h.actor_name || "—"}</td>
                    <td className="sm muted">{h.comment || "—"}</td>
                    <td>
                      {h.pms_id ? (
                        <div className="row" style={{ gap: 6 }}>
                          <Link className="btn ghost sm" href={`/eps/wbs?pms=${h.pms_id}`}>{t("xer.openWbs")}</Link>
                          <Link className="btn ghost sm" href={`/eps/activities?pms=${h.pms_id}`}>{t("xer.openActivities")}</Link>
                          <a className="btn ghost sm" href={`/api/eps/xer?projectId=${projectId}&pmsId=${h.pms_id}`} download>{t("xer.exportBtn")}</a>
                        </div>
                      ) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableKit>
        )}
      </div>
    </div>
  );
}
