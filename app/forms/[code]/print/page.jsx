"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { usePlatform } from "../../../../lib/client/platform.mjs";
import PrintSheet from "../../../../components/reports/PrintSheet";
import FormPrintBody from "../../../../components/reports/FormPrintBody";

/**
 * A handover form's report on paper, with its form's print layout: the
 * browser's own print (to a printer or to PDF) repeats the header and the
 * signature boxes on every page the table runs to.
 */
export default function FormReportPrint() {
  const { code } = useParams();
  const { projectId, call } = usePlatform();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [missingId, setMissingId] = useState(false);
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const id = p.get("id") || p.get("report");
    if (!id) { setMissingId(true); return; }
    if (!projectId) return;
    setMissingId(false);
    call(`/api/report-print?projectId=${projectId}&reportId=${id}`).then(setData).catch((e) => setError(e.message));
  }, [projectId, call]);
  if (missingId) return <div className="page"><p className="err">شناسهٔ گزارش برای چاپ مشخص نشده است.</p><Link className="btn ghost" href={`/forms/${code}`}>بازگشت</Link></div>;
  if (!projectId) return <div className="page"><p className="empty-note">ابتدا یک پروژه انتخاب کنید.</p></div>;
  if (error) return <div className="page"><p className="err">{error}</p><Link className="btn ghost" href={`/forms/${code}`}>بازگشت</Link></div>;
  if (!data) return <div className="page"><p className="muted">در حال بارگذاری…</p></div>;
  const r = data.report;
  const values = { report_no: r.report_no, report_date: new Date(r.report_date).toLocaleDateString("fa-IR"), title: r.title || "",
    project: data.project?.name || "", stage: r.status === "open" ? r.stage_name : r.status_fa, version: data.versionNo };
  const boxes = data.signatureBoxes.flatMap((st) => st.groups.map((g) => ({ ...g, stageName: st.stageName })));
  return (
    <div className="page">
      <div className="pagehead no-print"><h1>چاپ {r.report_no}</h1>
        <span className="sub">قالب چاپ نسخهٔ {data.layoutVersion || "پیش‌فرض"} · {r.status_fa}</span></div>
      <p className="no-print" style={{ display: "flex", gap: 8 }}>
        <button className="btn" type="button" onClick={() => window.print()}>چاپ / ذخیرهٔ PDF</button>
        <Link className="btn ghost" href={`/forms/${code}?report=${r.id}`}>بازگشت</Link>
        {r.status !== "approved" && <span className="muted sm">این گزارش هنوز تأیید نهایی نشده است؛ چاپ آن رکورد رسمی نیست.</span>}
      </p>
      <div className="rp-printhost">
        <PrintSheet mode="print" layout={data.layout} values={values} boxes={boxes}
          logoUrl={(id) => `/api/report-print?projectId=${projectId}&logo=${id}`}
          signatureUrl={(id) => `/api/signature?projectId=${projectId}&id=${id}`}>
          <FormPrintBody content={data.content} totals={data.totals} />
        </PrintSheet>
      </div>
    </div>
  );
}
