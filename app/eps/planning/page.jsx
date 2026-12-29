"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { usePlatform, useProjectData } from "../../../lib/client/platform.mjs";
import PlanIdentifiers from "../../../components/eps/PlanIdentifiers";
import ActivityGrid, { useSplit } from "../../../components/eps/ActivityGrid";
import { CalendarSelect } from "../../../components/eps/WorkCalendar";
import { useEpsFmt } from "../../../components/eps/ActivityDetail";
import { COLUMNS, PLAN_COST_COLUMNS, useVersion } from "../../../components/eps/shared";
import { PLAN_COST_FIELDS } from "../../../lib/eps/costs.mjs";
import { usePrefs } from "../../../lib/client/prefs.mjs";
import { PLAN_HEAD } from "../../../lib/eps/planning.mjs";
import TemplateButton from "../../../components/ui/TemplateButton";
import PlanningActivityHistory from "../../../components/eps/PlanningActivityHistory";
import { RequestSelector } from "../../../components/eps/RequestSelector";

/**
 * A version's planning (owner's requirements 2026-10-22, «PLANING»): like the
 * daily work entry, but what is entered is the plan. The PMS and its version
 * are picked first (the version is the plan the rows belong to). Above the
 * activities: the start, days, finish, work done before, planned quantity
 * and a description — each left empty takes what the activity gives (the
 * finish = start + days − 1, done before from the daily reports, planned =
 * the whole − done before). «Add item single» (or a double click on an
 * activity) adds the selected one; «add item multi» every activity the
 * filter shows. Below: the version's rows, edited where they stand. A
 * version's plan is copied into another of the same PMS, and read from or
 * written to Excel.
 */
const BLANK = { startOn: "", days: "", endOn: "", doneBefore: "", volumePlan: "", description: "" };

