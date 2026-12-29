"use client";
import { useState } from "react";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import TableKit from "../../components/ui/TableKit";

const RBI_BADGE = {
  low: ["ok", "کم (Low)"],
  medium: ["warn", "متوسط (Medium)"],
  medium_high: ["warn", "متوسط-بالا"],
  high: ["bad", "بحرانی (High)"],
};

export default function MaintenancePage() {
  const { projectId, call } = usePlatform();
  const [tab, setTab] = useState("wo");
  const [msg, setMsg] = useState("");
  const [cfihosSummary, setCfihosSummary] = useState(null);
  const { data } = useProjectData((id) => `/api/maintenance?projectId=${id}`, []);

  if (!projectId) return <div className="page"><p className="empty-note">ابتدا یک پروژه انتخاب کنید.</p></div>;

  const workOrders = data?.workOrders || [];
  const failures = data?.failures || [];
  const turnarounds = data?.turnarounds || [];
  const rbi = data?.rbi || [];
  const syncLogs = data?.syncLogs || [];

  async function generateCfihos() {
    setMsg("");
    try {
      const res = await call(`/api/maintenance?projectId=${projectId}&mode=cfihos_export`);
      setCfihosSummary(res);
      setMsg(`بسته تبادل استاندارد CFIHOS-1.5 با هش ${String(res.packageSha256 || "").slice(0, 12)}... تولید شد.`);
    } catch (e) {
      setMsg(e.message || "خطا در تولید بسته CFIHOS");
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>بهره‌برداری، نت (O&M / CMMS)، CFIHOS و RBI</h1>
          <p className="hint">
            اجرای دستورات کار تعمیراتی متصل به PM/SPIR، ثبت خرابی ISO 14224، تعمیرات اساسی (TAR)، ماتریس RBI (API 580/581) و خروجی استاندارد CFIHOS / SAP PM / Maximo.
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={generateCfihos}>تولید بسته استاندارد CFIHOS</button>
      </div>

      <div className="stats-grid" style={{ marginBottom: 16 }}>
        <div className="stat-card"><span className="stat-label">دستورات کار (WO)</span><span className="stat-value">{workOrders.length}</span></div>
        <div className="stat-card"><span className="stat-label">گزارش خرابی ISO 14224</span><span className="stat-value">{failures.length}</span></div>
        <div className="stat-card"><span className="stat-label">تعمیرات اساسی (TAR)</span><span className="stat-value">{turnarounds.length}</span></div>
        <div className="stat-card"><span className="stat-label">ارزیابی ریسک RBI</span><span className="stat-value">{rbi.length}</span></div>
        <div className="stat-card"><span className="stat-label">همگام‌سازی CMMS</span><span className="stat-value">{syncLogs.length}</span></div>
      </div>

      {msg && <div className="notice ok" style={{ marginBottom: 12 }}>{msg}</div>}
      {cfihosSummary && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="card-head">
            <h2>Manifest بسته تبادل CFIHOS ({cfihosSummary.manifest?.standard})</h2>
            <span className="pill ok" style={{ fontFamily: "monospace" }}>SHA-256: {String(cfihosSummary.packageSha256 || "").slice(0, 16)}…</span>
          </div>
          <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 13 }}>
            <span>تگ‌ها: <strong>{cfihosSummary.manifest?.counts?.tags ?? 0}</strong></span>
            <span>کلاس‌ها: <strong>{cfihosSummary.manifest?.counts?.classes ?? 0}</strong></span>
            <span>ویژگی‌ها: <strong>{cfihosSummary.manifest?.counts?.properties ?? 0}</strong></span>
            <span>مدارک: <strong>{cfihosSummary.manifest?.counts?.documents ?? 0}</strong></span>
            <span>PM Task: <strong>{cfihosSummary.manifest?.counts?.pmTasks ?? 0}</strong></span>
            <span>اقلام یدکی SPIR: <strong>{cfihosSummary.manifest?.counts?.spares ?? 0}</strong></span>
          </div>
        </div>
      )}

      <div className="tab-strip" style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap" }}>
        {[
          ["wo", `دستورات کار (${workOrders.length})`],
          ["failures", `خرابی ISO 14224 (${failures.length})`],
          ["rbi", `ماتریس RBI (${rbi.length})`],
          ["tar", `تعمیرات اساسی TAR (${turnarounds.length})`],
        ].map(([k, lbl]) => (
          <button key={k} type="button" className={tab === k ? "btn btn-primary" : "btn"} onClick={() => setTab(k)}>{lbl}</button>
        ))}
      </div>

      {tab === "wo" && (
        <div className="card">
          <TableKit
            storageKey="cmms-work-orders"
            rows={workOrders}
            emptyMessage="دستور کاری ثبت نشده است."
            columns={[
              { key: "wo_no", label: "شماره WO" },
              { key: "tag_no", label: "تگ تجهیز" },
              { key: "wo_kind", label: "نوع" },
              { key: "priority", label: "اولویت" },
              { key: "title", label: "شرح کار" },
              { key: "spare_code", label: "قطعه یدکی SPIR", render: (r) => r.spare_code || "—" },
              { key: "status", label: "وضعیت", render: (r) => <span className={`pill ${r.status === "completed" ? "ok" : "warn"}`}>{r.status}</span> },
            ]}
          />
        </div>
      )}

      {tab === "failures" && (
        <div className="card">
          <TableKit
            storageKey="cmms-failures"
            rows={failures}
            emptyMessage="گزارش خرابی ثبت نشده است."
            columns={[
              { key: "tag_no", label: "تگ تجهیز" },
              { key: "occurred_on", label: "تاریخ وقوع", render: (r) => String(r.occurred_on || "").slice(0, 10) },
              { key: "failure_mode_code", label: "حالت خرابی (ISO 14224)" },
              { key: "failure_mechanism_code", label: "مکانیزم" },
              { key: "failure_cause_code", label: "علت" },
              { key: "downtime_hours", label: "توقف (ساعت)" },
            ]}
          />
        </div>
      )}

      {tab === "rbi" && (
        <div className="card">
          <TableKit
            storageKey="cmms-rbi"
            rows={rbi}
            emptyMessage="ارزیابی RBI ثبت نشده است."
            columns={[
              { key: "tag_no", label: "تگ تجهیز" },
              { key: "pof_score", label: "PoF (1-5)" },
              { key: "cof_score", label: "CoF (1-5)" },
              {
                key: "risk_level",
                label: "سطح ریسک API 580",
                render: (r) => {
                  const [cls, lbl] = RBI_BADGE[r.risk_level] || ["", r.risk_level];
                  return <span className={`pill ${cls}`}>{lbl}</span>;
                },
              },
              { key: "next_inspection_on", label: "بازرسی بعدی", render: (r) => String(r.next_inspection_on || "").slice(0, 10) },
            ]}
          />
        </div>
      )}

      {tab === "tar" && (
        <div className="card">
          <TableKit
            storageKey="cmms-tar"
            rows={turnarounds}
            emptyMessage="رویداد تعمیرات اساسی ثبت نشده است."
            columns={[
              { key: "tar_code", label: "کد TAR" },
              { key: "title", label: "عنوان" },
              { key: "start_on", label: "شروع", render: (r) => String(r.start_on || "").slice(0, 10) },
              { key: "end_on", label: "پایان", render: (r) => String(r.end_on || "").slice(0, 10) },
              { key: "status", label: "وضعیت" },
            ]}
          />
        </div>
      )}
    </div>
  );
}
