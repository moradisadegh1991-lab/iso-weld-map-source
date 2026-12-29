"use client";
import { useState } from "react";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import TableKit from "../../components/ui/TableKit";

const KIND_FA = {
  licensor: "لایسنسور",
  feed_designer: "طراح FEED",
  detail_engineering: "مهندسی تفصیلی",
  epc_contractor: "پیمانکار EPC",
  tpi: "بازرسی ثالث (TPI)",
  subcontract: "پیمانکار جزء",
};

const AVL_BADGE = {
  approved: ["ok", "تأییدشده"],
  conditional: ["warn", "مشروط"],
  suspended: ["bad", "معلق (قفل PO)"],
  blacklisted: ["bad", "فهرست سیاه (قفل PO)"],
  expired: ["bad", "منقضی"],
};

const fmtNum = (n) => (n == null || Number.isNaN(Number(n)) ? "—" : Number(n).toLocaleString("fa-IR"));

export default function TendersPage() {
  const { projectId, contractId, call } = usePlatform();
  const [tab, setTab] = useState("tenders");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const { data: tData, reload: reloadTenders } = useProjectData(
    (id) => `/api/tenders/services?projectId=${id}${contractId ? `&contractId=${contractId}` : ""}`,
    [contractId],
  );
  const { data: aData, reload: reloadAvl } = useProjectData((id) => `/api/avl?projectId=${id}`, []);

  if (!projectId) return <div className="page"><p className="empty-note">ابتدا یک پروژه انتخاب کنید.</p></div>;

  const tenders = tData?.tenders || [];
  const rates = tData?.rates || [];
  const bonds = tData?.bonds || [];
  const claims = tData?.claims || [];
  const avl = aData?.avl || [];
  const pq = aData?.pq || [];

  async function runOp(url, body, doneLabel) {
    setBusy(true);
    setMsg("");
    try {
      await call(url, { method: "POST", body: { projectId, ...body } });
      setMsg(doneLabel);
      await Promise.all([reloadTenders(), reloadAvl()]);
    } catch (e) {
      setMsg(e.message || "خطا در ثبت عملیات");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>مناقصات Pre-EPC/EPC، ارزیابی صلاحیت (PQ)، AVL و ادعاها</h1>
          <p className="hint">
            مدیریت یکپارچه انتخاب لایسنسور، طراح FEED و پیمانکار EPC (ارزیابی قطعی TBE/CBE چندارزی)، قفل فهرست سازندگان مجاز (AVL) روی صدور PO، ضمانت‌نامه‌ها و Claims.
          </p>
        </div>
      </div>

      <div className="stats-grid" style={{ marginBottom: 16 }}>
        <div className="stat-card"><span className="stat-label">مناقصات خدمات/EPC</span><span className="stat-value">{fmtNum(tenders.length)}</span></div>
        <div className="stat-card"><span className="stat-label">فروشندگان در AVL</span><span className="stat-value">{fmtNum(avl.length)}</span></div>
        <div className="stat-card"><span className="stat-label">ارزیابی صلاحیت (PQ)</span><span className="stat-value">{fmtNum(pq.length)}</span></div>
        <div className="stat-card"><span className="stat-label">ضمانت‌نامه‌های فعال</span><span className="stat-value">{fmtNum(bonds.filter((b) => b.status === "active").length)}</span></div>
        <div className="stat-card"><span className="stat-label">ادعاهای قراردادی (Claims)</span><span className="stat-value">{fmtNum(claims.length)}</span></div>
      </div>

      <div className="tab-strip" style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap" }}>
        {[
          ["tenders", `مناقصات ITB / TBE / CBE (${tenders.length})`],
          ["avl", `فهرست سازندگان مجاز AVL (${avl.length})`],
          ["pq", `ارزیابی صلاحیت PQ (${pq.length})`],
          ["bonds", `ضمانت‌نامه‌ها و Claims (${bonds.length + claims.length})`],
        ].map(([k, label]) => (
          <button key={k} type="button" className={tab === k ? "btn btn-primary" : "btn"} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
      </div>

      {msg && <div className="notice" style={{ marginBottom: 12 }}>{msg}</div>}

      {tab === "tenders" && (
        <div className="card">
          <div className="card-head">
            <h2>پکیج‌های مناقصه (ITB / TBE / CBE)</h2>
            <span className="hint">نرخ‌های تسعیر ثبت‌شده: {rates.length}</span>
          </div>
          <TableKit
            storageKey="preepc-service-tenders"
            rows={tenders}
            emptyMessage="هنوز مناقصه‌ای ثبت نشده است."
            columns={[
              { key: "tender_no", label: "شماره مناقصه" },
              { key: "title", label: "عنوان" },
              { key: "tender_kind", label: "نوع", render: (r) => KIND_FA[r.tender_kind] || r.tender_kind },
              { key: "base_currency", label: "ارز پایه" },
              { key: "weights", label: "وزن TBE/CBE", render: (r) => `${r.tech_weight_pct}% / ${r.comm_weight_pct}%` },
              { key: "bids", label: "پیشنهادها", render: (r) => fmtNum((r.bids || []).length) },
              { key: "status", label: "وضعیت", render: (r) => <span className={`pill ${r.status === "awarded" ? "ok" : "warn"}`}>{r.status}</span> },
              {
                key: "actions",
                label: "اقدام",
                render: (r) => (
                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy || !(r.bids || []).length}
                      onClick={() => runOp("/api/tenders/services", { op: "evaluate_tender", tenderId: r.id }, `ارزیابی قطعی TBE/CBE مناقصه ${r.tender_no} انجام شد.`)}
                    >
                      محاسبه TBE/CBE
                    </button>
                  </div>
                ),
              },
            ]}
          />
        </div>
      )}

      {tab === "avl" && (
        <div className="card">
          <div className="card-head"><h2>فهرست سازندگان مجاز پروژه (AVL — متصل به قفل صدور PO)</h2></div>
          <TableKit
            storageKey="preepc-avl"
            rows={avl}
            emptyMessage="رکوردی در AVL ثبت نشده است."
            columns={[
              { key: "vendor_code", label: "کد وندور" },
              { key: "vendor_name", label: "نام سازنده" },
              { key: "category_code", label: "کد کلاس MESC" },
              { key: "category_title", label: "گروه تجهیز/کالا" },
              {
                key: "status",
                label: "وضعیت AVL",
                render: (r) => {
                  const [cls, lbl] = AVL_BADGE[r.status] || ["", r.status];
                  return <span className={`pill ${cls}`}>{lbl}</span>;
                },
              },
              { key: "valid_until", label: "اعتبار تا", render: (r) => (r.valid_until ? String(r.valid_until).slice(0, 10) : "—") },
              { key: "reason", label: "توضیح" },
            ]}
          />
        </div>
      )}

      {tab === "pq" && (
        <div className="card">
          <div className="card-head"><h2>ارزیابی صلاحیت پیش از مناقصه (PQ)</h2></div>
          <TableKit
            storageKey="preepc-pq"
            rows={pq}
            emptyMessage="ارزیابی صلاحیتی ثبت نشده است."
            columns={[
              { key: "applicant_name", label: "نام متقاضی" },
              { key: "subject_kind", label: "نقش" },
              { key: "discipline_scope", label: "محدوده تخصصی" },
              { key: "total_score", label: "امتیاز کل", render: (r) => fmtNum(r.total_score) },
              { key: "status", label: "نتیجه", render: (r) => <span className={`pill ${r.status === "qualified" ? "ok" : r.status === "disqualified" ? "bad" : "warn"}`}>{r.status}</span> },
              { key: "valid_until", label: "اعتبار تا", render: (r) => (r.valid_until ? String(r.valid_until).slice(0, 10) : "—") },
            ]}
          />
        </div>
      )}

      {tab === "bonds" && (
        <div style={{ display: "grid", gap: 16 }}>
          <div className="card">
            <div className="card-head"><h2>ضمانت‌نامه‌های بانکی قراردادها</h2></div>
            <TableKit
              storageKey="preepc-bonds"
              rows={bonds}
              emptyMessage="ضمانت‌نامه‌ای ثبت نشده است."
              columns={[
                { key: "contract_no", label: "قرارداد" },
                { key: "bond_no", label: "شماره ضمانت‌نامه" },
                { key: "bond_kind", label: "نوع" },
                { key: "bank_name", label: "بانک" },
                { key: "amount", label: "مبلغ", render: (r) => `${fmtNum(r.amount)} ${r.currency}` },
                { key: "expires_on", label: "سررسید", render: (r) => String(r.expires_on || "").slice(0, 10) },
                { key: "status", label: "وضعیت" },
              ]}
            />
          </div>
          <div className="card">
            <div className="card-head"><h2>ادعاهای قراردادی (EOT / Prolongation / Claims)</h2></div>
            <TableKit
              storageKey="preepc-claims"
              rows={claims}
              emptyMessage="ادعایی ثبت نشده است."
              columns={[
                { key: "contract_no", label: "قرارداد" },
                { key: "claim_no", label: "شماره ادعا" },
                { key: "claim_kind", label: "نوع" },
                { key: "title", label: "عنوان" },
                { key: "claimed_days", label: "روز ادعایی" },
                { key: "approved_days", label: "روز مصوب" },
                { key: "claimed_amount", label: "مبلغ ادعایی", render: (r) => `${fmtNum(r.claimed_amount)} ${r.currency}` },
                { key: "approved_amount", label: "مبلغ مصوب", render: (r) => `${fmtNum(r.approved_amount)} ${r.currency}` },
                { key: "status", label: "وضعیت" },
              ]}
            />
          </div>
        </div>
      )}
    </div>
  );
}
