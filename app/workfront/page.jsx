"use client";
import { useState } from "react";
import Link from "next/link";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import TableKit from "../../components/ui/TableKit";
import { FRONTS, HORIZONS, inHorizon } from "../../lib/workfront.mjs";

/**
 * The work front: what can be started, on which front, and when.
 * Clicking a front card filters the list; item codes link to their asset/discipline record.
 */
const MAT = { ready: ["ok", "موجود"], na: ["", "لازم نیست"], short: ["warn", "کسری"], unknown: ["bad", "نامعلوم"] };
const WHEN = { day: ["ok", "امروز"], week: ["warn", "این هفته"], month: ["warn", "این ماه"], later: ["", "بعدتر"], unknown: ["bad", "مواد نامعلوم"], blocked: ["", "منتظر پیش‌نیاز"] };
const STATE = { not_started: "", in_progress: "در جریان", claimed: "اعلام انجام — منتظر کارفرما" };
const KIND_LINK = {
  spool: () => "/piping/execution",
  tag: (item) => `/asset?tag=${encodeURIComponent(item)}`,
  cable: () => "/electrical",
  instrument: () => "/instrumentation",
  coating: () => "/coating",
};
const fa = (d) => (d ? new Date(d).toLocaleDateString("fa-IR") : "—");

