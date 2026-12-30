"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import qrcode from "qrcode-generator";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import TableKit from "../ui/TableKit";

function QrSvg({ text, size = 58 }) {
  const markup = useMemo(() => {
    if (!text) return "";
    try {
      const qr = qrcode(0, "M");
      qr.addData(text);
      qr.make();
      return qr.createSvgTag(2, 1);
    } catch {
      return "";
    }
  }, [text]);
  if (!markup) return null;
  return (
    <span
      style={{ display: "inline-block", width: size, height: size, background: "#fff", padding: 3, borderRadius: 4, border: "1px solid var(--rule)" }}
      dangerouslySetInnerHTML={{ __html: markup }}
      aria-label={text}
    />
  );
}

export default function DossierPanel() {
  const { projectId, call } = usePlatform();
  const { t, num, dateTime } = usePrefs();
  const { data, error, reload } = useProjectData((id) => `/api/dossier?projectId=${id}`, []);

  const [subsystemId, setSubsystemId] = useState("");
  const [revision, setRevision] = useState("0");
  const [onBehalfOfUserId, setOnBehalfOfUserId] = useState("");
  const [asyncMode, setAsyncMode] = useState(false);
  const [readiness, setReadiness] = useState(null);
  const [readinessErr, setReadinessErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [err, setErr] = useState(null);

  const subsystems = data?.subsystems || [];
  const dossiers = data?.dossiers || [];
  const delegations = data?.activeDelegations || [];
  const canCompile = !!data?.permissions?.canCompile;

  const activeSubId = subsystemId || subsystems[0]?.id || "";
  const activeSub = subsystems.find((s) => s.id === activeSubId) || null;

  useEffect(() => {
    if (!projectId || !activeSubId) { setReadiness(null); return; }
    let alive = true;
    setReadinessErr(null);
    call(`/api/dossier?projectId=${projectId}&subsystemId=${activeSubId}&readiness=1`)
      .then((r) => { if (alive) setReadiness(r); })
      .catch((e) => { if (alive) setReadinessErr(e.message); });
    return () => { alive = false; };
  }, [projectId, activeSubId, call, dossiers.length]);

  async function handleCompile() {
    if (!projectId || !activeSubId) return;
    const confirmed = window.confirm(
      t("dos.confirmAsk", { code: activeSub?.code || activeSubId, rev: revision || "0" }),
    );
    if (!confirmed) return;
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const r = await call("/api/dossier", {
        method: "POST",
        body: JSON.stringify({
          projectId,
          op: "compile",
          subsystemId: activeSubId,
          revision: revision || "0",
          onBehalfOfUserId: onBehalfOfUserId || null,
          async: asyncMode,
        }),
      });
      if (r.queued) {
        setMsg(t("dos.queuedOk"));
      } else {
        setMsg(t("dos.sealedOk", {
          no: r.package?.dossier_no || "",
          rev: r.package?.revision || revision,
          qr: r.package?.verification_code || "",
        }));
      }
      reload();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  const origin = typeof window !== "undefined" ? window.location.origin : "";

  return (
    <div className="card" data-dossier-panel>
      <div>
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
          <div>
            <h2 style={{ margin: 0 }}>{t("dos.title")}</h2>
            <p className="sm muted" style={{ margin: "2px 0 0" }}>{t("dos.sub")}</p>
          </div>
          {readiness && (
            <span className={`pill ${readiness.ready ? "ok" : "warn"}`}>
              {readiness.ready ? t("dos.readyBadge") : t("dos.blockedBadge", { n: num(readiness.blockers?.length || 0) })}
            </span>
          )}
        </div>

        {error && <p className="err">{error}</p>}
        {err && <p className="err" role="alert">{err}</p>}
        {msg && <p className="okmsg" role="status">{msg}</p>}

        <div className="grid2" style={{ marginBottom: 10 }}>
          <label className="field">
            <span>{t("dos.pickSub")}</span>
            <select value={activeSubId} onChange={(e) => setSubsystemId(e.target.value)}>
              {subsystems.length === 0 && <option value="">—</option>}
              {subsystems.map((s) => <option key={s.id} value={s.id}>{s.code}{s.name ? ` — ${s.name}` : ""}</option>)}
            </select>
          </label>
          <label className="field">
            <span>{t("dos.rev")}</span>
            <input dir="ltr" value={revision} onChange={(e) => setRevision(e.target.value)} placeholder="0" />
          </label>
          {delegations.length > 0 && (
            <label className="field">
              <span>{t("dos.onBehalf")}</span>
              <select value={onBehalfOfUserId} onChange={(e) => setOnBehalfOfUserId(e.target.value)}>
                <option value="">—</option>
                {delegations.map((d) => <option key={d.id} value={d.delegator_user_id}>{d.delegator_name || d.delegator_user_id}</option>)}
              </select>
            </label>
          )}
        </div>

        <div className="row" style={{ gap: 12, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
          <label className="sm" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
            <input type="checkbox" checked={asyncMode} onChange={(e) => setAsyncMode(e.target.checked)} />
            {t("dos.asyncOpt")}
          </label>
          {canCompile && (
            <button type="button" className="btn" disabled={busy || !activeSubId} onClick={handleCompile} data-dossier-compile>
              {t("dos.compileBtn")}
            </button>
          )}
        </div>

        {readinessErr && <p className="err sm">{readinessErr}</p>}
        {readiness && (
          <div>
            <h3 className="sm" style={{ margin: "4px 0 8px" }}>{t("dos.readinessTitle")}</h3>
            <TableKit name="dossier-readiness">
              <table className="dtable">
                <thead>
                  <tr>
                    <th>{t("ops.pres.actTitle")}</th>
                    <th>{t("xer.col.status")}</th>
                    <th>{t("xer.col.detail")}</th>
                  </tr>
                </thead>
                <tbody>
                  {(readiness.checks || []).map((c) => (
                    <tr key={c.key}>
                      <td>{t(`dos.chk.${c.key}`)}</td>
                      <td>
                        <span className={`pill ${c.ok ? "ok" : "bad"}`}>
                          {c.ok ? t("dos.chk.ok") : c.blocker}
                        </span>
                      </td>
                      <td className="mono sm muted">{c.done}/{c.total}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableKit>
          </div>
        )}
      </div>

      <div style={{ borderTop: "1px solid var(--rule)", paddingTop: 14, marginTop: 14 }}>
        <h2>{t("dos.sealedList")}</h2>
        {!data ? <p className="muted">{t("common.loading")}</p> : dossiers.length === 0 ? (
          <p className="empty-note">{t("dos.empty")}</p>
        ) : (
          <TableKit name="sealed-dossiers">
            <table className="dtable">
              <thead>
                <tr>
                  <th>{t("dos.col.no")}</th>
                  <th>{t("dos.col.sub")}</th>
                  <th>{t("dos.col.sig")}</th>
                  <th>{t("dos.col.hash")}</th>
                  <th>{t("dos.col.qr")}</th>
                  <th>{t("xer.col.links")}</th>
                </tr>
              </thead>
              <tbody>
                {dossiers.map((d) => {
                  const verifyPath = d.verification_code ? `/verify/${encodeURIComponent(d.verification_code)}` : null;
                  const verifyUrl = verifyPath ? `${origin}${verifyPath}` : "";
                  return (
                    <tr key={d.id}>
                      <td>
                        <span className="mono"><b>{d.dossier_no}</b> · R{d.revision}</span>
                        <div className="sm muted">{dateTime(d.compiled_at)} · {num(d.record_count)} rec</div>
                      </td>
                      <td className="mono sm">{d.subsystem_code}{d.subsystem_name ? ` — ${d.subsystem_name}` : ""}</td>
                      <td className="sm">
                        <span className="pill ok">{d.algorithm || "Ed25519"}</span>
                        {d.signer_name && <div className="muted">{d.signer_name}{d.on_behalf_of_name ? ` (p.p. ${d.on_behalf_of_name})` : ""}</div>}
                      </td>
                      <td className="mono sm" title={d.manifest_sha256}>
                        {String(d.manifest_sha256 || "").slice(0, 16)}…
                      </td>
                      <td>
                        {d.verification_code ? (
                          <div className="row" style={{ gap: 8, alignItems: "center" }}>
                            <QrSvg text={verifyUrl || d.verification_code} size={52} />
                            <span className="mono sm">{d.verification_code}</span>
                          </div>
                        ) : "—"}
                      </td>
                      <td>
                        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                          {verifyPath && <Link className="btn ghost sm" href={verifyPath}>{t("dos.verifyLink")}</Link>}
                          <a className="btn ghost sm" href={`/api/dossier?projectId=${projectId}&download=${d.id}`} download>
                            {t("dos.downloadManifest")}
                          </a>
                        </div>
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
