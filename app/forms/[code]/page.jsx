"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { usePlatform, useProjectData } from "../../../lib/client/platform.mjs";
import { localToday } from "../../../components/ui/WorkDate";
import { Workflow, Actions, History } from "../../../components/reports/WorkflowPanel";
import TileTabs from "../../../components/ui/TileTabs";
import { AttachmentFieldInput, FileTypeIcon, fullFileName } from "../../../components/ui/FileAttachments";
import RichFieldInput from "../../../components/forms/RichFieldInput";

import TableKit from "../../../components/ui/TableKit";
/**
 * One handover form: its reports, a new one for a day — its rows typed, or
 * taken from the work the employer accepted that day in the form's section
 * — and a report through its workflow: edited while its stage allows,
 * signed, approved, printed. What each person may do is the workflow's.
 */
const shown = (f, v, fileUrl) => {
  if (f.type === "attachment") {
    const list = Array.isArray(v) ? v : [];
    if (!list.length) return "—";
    return (
      <span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
        {list.map((item, idx) => {
          const dn = fullFileName(item.name, item.contentType);
          const href = item.fileId && fileUrl ? fileUrl(item.fileId) : null;
          return (
            <span key={idx} className="row" style={{ gap: 4, alignItems: "center" }}>
              <FileTypeIcon name={dn} contentType={item.contentType} size={14} />
              {href ? <a href={href} className="sm"><bdi dir="ltr">{dn}</bdi></a> : <span className="sm"><bdi dir="ltr">{dn}</bdi></span>}
            </span>
          );
        })}
      </span>
    );
  }
  if (v === null || v === undefined || v === "") return "—";
  if (f.type === "check") return v ? "✓" : "—";
  if (f.type === "decimal" && Number.isFinite(Number(v))) {
    const dec = Number.isInteger(Number(f.decimals)) ? Number(f.decimals) : 2;
    return <span className="mono" dir="ltr">{Number(v).toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: Math.max(dec, 4) })}</span>;
  }
  if (f.type === "number") return Number(v).toLocaleString("fa-IR");
  if (f.type === "long_text") return <div style={{ resize: "horizontal", overflow: "auto", minWidth: 160, maxWidth: 600, whiteSpace: "pre-wrap" }}>{String(v)}</div>;
  return String(v);
};

function Input({ f, value, on, id, onUploadFile, fileUrl, projectId = null, contractId = null, contextValues = {}, siblingRows = [] }) {
  return (
    <RichFieldInput
      f={f}
      value={value}
      onChange={on}
      idPrefix={id || "fi"}
      projectId={projectId}
      contractId={contractId}
      contextValues={contextValues}
      siblingRows={siblingRows}
      onUploadFile={onUploadFile}
      fileUrl={fileUrl}
    />
  );
}

