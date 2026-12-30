/**
 * Deterministic Silent Delay Predictors (PR-1.4).
 *
 * Pure SQL + arithmetic telemetry (zero LLM) surfacing three hidden schedule killers
 * before they show up in monthly progress reports:
 *   1. Vendor Slip Score: PO lines whose expediting forecast exceeds promised date
 *      or whose promised delivery date has passed with undelivered balance.
 *   2. Approval Bottleneck Velocity: Open workflow requests aging across stages.
 *   3. Welder / NDT Repair Rate Drift: First-shot RT/UT rejection drift per welder
 *      against ASME B31.3 / project 5% warning & 10% critical thresholds.
 */

export async function computeSilentDelays(db, { projectId, contractId = null }) {
  // 1. Vendor Slip Score
  const { rows: poRows } = await db.query(
    `SELECT pl.id AS po_line_id,
            po.po_no,
            v.code AS vendor_code,
            v.name AS vendor_name,
            COALESCE(mi.code, t.tag_no, pl.description, 'LINE-' || pl.line_no) AS item_label,
            pl.qty,
            pl.uom,
            pl.promised_on,
            pl.forecast_on,
            COALESCE((SELECT SUM(ml.qty_received) FROM material_lot ml WHERE ml.po_line_id = pl.id), 0)::numeric AS received_qty,
            CASE
              WHEN pl.forecast_on IS NOT NULL AND pl.promised_on IS NOT NULL AND pl.forecast_on > pl.promised_on
                THEN (pl.forecast_on - pl.promised_on)
              WHEN pl.promised_on IS NOT NULL AND pl.promised_on < CURRENT_DATE
                   AND COALESCE((SELECT SUM(ml.qty_received) FROM material_lot ml WHERE ml.po_line_id = pl.id), 0) < pl.qty
                THEN (CURRENT_DATE - pl.promised_on)
              ELSE 0
            END::int AS slip_days
       FROM po_line pl
       JOIN purchase_order po ON po.id = pl.po_id
       JOIN vendor v ON v.id = po.vendor_id
       LEFT JOIN material_item mi ON mi.id = pl.item_id
       LEFT JOIN tag t ON t.id = pl.tag_id
      WHERE pl.project_id = $1
        AND po.status = 'placed'`,
    [projectId],
  );

  const slipping = poRows.filter((r) => Number(r.slip_days) > 0).sort((a, b) => Number(b.slip_days) - Number(a.slip_days));
  const totalPoLines = poRows.length;
  const maxSlipDays = slipping.length ? Number(slipping[0].slip_days) : 0;
  const avgSlipDays = slipping.length
    ? Math.round((slipping.reduce((s, r) => s + Number(r.slip_days), 0) / slipping.length) * 10) / 10
    : 0;
  const slipRatio = totalPoLines > 0 ? slipping.length / totalPoLines : 0;
  const vendorScore = totalPoLines === 0 ? 0 : Math.min(100, Math.round(slipRatio * 55 + Math.min(45, avgSlipDays * 1.5)));
  const vendorTone = vendorScore >= 50 || maxSlipDays >= 21 ? "bad" : vendorScore >= 20 || slipping.length > 0 ? "warn" : "ok";

  // 2. Approval Bottleneck Velocity
  const { rows: openReports } = await db.query(
    `SELECT r.id,
            r.report_no,
            r.title,
            r.stage_seq,
            rt.name AS report_type_name,
            COALESCE(
              (SELECT MAX(rv.edited_at) FROM report_version rv WHERE rv.report_id = r.id),
              r.created_at
            ) AS last_activity_at,
            EXTRACT(EPOCH FROM (now() - COALESCE(
              (SELECT MAX(rv.edited_at) FROM report_version rv WHERE rv.report_id = r.id),
              r.created_at
            ))) / 3600.0 AS wait_hours
       FROM report r
       JOIN report_type rt ON rt.id = r.report_type_id
      WHERE r.project_id = $1
        AND r.status = 'open'
        AND ($2::uuid IS NULL OR r.contract_id IS NULL OR r.contract_id = $2)
      ORDER BY wait_hours DESC
      LIMIT 50`,
    [projectId, contractId || null],
  );

  const openCount = openReports.length;
  const overdue48h = openReports.filter((r) => Number(r.wait_hours) >= 48);
  const avgWaitHours = openCount > 0
    ? Math.round((openReports.reduce((s, r) => s + Math.max(0, Number(r.wait_hours || 0)), 0) / openCount) * 10) / 10
    : 0;
  const maxWaitHours = openCount > 0 ? Math.round(Math.max(0, Number(openReports[0].wait_hours || 0)) * 10) / 10 : 0;
  const approvalTone = overdue48h.length >= 3 || maxWaitHours >= 120 ? "bad" : overdue48h.length > 0 || avgWaitHours >= 24 ? "warn" : "ok";

  // 3. Welder / NDT Repair Rate Drift (First-shot repair_cycle = 0)
  const { rows: welderRows } = await db.query(
    `SELECT w.id AS welder_id,
            w.stamp_no,
            w.name AS welder_name,
            COUNT(*)::int AS total_shots,
            COUNT(*) FILTER (WHERE nr.result = 'reject')::int AS rejected_shots
       FROM ndt_record nr
       JOIN weld_execution we ON we.project_id = nr.project_id AND we.weld_uid = nr.weld_uid
       JOIN welder w ON w.id = we.welder_id
      WHERE nr.project_id = $1
        AND nr.repair_cycle = 0
        AND nr.result IN ('accept', 'reject')
      GROUP BY w.id, w.stamp_no, w.name
      ORDER BY (COUNT(*) FILTER (WHERE nr.result = 'reject'))::float / GREATEST(COUNT(*), 1) DESC,
               COUNT(*) DESC`,
    [projectId],
  );

  const totalShots = welderRows.reduce((s, r) => s + Number(r.total_shots), 0);
  const totalRejected = welderRows.reduce((s, r) => s + Number(r.rejected_shots), 0);
  const overallRepairRatePct = totalShots > 0 ? Math.round((totalRejected / totalShots) * 1000) / 10 : 0;
  const welderItems = welderRows.slice(0, 8).map((r) => {
    const shots = Number(r.total_shots);
    const rej = Number(r.rejected_shots);
    const pct = shots > 0 ? Math.round((rej / shots) * 1000) / 10 : 0;
    return {
      welderId: r.welder_id,
      stampNo: r.stamp_no,
      name: r.welder_name,
      totalShots: shots,
      rejectedShots: rej,
      repairRatePct: pct,
      tone: pct >= 10 ? "bad" : pct >= 5 ? "warn" : "ok",
    };
  });
  const flaggedWelders = welderItems.filter((w) => w.repairRatePct >= 5).length;
  const welderTone = overallRepairRatePct >= 10 || welderItems.some((w) => w.repairRatePct >= 10)
    ? "bad"
    : overallRepairRatePct >= 5 || flaggedWelders > 0
      ? "warn"
      : "ok";

  return {
    vendorSlip: {
      score: vendorScore,
      tone: vendorTone,
      totalLines: totalPoLines,
      slippingLines: slipping.length,
      avgSlipDays,
      maxSlipDays,
      items: slipping.slice(0, 8).map((r) => ({
        poLineId: r.po_line_id,
        poNo: r.po_no,
        vendorCode: r.vendor_code,
        vendorName: r.vendor_name,
        itemLabel: r.item_label,
        promisedOn: r.promised_on ? String(r.promised_on).slice(0, 10) : null,
        forecastOn: r.forecast_on ? String(r.forecast_on).slice(0, 10) : null,
        slipDays: Number(r.slip_days),
      })),
    },
    approvalBottleneck: {
      tone: approvalTone,
      openCount,
      overdue48hCount: overdue48h.length,
      avgWaitHours,
      maxWaitHours,
      items: openReports.slice(0, 8).map((r) => ({
        reportId: r.id,
        reportNo: r.report_no,
        title: r.title || r.report_type_name,
        reportType: r.report_type_name,
        stageSeq: Number(r.stage_seq),
        waitHours: Math.round(Math.max(0, Number(r.wait_hours || 0)) * 10) / 10,
      })),
    },
    welderRepairDrift: {
      tone: welderTone,
      totalShots,
      totalRejected,
      overallRepairRatePct,
      flaggedWelders,
      items: welderItems,
    },
  };
}