export default function WorkFrontPage() {
  const { projectId, contractId, call } = usePlatform();
  const [horizon, setHorizon] = useState("day");
  const [frontFilter, setFrontFilter] = useState("");
  const [awpMsg, setAwpMsg] = useState("");
  const [awpBusy, setAwpBusy] = useState(false);
  const { data, error } = useProjectData((id) => `/api/workfront?projectId=${id}`, []);
  const { data: awpData, reload: reloadAwp } = useProjectData(
    (id) => `/api/awp?projectId=${id}${contractId ? `&contractId=${contractId}` : ""}`,
    [contractId],
  );
  if (!projectId) return <div className="page"><p className="empty-note">ابتدا یک پروژه انتخاب کنید.</p></div>;
  if (error) return <div className="page"><p className="err">{error}</p></div>;
  if (!data) return <div className="page"><p className="muted">در حال محاسبهٔ جبههٔ کاری…</p></div>;

  async function awpAction(body) {
    setAwpBusy(true); setAwpMsg("");
    try {
      await call("/api/awp", { method: "POST", body: JSON.stringify({ projectId, contractId: contractId || null, ...body }) });
      await reloadAwp();
    } catch (e) { setAwpMsg(e.message); } finally { setAwpBusy(false); }
  }

  const shown = data.items.filter((i) => inHorizon(i, horizon) && (!frontFilter || i.front === frontFilter));
  const parallel = horizon === "all" ? data.fronts.map((f) => f.key) : data.parallel[horizon];
  const unknown = data.items.filter((i) => i.horizon === "unknown");

  return (
    <div className="page">
      <div className="pagehead"><h1>جبههٔ کاری</h1>
        <span className="sub">بر اساس زنجیرهٔ کار و مواد موجود · {fa(data.today)}</span></div>

      <div role="tablist" aria-label="بازهٔ زمانی" style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
        {Object.entries(HORIZONS).map(([k, t]) => (
          <button key={k} type="button" role="tab" aria-selected={horizon === k} className={`btn ${horizon === k ? "" : "ghost"}`} onClick={() => setHorizon(k)}>
            {t} <span className="mono">({data.items.filter((i) => inHorizon(i, k)).length})</span>
          </button>
        ))}
      </div>

      <div className="card" data-parallel>
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <h2 style={{ margin: 0 }}>جبهه‌های هم‌زمان</h2>
          {frontFilter && (
            <button type="button" className="btn ghost sm" onClick={() => setFrontFilter("")}>نمایش همهٔ جبهه‌ها</button>
          )}
        </div>
        {parallel.length === 0 ? <p className="empty-note">در این بازه جبهه‌ای باز نیست.</p> : (
          <p className="sm" style={{ marginTop: 6 }}>
            {parallel.length > 1
              ? <>این {parallel.length} جبهه به هم وابسته نیستند و <b>هم‌زمان</b> کار می‌کنند: {parallel.map((k) => FRONTS[k]).join(" · ")}</>
              : <>یک جبهه باز است: {FRONTS[parallel[0]]}</>}
          </p>
        )}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 8 }}>
          {data.fronts.map((f) => {
            const active = frontFilter === f.key;
            return (
              <button
                key={f.key}
                type="button"
                className="tile"
                data-front={f.key}
                aria-pressed={active}
                onClick={() => setFrontFilter(active ? "" : f.key)}
                style={{
                  textAlign: "start",
                  cursor: "pointer",
                  opacity: f.count[horizon] ? 1 : 0.6,
                  borderColor: active ? "var(--cy)" : undefined,
                  background: active ? "var(--surf2)" : undefined,
                }}
              >
                <b className="sm">{f.title}</b>
                <div style={{ display: "flex", gap: 10, marginTop: 4 }} className="sm">
                  <span>امروز <b className="mono">{f.count.day}</b></span><span>هفته <b className="mono">{f.count.week}</b></span>
                  <span>ماه <b className="mono">{f.count.month}</b></span><span>کل <b className="mono">{f.count.all}</b></span>
                </div>
                {(f.blocked > 0 || f.unknown > 0) && <div className="muted sm">{f.blocked ? `${f.blocked} منتظر پیش‌نیاز` : ""}{f.blocked && f.unknown ? " · " : ""}{f.unknown ? `${f.unknown} مواد نامعلوم` : ""}</div>}
              </button>
            );
          })}
        </div>
      </div>

      <div className="card">
        <h2>کارهای {HORIZONS[horizon]}{frontFilter ? ` · ${FRONTS[frontFilter]}` : ""}</h2>
        {shown.length === 0 ? <p className="empty-note">کاری در این بازه نیست.</p> : (
          <div className="tablewrap">
            <TableKit name={`workfront-${horizon}`}>
              <table className="dtable" data-workfront>
                <thead><tr><th>جبهه</th><th>آیتم</th><th>مرحلهٔ بعد</th><th>وضعیت</th><th>مواد</th><th>رسیدن مواد</th><th>شروع</th></tr></thead>
                <tbody>{shown.map((i) => {
                  const href = (KIND_LINK[i.kind] || (() => null))(i.item);
                  return (
                    <tr key={`${i.kind}:${i.id}`} data-item={i.item}>
                      <td className="sm">{FRONTS[i.front]}</td>
                      <td className="mono">
                        {href ? <Link href={href}>{i.item}</Link> : i.item}
                        {i.subsystem && <div className="muted sm">{i.subsystem}</div>}
                      </td>
                      <td>{i.step}{!i.open && i.waitingOn.length > 0 && <div className="muted sm">منتظر: {i.waitingOn.join("، ")}</div>}</td>
                      <td className="sm">{STATE[i.state] || ""}</td>
                      <td>{i.material ? <><span className={`pill ${MAT[i.material.state][0]}`}>{MAT[i.material.state][1]}</span>
                        {i.material.text && <div className="muted sm">{i.material.text}</div>}</> : <span className="muted sm">—</span>}</td>
                      <td className="mono sm">{i.eta ? `${fa(i.eta)} (${i.inDays >= 0 ? `${i.inDays} روز` : `${-i.inDays} روز دیر`})` : "—"}</td>
                      <td><span className={`pill ${WHEN[i.horizon][0]}`}>{WHEN[i.horizon][1]}</span></td>
                    </tr>
                  );
                })}</tbody>
              </table>
            </TableKit>
          </div>
        )}
      </div>

      {awpData && (
        <div className="card" data-awp-panel>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <h2 style={{ margin: 0 }}>بسته‌های کار AWP (ماتریس ۷-گیت و موجودی ۳ هفته کار بدون مانع)</h2>
            <button type="button" className="btn ghost sm" disabled={awpBusy} onClick={() => awpAction({ kind: "evaluate-all" })}>
              ارزیابی مجدد همه IWPها
            </button>
          </div>
          {awpMsg && <p className="err sm" role="alert">{awpMsg}</p>}
          <div className="tiles" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", marginTop: 8 }}>
            <div className="tile">
              <div className="t">موجودی کار بدون مانع (هدف: ۳ هفته)</div>
              <div className={`big ${awpData.kpi?.alert === "ok" ? "ok" : awpData.kpi?.alert === "warn" ? "warn" : "bad"}`}>
                {awpData.kpi?.backlogWeeks ?? 0} هفته
              </div>
              <div className="d">{awpData.kpi?.totalReadyHours ?? 0} نفر-ساعت آماده</div>
            </div>
            <div className="tile">
              <div className="t">IWP آماده / ابلاغ‌شده</div>
              <div className="big ok">{awpData.kpi?.readyCount ?? 0}</div>
              <div className="d">عبور کامل از ۷-گیت AWP</div>
            </div>
            <div className="tile">
              <div className="t">IWP دارای مانع</div>
              <div className={`big ${(awpData.kpi?.blockedCount || 0) > 0 ? "warn" : ""}`}>{awpData.kpi?.blockedCount ?? 0}</div>
              <div className="d">نیازمند رفع مانع پیش از اجرا</div>
            </div>
          </div>
          {awpData.iwps?.length > 0 && (
            <TableKit name="awp-iwps">
              <table className="dtable sm">
                <thead>
                  <tr>
                    <th>کد IWP</th><th>عنوان</th><th>CWP / رشته</th><th>نفر-ساعت</th><th>وضعیت</th><th>ماتریس ۷-گیت</th><th />
                  </tr>
                </thead>
                <tbody>
                  {awpData.iwps.map((w) => {
                    const gates = w.gates_snapshot?.gates || [];
                    return (
                      <tr key={w.id} data-key={w.id}>
                        <td className="mono">{w.code}</td>
                        <td>{w.title}</td>
                        <td className="sm">{w.cwp_code} · {w.discipline}</td>
                        <td className="mono">{w.planned_hours}</td>
                        <td><span className={`pill ${w.status === "issued" || w.status === "ready" ? "ok" : "warn"}`}>{w.status}</span></td>
                        <td>
                          <span style={{ display: "inline-flex", gap: 4, flexWrap: "wrap" }}>
                            {gates.map((g) => (
                              <span key={g.gateNo} className={`pill ${g.status === "pass" ? "ok" : g.status === "waived" ? "warn" : "bad"}`} title={(g.blockers || []).join(" · ") || g.title}>
                                G{g.gateNo}
                              </span>
                            ))}
                          </span>
                        </td>
                        <td className="row" style={{ gap: 4 }}>
                          <button type="button" className="btn ghost sm" disabled={awpBusy} onClick={() => awpAction({ kind: "evaluate", iwpId: w.id })}>ارزیابی</button>
                          {w.status !== "issued" && (
                            <button type="button" className="btn sm" disabled={awpBusy || !w.gates_snapshot?.ready} onClick={() => awpAction({ kind: "release", iwpId: w.id })}>ابلاغ IWP</button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableKit>
          )}
        </div>
      )}

      {unknown.length > 0 && (
        <div className="card">
          <h2>مواد نامعلوم — جبهه باز است ولی مواد روشن نیست ({unknown.length})</h2>
          <p className="muted sm">این‌ها «آماده» حساب نمی‌شوند: فهرست مواد اسپول یا کد کالای انبار یا PO تجهیز ثبت نشده است.</p>
          <div className="tablewrap">
            <TableKit name="workfront-unknown">
              <table className="dtable sm">
                <thead><tr><th>جبهه</th><th>آیتم</th><th>مرحلهٔ بعد</th><th>علت</th><th /></tr></thead>
                <tbody>
                  {unknown.map((i) => (
                    <tr key={`${i.kind}:${i.id}`}>
                      <td>{FRONTS[i.front]}</td>
                      <td className="mono">{i.item}</td>
                      <td>{i.step}</td>
                      <td>{i.material?.text || "—"}</td>
                      <td><Link className="btn ghost sm" href="/procurement">تدارکات / انبار</Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableKit>
          </div>
        </div>
      )}
    </div>
  );
}