export default function FormReportsPage() {
  const { code } = useParams();
  const { projectId, contractId, call, reload: reloadShell } = usePlatform();
  const { data, error, reload } = useProjectData((id) => `/api/forms?projectId=${id}&code=${encodeURIComponent(code)}&contractId=${contractId}`, [code, contractId]);
  const [openId, setOpenId] = useState(() => {
    if (typeof window === "undefined") return null;
    const p = new URLSearchParams(window.location.search);
    return p.get("report") || p.get("id") || null;
  });
  // a request named in the link (the desk's «open», owner's requirements 2026-10-22, item 14) opens at once
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const r = p.get("report") || p.get("id");
    if (r) setOpenId(r);
  }, []);
  const [msg, setMsg] = useState(null);
  const [ok, setOk] = useState(null);
  const prevContract = useRef(contractId);
  useEffect(() => {
    if (prevContract.current && prevContract.current !== contractId) {
      setOpenId(null);
      setMsg(null);
      setOk(null);
    }
    prevContract.current = contractId;
  }, [contractId]);
  async function post(body, done) {
    setMsg(null); setOk(null);
    try { const r = await call("/api/forms", { method: "POST", body: JSON.stringify({ projectId, contractId, code, ...body }) }); reload(); if (done) setOk(done(r)); return r; }
    catch (e) { setMsg(e.message); return null; }
  }
  if (error) return <p className="err">{error}</p>;
  if (!data) return <p className="muted">در حال بارگذاری…</p>;
  const T = data.type;
  return (
    <div className="page">
      <div className="pagehead"><h1>{T.name}</h1>
        <span className="sub"><span className="mono">{T.code}</span> · {data.labels.sections[T.section]} · گردش کار: {data.stages.map((s) => s.name).join(" ← ")}</span></div>
      {data.may.hasWorkflowAccess === false && <div className="check warn" role="alert">{data.may.readOnlyBanner || "سطح دسترسی به این فرم برای شما تعریف نشده است"}</div>}
      {!openId && msg && <p className="err" role="alert">{msg}</p>}
      {!openId && ok && <p className="okmsg" role="status">{ok}</p>}
      {openId ? <ReportView key={`${contractId}:${openId}`} projectId={projectId} contractId={contractId} id={openId} call={call} users={data.users} readOnly={data.may.hasWorkflowAccess === false} close={() => { setOpenId(null); reload(); }} />
        : <>
          {T.template && data.may.install && <button className="btn" type="button" onClick={async () => {
            if (await post({ kind: "install-type" }, () => "فرم در این پروژه فعال شد. گردش کار و اعضا را در همین پروژه تعیین کنید.")) reloadShell();
          }}>فعال‌سازی فرم سراسری در این پروژه</button>}
          {data.may.create ? <NewReport T={T} projectId={projectId} contractId={contractId} code={code} call={call} post={post} open={setOpenId} />
            : <p className="sm muted">ساخت گزارش این فرم با اعضای مرحلهٔ اول گردش کار آن است که حق «ایجاد گزارش» دارند.</p>}
          <div className="card">
            <h2>گزارش‌ها</h2>
            {data.reports.length === 0 ? <p className="empty-note">گزارشی نیست.</p> : (
              <TableKit name="forms-code-1"><table className="dtable"><thead><tr><th>شماره</th><th>تاریخ</th><th>عنوان</th><th>مرحله</th><th>وضعیت</th><th>نسخه</th><th /></tr></thead>
                <tbody>{data.reports.map((r) => (
                  <tr key={r.id} onDoubleClick={(e) => { e.stopPropagation(); setOpenId(r.id); }} style={{ cursor: "pointer" }}><td className="mono">{r.report_no}</td><td className="mono">{String(r.report_date).slice(0, 10)}</td><td>{r.title}</td><td>{r.stage_name}</td>
                    <td><span className={`pill ${r.status === "approved" ? "ok" : r.status === "cancelled" ? "bad" : ""}`}>{r.status_fa}</span></td><td className="mono">{r.version_no}</td>
                    <td><button className="btn ghost sm" type="button" onClick={() => setOpenId(r.id)}>باز کردن</button>
                      <Link className="btn ghost sm" href={`/forms/${code}/print?id=${r.id}`}>چاپ / PDF</Link></td></tr>))}</tbody></table></TableKit>)}
          </div>
        </>}
    </div>
  );
}

function NewReport({ T, projectId, contractId, code, call, post, open }) {
  const def = T.form;
  const [f, setF] = useState({ reportDate: localToday(), title: "", header: {}, fromWork: def.source === "claims" });
  const [work, setWork] = useState(null);
  useEffect(() => {
    if (!f.fromWork || !f.reportDate) { setWork(null); return; }
    call(`/api/forms?projectId=${projectId}&code=${encodeURIComponent(code)}&contractId=${contractId}&work=${f.reportDate}`).then((r) => setWork(r.work)).catch(() => setWork(null));
  }, [f.fromWork, f.reportDate, projectId, contractId, code, call]);
  return (
    <form className="card" onSubmit={async (e) => {
      e.preventDefault();
      const r = await post({ kind: "create", reportDate: f.reportDate, title: f.title || null, header: f.header, fromWork: f.fromWork }, () => "گزارش ساخته شد.");
      if (r?.row) open(r.row.id);
    }}>
      <h2>گزارش تازه</h2>
      <div className="grid2">
        <div className="field"><label htmlFor="nf-d">تاریخ تحویل</label><input id="nf-d" type="date" required value={f.reportDate} onChange={(e) => setF({ ...f, reportDate: e.target.value })} /></div>
        <div className="field"><label htmlFor="nf-t">عنوان (خالی: نام فرم و تاریخ)</label><input id="nf-t" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
        {def.header.map((h) => (
          <div className="field" key={h.key}><label htmlFor={`nf-h-${h.key}`}>{h.label}{h.required && " *"}</label>
            <Input id={`nf-h-${h.key}`} f={h} value={f.header[h.key]} projectId={projectId} contractId={contractId} contextValues={f.header} on={(v) => setF({ ...f, header: { ...f.header, [h.key]: v } })} /></div>))}
      </div>
      {def.source === "claims" && (
        <label className="sm" style={{ display: "flex", gap: 6, alignItems: "center", margin: "8px 0" }}>
          <input id="nf-w" type="checkbox" checked={f.fromWork} onChange={(e) => setF({ ...f, fromWork: e.target.checked })} />
          ردیف‌ها از کارهایی که کارفرما در این روز تحویل گرفته
          {f.fromWork && work && <b data-work-count={work.length}> — {work.length.toLocaleString("fa-IR")} کار تحویل‌گرفته در {f.reportDate}</b>}</label>)}
      <button className="btn" type="submit">ساخت گزارش</button>
    </form>
  );
}

