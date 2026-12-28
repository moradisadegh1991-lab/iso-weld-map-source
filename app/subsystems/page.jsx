"use client";
import { useState } from "react";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import { can, ACTIONS } from "../../lib/authz.mjs";
import TableKit from "../../components/ui/TableKit";
import Fold from "../../components/ui/Fold";
import { useConfirm } from "../../components/ui/ConfirmDialog";

/**
 * Readiness per subsystem, across every discipline that has filed anything,
 * plus full system/subsystem CRUD and unfiled line assignment.
 */
const DISCIPLINE_FA = {
  piping: "پایپینگ", structural: "استراکچر", electrical: "برق",
  instrumentation: "ابزار دقیق", civil: "سیویل", equipment: "تجهیزات",
};
const BLANK_SUB = { id: null, code: "", systemCode: "", name: "", handoverSeq: "", targetMcDate: "" };

export default function SubsystemsPage() {
  const { projectId, role, call } = usePlatform();
  const { data, error, reload } = useProjectData((id) => `/api/subsystems?projectId=${id}`, []);
  const { ask, confirmation } = useConfirm();
  const [form, setForm] = useState(BLANK_SUB);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [ok, setOk] = useState(null);
  const mayEdit = can({ role }, ACTIONS.EDIT_EXTRACTION);

  if (!projectId) return <div className="page"><p className="empty-note">ابتدا یک پروژه انتخاب کنید.</p></div>;
  if (error) return <div className="page"><p className="err">{error}</p></div>;
  if (!data) return <div className="page"><p className="muted">در حال بارگذاری…</p></div>;

  const rows = data.readiness.filter((r) => r.subsystemId);
  const unfiledTotal = data.unfiled.reduce((a, u) => a + Number(u.items), 0);

  async function saveSubsystem(e) {
    e.preventDefault();
    setBusy(true); setMsg(null); setOk(null);
    try {
      await call("/api/subsystems", {
        method: "POST",
        body: JSON.stringify({ projectId, kind: "save-subsystem", ...form }),
      });
      setOk(form.id ? `ساب‌سیستم ${form.code} ویرایش شد.` : `ساب‌سیستم ${form.code} ثبت شد.`);
      setForm(BLANK_SUB);
      reload();
    } catch (err) {
      setMsg(err.message);
    } finally { setBusy(false); }
  }

  async function removeSubsystem(s) {
    if (!(await ask(`ساب‌سیستم «${s.code}» حذف شود؟`))) return;
    setBusy(true); setMsg(null); setOk(null);
    try {
      await call("/api/subsystems", {
        method: "POST",
        body: JSON.stringify({ projectId, kind: "delete-subsystem", id: s.id }),
      });
      setOk(`ساب‌سیستم ${s.code} حذف شد.`);
      if (form.id === s.id) setForm(BLANK_SUB);
      reload();
    } catch (err) {
      setMsg(err.message);
    } finally { setBusy(false); }
  }

  return (
    <div className="page">
      {confirmation}
      <div className="pagehead">
        <h1>سیستم و ساب‌سیستم</h1>
        <span className="sub">مدیریت شکست سیستم‌ها و آمادگی تحویل مکانیکی ({(data.subsystems || []).length} ساب‌سیستم)</span>
      </div>
      {msg && <p className="err" role="alert">{msg}</p>}
      {ok && <p className="okmsg" role="status">{ok}</p>}

      {mayEdit && (
        <div className="card">
          <Fold title={form.id ? `ویرایش ساب‌سیستم ${form.code}` : "+ تعریف ساب‌سیستم جدید"} open={form.id ? true : undefined} onClose={() => setForm(BLANK_SUB)}>
            <form onSubmit={saveSubsystem}>
              <div className="grid2">
                <div className="field">
                  <label htmlFor="ss-code">کد ساب‌سیستم *</label>
                  <input id="ss-code" dir="ltr" required placeholder="21-01" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} />
                </div>
                <div className="field">
                  <label htmlFor="ss-sys">کد سیستم (خالی: استخراج از کد)</label>
                  <input id="ss-sys" dir="ltr" placeholder="21" value={form.systemCode} onChange={(e) => setForm({ ...form, systemCode: e.target.value })} />
                </div>
                <div className="field">
                  <label htmlFor="ss-name">نام ساب‌سیستم</label>
                  <input id="ss-name" placeholder="مثلاً: سیستم آب خنک‌کننده" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </div>
                <div className="field">
                  <label htmlFor="ss-seq">اولویت تحویل (Sequence)</label>
                  <input id="ss-seq" type="number" dir="ltr" min={1} value={form.handoverSeq} onChange={(e) => setForm({ ...form, handoverSeq: e.target.value })} />
                </div>
                <div className="field">
                  <label htmlFor="ss-mc">تاریخ برنامه‌ای MC</label>
                  <input id="ss-mc" type="date" dir="ltr" value={form.targetMcDate} onChange={(e) => setForm({ ...form, targetMcDate: e.target.value })} />
                </div>
              </div>
              <div className="row" style={{ gap: 8, marginTop: 8 }}>
                <button className="btn sm" type="submit" disabled={busy}>{form.id ? "ذخیرهٔ تغییرات" : "ثبت ساب‌سیستم"}</button>
                {form.id && <button className="btn ghost sm" type="button" onClick={() => setForm(BLANK_SUB)}>انصراف</button>}
              </div>
            </form>
          </Fold>
          {(data.subsystems || []).length > 0 && (
            <div className="tablewrap" style={{ marginTop: 10 }}>
              <TableKit name="subsystems-registry">
                <table className="dtable sm">
                  <thead>
                    <tr><th>کد ساب‌سیستم</th><th>سیستم</th><th>نام</th><th>اولویت تحویل</th><th>تاریخ MC</th><th /></tr>
                  </thead>
                  <tbody>
                    {data.subsystems.map((s) => (
                      <tr key={s.id}>
                        <td className="mono">{s.code}</td>
                        <td className="mono">{s.system_code || "—"}</td>
                        <td>{s.name || "—"}</td>
                        <td className="mono">{s.handover_seq ?? "—"}</td>
                        <td className="mono">{s.target_mc_date ? new Date(s.target_mc_date).toLocaleDateString("fa-IR") : "—"}</td>
                        <td className="row" style={{ gap: 4, whiteSpace: "nowrap" }}>
                          <button type="button" className="btn ghost sm" disabled={busy} onClick={() => setForm({
                            id: s.id, code: s.code || "", systemCode: s.system_code || "", name: s.name || "",
                            handoverSeq: s.handover_seq ?? "", targetMcDate: s.target_mc_date ? String(s.target_mc_date).slice(0, 10) : "",
                          })}>ویرایش</button>
                          <button type="button" className="btn ghost sm" disabled={busy} onClick={() => removeSubsystem(s)}>حذف</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableKit>
            </div>
          )}
        </div>
      )}

      {unfiledTotal > 0 && (
        <div className="card" data-keep style={{ borderColor: "var(--warn)" }}>
          <h2 style={{ color: "var(--warn)" }}>{unfiledTotal} قلم کار بدون ساب‌سیستم</h2>
          <p className="muted sm">
            این اقلام زیر هیچ ساب‌سیستمی ثبت نشده‌اند، پس در هیچ درصد آمادگی
            پایین دیده نمی‌شوند. <b>درصدی که فقط روی اقلام ثبت‌شده حساب شود، هرچه
            شکست کار ناقص‌تر باشد بالاتر می‌رود</b> — و همان عدد است که در جلسه
            خوانده می‌شود.
          </p>
          <TableKit name="subsystems-1">
            <table className="dtable">
              <thead><tr><th>رشته</th><th>اقلام</th></tr></thead>
              <tbody>
                {data.unfiled.map((u) => (
                  <tr key={u.discipline}>
                    <td>{DISCIPLINE_FA[u.discipline] || u.discipline}</td>
                    <td className="mono">{u.items}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableKit>
        </div>
      )}

      <div className="card">
        <h2>آمادگی ساب‌سیستم‌ها</h2>
        {rows.length === 0 ? (
          <p className="empty-note">
            هنوز هیچ کاری زیر یک ساب‌سیستم ثبت نشده است. می‌توانید ساب‌سیستم‌ها را در بخش بالا تعریف کنید یا از طریق لیست تجهیزات وارد نمایید.
          </p>
        ) : (
          <TableKit name="subsystems-2">
            <table className="dtable">
              <thead>
                <tr>
                  <th>ساب‌سیستم</th><th>سیستم</th><th>نام</th><th>رشته</th>
                  <th>اقلام</th><th>نصب</th><th>تست</th><th>آمادگی</th><th>MC برنامه‌ای</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.subsystemId}-${r.discipline}`}>
                    <td className="mono">{r.code}</td>
                    <td className="mono">{r.system}</td>
                    <td>{r.name || "—"}</td>
                    <td>{DISCIPLINE_FA[r.discipline] || r.discipline}</td>
                    <td className="mono">{r.items}</td>
                    <td className="mono">{r.installed}</td>
                    <td className="mono">{r.tested}</td>
                    <td>
                      <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span className="bar"><i style={{ width: `${r.pctReady ?? 0}%` }} /></span>
                        <span className="mono sm">{r.pctReady ?? 0}%</span>
                      </span>
                    </td>
                    <td className="mono">
                      {r.targetMcDate ? new Date(r.targetMcDate).toLocaleDateString("fa-IR") : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableKit>
        )}
      </div>

      {(data.unfiledLines || []).length > 0 && (
        <div className="card" data-keep>
          <h2>خطوطی که زیر هیچ ساب‌سیستمی نیستند</h2>
          <p className="muted sm">جوش‌های این خطوط در پکیج تست و MC هیچ ساب‌سیستمی دیده نمی‌شوند. خطی که ایزومتریکش در MDR زیر ساب‌سیستمی ثبت شده باشد، خودش همان‌جا می‌رود.</p>
          <TableKit name="unfiled-lines">
            <table className="dtable">
              <thead><tr><th>خط</th><th>کلاس</th><th>جوش</th>{mayEdit && <th>ساب‌سیستم</th>}</tr></thead>
              <tbody>{data.unfiledLines.map((l) => (
                <tr key={l.id}><td className="mono">{l.line_no}</td><td className="mono">{l.piping_class || "—"}</td><td className="mono">{l.welds}</td>
                  {mayEdit && <td><FileLine line={l} subsystems={data.subsystems} projectId={projectId} call={call} onDone={reload} /></td>}</tr>
              ))}</tbody>
            </table>
          </TableKit>
        </div>
      )}
    </div>
  );
}

function FileLine({ line, subsystems, projectId, call, onDone }) {
  const [sub, setSub] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  return (
    <span style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
      <select aria-label={`ساب‌سیستم ${line.line_no}`} value={sub} onChange={(e) => setSub(e.target.value)}>
        <option value="">—</option>{subsystems.map((s) => <option key={s.id} value={s.id}>{s.code}{s.name ? ` — ${s.name}` : ""}</option>)}
      </select>
      <button className="btn ghost sm" disabled={!sub || busy} onClick={async () => {
        setErr(null); setBusy(true);
        try { await call("/api/subsystems", { method: "POST", body: JSON.stringify({ projectId, kind: "file-line", lineId: line.id, subsystemId: sub }) }); onDone(); }
        catch (e) { setErr(e.message); }
        finally { setBusy(false); }
      }}>ثبت</button>
      {err && <span className="err sm">{err}</span>}
    </span>
  );
}
