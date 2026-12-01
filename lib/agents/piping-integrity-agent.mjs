/**
 * Agent 4 (Phase C): Piping & Welding Integrity Agent (`piping-integrity-agent`)
 *
 * Monitors welder NDT repair/reject rates (ASME B31.3 risk threshold),
 * open rejected NDT joints awaiting repair/re-shot, and unmapped spool materials.
 */

function toIsoDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

export async function runPipingIntegrityAgent(db, { projectId, rejectRateThresholdPct = 5 }) {
  const proposals = [];

  // 1. Welder repair/reject rate from weld_joint + joint_ndt_record (first shots: repair_cycle = 0)
  const { rows: welderStats } = await db.query(
    `SELECT w.id AS welder_id, w.stamp_no, w.name AS welder_name, w.employer,
            count(*)::int AS total_shots,
            count(*) FILTER (WHERE r.result = 'reject')::int AS reject_shots
       FROM joint_ndt_record r
       JOIN weld_joint j ON j.id = r.joint_id AND j.project_id = r.project_id
       JOIN welder w ON w.id = j.welder_id AND w.project_id = r.project_id
      WHERE r.project_id = $1
        AND r.repair_cycle = 0
        AND r.result IN ('accept', 'reject')
      GROUP BY w.id, w.stamp_no, w.name, w.employer`,
    [projectId],
  );

  let flaggedWelders = 0;
  for (const ws of welderStats) {
    const rate = ws.total_shots > 0 ? Math.round((ws.reject_shots / ws.total_shots) * 1000) / 10 : 0;
    if ((ws.total_shots >= 3 && rate > rejectRateThresholdPct) || ws.reject_shots >= 2) {
      flaggedWelders += 1;
      const severity = rate >= 15 || ws.reject_shots >= 4 ? "critical" : "high";
      proposals.push({
        module: "piping",
        fingerprint: `piping-welder-rate:${ws.welder_id}`,
        severity,
        title: `نرخ ریجکت جوشکار «${ws.welder_name}» (${ws.stamp_no}) به ${rate}% رسید`,
        summary: `جوشکار ${ws.welder_name} (کد مهر ${ws.stamp_no}) دارای ${ws.reject_shots} مردودی از ${ws.total_shots} تست اولیه NDT است که از آستانه مجاز (${rejectRateThresholdPct}%) عبور کرده است.`,
        rationale: "طبق رویه کنترل کیفیت ASME B31.3 پیشنهاد می‌شود جوش‌های جریمه (Penalty Joints) انتخاب و بازآزمون صلاحیت جوشکار بررسی شود.",
        evidence: [
          { kind: "welder_ndt_rate", welderId: ws.welder_id, stampNo: ws.stamp_no, name: ws.welder_name, employer: ws.employer, totalShots: ws.total_shots, rejectShots: ws.reject_shots, rejectRatePct: rate },
        ],
        actionType: "advisory_only",
        actionPayload: { targetPage: "/ndt-joints", welderId: ws.welder_id, rejectRatePct: rate },
      });
    }
  }

  // 2. Open rejected NDT joints with no subsequent accepted repair cycle
  const { rows: openRejects } = await db.query(
    `SELECT r.id, r.joint_id, j.joint_no, j.drawing_ref, r.method, r.repair_cycle, r.defect_type, r.inspected_on
       FROM joint_ndt_record r
       JOIN weld_joint j ON j.id = r.joint_id AND j.project_id = r.project_id
      WHERE r.project_id = $1
        AND r.result = 'reject'
        AND NOT EXISTS (
          SELECT 1 FROM joint_ndt_record r2
           WHERE r2.project_id = r.project_id
             AND r2.joint_id = r.joint_id
             AND r2.method = r.method
             AND r2.repair_cycle > r.repair_cycle
             AND r2.result = 'accept'
        )
      ORDER BY r.inspected_on ASC NULLS LAST
      LIMIT 30`,
    [projectId],
  );

  if (openRejects.length > 0) {
    const severity = openRejects.length >= 5 ? "critical" : "high";
    proposals.push({
      module: "piping",
      fingerprint: `piping-open-ndt-rejects:${openRejects.length}`,
      severity,
      title: `${openRejects.length} سرجوش مردود NDT در انتظار تعمیر و تست مجدد است`,
      summary: `تعداد ${openRejects.length} سرجوش با نتیجه Reject هنوز چرخه تعمیر و تست مجدد مورد تأیید (Accept) ندارند: ${openRejects.slice(0, 5).map((r) => r.joint_no).join("، ")}.`,
      rationale: "باقی ماندن سرجوش‌های مردود بدون تعمیر و ری‌شات باعث قفل شدن پکیج تست هیدرواستاتیک و تحویل مکانیکی (MC) می‌شود.",
      evidence: openRejects.slice(0, 8).map((r) => ({
        kind: "open_ndt_reject",
        jointId: r.joint_id,
        jointNo: r.joint_no,
        drawingRef: r.drawing_ref,
        method: r.method,
        repairCycle: r.repair_cycle,
        defectType: r.defect_type,
        inspectedOn: toIsoDate(r.inspected_on),
      })),
      actionType: "advisory_only",
      actionPayload: { targetPage: "/ndt-joints", openRejectCount: openRejects.length },
    });
  }

  // 3. Unmapped spool materials (missing stock_code)
  const { rows: unmappedMats } = await db.query(
    `SELECT id, spool_id, kind, fitting_type, nps, qty, uom, description, reason
       FROM spool_material
      WHERE project_id = $1 AND stock_code IS NULL
      LIMIT 20`,
    [projectId],
  );

  if (unmappedMats.length > 0) {
    proposals.push({
      module: "piping",
      fingerprint: `piping-unmapped-mat:${unmappedMats.length}`,
      severity: "medium",
      title: `${unmappedMats.length} ردیف متریال اسپول بدون کد کالا (MESC/Stock Code) ثبت شده است`,
      summary: `تعداد ${unmappedMats.length} ردیف متریال اسپول فاقد کد انبار است که مانع تخصیص خودکار BOM و آزادسازی جبهه کاری ساخت می‌شود.`,
      rationale: "تطبیق این اقلام با کاتالوگ MESC و انبار باعث فعال شدن تخصیص خودکار متریال برای کارگاه ساخت اسپول می‌شود.",
      evidence: unmappedMats.slice(0, 6).map((m) => ({
        kind: "unmapped_spool_material",
        id: m.id,
        spoolId: m.spool_id,
        itemKind: m.kind,
        nps: m.nps,
        qty: m.qty,
        uom: m.uom,
        reason: m.reason,
      })),
      actionType: "advisory_only",
      actionPayload: { targetPage: "/piping/execution", count: unmappedMats.length },
    });
  }

  const healthScore = Math.max(
    25,
    100 - flaggedWelders * 18 - Math.min(35, openRejects.length * 7) - Math.min(15, unmappedMats.length * 2),
  );

  return {
    findingsCount: proposals.length,
    proposals,
    metrics: {
      weldersEvaluated: welderStats.length,
      flaggedWelders,
      openRejectedJoints: openRejects.length,
      unmappedSpoolMaterials: unmappedMats.length,
      healthScore,
    },
    summary: `پایش پایپینگ و NDT انجام شد: ${flaggedWelders} جوشکار با نرخ ریجکت بالا، ${openRejects.length} سرجوش مردود باز و ${unmappedMats.length} متریال بدون کد انبار شناسایی شد (امتیاز سلامت: ${healthScore}/100).`,
  };
}