function ReportView({ projectId, contractId, id, call, users, readOnly = false, close }) {
  const { registerDirtyGuard } = usePlatform();
  const [v, setV] = useState(null);
  const [err, setErr] = useState(null);
  const [msg, setMsg] = useState(null);
  const [ok, setOk] = useState(null);
  const [draft, setDraft] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [delReason, setDelReason] = useState("");
  const [tab, setTab] = useState("content");
  useEffect(() => registerDirtyGuard(() => !!draft), [registerDirtyGuard, draft]);
  const load = () => call(`/api/forms?projectId=${projectId}&id=${id}&contractId=${contractId}`).then((x) => { setV(x); setDraft(null); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, [id, contractId]); // eslint-disable-line react-hooks/exhaustive-deps
  async function post(body, done) {
    setMsg(null); setOk(null);
    try { const r = await call("/api/forms", { method: "POST", body: JSON.stringify({ projectId, contractId, reportId: id, ...body }) }); await load(); if (done) setOk(done(r)); return r; }
    catch (e) { setMsg(e.message); return null; }
  }
  if (err) return <p className="err">{err}</p>;
  if (!v) return <p className="muted">در حال بارگذاری…</p>;
  const def = v.def;
  const c = draft || v.content;
  const editing = !!draft;
  const canEdit = !readOnly && !!v.may.edit;
  const canEditContent = canEdit && v.may.editContent !== false;
  const canAddRow = canEdit && v.may.addContent !== false;
  const canDeleteRow = canEdit && v.may.deleteContent !== false;
  const canCancel = !readOnly && !!v.may.cancel;
  const setRow = (i, k, val) => setDraft({ ...c, rows: c.rows.map((r, j) => (j === i ? { ...r, [k]: val } : r)) });
  const fileUrl = (fid) => `/api/desk?projectId=${projectId}&file=${fid}`;
  const uploadFormFile = async (fileObj) => {
    const fd = new FormData();
    fd.set("projectId", projectId);
    fd.set("reportId", id);
    fd.set("kind", "file");
    fd.set("name", fileObj.name);
    fd.set("file", fileObj);
    const res = await fetch("/api/desk", { method: "POST", body: fd, credentials: "same-origin" });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `خطای سرور (${res.status})`);
    return { fileId: json.row?.id, name: json.row?.name || fileObj.name, contentType: fileObj.type || null, byteSize: fileObj.size || null, tags: [] };
  };
  const nums = def.columns.filter((x) => x.type === "number");
  const sum = (k) => c.rows.reduce((s, r) => s + (Number(r[k]) || 0), 0);
  return (
    <>
      <p className="no-print" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <button className="btn ghost" type="button" onClick={close}>بازگشت به فهرست</button>
        <button className="btn ghost" type="button" data-report-edit disabled={!canEdit || editing}
          title={!canEdit ? v.may.editWhy || undefined : undefined}
          onClick={() => { setTab("content"); setDeleting(false); setDraft(structuredClone(v.content)); }}>ویرایش</button>
        <button className="btn ghost" type="button" data-report-delete disabled={!canCancel}
          title={!canCancel ? v.may.cancelWhy || undefined : undefined}
          onClick={() => setDeleting((x) => !x)}>حذف گزارش</button>
        <Link className="btn ghost" href={`/forms/${v.type.code}/print?id=${id}`}>چاپ / PDF {v.report.status === "approved" ? "(نسخهٔ مرجع)" : ""}</Link>
      </p>
      {deleting && canCancel && (
        <form className="card no-print" data-delete-confirm onSubmit={async (e) => {
          e.preventDefault();
          const r = await post({ kind: "cancel", comment: delReason }, () => "گزارش حذف (لغو) شد.");
          if (r) { setDeleting(false); setDelReason(""); }
        }}>
          <div className="field"><label htmlFor="del-reason">دلیل حذف (لغو) گزارش</label>
            <input id="del-reason" required value={delReason} onChange={(e) => setDelReason(e.target.value)} /></div>
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <button className="btn" type="submit">تأیید حذف گزارش</button>
            <button className="btn ghost" type="button" onClick={() => { setDeleting(false); setDelReason(""); }}>انصراف</button>
          </div>
        </form>
      )}
      {msg && <p className="err" role="alert">{msg}</p>}
      {ok && <p className="okmsg" role="status">{ok}</p>}
      <div className="card">
        <h2>{v.report.title} <span className="mono sm muted">{v.report.report_no}</span></h2>
        <p className="sm">{v.type.name} · {v.type.sectionName} · تاریخ <b className="mono">{String(v.report.report_date).slice(0, 10)}</b> · نسخهٔ {v.versionNo} · <b>{v.report.status_fa}</b>
          {v.report.status === "open" && <> — مرحلهٔ جاری: <b>{v.report.stage_name}</b></>}</p>
        <Workflow v={v} />
        {!v.may.edit && v.report.status === "open" && v.may.editWhy && /امضا/.test(v.may.editWhy) && <p className="sm" role="status">🔒 {v.may.editWhy}</p>}
      </div>
      <div className="ptabs no-print" role="tablist">
        {[["content", "محتوا"], ["actions", "امضا، تأیید و ارسال"], ["history", "تاریخچه"]].map(([k, t]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{t}</button>))}
      </div>
      {tab === "content" && (
        <div className="card">
          {def.header.length > 0 && (
            <div className={editing && canEditContent ? "grid2" : "sm"} style={editing && canEditContent ? undefined : { display: "flex", gap: 16, flexWrap: "wrap", marginBottom: 8 }}>
              {def.header.map((h) => editing && canEditContent
                ? <div className="field" key={h.key}><label htmlFor={`eh-${h.key}`}>{h.label}</label>
                  <Input id={`eh-${h.key}`} f={h} value={c.header[h.key]} projectId={projectId} contractId={contractId} contextValues={c.header} onUploadFile={uploadFormFile} fileUrl={fileUrl} on={(val) => setDraft({ ...c, header: { ...c.header, [h.key]: val } })} /></div>
                : <span key={h.key}>{h.label}: <b>{shown(h, c.header[h.key], fileUrl)}</b></span>)}
            </div>)}
          <div className="tablewrap"><TableKit name="forms-code-2"><table className="dtable">
            <thead><tr><th>ردیف</th>{def.columns.map((x) => <th key={x.key} style={x.type === "long_text" ? { resize: "horizontal", overflow: "auto", minWidth: 180 } : undefined}>{x.label}{x.bind && <span className="sm muted" title="از کار تحویل‌گرفته"> ⇄</span>}</th>)}{editing && (canDeleteRow || c.rows.some((r) => r._new)) && <th />}</tr></thead>
            <tbody>{c.rows.map((r, i) => (
              <tr key={r.id} data-form-row={i}>
                <td className="mono">{i + 1}</td>
                {def.columns.map((x) => <td key={x.key}>{editing && (canEditContent || r._new) ? <Input f={x} value={r[x.key]} projectId={projectId} contractId={contractId} contextValues={{ ...c.header, ...r }} siblingRows={c.rows} onUploadFile={uploadFormFile} fileUrl={fileUrl} on={(val) => setRow(i, x.key, val)} /> : shown(x, r[x.key], fileUrl)}</td>)}
                {editing && (canDeleteRow || c.rows.some((row) => row._new)) && (
                  <td>{(canDeleteRow || r._new) && <button className="btn ghost sm" type="button" onClick={() => setDraft({ ...c, rows: c.rows.filter((_, j) => j !== i) })}>حذف</button>}</td>)}
              </tr>))}</tbody>
            {nums.length > 0 && c.rows.length > 0 && (
              <tfoot><tr><td><b>جمع</b></td>{def.columns.map((x) => <td key={x.key} className="mono">{x.type === "number" ? <b>{sum(x.key).toLocaleString("fa-IR")}</b> : ""}</td>)}{editing && (canDeleteRow || c.rows.some((r) => r._new)) && <td />}</tr></tfoot>)}
          </table></TableKit></div>
          {c.rows.length === 0 && <p className="empty-note">ردیفی ثبت نشده.</p>}
          {Array.isArray(def.subforms) && def.subforms.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <TileTabs
                name={`form-subforms-${v.type.code}`}
                ariaLabel="زیرفرم‌های فرم"
                tiles={def.subforms.map((sf) => {
                  const sfRows = Array.isArray(c.subforms?.[sf.key]) ? c.subforms[sf.key] : [];
                  return {
                    key: sf.key,
                    title: sf.title,
                    badge: sfRows.length,
                    content: (
                      <div>
                        <div className="tablewrap">
                          <table className="dtable sm">
                            <thead><tr><th>#</th>{(sf.fields || []).map((fld) => <th key={fld.key}>{fld.label}</th>)}{editing && <th />}</tr></thead>
                            <tbody>
                              {sfRows.length === 0 ? <tr><td colSpan={(sf.fields || []).length + (editing ? 2 : 1)} className="muted sm">ردیفی ثبت نشده است.</td></tr> : sfRows.map((sr, sri) => (
                                <tr key={sr.id || sri}>
                                  <td className="mono">{sri + 1}</td>
                                  {(sf.fields || []).map((fld) => (
                                    <td key={fld.key}>
                                      {editing ? (
                                        <Input
                                          f={fld}
                                          value={sr[fld.key]}
                                          projectId={projectId}
                                          contractId={contractId}
                                          contextValues={{ ...c.header, ...sr }}
                                          siblingRows={sfRows}
                                          onUploadFile={uploadFormFile}
                                          fileUrl={fileUrl}
                                          on={(val) => setDraft({
                                            ...c,
                                            subforms: {
                                              ...(c.subforms || {}),
                                              [sf.key]: sfRows.map((x, j) => (j === sri ? { ...x, [fld.key]: val } : x)),
                                            },
                                          })}
                                        />
                                      ) : shown(fld, sr[fld.key], fileUrl)}
                                    </td>
                                  ))}
                                  {editing && (
                                    <td><button type="button" className="btn ghost sm" onClick={() => setDraft({ ...c, subforms: { ...(c.subforms || {}), [sf.key]: sfRows.filter((_, j) => j !== sri) } })}>حذف</button></td>
                                  )}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        {editing && (
                          <button
                            type="button"
                            className="btn ghost sm"
                            style={{ marginTop: 6 }}
                            onClick={() => setDraft({ ...c, subforms: { ...(c.subforms || {}), [sf.key]: [...sfRows, { id: `sr_${Date.now().toString(36)}` }] } })}
                          >
                            + ردیف جدید
                          </button>
                        )}
                      </div>
                    ),
                  };
                })}
              />
            </div>
          )}
          {canEdit && !editing && <button className="btn" type="button" onClick={() => setDraft(structuredClone(v.content))}>ویرایش</button>}
          {editing && (
            <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
              {canAddRow && <button className="btn ghost" type="button" onClick={() => setDraft({ ...c, rows: [...c.rows, { id: `n${Date.now().toString(36)}`, _new: true }] })}>+ ردیف</button>}
              <button className="btn" type="button" onClick={() => post({ kind: "edit", header: c.header, rows: c.rows.map(({ _new, ...rest }) => rest), subforms: c.subforms || {} }, () => "ذخیره شد.")}>ذخیره</button>
              <button className="btn ghost" type="button" onClick={() => setDraft(null)}>انصراف</button>
            </div>)}
        </div>)}
      {tab === "actions" && <Actions v={v} users={users} post={post} readOnly={readOnly} />}
      {tab === "history" && <History v={v} />}
    </>
  );
}