export default function PlanningPage() {
  const { projectId, contractId, call } = usePlatform();
  const { t } = usePrefs();
  const { fmt, day } = useEpsFmt();
  const { pmsId, versionId, picker, pms, reloadBoard } = useVersion(contractId, { form: "planning" });
  const tree = useProjectData((id) => (versionId ? `/api/eps/activities?projectId=${id}&form=planning&versionId=${versionId}` : null), [versionId]);
  const rows = useProjectData((id) => (versionId ? `/api/eps/planning?projectId=${id}&versionId=${versionId}` : null), [versionId]);
  const [sel, setSel] = useState(null);
  const [identifierEdit, setIdentifierEdit] = useState(null);
  const selectedActivityId = sel?.kind === "act" ? sel.id : null;
  const history = useProjectData((id) => (versionId && selectedActivityId ? `/api/eps/planning?projectId=${id}&versionId=${versionId}&activityId=${selectedActivityId}&view=history` : null), [versionId, selectedActivityId]);
  const [visible, setVisible] = useState([]);
  const [f, setF] = useState(BLANK);
  const [copy, setCopy] = useState({ from: "", replace: false });
  const [msg, setMsg] = useState(null);
  const [ok, setOk] = useState(null);
  const [busy, setBusy] = useState(false);
  const [importChoice, setImportChoice] = useState(null);
  const [selectedRequest, setSelectedRequest] = useState(null);
  const importCalendarId = importChoice?.versionId === versionId ? importChoice.id : tree.data?.version?.calendar?.id || "";
  const { height, grip } = useSplit("p6-planning", 380);
  const reqAllowsCreate = !!selectedRequest && selectedRequest.canCreate;
  const reqAllowsEdit = !!selectedRequest && selectedRequest.canEdit;
  const reqAllowsDelete = !!selectedRequest && selectedRequest.canDelete;

  async function post(body, done, url = "/api/eps/planning") {
    setMsg(null); setOk(null); setBusy(true);
    try { const r = await call(url, { method: "POST", body: JSON.stringify({ projectId, reportId: selectedRequest?.id || null, requireRequest: true, ...body }) }); tree.reload(); rows.reload(); history.reload();
      if (body.kind !== "plan-edit") reloadBoard();
      if (done) setOk(r?.deferredDelete ? r.message : done(r)); return r; }
    catch (e) { setMsg(e.message); return null; } finally { setBusy(false); }
  }
  const add = (ids) => post({ kind: "plan-add", versionId, activityIds: ids, ...f },
    (r) => (r.row.skipped.length ? t("ep.pl.addedSkip", { n: r.row.added, codes: r.row.skipped.join(", ") }) : t("ep.pl.added", { n: r.row.added })));
  async function importFile(file) {
    if (!file || !importCalendarId) return;
    setMsg(null); setOk(null); setBusy(true);
    try {
      const form = new FormData();
      for (const [k, v] of Object.entries({ projectId, kind: "plan-import", versionId, calendarId: importCalendarId, reportId: selectedRequest?.id || "", requireRequest: "true" })) form.set(k, v);
      form.set("file", file);
      const res = await fetch("/api/eps/planning", { method: "POST", body: form, credentials: "same-origin" });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(b.error || t("ep.im.status", { n: res.status }));
      tree.reload(); rows.reload(); history.reload(); reloadBoard();
      setOk(t("ep.pl.imported", { added: b.row.added, updated: b.row.updated }));
    } catch (e) { setMsg(e.message); } finally { setBusy(false); }
  }
  // the version as a sheet to fill: every activity of the PMS, with this version's figures where it plans them
  async function exportSheet() {
    const XLSX = await import("xlsx");
    const planned = new Map((rows.data?.rows || []).map((r) => [r.activity_id, r]));
    const out = [PLAN_HEAD];
    const walk = (n) => { for (const a of n.activities) {
      const p = planned.get(a.id);
      out.push([n.code, a.code, p?.start_on || "", p?.days ?? "", p?.end_on || "", p?.done_before ?? "", p?.volume_plan ?? "", p?.description || ""]);
    } n.children.forEach(walk); };
    (tree.data?.roots || []).forEach(walk);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(out), "Planning");
    XLSX.writeFile(wb, `planning-${rows.data?.version.code || "version"}.xlsx`);
  }

  const plan = useMemo(() => new Map((rows.data?.rows || []).map((r) => [r.activity_id, r])), [rows.data]);
  const columns = useMemo(() => [...COLUMNS,
    { key: "inPlan", title: t("ep.pl.inPlan"), width: 70, get: (r) => (r.kind === "act" ? (plan.has(r.id) ? "✓" : "") : "") },
    { key: "pStart", title: t("ep.pl.start"), width: 90, mono: true, get: (r, x) => (plan.get(r.id) ? x.day(plan.get(r.id).start_on) : "") },
    { key: "pDays", title: t("ep.pl.days"), width: 60, mono: true, get: (r, x) => (plan.get(r.id) ? x.fmt(plan.get(r.id).days) : "") },
    { key: "pFinish", title: t("ep.pl.finish"), width: 90, mono: true, get: (r, x) => (plan.get(r.id) ? x.day(plan.get(r.id).end_on) : "") },
    { key: "pBefore", title: t("ep.pl.doneBefore"), width: 90, mono: true, get: (r, x) => (plan.get(r.id) ? x.fmt(plan.get(r.id).done_before, 10) : "") },
    { key: "pPlanned", title: t("ep.pl.planned"), width: 130, mono: true, get: (r, x) => {
      const pr = plan.get(r.id);
      if (!pr) return "";
      if (pr.stageChanged && pr.stage1VolumePlan != null) {
        return <><b style={{ color: pr.stageColor || "var(--cy)" }}>{x.fmt(pr.volume_plan, 10)}</b> <span className="sm muted">({t("ep.stage1Val", { v: x.fmt(pr.stage1VolumePlan, 10) })})</span></>;
      }
      return x.fmt(pr.volume_plan, 10);
    } },
    // the version's cost and float, read from its planning rows (item 4)
    ...PLAN_COST_COLUMNS.map((c) => ({ ...c, get: (r, x) => (plan.get(r.id)?.[c.field.col] != null ? x.fmt(plan.get(r.id)[c.field.col], 4) : "") })),
  ], [plan, t]);

  const head = (
    <div className="pagehead"><h1>{t("ep.pl.title")}</h1>
      <span className="sub">{picker} <Link href="/eps">{t("ep.link.board")}</Link> · <Link href={versionId ? `/eps/planning/preview?version=${versionId}` : "/eps/planning/preview"} data-preview-link>{t("ep.link.planPreview")}</Link> · <Link href={versionId ? `/eps/activities?version=${versionId}` : "/eps/activities"}>{t("ep.link.activities")}</Link> · <Link href="/eps/progress">{t("ep.link.entry")}</Link></span></div>);
  if (!contractId) return <div className="page"><div className="pagehead"><h1>{t("ep.pl.title")}</h1></div><p className="empty-note">{t("cs.pick")}</p></div>;
  if (tree.error || rows.error) return <div className="page">{head}<p className="err">{tree.error || rows.error}</p></div>;
  if (!pmsId) return <div className="page">{head}<p className="empty-note">{t("ep.noPlan")}</p></div>;
  if (!versionId) return <div className="page">{head}<p className="empty-note">{t("ep.pl.pickVersion")}</p></div>;
  if (!tree.data || !rows.data) return <div className="page">{head}<p className="muted">{t("common.loading")}</p></div>;
  const baseMay = rows.data.may.edit;
  const may = baseMay && (reqAllowsCreate || reqAllowsEdit || reqAllowsDelete);
  const canCreateHere = baseMay && reqAllowsCreate;
  const canEditHere = baseMay && reqAllowsEdit;
  const others = (pms?.versions || []).filter((v) => v.id !== versionId);
  const field = (k, label, type = "text", extra = {}) => (
    <span className="field" key={k}><label htmlFor={`pl-${k}`} className="sm">{label}</label>
      <input id={`pl-${k}`} type={type} dir={type === "text" && k !== "description" ? "ltr" : undefined} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} {...extra} /></span>);

  return (
    <div className="page">
      {head}
      {msg && <p className="err" role="alert">{msg}</p>}
      {ok && <p className="okmsg toast" role="status">{ok}</p>}
      <div className="toolbar-left" data-plan-bar>
        <RequestSelector projectId={projectId} contractId={contractId} formKey="planning"
          value={selectedRequest?.id || ""} onChange={setSelectedRequest} />
        {baseMay && <>
          {field("startOn", t("ep.pl.start"), "date")}
          {field("days", t("ep.pl.days"), "text", { inputMode: "numeric", style: { width: 70 } })}
          {field("endOn", t("ep.pl.finish"), "date", { disabled: String(f.days).trim() !== "", title: t("ep.pl.finishTip") })}
          {field("doneBefore", t("ep.pl.doneBefore"), "text", { inputMode: "decimal", style: { width: 100 }, placeholder: t("ep.pl.auto") })}
          {field("volumePlan", t("ep.pl.planned"), "text", { inputMode: "decimal", style: { width: 100 }, placeholder: t("ep.pl.auto") })}
          {field("description", t("ep.description"))}
          <button className="btn" type="button" disabled={busy || sel?.kind !== "act" || !canCreateHere} data-add="single" onClick={() => add([sel.id])}>{t("pg.addSingle")}</button>
          <button className="btn" type="button" disabled={busy || visible.length === 0 || !canCreateHere} data-add="multi"
            onClick={() => { if (window.confirm(t("ep.pl.addMultiAsk", { n: visible.length }))) add(visible.map((a) => a.id)); }}>{t("pg.addMulti", { n: visible.length })}</button>
          <button className="btn ghost sm" type="button" onClick={() => setF(BLANK)}>{t("ep.pl.clear")}</button>
        </>}
      </div>
      {baseMay && <>
        <p className="sm muted">{t("ep.pl.defaults")}</p>
        <div className="toolbar-left" data-plan-tools>
          {rows.data.may.fullPms && <><span className="field"><label htmlFor="pl-copy" className="sm">{t("ep.pl.copyFrom")}</label>
            <select id="pl-copy" value={copy.from} onChange={(e) => setCopy({ ...copy, from: e.target.value })}>
              <option value="">—</option>{others.map((v) => <option key={v.id} value={v.id}>{v.code} — {v.title}{v.master ? " (Master)" : ""}</option>)}</select></span>
          <label className="sm"><input type="checkbox" checked={copy.replace} onChange={(e) => setCopy({ ...copy, replace: e.target.checked })} /> {t("ep.pl.replace")}</label>
          <button className="btn ghost sm" type="button" disabled={busy || !copy.from || !canCreateHere} data-plan-copy
            onClick={() => { if (window.confirm(t("ep.pl.copyAsk", { from: others.find((v) => v.id === copy.from)?.code || "", to: rows.data.version.code })))
              post({ kind: "plan-copy", fromVersionId: copy.from, toVersionId: versionId, replace: copy.replace }, (r) => t("ep.pl.copied", r.row)); }}>{t("ep.pl.copy")}</button></>}
          <TemplateButton kind="planning" />
          {rows.data.may.export !== false && <button className="btn ghost sm" type="button" onClick={exportSheet} data-plan-export>{t("ep.pl.export")}</button>}
          {rows.data.may.fullPms && rows.data.may.import !== false && <><CalendarSelect calendars={tree.data.version.calendars} value={importCalendarId} required
            onChange={(id) => setImportChoice({ versionId, id })} />
          <label className="btn ghost sm" style={{ cursor: canCreateHere ? "pointer" : "not-allowed", opacity: canCreateHere ? 1 : 0.5 }}>{t("ep.pl.import")}
            <input type="file" accept=".xlsx,.xls" hidden data-plan-import disabled={busy || !importCalendarId || !canCreateHere} onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ""; if (x && window.confirm(t("ep.pl.importAsk", { name: x.name }))) importFile(x); }} /></label></>}
        </div>
      </>}
      <div style={{ height }}>
        <ActivityGrid planningDates data={tree.data} columns={columns} defaultCols={["code", "activityNo", "name", "unit", "volActual", "done", "inPlan", "pStart", "pDays", "pFinish", "pBefore", "pPlanned"]}
          storeKey="p6-planning" selected={sel?.id} onSelect={(r) => setSel(r)} onVisible={setVisible}
          rowEditable={selectedRequest ? (r) => (canEditHere || canCreateHere) && (!selectedRequest.allowedScopeIds || selectedRequest.allowedScopeIds.includes(r.id)) : null}
          onEditIdentifiers={canEditHere ? (row) => {
            const p = plan.get(row.id);
            if (p) setIdentifierEdit({ versionId, activity: p, planId: p.id });
          } : undefined}
          onEditActivityNo={canEditHere ? (row, activityNo) => {
            const p = plan.get(row.id);
            if (p) return post({ kind: "plan-identifiers", id: p.id, code: p.code, activityNo }, () => t("ep.identifiers.saved"));
          } : undefined}
          onOpen={canCreateHere ? (r) => { setSel(r); add([r.id]); } : null} />
      </div>
      {grip}
      <div className="p6-detail" data-plan-rows>
        <div className="p6-tabs" role="tablist"><button type="button" role="tab" aria-selected className="on">{t("ep.historyTitle")}</button></div>
        {selectedActivityId && plan.get(selectedActivityId) && <CalendarSelect calendars={tree.data.version.calendars}
          value={plan.get(selectedActivityId).calendar_id} inherited={tree.data.version.calendar?.name}
          disabled={!canEditHere || busy} onChange={(calendarId) => post({ kind: "plan-edit", id: plan.get(selectedActivityId).id, calendarId }, () => t("ep.cal.saved"))} />}
        <PlanningActivityHistory data={history.data} selected={sel} loading={history.busy} error={history.error}
          canEdit={canEditHere}
          canDelete={baseMay && reqAllowsDelete}
          onEditRow={(r) => post({ kind: "plan-edit", id: r.id, startOn: r.startOn, endOn: r.endOn, days: r.days, doneBefore: r.doneBefore, volumePlan: r.volumePlan, description: r.description }, () => t("ep.hist.saved"))}
          onDeleteRow={(r) => post({ kind: "plan-remove", id: r.id, ids: [r.id] }, () => t("ep.hist.removed"))}
          onEditIdentifiers={canEditHere && selectedActivityId && plan.has(selectedActivityId) ? () => {
            setIdentifierEdit({ versionId, activity: plan.get(selectedActivityId), planId: plan.get(selectedActivityId).id });
          } : undefined}
          onEditActivityNo={canEditHere && selectedActivityId && plan.has(selectedActivityId) ? (activityNo) =>
            post({ kind: "plan-identifiers", id: plan.get(selectedActivityId).id, code: plan.get(selectedActivityId).code, activityNo }, () => t("ep.identifiers.saved"))
          : undefined} />
        {identifierEdit?.versionId === versionId && <PlanIdentifiers key={identifierEdit.planId} {...identifierEdit}
          roots={tree.data?.roots || []} save={post} onClose={() => setIdentifierEdit(null)} />}
      </div>
    </div>
  );
}

