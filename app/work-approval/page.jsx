"use client";
import { useState } from "react";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import Tabs from "../../components/ui/Tabs";
import TableKit from "../../components/ui/TableKit";

/**
 * Work the contractor hands over and the employer accepts.
 * Select-all excludes self-claimed rows so batch approve/reject never fails on self-claims.
 */
const fa = (d) => (d ? new Date(d).toLocaleDateString("fa-IR") : "—");
const DISC = { equipment: "تجهیزات/سیویل/سازه", piping: "پایپینگ", electrical: "برق", instrumentation: "ابزار دقیق", coating: "رنگ و عایق" };

export default function WorkApprovalPage() {
  const { projectId, call } = usePlatform();
  const { data, error, reload } = useProjectData((id) => `/api/work?projectId=${id}`, []);
  const [picked, setPicked] = useState(new Set());
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [ok, setOk] = useState(null);
  const key = (x) => `${x.table}:${x.id}`;

  async function post(body, doneText) {
    setMsg(null); setOk(null); setBusy(true);
    try {
      await call("/api/work", { method: "POST", body: JSON.stringify({ projectId, ...body }) });
      setPicked(new Set());
      setReason("");
      if (doneText) setOk(doneText);
      reload();
    } catch (e) { setMsg(e.message); }
    finally { setBusy(false); }
  }
  const decide = (decision, items, overrideReason = null) => post(
    { kind: "decide", decision, reason: overrideReason ?? reason, items: items.map((x) => ({ table: x.table, id: x.id })) },
    decision === "approve" ? `${items.length} مورد تأیید شد.` : `${items.length} مورد رد شد.`
  );

  if (!projectId) return <div className="page"><p className="empty-note">ابتدا یک پروژه انتخاب کنید.</p></div>;
  if (error) return <div className="page"><p className="err">{error}</p></div>;
  if (!data) return <div className="page"><p className="muted">در حال بارگذاری…</p></div>;

  const pending = data.pending || [];
  const selectable = pending.filter((x) => x.claimantId !== data.me.id);
  const chosen = selectable.filter((x) => picked.has(key(x)));
  const toggle = (x) => setPicked((s) => { const n = new Set(s); n.has(key(x)) ? n.delete(key(x)) : n.add(key(x)); return n; });

  return (
    <div className="page">
      <div className="pagehead"><h1>تحویل کار پیمانکار</h1>
        <span className="sub">{data.enabled ? `${pending.length} مورد منتظر تأیید کارفرما` : "تأیید کارفرما خاموش است"}</span></div>
      {msg && <p className="err" role="alert">{msg}</p>}
      {ok && <p className="okmsg toast" role="status">{ok}</p>}

      <div className="card" data-keep>
        <p className="sm" style={{ margin: 0 }}>
          {data.enabled
            ? "روشن: هر مرحله‌ای که عضوی از طرف پیمانکار «انجام شد» ثبت کند، پیش‌نویس (اعلام انجام) است و تا تأیید نمایندهٔ کارفرما در پیشرفت، EV، صورت وضعیت و MC شمرده نمی‌شود. ثبت خود نمایندهٔ کارفرما مستقیم است."
            : "خاموش: ثبت هر عضو همان لحظه قطعی است. با روشن کردن، ثبت‌های طرف پیمانکار تا تأیید کارفرما پیش‌نویس می‌مانند."}
        </p>
        {data.me.canSet && (
          <label className="sm" style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 8 }}>
            <input type="checkbox" disabled={busy} checked={data.enabled} onChange={(e) => post({ kind: "setting", enabled: e.target.checked }, "تنظیم تأیید کارفرما ذخیره شد.")} />
            کار پیمانکار پیش از قطعی شدن، تأیید کارفرما لازم دارد
          </label>
        )}
      </div>

      <Tabs name="work-approval">
        <div className="card">
          <h2>منتظر تأیید کارفرما ({pending.length})</h2>
          {pending.length === 0 ? <p className="empty-note">موردی منتظر تأیید نیست.</p> : (
            <>
              <div className="tablewrap">
                <TableKit name="work-approval-1"><table className="dtable" data-claims>
                  <thead><tr>{data.me.canDecide && <th><input type="checkbox" aria-label="انتخاب همه"
                    disabled={selectable.length === 0 || busy}
                    checked={selectable.length > 0 && chosen.length === selectable.length}
                    onChange={(e) => setPicked(e.target.checked ? new Set(selectable.map(key)) : new Set())} /></th>}
                    <th>رشته</th><th>آیتم</th><th>مرحله</th><th>تاریخ اعلام انجام</th><th>مرجع</th><th>پیمانکار</th><th>اعلام‌کننده</th>
                    {data.me.canDecide && <th />}</tr></thead>
                  <tbody>{pending.map((x) => (
                    <tr key={key(x)} data-claim={`${x.item} ${x.step}`}>
                      {data.me.canDecide && <td><input type="checkbox" aria-label={`انتخاب ${x.item} ${x.step}`} checked={picked.has(key(x))}
                        disabled={x.claimantId === data.me.id || busy} onChange={() => toggle(x)} /></td>}
                      <td className="sm">{DISC[x.discipline] || x.discipline}</td><td className="mono">{x.item}</td><td>{x.step}</td>
                      <td className="mono sm">{fa(x.claimedOn)}</td><td className="mono sm">{x.refNo || "—"}</td>
                      <td className="sm">{x.contractor || "—"}</td><td className="sm">{x.claimant || "—"}</td>
                      {data.me.canDecide && <td className="row" style={{ gap: 4, whiteSpace: "nowrap" }}>
                        {x.claimantId === data.me.id ? <span className="muted sm">اعلام خودتان</span> : (
                          <>
                            <button className="btn ghost sm" type="button" disabled={busy} onClick={() => decide("approve", [x])}>تأیید</button>
                            <button className="btn ghost sm" type="button" disabled={busy} onClick={() => {
                              const r = reason.trim() || window.prompt(`دلیل رد «${x.item} — ${x.step}»:`, "");
                              if (r && r.trim()) decide("reject", [x], r.trim());
                            }}>رد</button>
                          </>
                        )}
                      </td>}
                    </tr>
                  ))}</tbody>
                </table></TableKit>
              </div>
              {data.me.canDecide ? (
                <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 10 }}>
                  <button className="btn sm" type="button" disabled={!chosen.length || busy} onClick={() => decide("approve", chosen)}>تأیید {chosen.length || ""} مورد انتخاب‌شده</button>
                  <div className="field" style={{ flex: "1 1 240px", maxWidth: 360 }}>
                    <input aria-label="دلیل رد" placeholder="دلیل رد (برای پیمانکار)…" value={reason} onChange={(e) => setReason(e.target.value)} />
                  </div>
                  <button className="btn ghost sm" type="button" disabled={!chosen.length || !reason.trim() || busy} onClick={() => decide("reject", chosen)}>رد انتخاب‌شده‌ها</button>
                </div>
              ) : <p className="muted sm">تأیید یا رد با عضوی است که از طرف کارفرما امضا می‌کند (پروژه › کاربران و دسترسی › طرف بازرسی: کارفرما).</p>}
            </>
          )}
        </div>

        <div className="card">
          <h2>تصمیم‌های کارفرما ({(data.decided || []).length})</h2>
          {data.decided.length === 0 ? <p className="empty-note">هنوز تصمیمی ثبت نشده است.</p> : (
            <div className="tablewrap">
              <TableKit name="work-approval-2"><table className="dtable">
                <thead><tr><th>رشته</th><th>آیتم</th><th>مرحله</th><th>پیمانکار</th><th>تصمیم</th><th>توسط</th><th>تاریخ کار</th><th>دلیل</th></tr></thead>
                <tbody>{data.decided.map((x) => (
                  <tr key={key(x)}>
                    <td className="sm">{DISC[x.discipline] || x.discipline}</td>
                    <td className="mono">{x.item}</td>
                    <td>{x.step}</td>
                    <td className="sm">{x.contractor || "—"}</td>
                    <td>{x.approver ? <span className="pill ok">تأیید</span> : <span className="pill bad">رد</span>}</td>
                    <td className="sm">{x.approver || x.rejecter}</td>
                    <td className="mono sm">{fa(x.doneAt)}</td>
                    <td className="sm">{x.reason || "—"}</td>
                  </tr>
                ))}</tbody>
              </table></TableKit>
            </div>
          )}
        </div>
      </Tabs>
    </div>
  );
}
