"use client";
import { useState } from "react";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import TableKit from "../../components/ui/TableKit";
import { useConfirm } from "../../components/ui/ConfirmDialog";

/**
 * The project's trash: what was deleted from a register (app/api/records)
 * stays here for 30 days — with the rows it owned — and can be put back
 * where it was, or let go of now. Supports single & bulk restore/purge.
 */
export default function TrashPage() {
  const { projectId, call } = usePlatform();
  const { t, dateTime, date, num } = usePrefs();
  const { data, error, reload } = useProjectData((id) => `/api/trash?projectId=${id}`, []);
  const { ask, confirmation } = useConfirm();
  const [selected, setSelected] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [ok, setOk] = useState(null);

  async function act(kind, item) {
    const label = item.label || t("tr.noLabel");
    if (!(await ask(t(kind === "restore" ? "tr.restoreAsk" : "tr.purgeAsk", { label })))) return;
    setMsg(null); setOk(null); setBusy(true);
    try {
      await call("/api/trash", { method: "POST", body: JSON.stringify({ projectId, kind, id: item.id }) });
      setSelected((prev) => { const n = new Set(prev); n.delete(item.id); return n; });
      await reload();
      setOk(t(kind === "restore" ? "tr.restored" : "tr.purged"));
    } catch (e) { setMsg(e.message); }
    finally { setBusy(false); }
  }

  async function actMany(kind) {
    const ids = [...selected];
    if (!ids.length) return;
    if (!(await ask(t(kind === "restore-many" ? "tr.restoreAsk" : "tr.purgeAsk", { label: `(${num(ids.length)})` })))) return;
    setMsg(null); setOk(null); setBusy(true);
    try {
      await call("/api/trash", { method: "POST", body: JSON.stringify({ projectId, kind, ids }) });
      setSelected(new Set());
      await reload();
      setOk(t(kind === "restore-many" ? "tr.restored" : "tr.purged"));
    } catch (e) { setMsg(e.message); }
    finally { setBusy(false); }
  }

  if (!projectId) return <div className="page"><p className="empty-note">{t("common.loading")}</p></div>;
  if (error) return <div className="page"><p className="err">{error}</p></div>;
  if (!data) return <div className="page"><p className="muted">{t("common.loading")}</p></div>;

  const restorable = data.items.filter((x) => x.mayRestore);
  const chosenCount = restorable.filter((x) => selected.has(x.id)).length;

  return (
    <div className="page">
      {confirmation}
      <div className="pagehead"><h1>{t("tr.title")}</h1><span className="sub">{t("tr.sub", { days: data.days })}</span></div>
      {msg && <p className="err" role="alert">{msg}</p>}
      {ok && <p className="okmsg toast" role="status">{ok}</p>}
      <div className="card">
        {restorable.length > 0 && (
          <div className="row" style={{ gap: 8, marginBottom: 10, flexWrap: "wrap", alignItems: "center" }}>
            <label className="sm" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <input
                type="checkbox"
                disabled={busy}
                checked={restorable.length > 0 && chosenCount === restorable.length}
                onChange={(e) => setSelected(e.target.checked ? new Set(restorable.map((x) => x.id)) : new Set())}
              />
              <span className="mono">({num(chosenCount)}/{num(restorable.length)})</span>
            </label>
            {chosenCount > 0 && (
              <>
                <button type="button" className="btn sm" disabled={busy} onClick={() => actMany("restore-many")}>{t("tr.restore")} ({num(chosenCount)})</button>
                <button type="button" className="btn ghost sm" disabled={busy} onClick={() => actMany("purge-many")}>{t("tr.purge")} ({num(chosenCount)})</button>
              </>
            )}
          </div>
        )}
        {data.items.length === 0 ? <p className="empty-note">{t("tr.empty")}</p> : (
          <div className="tablewrap">
            <TableKit name="trash"><table className="dtable" data-trash>
              <thead><tr><th /><th>{t("tr.kind")}</th><th>{t("tr.label")}</th><th>{t("tr.owned")}</th><th>{t("tr.by")}</th><th>{t("tr.at")}</th><th>{t("tr.expires")}</th><th /></tr></thead>
              <tbody>{data.items.map((x) => (
                <tr key={x.id} data-key={x.id} data-trash-item={x.label || x.record_id}>
                  <td>{x.mayRestore && <input type="checkbox" disabled={busy} checked={selected.has(x.id)} onChange={(e) => setSelected((prev) => {
                    const n = new Set(prev); if (e.target.checked) n.add(x.id); else n.delete(x.id); return n;
                  })} />}</td>
                  <td>{t(`tr.e.${x.entity}`)}</td><td>{x.label || t("tr.noLabel")}</td>
                  <td className="sm">{x.owned_rows ? t("tr.ownedN", { n: x.owned_rows }) : "—"}</td>
                  <td>{x.deleted_by_name || "—"}</td><td className="mono sm">{dateTime(x.deleted_at)}</td><td className="mono sm">{date(x.expires_at)}</td>
                  <td className="row" style={{ gap: 6 }}>{x.mayRestore && <>
                    <button className="btn sm" type="button" data-restore disabled={busy} onClick={() => act("restore", x)}>{t("tr.restore")}</button>
                    <button className="btn ghost sm" type="button" data-purge disabled={busy} onClick={() => act("purge", x)}>{t("tr.purge")}</button></>}</td>
                </tr>))}</tbody></table></TableKit>
          </div>)}
      </div>
    </div>
  );
}
