"use client";
import { useEffect, useMemo, useState } from "react";
import { usePlatform } from "../../lib/client/platform.mjs";
import { fieldUrl, qrSvg, KINDS } from "../../lib/field/qr.mjs";

/**
 * QR labels, a sheet at a time, for printing — with item selection,
 * case-insensitive search across code & description, and QR size control.
 */
const ORIGIN = "epc.labelOrigin";

export default function LabelsPage() {
  const { projectId, project, call } = usePlatform();
  const [pack, setPack] = useState(null);
  const [error, setError] = useState(null);
  const [kind, setKind] = useState("t");
  const [subsystemId, setSubsystemId] = useState("");
  const [origin, setOrigin] = useState("");
  const [filter, setFilter] = useState("");
  const [qrSize, setQrSize] = useState(150);
  const [picked, setPicked] = useState(() => new Set());

  useEffect(() => {
    let o = window.location.origin;
    try { o = localStorage.getItem(ORIGIN) || o; } catch { /* ignore */ }
    setOrigin(o);
  }, []);
  useEffect(() => {
    if (!projectId) return;
    setPack(null);
    setError(null);
    setPicked(new Set());
    call(`/api/field?projectId=${projectId}${subsystemId ? `&subsystemId=${subsystemId}` : ""}`)
      .then(setPack, (e) => setError(e.message));
  }, [projectId, subsystemId, call]);

  const items = useMemo(() => {
    if (!pack) return [];
    const list = { t: pack.tags, s: pack.spools, c: pack.cables, i: pack.instruments }[kind] || [];
    const q = filter.trim().toLowerCase();
    return list
      .map((x) => ({ no: String(x.no || ""), desc: String(x.description || x.line || x.tag || "") }))
      .filter((x) => !q || x.no.toLowerCase().includes(q) || x.desc.toLowerCase().includes(q));
  }, [pack, kind, filter]);

  const printedItems = picked.size > 0 ? items.filter((x) => picked.has(x.no)) : items;
  const local = /localhost|127\.0\.0\.1|\[::1\]/.test(origin);
  const saveOrigin = (v) => { setOrigin(v); try { localStorage.setItem(ORIGIN, v); } catch { /* ignore */ } };

  if (!projectId) return <div className="page"><p className="empty-note">ابتدا یک پروژه انتخاب کنید.</p></div>;

  return (
    <div className="page">
      <div className="pagehead no-print">
        <h1>برچسب QR</h1>
        <span className="sub">{printedItems.length} برچسب آماده چاپ · {KINDS[kind]}</span>
      </div>
      {error && <p className="err no-print" role="alert">{error}</p>}
      <div className="card no-print">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
          <div className="field"><label htmlFor="lk">نوع</label>
            <select id="lk" value={kind} onChange={(e) => { setKind(e.target.value); setPicked(new Set()); }}>
              {Object.entries(KINDS).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
            </select></div>
          <div className="field"><label htmlFor="ls">ساب‌سیستم</label>
            <select id="ls" value={subsystemId} onChange={(e) => setSubsystemId(e.target.value)}>
              <option value="">کل پروژه</option>
              {(pack?.subsystems || []).map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}
            </select></div>
          <div className="field"><label htmlFor="lf">جستجو (شماره یا شرح)</label>
            <input id="lf" value={filter} placeholder="مثلاً: P-101 یا خط…" onChange={(e) => setFilter(e.target.value)} /></div>
          <div className="field"><label htmlFor="lq">اندازهٔ QR</label>
            <select id="lq" value={qrSize} onChange={(e) => setQrSize(Number(e.target.value))}>
              <option value={120}>کوچک (120px)</option>
              <option value={150}>متوسط (150px)</option>
              <option value={190}>بزرگ (190px)</option>
            </select></div>
          <div className="field" style={{ flex: "1 1 240px" }}><label htmlFor="lo">آدرس سرور روی برچسب</label>
            <input id="lo" dir="ltr" value={origin} onChange={(e) => saveOrigin(e.target.value)} /></div>
          <button className="btn" type="button" disabled={!printedItems.length || local} onClick={() => window.print()}>
            چاپ ({printedItems.length})
          </button>
        </div>
        {items.length > 0 && (
          <div className="row" style={{ gap: 8, marginTop: 8, alignItems: "center", flexWrap: "wrap" }}>
            <button type="button" className="btn ghost sm" onClick={() => setPicked(new Set(items.map((x) => x.no)))}>انتخاب همه ({items.length})</button>
            {picked.size > 0 && <button type="button" className="btn ghost sm" onClick={() => setPicked(new Set())}>پاک کردن انتخاب ({picked.size})</button>}
            <span className="sm muted">برای چاپ گزینشی، روی هر برچسب کلیک کنید؛ در صورت عدم انتخاب، همهٔ برچسب‌ها چاپ می‌شوند.</span>
          </div>
        )}
        {local && <p className="err sm">این آدرس «localhost» است و روی هیچ گوشی دیگری باز نمی‌شود. آدرسی را بنویسید که گوشی‌های سایت به آن دسترسی دارند (مثلاً دامنهٔ سرور).</p>}
        <p className="muted sm">برچسب نشانی صفحهٔ «سایت» همان آیتم را دارد؛ دوربین معمولی هر گوشی آن را باز می‌کند. سطح تصحیح خطا Q — خراش و رنگ لبه را تحمل می‌کند.</p>
      </div>
      {!pack && !error ? <p className="muted">در حال بارگذاری…</p> : items.length === 0 ? (
        <p className="empty-note no-print">آیتمی با این فیلتر برای چاپ برچسب یافت نشد.</p>
      ) : (
        <div className="labels">
          {items.map((x) => {
            const url = fieldUrl({ origin, projectCode: project?.code || pack.project.code, kind, no: x.no });
            const isPicked = picked.has(x.no);
            const excludedFromPrint = picked.size > 0 && !isPicked;
            return (
              <div
                key={x.no}
                className={`label${excludedFromPrint ? " no-print" : ""}`}
                onClick={() => setPicked((prev) => {
                  const n = new Set(prev);
                  if (n.has(x.no)) n.delete(x.no); else n.add(x.no);
                  return n;
                })}
                style={{
                  cursor: "pointer",
                  opacity: excludedFromPrint ? 0.45 : 1,
                  outline: isPicked ? "2px solid var(--cy)" : undefined,
                }}
              >
                <div dangerouslySetInnerHTML={{ __html: qrSvg(url, { size: qrSize }) }} />
                <div className="no">{x.no}</div>
                <div className="desc">{x.desc}</div>
                <div className="desc">{project?.code}</div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
