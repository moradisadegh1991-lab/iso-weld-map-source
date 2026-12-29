"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import TableKit from "../../components/ui/TableKit";
import TreeEditor from "../../components/ui/TreeEditor";
import { RequestHorizontalSubforms } from "../../components/desk/RequestSubforms";

const codesOf = (node) => (node.code && String(node.id).startsWith("type:")) ? [node.code] : (node.children || []).flatMap(codesOf);
const wfIdsOf = (node) => {
  const own = node.workflowId && !String(node.id).startsWith("type:") ? [node.workflowId] : [];
  return [...new Set([...own, ...(node.children || []).flatMap(wfIdsOf)])];
};

export default function DeskPage() {
  const { contractId, projectId } = usePlatform();
  const { t, date, dateTime, num } = usePrefs();
  const { data, error, reload } = useProjectData((id) => `/api/desk?projectId=${id}&contractId=${contractId || ""}`);
  return <div className="page">
    <div className="pagehead"><h1>{t("dk.title")}</h1>
      {data && <span className="sub">
        {t("dk.sub", { n: num(data.active.length), w: num(data.active.filter((row) => row.waits.length).length) })} ·{" "}
        <Link href="/notifications" data-desk-notes>{t("dk.notes", { u: num(data.notifications.unread), r: num(data.notifications.awaitingReply) })}</Link>
      </span>}
    </div>
    {error && <p className="err" role="alert">{error}</p>}
    {!data && !error && <p className="muted">{t("common.loading")}</p>}
    {data && <RequestLists key={`${projectId}:${contractId}`} data={data} t={t} date={date} dateTime={dateTime} num={num} reload={reload} />}
  </div>;
}

