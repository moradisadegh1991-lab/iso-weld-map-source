/**
 * Agent 6 (Phase C): Supply Chain & Material Shortage Predictor (`material-shortage-predictor`)
 *
 * Monitors overdue Purchase Order lines (forecast/promised date passed without full shipment)
 * and stalled Vendor Document submissions awaiting engineering review.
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

export async function runMaterialShortagePredictor(db, { projectId, today = isoDay(), vendorDocReviewSlaDays = 14 }) {
  const proposals = [];

  // 1. Overdue PO lines where forecast/promised date has passed and shipped qty < ordered qty
  const { rows: overduePos } = await db.query(
    `SELECT po.id AS po_id, po.po_no, po.title AS po_title, po.created_by,
            v.name AS vendor_name,
            pl.id AS line_id, pl.line_no, pl.description, pl.qty, pl.uom,
            COALESCE(pl.forecast_on, pl.promised_on) AS eta_date,
            COALESCE((SELECT sum(sl.qty) FROM shipment_line sl WHERE sl.po_line_id = pl.id AND sl.project_id = pl.project_id), 0)::numeric AS shipped_qty
       FROM po_line pl
       JOIN purchase_order po ON po.id = pl.po_id AND po.project_id = pl.project_id
       JOIN vendor v ON v.id = po.vendor_id
      WHERE pl.project_id = $1
        AND po.status = 'placed'
        AND COALESCE(pl.forecast_on, pl.promised_on) IS NOT NULL
        AND COALESCE(pl.forecast_on, pl.promised_on) < $2::date
      ORDER BY COALESCE(pl.forecast_on, pl.promised_on) ASC
      LIMIT 40`,
    [projectId, today],
  );

  const lateUnshipped = overduePos.filter((r) => Number(r.shipped_qty || 0) < Number(r.qty || 0));
  const byPo = new Map();
  for (const row of lateUnshipped) {
    if (!byPo.has(row.po_id)) byPo.set(row.po_id, { po: row, lines: [] });
    byPo.get(row.po_id).lines.push(row);
  }

  for (const { po, lines } of byPo.values()) {
    const earliestEta = toIsoDate(lines[0].eta_date);
    const slipDays = daysBetween(earliestEta, today);
    const severity = slipDays >= 21 ? "critical" : slipDays >= 7 ? "high" : "medium";
    proposals.push({
      module: "procurement",
      fingerprint: `proc-po-overdue:${po.po_id}`,
      severity,
      title: `سفارش خرید «${po.po_no}» (${po.vendor_name}) دارای ${lines.length} ردیف با تأخیر ${slipDays} روزه است`,
      summary: `در سفارش خرید ${po.po_no} («${po.po_title}») از تأمین‌کننده «${po.vendor_name}»، تعداد ${lines.length} ردیف از تاریخ تحویل (${earliestEta}) گذشته و هنوز به‌طور کامل حمل/تحویل نشده است.`,
      rationale: "پیشنهاد می‌شود پیگیری تسریع (Expediting) با تأمین‌کننده ثبت و اثر کمبود متریال روی برنامه ۳۰ روزه PMS بررسی شود.",
      evidence: lines.slice(0, 6).map((l) => ({
        kind: "overdue_po_line",
        poNo: po.po_no,
        vendor: po.vendor_name,
        lineNo: l.line_no,
        description: l.description,
        orderedQty: Number(l.qty),
        shippedQty: Number(l.shipped_qty),
        uom: l.uom,
        etaDate: toIsoDate(l.eta_date),
        slipDays: daysBetween(toIsoDate(l.eta_date), today),
      })),
      actionType: po.created_by ? "send_notification" : "advisory_only",
      actionPayload: po.created_by
        ? {
          recipients: [po.created_by],
          title: `هشدار تأخیر سفارش خرید ${po.po_no} (${po.vendor_name})`,
          body: `تعداد ${lines.length} ردیف از سفارش خرید ${po.po_no} با ${slipDays} روز تأخیر هنوز تحویل نشده است. لطفاً تسریع (Expediting) و به‌روزرسانی تاریخ پیش‌بینی تحویل انجام شود.`,
          replyDue: today,
        }
        : { targetPage: "/procurement", poId: po.po_id },
    });
  }

  // 2. Stalled vendor document submissions awaiting review > SLA days
  const { rows: stalledVdocs } = await db.query(
    `SELECT s.id, s.revision, s.submitted_on, vd.doc_code, vd.title, po.po_no, v.name AS vendor_name
       FROM vendor_doc_submission s
       JOIN vendor_document vd ON vd.id = s.doc_id AND vd.project_id = s.project_id
       JOIN purchase_order po ON po.id = vd.po_id AND po.project_id = s.project_id
       JOIN vendor v ON v.id = po.vendor_id
      WHERE s.project_id = $1
        AND s.returned_on IS NULL
        AND s.submitted_on < ($2::date - ($3::int || ' days')::interval)
      ORDER BY s.submitted_on ASC
      LIMIT 20`,
    [projectId, today, vendorDocReviewSlaDays],
  );

  if (stalledVdocs.length > 0) {
    proposals.push({
      module: "procurement",
      fingerprint: `proc-vdoc-stalled:${stalledVdocs.length}`,
      severity: stalledVdocs.length >= 4 ? "high" : "medium",
      title: `${stalledVdocs.length} مدرک وندور بیش از ${vendorDocReviewSlaDays} روز در انتظار بررسی مهندسی است`,
      summary: `تعداد ${stalledVdocs.length} مدرک ارسالی تأمین‌کنندگان هنوز بررسی و برگشت داده نشده است (${stalledVdocs.slice(0, 4).map((d) => `${d.doc_code} / ${d.po_no}`).join("، ")}).`,
      rationale: "تأخیر در تأیید مدارک وندور باعث توقف ساخت در کارخانه تأمین‌کننده و جابه‌جایی تاریخ FAT و حمل می‌شود.",
      evidence: stalledVdocs.slice(0, 6).map((d) => ({
        kind: "stalled_vendor_doc",
        submissionId: d.id,
        docCode: d.doc_code,
        revision: d.revision,
        poNo: d.po_no,
        vendor: d.vendor_name,
        submittedOn: toIsoDate(d.submitted_on),
        waitDays: daysBetween(toIsoDate(d.submitted_on), today),
      })),
      actionType: "advisory_only",
      actionPayload: { targetPage: "/procurement", count: stalledVdocs.length },
    });
  }

  const healthScore = Math.max(
    25,
    100 - Math.min(45, byPo.size * 12) - Math.min(30, stalledVdocs.length * 6),
  );

  return {
    findingsCount: proposals.length,
    proposals: proposals.slice(0, 20),
    metrics: {
      overduePosCount: byPo.size,
      overduePoLinesCount: lateUnshipped.length,
      stalledVendorDocsCount: stalledVdocs.length,
      healthScore,
    },
    summary: `پایش تدارکات و زنجیره تأمین انجام شد: ${byPo.size} سفارش خرید با تأخیر تحویل (${lateUnshipped.length} ردیف) و ${stalledVdocs.length} مدرک وندور منتظر بررسی شناسایی شد (امتیاز سلامت: ${healthScore}/100).`,
  };
}
