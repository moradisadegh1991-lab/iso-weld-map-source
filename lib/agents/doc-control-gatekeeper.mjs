/**
 * Agent 5 (Phase C): Document Control & MDR Gatekeeper (`doc-control-gatekeeper`)
 *
 * Monitors overdue transmittals awaiting client/consultant return codes and
 * engineering MDR documents past their planned IFC date without an IFC/AB revision.
 */

function isoDay(d = new Date()) {
  return (d instanceof Date ? d : new Date(d)).toISOString().slice(0, 10);
}

function toIsoDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function daysBetween(a, b) {
  if (!a || !b) return 0;
  return Math.round((new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime()) / 86400000);
}

export async function runDocControlGatekeeper(db, { projectId, today = isoDay() }) {
  const proposals = [];

  // 1. Overdue transmittals with unreturned items
  const { rows: overdueTrs } = await db.query(
    `SELECT t.id, t.transmittal_no, t.to_party, t.purpose, t.sent_on, t.response_due, t.sent_by,
            count(ti.id)::int AS pending_items,
            array_agg(d.doc_no ORDER BY d.doc_no) AS doc_nos
       FROM transmittal t
       JOIN transmittal_item ti ON ti.transmittal_id = t.id AND ti.project_id = t.project_id
       JOIN mdr_revision r ON r.id = ti.revision_id AND r.project_id = t.project_id
       JOIN mdr_document d ON d.id = r.mdr_id AND d.project_id = t.project_id
      WHERE t.project_id = $1
        AND ti.returned_on IS NULL
        AND t.response_due IS NOT NULL
        AND t.response_due < $2::date
      GROUP BY t.id, t.transmittal_no, t.to_party, t.purpose, t.sent_on, t.response_due, t.sent_by
      ORDER BY t.response_due ASC
      LIMIT 25`,
    [projectId, today],
  );

  for (const tr of overdueTrs) {
    const due = toIsoDate(tr.response_due);
    const lateDays = daysBetween(due, today);
    const severity = lateDays >= 14 ? "critical" : lateDays >= 5 ? "high" : "medium";
    const docs = (tr.doc_nos || []).slice(0, 5);
    proposals.push({
      module: "documents",
      fingerprint: `doc-tr-overdue:${tr.id}`,
      severity,
      title: `ترانسمیتال «${tr.transmittal_no}» با ${lateDays} روز تأخیر در انتظار پاسخ است`,
      summary: `ترانسمیتال ${tr.transmittal_no} ارسالی به «${tr.to_party}» (${tr.pending_items} مدرک: ${docs.join("، ")}) از تاریخ سررسید (${due}) گذشته و هنوز کد برگشت (Return Code) دریافت نکرده است.`,
      rationale: "تأخیر در بازگشت کامنت مدارک مهندسی مستقیماً تاریخ صدور IFC و شروع فعالیت‌های اجرایی PMS را به تعویق می‌اندازد.",
      evidence: [
        { kind: "overdue_transmittal", transmittalId: tr.id, transmittalNo: tr.transmittal_no, toParty: tr.to_party, purpose: tr.purpose, responseDue: due, lateDays, pendingItems: tr.pending_items, docs },
      ],
      actionType: tr.sent_by ? "send_notification" : "advisory_only",
      actionPayload: tr.sent_by
        ? {
          recipients: [tr.sent_by],
          title: `پیگیری تأخیر ترانسمیتال ${tr.transmittal_no}`,
          body: `ترانسمیتال ${tr.transmittal_no} به «${tr.to_party}» با ${lateDays} روز تأخیر هنوز پاسخ داده نشده است (${tr.pending_items} مدرک منتظر). لطفاً پیگیری رسمی انجام شود.`,
          replyDue: today,
        }
        : { targetPage: "/documents", transmittalId: tr.id },
    });
  }

  // 2. MDR documents past planned_ifc_on without an IFC or AB revision
  const { rows: lateIfc } = await db.query(
    `SELECT d.id, d.doc_no, d.title, d.discipline, d.originator, d.planned_ifc_on
       FROM mdr_document d
      WHERE d.project_id = $1
        AND d.planned_ifc_on IS NOT NULL
        AND d.planned_ifc_on < $2::date
        AND NOT EXISTS (
          SELECT 1 FROM mdr_revision r
           WHERE r.project_id = d.project_id
             AND r.mdr_id = d.id
             AND r.purpose IN ('IFC', 'AB')
        )
      ORDER BY d.planned_ifc_on ASC
      LIMIT 25`,
    [projectId, today],
  );

  if (lateIfc.length > 0) {
    const severity = lateIfc.length >= 5 ? "critical" : "high";
    proposals.push({
      module: "documents",
      fingerprint: `doc-late-ifc:${lateIfc.length}`,
      severity,
      title: `${lateIfc.length} مدرک مهندسی از تاریخ برنامه‌ای IFC عقب افتاده است`,
      summary: `تعداد ${lateIfc.length} مدرک در رجیستر MDR از تاریخ Planned IFC عبور کرده و هنوز نسخه IFC/AB ندارند: ${lateIfc.slice(0, 5).map((d) => d.doc_no).join("، ")}.`,
      rationale: "نبود نسخه IFC مانع آزادسازی جبهه کاری سایت و پیش‌نیازهای مهندسی در برنامه PMS می‌شود.",
      evidence: lateIfc.slice(0, 8).map((d) => ({
        kind: "late_mdr_ifc",
        mdrId: d.id,
        docNo: d.doc_no,
        title: d.title,
        discipline: d.discipline,
        plannedIfcOn: toIsoDate(d.planned_ifc_on),
        lateDays: daysBetween(toIsoDate(d.planned_ifc_on), today),
      })),
      actionType: "advisory_only",
      actionPayload: { targetPage: "/documents", count: lateIfc.length },
    });
  }

  const healthScore = Math.max(
    25,
    100 - Math.min(40, overdueTrs.length * 10) - Math.min(35, lateIfc.length * 7),
  );

  return {
    findingsCount: proposals.length,
    proposals: proposals.slice(0, 20),
    metrics: {
      overdueTransmittals: overdueTrs.length,
      lateIfcDocuments: lateIfc.length,
      healthScore,
    },
    summary: `پایش کنترل مدارک انجام شد: ${overdueTrs.length} ترانسمیتال دارای تأخیر پاسخ و ${lateIfc.length} مدرک عقب‌افتاده از تاریخ IFC شناسایی شد (امتیاز سلامت مدارک: ${healthScore}/100).`,
  };
}
