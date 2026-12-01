/**
 * Agent 7 (Phase D): Completions & Mechanical Completion (MC) Readiness Compiler (`mc-readiness-compiler`)
 *
 * Audits open Category-A punches (hard MC blockers), overdue punch items,
 * and open Major NCRs per subsystem to compute MC readiness and propose corrective actions.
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

export async function runMcReadinessCompiler(db, { projectId, today = isoDay() }) {
  const proposals = [];

  // 1. Open Category-A punches grouped by subsystem (hard blockers for MC certificate)
  const { rows: catABySub } = await db.query(
    `SELECT s.id AS subsystem_id, s.code AS subsystem_code, s.name AS subsystem_name,
            count(p.id)::int AS open_cat_a,
            array_agg(p.punch_no ORDER BY p.punch_no) AS punch_nos
       FROM punch_item p
       JOIN subsystem s ON s.id = p.subsystem_id AND s.project_id = p.project_id
      WHERE p.project_id = $1
        AND p.category = 'A'
        AND p.status <> 'closed'
      GROUP BY s.id, s.code, s.name
      ORDER BY count(p.id) DESC
      LIMIT 20`,
    [projectId],
  );

  let totalCatA = 0;
  for (const row of catABySub) {
    totalCatA += row.open_cat_a;
    const severity = row.open_cat_a >= 3 ? "critical" : "high";
    const sample = (row.punch_nos || []).slice(0, 6);
    proposals.push({
      module: "completions",
      fingerprint: `mc-cat-a:${row.subsystem_id}`,
      severity,
      title: `ساب‌سیستم «${row.subsystem_code}» دارای ${row.open_cat_a} پانچ باز دسته A (مانع MC) است`,
      summary: `ساب‌سیستم ${row.subsystem_code} («${row.subsystem_name}») به‌دلیل ${row.open_cat_a} پانچ باز دسته A (${sample.join("، ")}) امکان صدور گواهی تحویل مکانیکی (MC) ندارد.`,
      rationale: "بستن و تأیید مستقل پانچ‌های دسته A پیش‌شرط قطعی صدور MC و ورود به فاز پیش‌راه‌اندازی (Pre-Commissioning) است.",
      evidence: [
        { kind: "mc_cat_a_blocker", subsystemId: row.subsystem_id, subsystemCode: row.subsystem_code, subsystemName: row.subsystem_name, openCatA: row.open_cat_a, punchNos: sample },
      ],
      actionType: "advisory_only",
      actionPayload: { targetPage: "/completions", subsystemId: row.subsystem_id, openCatA: row.open_cat_a },
    });
  }

  // 2. Open Major NCRs
  const { rows: majorNcrs } = await db.query(
    `SELECT id, ncr_no, title, severity, status, raised_on, response_due, raised_by
       FROM ncr
      WHERE project_id = $1
        AND severity = 'major'
        AND status <> 'closed'
      ORDER BY response_due ASC NULLS LAST, raised_on ASC
      LIMIT 20`,
    [projectId],
  );

  if (majorNcrs.length > 0) {
    const overdueNcrs = majorNcrs.filter((n) => n.response_due && toIsoDate(n.response_due) < today);
    const severity = overdueNcrs.length > 0 || majorNcrs.length >= 3 ? "critical" : "high";
    proposals.push({
      module: "completions",
      fingerprint: `mc-major-ncr:${majorNcrs.length}`,
      severity,
      title: `${majorNcrs.length} عدم‌انطباق عمده (Major NCR) باز است${overdueNcrs.length ? ` (${overdueNcrs.length} مورد دارای تأخیر)` : ""}`,
      summary: `تعداد ${majorNcrs.length} گزارش عدم‌انطباق عمده هنوز بسته نشده‌اند: ${majorNcrs.slice(0, 5).map((n) => `${n.ncr_no} (${n.status})`).join("، ")}.`,
      rationale: "بستن NCRهای عمده و اجرای اقدام اصلاحی (CAPA) برای تأیید کیفیت و تحویل ساب‌سیستم‌ها الزامی است.",
      evidence: majorNcrs.slice(0, 8).map((n) => ({
        kind: "open_major_ncr",
        ncrId: n.id,
        ncrNo: n.ncr_no,
        title: n.title,
        status: n.status,
        raisedOn: toIsoDate(n.raised_on),
        responseDue: toIsoDate(n.response_due),
      })),
      actionType: "advisory_only",
      actionPayload: { targetPage: "/quality", openMajorNcrs: majorNcrs.length },
    });
  }

  const healthScore = Math.max(
    20,
    100 - Math.min(50, totalCatA * 10) - Math.min(30, majorNcrs.length * 10),
  );

  return {
    findingsCount: proposals.length,
    proposals,
    metrics: {
      blockedSubsystems: catABySub.length,
      openCatAPunches: totalCatA,
      openMajorNcrs: majorNcrs.length,
      healthScore,
    },
    summary: `ارزیابی آمادگی MC و کیفیت انجام شد: ${catABySub.length} ساب‌سیستم قفل‌شده با ${totalCatA} پانچ دسته A و ${majorNcrs.length} عدم‌انطباق عمده (Major NCR) باز شناسایی شد (امتیاز سلامت: ${healthScore}/100).`,
  };
}
