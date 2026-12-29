"use client";
import { useState } from "react";
import Link from "next/link";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import { Workflow, Actions, History } from "../reports/WorkflowPanel";
import ChangeRequestHistoryTable from "../eps/ChangeRequestHistoryTable";
import TileTabs from "../ui/TileTabs";
import { FileAttachmentsList, AttachmentFieldInput, FileTypeIcon, fullFileName } from "../ui/FileAttachments";
import RichFieldInput from "../forms/RichFieldInput";

function HeaderFieldInput({ f, value, onChange, history = [], idPrefix, onUploadFile, fileUrl, projectId, contractId = null, contextValues = {}, siblingRows = [] }) {
  return (
    <RichFieldInput
      f={f}
      value={value}
      onChange={onChange}
      projectId={projectId}
      contractId={contractId}
      history={history}
      siblingRows={siblingRows}
      contextValues={contextValues}
      idPrefix={idPrefix}
      onUploadFile={onUploadFile}
      fileUrl={fileUrl}
    />
  );
}

/**
 * Panel opened when clicking «ایجاد درخواست» on a workflow:
 * lists the workflow's requests with Create / Edit / Delete and builds
 * dynamic inputs from the workflow's `headerFields`.
 */
export function WorkflowRequestManager({
  workflow,
  requests = [],
  projectId,
  contractId,
  selectedId = null,
  standalone = false,
  onClose,
  onRefresh,
  onSelectRequest,
}) {
  const { call } = usePlatform();
  const { date } = usePrefs();
  const [editing, setEditing] = useState(null); // null = new mode when formOpen
  const [formOpen, setFormOpen] = useState(() => !standalone || !requests.some((r) => r.workflowId === workflow.id));
  const [title, setTitle] = useState("");
  const [reportDate, setReportDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [header, setHeader] = useState({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [ok, setOk] = useState(null);

  const STATUS_FA = { open: "باز", approved: "تأیید شده", cancelled: "رد / لغو شده" };
  const tsOf = (r) => {
    const v = Date.parse(r?.updatedAt || r?.createdAt || "");
    return Number.isFinite(v) ? v : 0;
  };
  const wfRequests = requests
    .filter((r) => r.workflowId === workflow.id)
    .sort((a, b) => tsOf(b) - tsOf(a));

  const startNew = () => {
    setEditing(null);
    setTitle("");
    setReportDate(new Date().toISOString().slice(0, 10));
    setHeader({});
    setFormOpen(true);
    setMsg(null);
    setOk(null);
  };

  const startEdit = async (req) => {
    setMsg(null);
    setOk(null);
    try {
      const detail = await call(`/api/desk?projectId=${projectId}&id=${req.id}`);
      setEditing(req);
      setTitle(req.title || "");
      setReportDate(String(req.reportDate || "").slice(0, 10));
      setHeader(detail.headerValues || {});
      setFormOpen(true);
    } catch (e) {
      setMsg(e.message);
    }
  };

  const [deleteDialog, setDeleteDialog] = useState(null); // { req, reason, hardDelete }

  const removeReq = (req) => {
    setDeleteDialog({ req, reason: "حذف درخواست", hardDelete: false });
  };

  const confirmDeleteReq = async () => {
    if (!deleteDialog?.req) return;
    const { req, reason, hardDelete } = deleteDialog;
    setBusy(true);
    setMsg(null);
    setOk(null);
    try {
      await call("/api/desk", {
        method: "POST",
        body: JSON.stringify({ projectId, kind: "delete-request", reportId: req.id, comment: reason || "حذف درخواست", hardDelete: !!hardDelete }),
      });
      setOk(hardDelete ? `درخواست ${req.reportNo} به همراه تاریخچه به‌طور کامل از سیستم حذف شد (تا ۲۴ ساعت قابل بازیابی است).` : `درخواست ${req.reportNo} لغو شد (تا ۲۴ ساعت قابل بازیابی است).`);
      setDeleteDialog(null);
      onRefresh();
    } catch (e) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  };

  const submitForm = async (e) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    setOk(null);
    try {
      if (editing) {
        await call("/api/desk", {
          method: "POST",
          body: JSON.stringify({ projectId, kind: "edit-request", reportId: editing.id, title, header }),
        });
        setOk(`درخواست ${editing.reportNo} ویرایش شد.`);
        setEditing(null);
        setFormOpen(false);
      } else {
        const res = await call("/api/desk", {
          method: "POST",
          body: JSON.stringify({
            projectId,
            contractId: contractId || null,
            kind: "create-request",
            workflowId: workflow.id,
            title,
            reportDate,
            header,
          }),
        });
        setOk(`درخواست ${res.row?.report_no || ""} ایجاد شد.`);
        setTitle("");
        setHeader({});
        if (res.row?.id) onSelectRequest?.(res.row.id);
      }
      onRefresh();
    } catch (e2) {
      setMsg(e2.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card" data-workflow-request-manager={workflow.id} style={{ border: "1px solid var(--cy)" }}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <h2 style={{ margin: 0 }}>
          درخواست‌های گردش کار: {workflow.name} {workflow.code ? <span className="mono sm muted">({workflow.code})</span> : null}
        </h2>
        <div className="row" style={{ gap: 6 }}>
          {workflow.canCreate && <button type="button" className="btn sm" onClick={startNew}>+ درخواست جدید</button>}
          <button type="button" className="btn ghost sm" onClick={onClose}>{standalone ? "بازگشت به درخواست‌های من" : "بستن"}</button>
        </div>
      </div>

      {msg && <p className="err" role="alert">{msg}</p>}
      {ok && <p className="okmsg" role="status">{ok}</p>}

      {deleteDialog && (
        <div role="dialog" aria-modal="true" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.45)", zIndex: 90, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div className="card" style={{ maxWidth: 460, width: "100%", display: "grid", gap: 10 }}>
            <h3 style={{ margin: 0 }}>حذف / لغو درخواست {deleteDialog.req.reportNo}</h3>
            <div className="field">
              <label htmlFor="del-req-reason">دلیل حذف یا لغو</label>
              <input id="del-req-reason" value={deleteDialog.reason} onChange={(e) => setDeleteDialog({ ...deleteDialog, reason: e.target.value })} />
            </div>
            <label className="sm" style={{ display: "flex", gap: 8, alignItems: "center", padding: "8px 10px", border: "1px solid var(--bad, #c62828)", borderRadius: 6, background: "rgba(198,40,40,.06)" }}>
              <input type="checkbox" checked={deleteDialog.hardDelete} onChange={(e) => setDeleteDialog({ ...deleteDialog, hardDelete: e.target.checked })} />
              <span><strong>حذف کامل درخواست از سیستم</strong> (به همراه تمام تاریخچه؛ در غیر این صورت وضعیت «لغو شد» ثبت می‌شود)</span>
            </label>
            <p className="sm muted" style={{ margin: 0 }}>در هر دو حالت، امکان بازیابی این درخواست تا ۲۴ ساعت از بخش «درخواست‌های قابل بازیابی» وجود دارد.</p>
            <div className="row" style={{ gap: 8, justifyContent: "flex-end" }}>
              <button type="button" className="btn ghost sm" disabled={busy} onClick={() => setDeleteDialog(null)}>انصراف</button>
              <button type="button" className="btn sm" style={{ background: "var(--bad, #c62828)", color: "#fff" }} disabled={busy} onClick={confirmDeleteReq}>
                {deleteDialog.hardDelete ? "تأیید حذف کامل" : "تأیید لغو درخواست"}
              </button>
            </div>
          </div>
        </div>
      )}

      {formOpen && (editing || workflow.canCreate) && (
        <form onSubmit={submitForm} style={{ marginTop: 10, padding: 10, background: "var(--panel)", borderRadius: 6, border: "1px solid var(--rule)" }}>
          <h3 style={{ marginTop: 0 }}>{editing ? `ویرایش درخواست ${editing.reportNo}` : "ایجاد درخواست جدید"}</h3>
          <div className="grid2">
            <div className="field">
              <label htmlFor="wfr-title">عنوان درخواست</label>
              <input id="wfr-title" required value={title} onChange={(e) => setTitle(e.target.value)} placeholder={`مثلاً: درخواست تغییرات ${workflow.name}`} />
            </div>
            {!editing && (
              <div className="field">
                <label htmlFor="wfr-date">تاریخ درخواست</label>
                <input id="wfr-date" type="date" required value={reportDate} onChange={(e) => setReportDate(e.target.value)} />
              </div>
            )}
            {(workflow.headerFields || []).map((f) => (
              <div className="field" key={f.key} style={f.type === "long_text" ? { gridColumn: "1 / -1" } : undefined}>
                <label htmlFor={`wfr-h-${f.key}`}>{f.label}{f.required ? " *" : ""}</label>
                <HeaderFieldInput
                  f={f}
                  value={header[f.key]}
                  onChange={(val) => setHeader((prev) => ({ ...prev, [f.key]: val }))}
                  history={workflow.fieldHistory?.[f.key] || []}
                  projectId={projectId}
                  contractId={contractId}
                  contextValues={header}
                  idPrefix="wfr-h"
                />
              </div>
            ))}
          </div>
          <div className="row" style={{ gap: 8, marginTop: 8 }}>
            <button type="submit" className="btn sm" disabled={busy}>{editing ? "ذخیرهٔ تغییرات" : "ثبت درخواست"}</button>
            <button type="button" className="btn ghost sm" onClick={() => { setFormOpen(false); setEditing(null); }}>انصراف</button>
          </div>
        </form>
      )}

      <div className="tablewrap" style={{ marginTop: 10 }}>
        <table className="dtable sm">
          <thead>
            <tr>
              <th>شماره</th>
              <th>عنوان</th>
              <th>تاریخ</th>
              <th>مرحله</th>
              <th>وضعیت</th>
              <th>عملیات</th>
            </tr>
          </thead>
          <tbody>
            {wfRequests.length === 0 ? (
              <tr><td colSpan={6} className="muted">درخواستی برای این گردش کار ثبت نشده است.</td></tr>
            ) : (
              wfRequests.map((r) => (
                <tr
                  key={r.id}
                  className={r.id === selectedId ? "sel" : ""}
                  data-current={r.id === selectedId || undefined}
                  data-wf-request={r.reportNo}
                  style={{ cursor: "pointer" }}
                  onClick={() => onSelectRequest?.(r.id)}
                >
                  <td className="mono">{r.reportNo}</td>
                  <td><button type="button" className="linkbtn" onClick={() => onSelectRequest?.(r.id)}>{r.title || "—"}</button></td>
                  <td className="mono">{date(r.reportDate)}</td>
                  <td>{r.stageName || "—"}</td>
                  <td><span className={`pill ${r.status === "approved" ? "ok" : r.status === "cancelled" ? "bad" : ""}`}>{STATUS_FA[r.status] || r.status}</span></td>
                  <td className="row" style={{ gap: 4, whiteSpace: "nowrap" }} onClick={(e) => e.stopPropagation()}>
                    <button type="button" className="btn ghost sm" onClick={() => onSelectRequest?.(r.id)}>نمایش جزئیات</button>
                    {r.editable && <button type="button" className="btn ghost sm" onClick={() => startEdit(r)}>ویرایش</button>}
                    {(r.deletable || workflow.canDelete) && r.status === "open" && (
                      <button type="button" className="btn ghost sm" style={{ color: "var(--bad)" }} onClick={() => removeReq(r)}>حذف</button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/**
 * Horizontal subforms rendered side-by-side when clicking a request row on /desk:
 *  - Accessible form change subforms (with tree parents + inline edit + previous request history table)
 *  - Photos subform
 *  - Attachments subform
 *  - Notes subform
 *  - Signatures / Actions subform
 *  - History subform
 *  - Cover subform (if coverEnabled on workflow)
 */
export function RequestHorizontalSubforms({ request, onParentRefresh }) {
  const { projectId, call } = usePlatform();
  const { t, dateTime } = usePrefs();
  const { data, error, reload } = useProjectData(
    (id) => (request?.id ? `/api/desk?projectId=${id}&id=${request.id}` : null),
    [request?.id]
  );
  const [msg, setMsg] = useState(null);
  const [ok, setOk] = useState(null);
  const [noteBody, setNoteBody] = useState("");
  const [selectedEntityByForm, setSelectedEntityByForm] = useState({});
  const [inlineEdit, setInlineEdit] = useState(null);
  const [uploadState, setUploadState] = useState({ photoName: "", photoCaption: "", photoFile: null, fileName: "", fileObj: null, coverFile: null });

  const postDesk = async (body, done) => {
    setMsg(null);
    setOk(null);
    try {
      const r = await call("/api/desk", { method: "POST", body: JSON.stringify({ projectId, reportId: request.id, ...body }) });
      await Promise.all([Promise.resolve(reload()), Promise.resolve(onParentRefresh?.())]);
      if (done) setOk(typeof done === "function" ? done(r) : done);
      return r;
    } catch (e) {
      setMsg(e.message);
      return null;
    }
  };

  const uploadKind = async (kind, fileObj, extra = {}) => {
    if (!fileObj) return;
    setMsg(null);
    setOk(null);
    const form = new FormData();
    form.set("projectId", projectId);
    form.set("reportId", request.id);
    form.set("kind", kind);
    for (const [k, v] of Object.entries(extra)) if (v) form.set(k, v);
    form.set("file", fileObj);
    const res = await fetch("/api/desk", { method: "POST", body: form, credentials: "same-origin" });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) { setMsg(json.error || `خطای سرور (${res.status})`); return null; }
    reload();
    setOk("با موفقیت بارگذاری شد.");
    return json.row || true;
  };

  const uploadAttachmentMeta = async (fileObj) => {
    const saved = await uploadKind("file", fileObj, { name: fileObj.name });
    if (!saved || typeof saved !== "object") return null;
    return {
      fileId: saved.id,
      name: saved.name || fileObj.name,
      contentType: fileObj.type || null,
      byteSize: fileObj.size || null,
      tags: Array.isArray(saved.tags) ? saved.tags : [],
    };
  };

  const saveInlineItem = async (formKey, item) => {
    setMsg(null);
    setOk(null);
    try {
      if (formKey === "pms") {
        await call("/api/eps", {
          method: "POST",
          body: JSON.stringify({
            projectId,
            kind: "pms",
            id: item.entityId,
            code: inlineEdit.code,
            title: inlineEdit.title,
            description: inlineEdit.description,
            budgetPlan: inlineEdit.budgetPlan === "" ? null : inlineEdit.budgetPlan,
            reportId: request.id,
            requireRequest: true,
          }),
        });
      } else if (formKey === "wbs") {
        await call("/api/eps", {
          method: "POST",
          body: JSON.stringify({
            projectId,
            pmsId: item.pmsId,
            kind: "node",
            id: item.entityId,
            parentId: item.parentId || null,
            code: inlineEdit.code,
            name: inlineEdit.title,
            wf: inlineEdit.wf === "" ? null : inlineEdit.wf,
            description: inlineEdit.description,
            reportId: request.id,
            requireRequest: true,
          }),
        });
      } else if (formKey === "activity") {
        await call("/api/eps", {
          method: "POST",
          body: JSON.stringify({
            projectId,
            kind: "activity",
            id: item.entityId,
            nodeId: item.parentId,
            code: inlineEdit.code,
            name: inlineEdit.title,
            wf: inlineEdit.wf === "" ? null : inlineEdit.wf,
            description: inlineEdit.description,
            reportId: request.id,
            requireRequest: true,
          }),
        });
      }
      setInlineEdit(null);
      setOk("ردیف با موفقیت ویرایش شد.");
      reload();
    } catch (e) {
      setMsg(e.message);
    }
  };

  if (error) return <p className="err" role="alert">{error}</p>;
  if (!data) return <p className="muted">{t("common.loading")}</p>;

  const photos = (data.files || []).filter((f) => f.kind === "photo");
  const files = (data.files || []).filter((f) => f.kind === "file");
  const cover = (data.files || []).find((f) => f.kind === "cover") || null;
  const fileUrl = (fid) => `/api/desk?projectId=${projectId}&file=${fid}`;
  const ACTION_FA = { create: "ایجاد", update: "ویرایش", delete: "حذف" };

  const formTiles = (data.accessibleForms || []).map((fm) => {
    const isTracked = fm.tracked !== false && ["pms", "wbs", "activity", "planning", "progress"].includes(fm.formKey);
    const items = isTracked
      ? (data.formChanges?.[fm.formKey]?.items
        || (fm.formKey === "pms" ? data.formChanges?.version?.items : null)
        || [])
      : [];
    const pickedEntityId = selectedEntityByForm[fm.formKey] || items[0]?.entityId || null;
    return {
      key: `form:${fm.formKey}`,
      title: fm.label,
      badge: isTracked ? items.length : undefined,
      attrs: { "data-desk-form-subform": fm.formKey },
      content: !isTracked ? (
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <span className="sm muted">دسترسی به فرم «{fm.label}» در گردش کار این درخواست فعال است.</span>
          <Link href={`${fm.href}?report=${encodeURIComponent(request.id)}&requestId=${encodeURIComponent(request.id)}`} className="btn sm">باز کردن {fm.label}</Link>
        </div>
      ) : (
        <>
          <div className="row" style={{ justifyContent: "flex-end", alignItems: "center" }}>
            <Link href={`${fm.href}?requestId=${encodeURIComponent(request.id)}`} className="btn ghost sm">باز کردن فرم</Link>
          </div>
          {items.length === 0 ? (
            <p className="empty-note sm">تغییری در این درخواست برای این فرم ثبت نشده است.</p>
          ) : (
            <div className="tablewrap" style={{ marginTop: 6 }}>
              <table className="dtable sm">
                <thead>
                  <tr>
                    <th>عملیات</th>
                    <th>مسیر والد / ردیف</th>
                    <th>مقدار تغییر</th>
                    <th>مرحله</th>
                    {(data.editable || data.isCurrentStageApprover || items.some((x) => x.action === "delete")) && <th>تأیید / عملیات</th>}
                  </tr>
                </thead>
                <tbody>
                  {items.map((it) => {
                    const label = it.afterData?.code || it.beforeData?.code || it.afterData?.name || it.beforeData?.name || it.afterData?.title || it.beforeData?.title || it.entityId.slice(0, 8);
                    const titleVal = it.afterData?.name || it.afterData?.title || it.beforeData?.name || it.beforeData?.title || "";
                    const isEditingThis = inlineEdit?.id === it.id;
                    const delStatusLabel = it.deleteStatus === "executed"
                      ? "حذف نهایی شد"
                      : it.deleteStatus === "rejected"
                        ? "عدم تأیید حذف (حفظ شد)"
                        : it.deleteStatus === "pending"
                          ? "در انتظار تأیید مراحل"
                          : null;
                    const delPillTone = it.deleteStatus === "executed" ? "bad" : it.deleteStatus === "rejected" ? "ok" : "warn";
                    return (
                      <tr key={it.id} className={pickedEntityId === it.entityId ? "sel" : ""}
                        onClick={() => setSelectedEntityByForm((prev) => ({ ...prev, [fm.formKey]: it.entityId }))}>
                        <td>
                          <span className="pill">{ACTION_FA[it.action] || it.action}</span>
                          {it.action === "delete" && delStatusLabel && (
                            <div style={{ marginTop: 4 }}>
                              <span className={`pill ${delPillTone}`} data-delete-status={it.deleteStatus}>{delStatusLabel}</span>
                            </div>
                          )}
                        </td>
                        <td>
                          {it.parentChain?.length > 0 && (
                            <div className="sm muted">
                              {it.parentChain.map((p) => `${p.code} ${p.name}`).join(" › ")}
                            </div>
                          )}
                          <b>{label}</b> {titleVal && titleVal !== label ? `— ${titleVal}` : ""}
                          {it.action === "delete" && (it.stageDeleteVotes || []).length > 0 && (
                            <div className="row" style={{ gap: 4, flexWrap: "wrap", marginTop: 4 }}>
                              {it.stageDeleteVotes.map((sv) => (
                                <span key={sv.stageSeq} className={`pill ${sv.decision === "approve" ? "ok" : sv.decision === "reject" ? "bad" : ""}`}>
                                  {sv.stageName}: {sv.decision === "approve" ? "تأیید حذف" : sv.decision === "reject" ? "عدم تأیید" : "در انتظار"}
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                        <td style={it.stageColor ? { color: it.stageColor } : undefined}>{it.summaryValue || "—"}</td>
                        <td className="sm">{it.stageName || `#${it.stageSeq}`}</td>
                        {(data.editable || data.isCurrentStageApprover || items.some((x) => x.action === "delete")) && (
                          <td onClick={(e) => e.stopPropagation()}>
                            {it.action === "delete" && it.canDecideDelete && (
                              <div className="row" style={{ gap: 4, flexWrap: "wrap" }} data-delete-decision-row={it.changeId || it.id}>
                                <button
                                  type="button"
                                  data-delete-approve={it.changeId || it.id}
                                  className={`btn sm${it.myStageDeleteDecision === "approve" ? "" : " ghost"}`}
                                  style={it.myStageDeleteDecision === "approve" ? { borderColor: "var(--ok)" } : undefined}
                                  onClick={() => postDesk({ kind: "delete-decision", changeId: it.changeId || it.id, decision: "approve" }, "تأیید حذف ردیف برای این مرحله ثبت شد.")}
                                >
                                  تأیید حذف
                                </button>
                                <button
                                  type="button"
                                  data-delete-reject={it.changeId || it.id}
                                  className={`btn sm${it.myStageDeleteDecision === "reject" ? " danger" : " ghost"}`}
                                  onClick={() => postDesk({ kind: "delete-decision", changeId: it.changeId || it.id, decision: "reject" }, "عدم تأیید حذف ردیف برای این مرحله ثبت شد.")}
                                >
                                  عدم تأیید حذف
                                </button>
                              </div>
                            )}
                            {data.editable && ["pms", "wbs", "activity"].includes(fm.formKey) && it.action !== "delete" && !isEditingThis && (
                              <button type="button" className="btn ghost sm" onClick={(e) => {
                                e.stopPropagation();
                                const src = it.afterData || it.beforeData || {};
                                setInlineEdit({
                                  id: it.id,
                                  code: src.code || "",
                                  title: src.title || src.name || "",
                                  wf: src.wf ?? "",
                                  budgetPlan: src.budget_plan ?? "",
                                  description: src.description || "",
                                });
                              }}>ویرایش</button>
                            )}
                            {isEditingThis && (
                              <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
                                <input style={{ width: 90 }} value={inlineEdit.title} onChange={(e) => setInlineEdit({ ...inlineEdit, title: e.target.value })} />
                                <button type="button" className="btn sm" onClick={() => saveInlineItem(fm.formKey, it)}>ذخیره</button>
                                <button type="button" className="btn ghost sm" onClick={() => setInlineEdit(null)}>لغو</button>
                              </div>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <div style={{ marginTop: 10, paddingTop: 8, borderTop: "1px solid var(--rule)" }}>
            <ChangeRequestHistoryTable
              projectId={projectId}
              formKey={fm.formKey}
              entityId={pickedEntityId}
              title="تاریخچهٔ درخواست‌های قبلی"
              emptyText="سابقهٔ درخواست قبلی برای این ردیف ثبت نشده است."
            />
          </div>
        </>
      ),
    };
  });

  const tiles = [
    ...formTiles,
    {
      key: "photos",
      title: "عکس‌ها",
      badge: photos.length,
      attrs: { "data-desk-subform-photos": "" },
      content: (
        <>
          {data.editable && (
            <form className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "end", marginBottom: 8 }}
              onSubmit={async (e) => {
                e.preventDefault();
                if (await uploadKind("photo", uploadState.photoFile, { name: uploadState.photoName, caption: uploadState.photoCaption })) {
                  setUploadState((s) => ({ ...s, photoName: "", photoCaption: "", photoFile: null }));
                  e.target.reset();
                }
              }}>
              <input type="file" accept="image/png,image/jpeg,image/webp" required
                onChange={(e) => setUploadState((s) => ({ ...s, photoFile: e.target.files?.[0] || null }))} />
              <input placeholder="عنوان عکس" value={uploadState.photoName}
                onChange={(e) => setUploadState((s) => ({ ...s, photoName: e.target.value }))} />
              <input placeholder="توضیح" value={uploadState.photoCaption}
                onChange={(e) => setUploadState((s) => ({ ...s, photoCaption: e.target.value }))} />
              <button type="submit" className="btn sm">الصاق عکس</button>
            </form>
          )}
          {photos.length === 0 ? <p className="empty-note sm">عکسی پیوست نشده است.</p> : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(130px,1fr))", gap: 8 }}>
              {photos.map((ph) => (
                <figure key={ph.id} style={{ margin: 0 }}>
                  <img src={fileUrl(ph.id)} alt={ph.caption || ph.name} style={{ width: "100%", height: 100, objectFit: "cover", borderRadius: 6 }} />
                  <figcaption className="sm">
                    <div>{ph.caption || ph.name}</div>
                    {data.editable && (
                      <button type="button" className="btn ghost sm" onClick={() => postDesk({ kind: "file-remove", fileId: ph.id }, "عکس حذف شد.")}>حذف</button>
                    )}
                  </figcaption>
                </figure>
              ))}
            </div>
          )}
        </>
      ),
    },
    {
      key: "files",
      title: "پیوست‌ها",
      badge: files.length,
      attrs: { "data-desk-subform-files": "" },
      content: (
        <FileAttachmentsList
          files={files}
          fileUrl={fileUrl}
          editable={!!data.editable}
          dateTime={dateTime}
          onUpload={(fileObj, meta) => uploadKind("file", fileObj, meta)}
          onRemove={(fileId) => postDesk({ kind: "file-remove", fileId }, "پیوست حذف شد.")}
          onUpdateTags={(fileId, tags) => postDesk({ kind: "file-tags", fileId, tags }, "برچسب‌های پیوست ذخیره شد.")}
        />
      ),
    },
    {
      key: "notes",
      title: "توضیحات",
      badge: (data.notes || []).length,
      attrs: { "data-desk-subform-notes": "" },
      content: (
        <>
          <form className="row" style={{ gap: 6, marginBottom: 8 }}
            onSubmit={async (e) => {
              e.preventDefault();
              if (await postDesk({ kind: "add-note", body: noteBody }, "توضیح ثبت شد.")) setNoteBody("");
            }}>
            <input required placeholder="توضیح جدید…" value={noteBody} onChange={(e) => setNoteBody(e.target.value)} style={{ flex: 1 }} />
            <button type="submit" className="btn sm">ثبت</button>
          </form>
          {(data.notes || []).length === 0 ? <p className="empty-note sm">توضیحی ثبت نشده است.</p> : (
            <ul className="sm" style={{ paddingInlineStart: 18 }}>
              {data.notes.map((n) => (
                <li key={n.id}>
                  <b>{n.created_name || "—"}</b> <span className="muted mono">({dateTime(n.created_at)})</span>: {n.body}
                </li>
              ))}
            </ul>
          )}
        </>
      ),
    },
    {
      key: "signatures",
      title: "امضاء",
      attrs: { "data-desk-subform-signatures": "" },
      content: (
        <>
          <Workflow v={data.workflowView || data} />
          <Actions v={data.workflowView || data} users={data.users || []} post={postDesk} />
        </>
      ),
    },
    {
      key: "history",
      title: "تاریخچه",
      attrs: { "data-desk-subform-history": "" },
      content: (
        <>
          <History v={data.workflowView || data} />
          {(data.deleteHistory || []).length > 0 && (
            <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid var(--rule)" }} data-delete-history>
              <h3>تاریخچهٔ درخواست‌های حذف ردیف‌ها ({data.deleteHistory.length})</h3>
              <div className="tablewrap">
                <table className="dtable sm">
                  <thead>
                    <tr>
                      <th>فرم</th>
                      <th>ردیف</th>
                      <th>تأییدهای مراحل</th>
                      <th>وضعیت نهایی حذف</th>
                      <th>زمان اجرای حذف</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.deleteHistory.map((d) => {
                      const lbl = d.beforeData?.code || d.beforeData?.name || d.beforeData?.title || d.entityId?.slice(0, 8);
                      return (
                        <tr key={d.id}>
                          <td className="sm">{d.formLabel}</td>
                          <td><b>{lbl}</b></td>
                          <td className="sm">
                            {(d.stageDeleteVotes || []).map((sv) => `${sv.stageName}: ${sv.decision === "approve" ? "تأیید حذف" : sv.decision === "reject" ? "عدم تأیید" : "در انتظار"}`).join(" | ") || "—"}
                          </td>
                          <td>
                            <span className={`pill ${d.deleteStatus === "executed" ? "bad" : d.deleteStatus === "rejected" ? "ok" : "warn"}`}>
                              {d.deleteStatus === "executed" ? "حذف نهایی شد" : d.deleteStatus === "rejected" ? "حفظ شد" : "در انتظار تأیید مراحل"}
                            </span>
                          </td>
                          <td className="mono sm">{d.executedAt ? dateTime(d.executedAt) : "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      ),
    },
    ...(data.subforms || []).map((sf) => {
      const sfRows = Array.isArray(data.subformValues?.[sf.key]) ? data.subformValues[sf.key] : [];
      return {
        key: `custom:${sf.key}`,
        title: sf.title,
        badge: sfRows.length,
        attrs: { "data-desk-custom-subform": sf.key },
        content: (
            <CustomSubformPanel
            subform={sf}
            rows={sfRows}
            editable={!!data.editable}
            projectId={projectId}
            fileUrl={fileUrl}
            onUploadFile={uploadAttachmentMeta}
            onSave={(nextRows) => postDesk({ kind: "save-subform", subformKey: sf.key, rows: nextRows }, `زیرفرم «${sf.title}» ذخیره شد.`)}
          />
        ),
      };
    }),
    ...(data.coverEnabled ? [{
      key: "cover",
      title: "کاور (Cover)",
      attrs: { "data-desk-subform-cover": "" },
      content: (
        <>
          {cover ? (
            <div style={{ marginBottom: 8 }}>
              <img src={fileUrl(cover.id)} alt="Cover" style={{ width: "100%", maxHeight: 200, objectFit: "cover", borderRadius: 8 }} />
            </div>
          ) : (
            <p className="empty-note sm">تصویر کاوری ثبت نشده است.</p>
          )}
          {data.editable && (
            <form className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "end" }}
              onSubmit={async (e) => {
                e.preventDefault();
                if (await uploadKind("cover", uploadState.coverFile, { name: "cover" })) {
                  setUploadState((s) => ({ ...s, coverFile: null }));
                  e.target.reset();
                }
              }}>
              <input type="file" accept="image/png,image/jpeg,image/webp" required
                onChange={(e) => setUploadState((s) => ({ ...s, coverFile: e.target.files?.[0] || null }))} />
              <button type="submit" className="btn sm">{cover ? "تغییر عکس کاور" : "بارگذاری عکس کاور"}</button>
            </form>
          )}
        </>
      ),
    }] : []),
  ];

  return (
    <div style={{ marginTop: 12 }} data-desk-horizontal-subforms>
      {msg && <p className="err" role="alert">{msg}</p>}
      {ok && <p className="okmsg" role="status">{ok}</p>}
      {(data.headerFields || []).length > 0 && (
        <div className="card" style={{ marginBottom: 8 }}>
          <h3 style={{ marginTop: 0 }}>سربرگ درخواست {data.report?.reportNo}</h3>
          <div className="row" style={{ gap: 16, flexWrap: "wrap" }}>
            {data.headerFields.map((hf) => (
              <span key={hf.key} className="sm">
                <span className="muted">{hf.label}: </span>
                <b>{data.headerValues?.[hf.key] == null || data.headerValues?.[hf.key] === "" ? "—" : String(data.headerValues[hf.key])}</b>
              </span>
            ))}
          </div>
        </div>
      )}

      <div data-desk-subforms>
        <TileTabs
          name="desk-request"
          storageKey="epc.desk.requestTile"
          ariaLabel="زیرفرم‌های درخواست"
          tiles={tiles}
        />
      </div>
    </div>
  );
}

function CustomSubformPanel({ subform, rows = [], editable = false, projectId = null, fileUrl, onUploadFile, onSave }) {
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const fields = Array.isArray(subform?.fields) ? subform.fields : [];
  const activeRows = draft || rows;

  const setCell = (ri, key, val) => {
    setDraft((prev) => (prev || rows).map((r, i) => (i === ri ? { ...r, [key]: val } : r)));
  };

  const renderValue = (f, val) => {
    if (f.type === "attachment") {
      const list = Array.isArray(val) ? val : [];
      if (!list.length) return "—";
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          {list.map((item, idx) => {
            const dn = fullFileName(item.name, item.contentType);
            const href = item.fileId && fileUrl ? fileUrl(item.fileId) : null;
            return (
              <span key={idx} className="row" style={{ gap: 4, alignItems: "center" }}>
                <FileTypeIcon name={dn} contentType={item.contentType} size={15} />
                {href ? <a href={href} className="sm"><bdi dir="ltr">{dn}</bdi></a> : <span className="sm"><bdi dir="ltr">{dn}</bdi></span>}
              </span>
            );
          })}
        </div>
      );
    }
    if (f.type === "check") return val ? "✓" : "—";
    if (val === null || val === undefined || val === "") return "—";
    if (f.type === "decimal" && Number.isFinite(Number(val))) {
      const dec = Number.isInteger(Number(f.decimals)) ? Number(f.decimals) : 2;
      return <span className="mono" dir="ltr">{Number(val).toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: Math.max(dec, 4) })}</span>;
    }
    if (f.type === "long_text") {
      return <div style={{ resize: "horizontal", overflow: "auto", minWidth: 160, maxWidth: 600, whiteSpace: "pre-wrap" }}>{String(val)}</div>;
    }
    return String(val);
  };

  const commit = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      const ok = await onSave(draft);
      if (ok) setDraft(null);
    } finally { setBusy(false); }
  };

  return (
    <div data-custom-subform-panel={subform.key}>
      <div className="tablewrap">
        <table className="dtable sm">
          <thead>
            <tr>
              <th>#</th>
              {fields.map((f) => (
                <th
                  key={f.key}
                  style={f.type === "long_text" ? { resize: "horizontal", overflow: "auto", minWidth: 180 } : undefined}
                >
                  {f.label}{f.required ? " *" : ""}
                </th>
              ))}
              {draft && <th />}
            </tr>
          </thead>
          <tbody>
            {activeRows.length === 0 ? (
              <tr><td colSpan={fields.length + (draft ? 2 : 1)} className="muted sm">ردیفی در این زیرفرم ثبت نشده است.</td></tr>
            ) : (
              activeRows.map((row, ri) => (
                <tr key={row.id || ri}>
                  <td className="mono">{ri + 1}</td>
                  {fields.map((f) => (
                    <td key={f.key}>
                      {draft ? (
                        <HeaderFieldInput
                          f={f}
                          value={row[f.key]}
                          onChange={(val) => setCell(ri, f.key, val)}
                          projectId={projectId}
                          contextValues={row}
                          siblingRows={activeRows}
                          idPrefix={`csf-${subform.key}-${ri}`}
                          onUploadFile={onUploadFile}
                          fileUrl={fileUrl}
                        />
                      ) : renderValue(f, row[f.key])}
                    </td>
                  ))}
                  {draft && (
                    <td>
                      <button type="button" className="btn ghost sm" onClick={() => setDraft(draft.filter((_, i) => i !== ri))}>حذف</button>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {editable && (
        <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: "wrap" }}>
          {!draft ? (
            <button type="button" className="btn ghost sm" onClick={() => setDraft(structuredClone(rows))}>ویرایش / افزودن ردیف</button>
          ) : (
            <>
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => setDraft([...draft, { id: `sr_${Date.now().toString(36)}` }])}
              >
                + ردیف جدید
              </button>
              <button type="button" className="btn sm" disabled={busy} onClick={commit}>ذخیرهٔ زیرفرم</button>
              <button type="button" className="btn ghost sm" disabled={busy} onClick={() => setDraft(null)}>انصراف</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
