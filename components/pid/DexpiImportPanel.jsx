"use client";
import { useEffect, useState } from "react";
import { usePlatform } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import TableKit from "../ui/TableKit";

/**
 * Native DEXPI (ISO 15926 Proteus XML) P&ID Importer (PR-2.2).
 *
 * Parses DEXPI XML strictly on the backend (`GET/POST /api/pid/publish`),
 * previews non-destructive Revision Delta & Clashing Tag warnings, and publishes
 * to the project Tag / Line / Instrument Spine with full Audit Trail logging.
 */
export default function DexpiImportPanel({ projectId: propProjectId = null, onPublished = null }) {
  const platform = usePlatform();
  const projectId = propProjectId || platform.projectId;
  const call = platform.call;
  const { t, num, dateTime } = usePrefs();

  const [dexpiXml, setDexpiXml] = useState("");
  const [fileName, setFileName] = useState("");
  const [subsystemId, setSubsystemId] = useState("");
  const [subsystems, setSubsystems] = useState([]);
  const [history, setHistory] = useState([]);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(null);

  const loadMeta = async () => {
    if (!projectId) return;
    try {
      const r = await call(`/api/pid/publish?projectId=${projectId}`);
      setHistory(r.history || []);
      setSubsystems(r.subsystems || []);
    } catch { /* non-blocking */ }
  };

  useEffect(() => { loadMeta(); }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function onPickFile(e) {
    const f = e.target.files?.[0];
    setPreview(null);
    setErr(null);
    setOk(null);
    if (!f) { setDexpiXml(""); setFileName(""); return; }
    setFileName(f.name);
    setDexpiXml(await f.text());
  }

  async function runPreview() {
    if (!projectId || !dexpiXml) return;
    setBusy("preview");
    setErr(null);
    setOk(null);
    try {
      const r = await call("/api/pid/publish", {
        method: "POST",
        body: JSON.stringify({ projectId, dryRun: true, dexpiXml }),
      });
      setPreview(r);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  async function runPublish() {
    if (!projectId || !dexpiXml || !preview) return;
    const confirmed = window.confirm(
      t("nat.dexpi.confirmAsk", {
        doc: preview.docNo || "PID",
        rev: preview.revision || "0",
        eq: num(preview.counts?.equipment || 0),
        ln: num(preview.counts?.lines || 0),
        ins: num(preview.counts?.instruments || 0),
      }),
    );
    if (!confirmed) return;
    setBusy("publish");
    setErr(null);
    setOk(null);
    try {
      const r = await call("/api/pid/publish", {
        method: "POST",
        body: JSON.stringify({ projectId, dryRun: false, dexpiXml, subsystemId: subsystemId || null }),
      });
      const d = r.revisionDelta || {};
      const added = (d.equipment?.added?.length || 0) + (d.lines?.added?.length || 0) + (d.instruments?.added?.length || 0);
      const mod = (d.equipment?.modified?.length || 0) + (d.lines?.modified?.length || 0) + (d.instruments?.modified?.length || 0);
      setOk(t("nat.dexpi.done", { added: num(added), mod: num(mod) }));
      setPreview(null);
      await loadMeta();
      onPublished?.(r);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  const deltaRows = preview ? [
    ["Equipment", preview.previewDelta?.equipment],
    ["Lines", preview.previewDelta?.lines],
    ["Instruments", preview.previewDelta?.instruments],
  ] : [];

  return (
    <div className="card" data-dexpi-panel>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <div>
          <h2 style={{ margin: 0 }}>{t("nat.dexpi.title")}</h2>
          <p className="sm muted" style={{ margin: "2px 0 0" }}>{t("nat.dexpi.sub")}</p>
        </div>
        <span className="pill ok">Native DEXPI</span>
      </div>

      {err && <p className="err" role="alert">{err}</p>}
      {ok && <p className="okmsg" role="status">{ok}</p>}

      <div className="grid2" style={{ marginBottom: 10 }}>
        <div className="field">
          <label htmlFor="dexpi-file-input">{t("nat.dexpi.file")}</label>
          <input id="dexpi-file-input" type="file" accept=".xml,.dexpi,.txt" onChange={onPickFile} />
          {fileName && <small className="mono muted">{fileName}</small>}
        </div>
        <div className="field">
          <label htmlFor="dexpi-subsystem">{t("nat.pcf.subsystem")}</label>
          <select id="dexpi-subsystem" value={subsystemId} onChange={(e) => setSubsystemId(e.target.value)}>
            <option value="">—</option>
            {subsystems.map((s) => <option key={s.id} value={s.id}>{s.code} — {s.name}</option>)}
          </select>
        </div>
      </div>

      <div className="row" style={{ gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        <button type="button" className="btn" disabled={!dexpiXml || !!busy} onClick={runPreview} data-dexpi-preview>
          {t("nat.dexpi.previewBtn")}
        </button>
        {preview && (
          <button type="button" className="btn" disabled={!!busy} onClick={runPublish} data-dexpi-publish>
            {t("nat.dexpi.commitBtn")}
          </button>
        )}
      </div>

      {preview && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 14 }}>
          {(preview.clashes || []).length === 0 ? (
            <p className="pill ok" style={{ alignSelf: "flex-start" }}>{t("nat.dexpi.noClash")}</p>
          ) : (
            <div className="card" style={{ borderColor: "var(--warn)" }}>
              <h3 style={{ margin: "0 0 6px" }}>{t("nat.dexpi.clashes", { n: num(preview.clashes.length) })}</h3>
              <ul className="sm" style={{ margin: 0, paddingInlineStart: 18 }}>
                {preview.clashes.map((c, i) => (
                  <li key={i} style={{ color: c.severity === "bad" ? "var(--bad)" : "var(--warn)" }}>
                    <span className="mono">[{c.kind}]</span> {c.message}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <TableKit name="dexpi-delta-preview">
            <table className="dtable">
              <thead>
                <tr>
                  <th>{t("nat.col.doc")}</th>
                  <th>{t("nat.dexpi.added")}</th>
                  <th>{t("nat.dexpi.modified")}</th>
                  <th>{t("nat.dexpi.unchanged")}</th>
                  <th>{t("nat.dexpi.missing")}</th>
                </tr>
              </thead>
              <tbody>
                {deltaRows.map(([label, grp]) => (
                  <tr key={label}>
                    <td><b>{label}</b></td>
                    <td className="mono ok">{num(grp?.added?.length || 0)}</td>
                    <td className="mono warn">{num(grp?.modified?.length || 0)}</td>
                    <td className="mono">{num(grp?.unchanged?.length || 0)}</td>
                    <td className="mono muted">{num(grp?.missingFromNewRevision?.length || 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableKit>
        </div>
      )}

      <div style={{ borderTop: "1px solid var(--rule)", paddingTop: 10 }}>
        <h3 style={{ margin: "0 0 6px" }}>{t("nat.dexpi.history")}</h3>
        {history.length === 0 ? (
          <p className="empty-note">{t("nat.dexpi.empty")}</p>
        ) : (
          <TableKit name="dexpi-history">
            <table className="dtable">
              <thead>
                <tr>
                  <th>{t("xer.col.time")}</th>
                  <th>{t("nat.col.doc")}</th>
                  <th>{t("xer.col.actor")}</th>
                  <th>{t("xer.col.detail")}</th>
                  <th>{t("nat.col.source")}</th>
                </tr>
              </thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id}>
                    <td className="sm">{dateTime(h.created_at)}</td>
                    <td className="mono">{h.label}</td>
                    <td className="sm">{h.actor_name || "—"}</td>
                    <td className="sm muted">{h.comment || "—"}</td>
                    <td><span className="pill ok">{h.extractionSource}</span></td>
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