function RequestLists({ data, t, date, dateTime, num, reload }) {
  const router = useRouter();
  const { projectId, contractId, setContract } = usePlatform();
  const [scope, setScope] = useState("mine");
  const [filter, setFilter] = useState("types");
  const [status, setStatus] = useState("");
  const [codes, setCodes] = useState([]);
  const [treeWfIds, setTreeWfIds] = useState([]);
  const [workflowFilter, setWorkflowFilter] = useState("");
  const [formFilter, setFormFilter] = useState("");
  const [stageFilter, setStageFilter] = useState("");
  const [dateFilter, setDateFilter] = useState("");
  const [noFilter, setNoFilter] = useState("");
  const [id, setId] = useState("");

  const openRequest = (row) => {
    if (!row?.href) return;
    if (row.contractId && row.contractId !== contractId) setContract(projectId, row.contractId);
    router.push(row.href);
  };

  const sourceRows = useMemo(
    () => (scope === "mine" ? (data.myRequests || []) : [...data.active, ...data.archive]),
    [scope, data]
  );

  const workflowOptions = useMemo(() => {
    if (scope === "mine" && data.myWorkflows?.length) return data.myWorkflows;
    const map = new Map();
    for (const r of sourceRows) {
      if (!r.workflowId) continue;
      const prev = map.get(r.workflowId);
      if (prev) prev.count += 1;
      else map.set(r.workflowId, { id: r.workflowId, code: r.workflowCode, name: r.workflowName, count: 1 });
    }
    return [...map.values()].sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "fa"));
  }, [scope, data.myWorkflows, sourceRows]);

  const formOptions = useMemo(() => {
    const map = new Map();
    for (const r of sourceRows) if (r.typeCode && !map.has(r.typeCode)) map.set(r.typeCode, r.typeName || r.typeCode);
    return [...map.entries()].map(([code, name]) => ({ code, name }));
  }, [sourceRows]);

  const stageOptions = useMemo(() => {
    return [...new Set(sourceRows.map((r) => r.stageName).filter(Boolean))];
  }, [sourceRows]);

  const hasFilters = !!(status || codes.length || treeWfIds.length || workflowFilter || formFilter || stageFilter || dateFilter || noFilter.trim());
  const resetFilters = () => {
    setStatus(""); setCodes([]); setTreeWfIds([]); setWorkflowFilter(""); setFormFilter(""); setStageFilter(""); setDateFilter(""); setNoFilter("");
  };

  const rows = useMemo(() => {
    const qNo = noFilter.trim().toLowerCase();
    return sourceRows
      .filter((request) => (
        (!status || request.status === status) &&
        ((!codes.length && !treeWfIds.length) || codes.includes(request.typeCode) || treeWfIds.includes(request.workflowId)) &&
        (!workflowFilter || request.workflowId === workflowFilter) &&
        (!formFilter || request.typeCode === formFilter) &&
        (!stageFilter || request.stageName === stageFilter) &&
        (!dateFilter || String(request.reportDate || "").startsWith(dateFilter) || String(request.createdAt || "").startsWith(dateFilter)) &&
        (!qNo || String(request.reportNo || "").toLowerCase().includes(qNo))
      ))
      .sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt) || String(b.reportDate).localeCompare(String(a.reportDate)));
  }, [sourceRows, status, codes, treeWfIds, workflowFilter, formFilter, stageFilter, dateFilter, noFilter]);

  const selected = rows.find((row) => row.id === id);
  return <>
    {(data.actionableWorkflows || []).length > 0 && (
      <section className="card" data-actionable-workflows>
        <h2>{t("dk.actionableWf")}</h2>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          {data.actionableWorkflows.map((wfItem) => (
            <Link
              key={wfItem.id}
              href={`/desk/workflow/${encodeURIComponent(wfItem.id)}`}
              data-create-wf-request={wfItem.code || wfItem.id}
              className="btn sm ghost"
            >
              {t("dk.createReq", { name: `${wfItem.name}${wfItem.code ? ` (${wfItem.code})` : ""}` })}
            </Link>
          ))}
        </div>
      </section>
    )}
    <section className="card" data-desk-start>
      <h2>{t("dk.start")}</h2>
      {data.start.length ? <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>{data.start.map((form) =>
        <Link key={form.code} className="btn ghost sm" href={form.href} data-start={form.code}
          onClick={() => { if (form.contractId && form.contractId !== contractId) setContract(projectId, form.contractId); }}>{form.code} — {form.name}</Link>)}</div>
        : <p className="empty-note">{t("dk.noStart")}</p>}
    </section>

    <section className="card" data-desk-scope>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <div className="p6-tabs" role="tablist">
          <button type="button" role="tab" data-scope="mine" aria-selected={scope === "mine"} className={scope === "mine" ? "on" : ""}
            onClick={() => { setScope("mine"); setWorkflowFilter(""); setId(""); }}>
            {t("dk.scopeMine")} <span className="mono sm">({num((data.myRequests || []).length)})</span>
          </button>
          <button type="button" role="tab" data-scope="all" aria-selected={scope === "all"} className={scope === "all" ? "on" : ""}
            onClick={() => { setScope("all"); setWorkflowFilter(""); setId(""); }}>
            {t("dk.scopeAll")} <span className="mono sm">({num(data.active.length + data.archive.length)})</span>
          </button>
        </div>
        {scope === "mine" && (data.myWorkflows || []).length > 0 && (
          <div className="row" style={{ gap: 4, flexWrap: "wrap", alignItems: "center" }} data-my-workflows>
            <span className="sm muted">{t("dk.myWorkflows")}</span>
            <button type="button" className={`btn ghost sm${!workflowFilter ? " on" : ""}`} onClick={() => setWorkflowFilter("")}>{t("dk.all")}</button>
            {data.myWorkflows.map((wfItem) => (
              <button key={wfItem.id} type="button" data-my-wf={wfItem.code || wfItem.id}
                className={`btn ghost sm${workflowFilter === wfItem.id ? " on" : ""}`}
                onClick={() => setWorkflowFilter(workflowFilter === wfItem.id ? "" : wfItem.id)}>
                {wfItem.name}{wfItem.code ? ` (${wfItem.code})` : ""} · <span className="mono">{num(wfItem.count)}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="row" style={{ gap: 6, flexWrap: "wrap", marginTop: 8, alignItems: "center" }} data-desk-filters>
        <select aria-label={t("dk.filterWf")} value={workflowFilter} onChange={(e) => setWorkflowFilter(e.target.value)}>
          <option value="">{t("dk.allWfs")}</option>
          {workflowOptions.map((wfItem) => (
            <option key={wfItem.id} value={wfItem.id}>{wfItem.name}{wfItem.code ? ` (${wfItem.code})` : ""} ({wfItem.count})</option>
          ))}
        </select>
        <select aria-label={t("dk.filterForm")} value={formFilter} onChange={(e) => setFormFilter(e.target.value)}>
          <option value="">{t("dk.allForms")}</option>
          {formOptions.map((f) => <option key={f.code} value={f.code}>{f.code} — {f.name}</option>)}
        </select>
        <select aria-label={t("dk.filterStatus")} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{t("dk.allStates")}</option>
          <option value="open">{t("dk.st.open")}</option>
          <option value="approved">{t("dk.st.approved")}</option>
          <option value="cancelled">{t("dk.rejected")}</option>
        </select>
        <select aria-label={t("dk.filterStage")} value={stageFilter} onChange={(e) => setStageFilter(e.target.value)}>
          <option value="">{t("dk.allStages")}</option>
          {stageOptions.map((st) => <option key={st} value={st}>{st}</option>)}
        </select>
        <input type="date" aria-label={t("dk.filterDate")} value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} />
        <input type="search" aria-label={t("dk.searchNoLabel")} placeholder={t("dk.searchNo")} value={noFilter} onChange={(e) => setNoFilter(e.target.value)} style={{ minWidth: 140 }} />
        {hasFilters && <button type="button" className="btn ghost sm" onClick={resetFilters}>{t("dk.clearFilters")}</button>}
      </div>
    </section>

    <div className="desk-columns">
      <section className="card">
        <div className="p6-tabs" role="tablist">
          {["types", "states"].map((view) => <button key={view} type="button" role="tab"
            aria-selected={filter === view} className={filter === view ? "on" : ""} onClick={() => setFilter(view)}>{t(`dk.${view}`)}</button>)}
        </div>
        {filter === "types" ? <TreeEditor nodes={data.types || []} editable={false} searchable render={(node) => {
          const choices = codesOf(node);
          const wfChoices = choices.length ? [] : wfIdsOf(node);
          const total = choices.length + wfChoices.length;
          const count = choices.filter((code) => codes.includes(code)).length + wfChoices.filter((wid) => treeWfIds.includes(wid)).length;
          return <label><input type="checkbox" checked={total > 0 && count === total}
            ref={(el) => { if (el) el.indeterminate = count > 0 && count < total; }}
            onChange={(event) => {
              if (choices.length) setCodes(event.target.checked ? [...new Set([...codes, ...choices])] : codes.filter((code) => !choices.includes(code)));
              if (wfChoices.length) setTreeWfIds(event.target.checked ? [...new Set([...treeWfIds, ...wfChoices])] : treeWfIds.filter((wid) => !wfChoices.includes(wid)));
            }} /> {node.name}
            {typeof node.count === "number" && <span className="sm muted mono"> ({node.count})</span>}</label>;
        }} /> : <div className="desk-states">
          {[["", "dk.allStates"], ["open", "dk.st.open"], ["approved", "dk.st.approved"], ["cancelled", "dk.rejected"]].map(([value, label]) =>
            <label key={value}><input type="radio" name="request-status" checked={status === value} onChange={() => setStatus(value)} /> {t(label)}</label>)}
        </div>}
      </section>
      <section className="card">
        <p className="sm muted" style={{ marginBottom: 6 }}>{t("dk.dblClickHint")}</p>
        <div className="tablewrap">
          <TableKit name="desk-requests" min={1} onRowNavigate={setId}><table className="dtable" data-desk-list={status || "all"}>
            <thead><tr>
              <th>{t("dk.no")}</th>
              <th>{t("dk.form")}</th>
              <th>{t("dk.wfCol")}</th>
              <th>{t("dk.titleCol")}</th>
              <th>{t("dk.date")}</th>
              <th>{t("dk.updatedCol")}</th>
              <th>{t("dk.stage")}</th>
              <th>{t("dk.assigneeCol")}</th>
              <th>{t("dk.status")}</th>
              <th>{t("dk.actionsCol")}</th>
            </tr></thead>
            <tbody>{rows.map((row) => <tr key={row.id} data-key={row.id} data-request={row.reportNo} data-current={row.id === id || undefined}
              onClick={() => setId(row.id)}
              onDoubleClick={(event) => { event.stopPropagation(); openRequest(row); }}
              style={{ cursor: row.href ? "pointer" : undefined, fontWeight: row.acted === false ? 700 : undefined }}>
              <td><button className="linkbtn mono" type="button" onClick={() => setId(row.id)}>{row.reportNo}</button></td>
              <td><span className="mono">{row.typeCode}</span><div className="sm muted">{row.typeName}</div></td>
              <td className="sm">{row.workflowName || "—"}{row.workflowCode ? <div className="mono muted">{row.workflowCode}</div> : null}</td>
              <td>{row.title || "—"}</td>
              <td className="mono">{date(row.reportDate)}</td>
              <td className="mono sm">{row.updatedAt ? dateTime(row.updatedAt) : "—"}</td>
              <td className="sm">{row.stageName || "—"}</td>
              <td className="sm">{row.currentAssignee || "—"}</td>
              <td><span className={`pill ${row.status === "approved" ? "ok" : row.status === "cancelled" ? "bad" : ""}`}>{t(`dk.st.${row.status}`)}</span>
                {row.waits?.length > 0 && <div className="sm" data-waits>{row.waits.map((action) => t(`dk.w.${action}`)).join(t("c.sep"))}</div>}</td>
              <td>{row.href && <button type="button" className="btn ghost sm" data-open-row={row.reportNo}
                onClick={(event) => { event.stopPropagation(); openRequest(row); }}>{t("dk.open")}</button>}</td>
            </tr>)}
            {!rows.length && <tr><td colSpan={10}>{t("dk.none")}</td></tr>}</tbody>
          </table></TableKit>
        </div>
      </section>
      <section className="card">
        <h2>{t("dk.details")}</h2>
        {selected ? <RequestDetail key={selected.id} request={selected} openRequest={openRequest} /> : <p className="empty-note">{t("dk.pickRequest")}</p>}
      </section>
    </div>
    {selected && <RequestHorizontalSubforms key={selected.id} request={selected} onParentRefresh={reload} />}
    {(data.recoverable || []).length > 0 && (
      <section className="card" data-desk-recoverable style={{ marginTop: 12 }}>
        <h2>{t("dk.rec.title")}</h2>
        <div className="tablewrap">
          <table className="dtable sm">
            <thead>
              <tr><th>{t("dk.rec.no")}</th><th>{t("dk.rec.name")}</th><th>{t("dk.rec.mode")}</th><th>{t("dk.rec.reason")}</th><th>{t("dk.rec.by")}</th><th>{t("dk.rec.expires")}</th><th /></tr>
            </thead>
            <tbody>
              {data.recoverable.map((rec) => (
                <tr key={rec.id}>
                  <td className="mono">{rec.report_no}</td>
                  <td>{rec.title || "—"}</td>
                  <td><span className={`pill ${rec.delete_mode === "hard_deleted" ? "bad" : "warn"}`}>{rec.delete_mode === "hard_deleted" ? t("dk.rec.hard") : t("dk.rec.cancelled")}</span></td>
                  <td className="sm">{rec.reason || "—"}</td>
                  <td className="sm">{rec.deleted_by_name || "—"}</td>
                  <td className="mono sm">{dateTime(rec.expires_at)}</td>
                  <td>
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={async () => {
                        await fetch("/api/desk", {
                          method: "POST",
                          credentials: "same-origin",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ projectId, kind: "restore-request", recoveryId: rec.id }),
                        });
                        reload();
                      }}
                    >
                      {t("dk.rec.restore")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    )}
  </>;
}

function RequestDetail({ request, openRequest }) {
  const { projectId, contractId, call } = usePlatform();
  const { t, dateTime } = usePrefs();
  const { data, error } = useProjectData((id) => `/api/desk?projectId=${id}&id=${request.id}`);
  const [recipients, setRecipients] = useState([]);
  const [note, setNote] = useState("");
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);
  async function send(event) {
    event.preventDefault();
    if (busy || !recipients.length) return;
    setBusy(true);
    setMessage(null);
    try {
      await call("/api/desk", { method: "POST", body: JSON.stringify({ projectId, reportId: request.id, userIds: recipients, note }) });
      setRecipients([]); setNote("");
      setMessage({ text: t("dk.sent") });
    } catch (failure) {
      setMessage({ error: true, text: failure.message });
    } finally { setBusy(false); }
  }
  const stageLabel = (seq) => data?.stages?.find((s) => s.stageSeq === seq)?.stageName || `#${seq}`;
  return <>
    {request.href && <Link className="btn ghost sm" href={request.href} data-open={request.reportNo}
      onClick={(event) => { if (request.contractId && request.contractId !== contractId) { event.preventDefault(); openRequest(request); } }}>{t("dk.open")}</Link>}
    {error && <p className="err" role="alert">{error}</p>}
    {!data && !error && <p>{t("common.loading")}</p>}
    {data && <>
      {data.editable && <p className="okmsg" role="status">{t("dk.editable")}</p>}
      {data.deletable && <p className="sm muted" role="status">{t("dk.deletable")}</p>}
      {data.status === "open" && (
        <div className="sm" style={{ margin: "6px 0", padding: "6px 8px", borderRadius: 4, background: "var(--surf2)" }} data-stage-summary>
          <div><span className="muted">{t("dk.currentAssignees")}</span><b>{(data.currentAssignees || []).length ? data.currentAssignees.join(t("c.sep")) : "—"}</b></div>
          <div><span className="muted">{t("dk.remainingStages")}</span>
            {(data.remainingStages || []).length
              ? data.remainingStages.map((s) => `${s.stageName}${s.assignees?.length ? ` (${s.assignees.join(t("c.sep"))})` : ""}`).join(" ← ")
              : t("dk.lastStage")}
          </div>
        </div>
      )}
      <div className="desk-stages">{data.stages.map((stage) => {
        const status = data.status === "approved" || stage.stageSeq < data.stage ? t("dk.st.approved")
          : data.status === "cancelled" ? t("dk.st.cancelled") : stage.stageSeq === data.stage ? t("dk.st.open") : t("dk.stagePending");
        return <article key={stage.stageSeq} data-stage-state={stage.current ? "current" : stage.remaining ? "remaining" : "done"}>
          <strong>{stage.stageName}</strong><span className="sm muted">{status}</span>
          {(stage.assignees || []).length > 0 && <div className="sm muted">{t("dk.assignees")}{stage.assignees.join(t("c.sep"))}</div>}
          {stage.groups.map((group) => <div className="desk-group" key={group.groupId}>
            <b>{group.name}</b>
            {group.here && data.status === "open" && <span className="desk-clock" title={t("dk.waitingGroup")} aria-label={t("dk.waitingGroup")}>◷</span>}
            {group.signatures.length ? <ul>{group.signatures.map((signature) => <li key={`${signature.userId}:${signature.at}`} className={signature.current ? "" : "muted"}>
              {signature.name || "—"} <time dateTime={signature.at}>{dateTime(signature.at)}</time>
            </li>)}</ul> : <span className="sm muted">{t("dk.stagePending")}</span>}
          </div>)}
        </article>;
      })}</div>
      <div style={{ marginTop: 10 }} data-request-history>
        <h3 className="sm">{t("dk.decisions")}</h3>
        {(data.decisions || []).length === 0 ? <p className="sm muted">{t("dk.noDecisions")}</p> : (
          <ul className="sm" style={{ paddingInlineStart: 18, margin: "4px 0 8px" }}>
            {data.decisions.map((d, i) => (
              <li key={i}>
                <b>{stageLabel(d.stageSeq)}</b> — {t(`dk.act.${d.action}`)}{d.auto ? t("dk.autoMark") : ""}
                {d.by ? ` · ${d.by}` : ""} · <span className="mono">{dateTime(d.at)}</span>
                {d.comment ? <span className="muted"> ({d.comment})</span> : null}
              </li>
            ))}
          </ul>
        )}
        {(data.versions || []).length > 0 && (
          <details className="inlinefold"><summary>{t("dk.versions", { n: data.versions.length })}</summary>
            <table className="dtable sm">
              <thead><tr><th>{t("dk.versionCol")}</th><th>{t("dk.stage")}</th><th>{t("dk.byCol")}</th><th>{t("dk.timeCol")}</th></tr></thead>
              <tbody>{data.versions.map((ver) => (
                <tr key={ver.version_no}>
                  <td className="mono">{ver.version_no}</td>
                  <td>{stageLabel(ver.stage_seq)}</td>
                  <td>{ver.edited_by || "—"}</td>
                  <td className="mono">{dateTime(ver.edited_at)}</td>
                </tr>
              ))}</tbody>
            </table>
          </details>
        )}
      </div>
      {data.users.length > 0 && <details><summary>{t("dk.share")}</summary>
        <form onSubmit={send}>
          <label>{t("dk.recipients")}<select multiple required value={recipients}
            onChange={(event) => setRecipients([...event.target.selectedOptions].map((option) => option.value))}>
            {data.users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
          </select></label>
          <label>{t("dk.sendNote")} <textarea value={note} maxLength={10000} onChange={(event) => setNote(event.target.value)} /></label>
          <button className="btn sm" type="submit" disabled={busy || !recipients.length}>{t("dk.share")}</button>
          {message && <p className={message.error ? "err" : "okmsg"} role={message.error ? "alert" : "status"}>{message.text}</p>}
        </form>
      </details>}
    </>}
  </>;
}
