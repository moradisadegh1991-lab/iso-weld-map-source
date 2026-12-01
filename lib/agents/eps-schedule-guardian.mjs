/**
 * Agent 1: EPS Schedule & Hold Guardian (`eps-schedule-guardian`)
 *
 * Scans contract-scoped PMS versions, planned activities, and unreleased
 * requirements (holds) to surface schedule risks and propose concrete
 * follow-up actions on blocked activities.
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

function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return isoDay(d);
}

function daysBetween(a, b) {
  if (!a || !b) return 0;
  const ms = new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime();
  return Math.round(ms / 86400000);
}

export async function runEpsScheduleGuardian(db, { projectId, contractId = null, today = isoDay(), lookaheadDays = 14 }) {
  const horizon = addDays(today, lookaheadDays);

  // 1. Load planned activities in scope (strictly contract-scoped when contractId is provided)
  const { rows: plans } = await db.query(
    `SELECT ap.id AS plan_id, ap.version_id, ap.activity_id, ap.start_on, ap.end_on,
            ap.volume_plan, ap.done_before, ap.description,
            v.code AS version_code, v.title AS version_title,
            p.id AS pms_id, p.code AS pms_code, p.contract_id,
            a.code AS activity_code, a.activity_no, a.name AS activity_name,
            ap.start_on AS eff_start,
            ap.end_on AS eff_end
       FROM activity_plan ap
       JOIN eps_version v ON v.id = ap.version_id AND v.project_id = ap.project_id
       JOIN eps_pms p ON p.id = v.pms_id AND p.project_id = ap.project_id
       JOIN wbs_activity a ON a.id = ap.activity_id AND a.project_id = ap.project_id
      WHERE ap.project_id = $1
        AND ($2::uuid IS NULL OR p.contract_id = $2)
      ORDER BY ap.start_on ASC NULLS LAST
      LIMIT 300`,
    [projectId, contractId || null],
  );

  // 2. Load unreleased requirements (holds where done_date IS NULL) in scope
  const { rows: holds } = await db.query(
    `SELECT r.id, r.version_id, r.activity_id, r.name, r.doc_no, r.target_date,
            COALESCE(rt.hold_group, 'others') AS hold_group,
            COALESCE(rt.name, 'پیش‌نیاز') AS type_name
       FROM activity_requirement r
       JOIN eps_version v ON v.id = r.version_id AND v.project_id = r.project_id
       JOIN eps_pms p ON p.id = v.pms_id AND p.project_id = r.project_id
       LEFT JOIN requirement_type rt ON rt.id = r.type_id
      WHERE r.project_id = $1
        AND ($2::uuid IS NULL OR p.contract_id = $2)
        AND r.done_date IS NULL`,
    [projectId, contractId || null],
  );

  const holdsByPlanKey = new Map();
  for (const h of holds) {
    const k = `${h.version_id}:${h.activity_id}`;
    if (!holdsByPlanKey.has(k)) holdsByPlanKey.set(k, []);
    holdsByPlanKey.get(k).push(h);
  }

  const proposals = [];
  let blockedCount = 0;
  let overdueCount = 0;

  for (const row of plans) {
    const k = `${row.version_id}:${row.activity_id}`;
    const actHolds = holdsByPlanKey.get(k) || [];
    const effStart = toIsoDate(row.eff_start);
    const effEnd = toIsoDate(row.eff_end);

    // Finding A: Upcoming or started activity with unreleased holds
    if (actHolds.length > 0 && (!effStart || effStart <= horizon)) {
      blockedCount += 1;
      const daysToStart = effStart ? daysBetween(today, effStart) : 0;
      const severity = daysToStart <= 0 ? "critical" : daysToStart <= 5 ? "high" : "medium";
      const holdNames = actHolds.map((h) => `${h.type_name}: ${h.name}`).slice(0, 5);
      proposals.push({
        module: "eps",
        fingerprint: `eps-hold:${row.version_id}:${row.activity_id}`,
        severity,
        title: `فعالیت «${row.activity_code}» دارای ${actHolds.length} پیش‌نیاز آزادنشده است`,
        summary: `فعالیت «${row.activity_name}» (${row.activity_code}) در PMS «${row.pms_code}» ${daysToStart <= 0 ? "باید شروع شده باشد" : `تا ${daysToStart} روز دیگر شروع می‌شود`} اما ${actHolds.length} پیش‌نیاز آن هنوز آزاد نشده است.`,
        rationale: `پیش‌نیازهای باز: ${holdNames.join("، ")}. ثبت اقدام پیگیری رسمی روی فعالیت، مسئول آزادسازی را مشخص و از توقف جبهه کاری جلوگیری می‌کند.`,
        evidence: [
          { kind: "activity_plan", planId: row.plan_id, versionId: row.version_id, activityId: row.activity_id, pmsCode: row.pms_code, versionCode: row.version_code, activityCode: row.activity_code, startOn: effStart },
          ...actHolds.slice(0, 5).map((h) => ({ kind: "requirement_hold", id: h.id, name: h.name, group: h.hold_group, docNo: h.doc_no, targetDate: toIsoDate(h.target_date) })),
        ],
        actionType: "create_activity_comment",
        actionPayload: {
          versionId: row.version_id,
          activityId: row.activity_id,
          department: "برنامه‌ریزی و کنترل پروژه",
          item: `[هشدار عامل EPS] پیگیری فوری آزادسازی ${actHolds.length} پیش‌نیاز باز (${holdNames.join("، ")}) برای جلوگیری از تأخیر شروع فعالیت ${row.activity_code}.`,
          actionDate: addDays(today, 2),
        },
      });
    }

    // Finding B: Overdue planned activity (finish date passed)
    if (effEnd && effEnd < today) {
      const slipDays = daysBetween(effEnd, today);
      if (slipDays >= 1) {
        overdueCount += 1;
        const severity = slipDays >= 14 ? "critical" : slipDays >= 5 ? "high" : "medium";
        proposals.push({
          module: "eps",
          fingerprint: `eps-overdue:${row.version_id}:${row.activity_id}`,
          severity,
          title: `تأخیر ${slipDays} روزه در فعالیت «${row.activity_code}»`,
          summary: `تاریخ پایان برنامه‌ای فعالیت «${row.activity_name}» (${effEnd}) در نسخه «${row.version_code}» گذشته و ${slipDays} روز انحراف زمانی ثبت شده است.`,
          rationale: "پیشنهاد می‌شود اقدام جبرانی (Recovery Action) در پیگیری فعالیت ثبت و وضعیت پیشرفت واقعی یا بازنگری برنامه بررسی شود.",
          evidence: [
            { kind: "activity_plan", planId: row.plan_id, versionId: row.version_id, activityId: row.activity_id, pmsCode: row.pms_code, activityCode: row.activity_code, endOn: effEnd, slipDays },
          ],
          actionType: "create_activity_comment",
          actionPayload: {
            versionId: row.version_id,
            activityId: row.activity_id,
            department: "کنترل پروژه",
            item: `[هشدار تأخیر عامل EPS] فعالیت ${row.activity_code} دارای ${slipDays} روز تأخیر نسبت به پایان برنامه‌ای (${effEnd}) است. لطفاً برنامه جبرانی یا درصد پیشرفت واقعی به‌روزرسانی شود.`,
            actionDate: addDays(today, 2),
          },
        });
      }
    }
  }

  const total = plans.length;
  const penalty = total > 0 ? Math.min(70, Math.round(((blockedCount * 1.5 + overdueCount) / total) * 100)) : 0;
  const healthScore = Math.max(20, 100 - penalty);

  return {
    findingsCount: proposals.length,
    proposals: proposals.slice(0, 25),
    metrics: {
      totalPlannedActivities: total,
      blockedUpcomingCount: blockedCount,
      overdueCount,
      unreleasedHoldsTotal: holds.length,
      healthScore,
    },
    summary: total === 0
      ? "هیچ فعالیت برنامه‌ریزی‌شده‌ای در محدوده قرارداد جاری یافت نشد."
      : `بررسی ${total} فعالیت PMS انجام شد: ${blockedCount} فعالیت دارای پیش‌نیاز باز و ${overdueCount} فعالیت دارای تأخیر زمانی شناسایی شد (امتیاز سلامت: ${healthScore}/100).`,
  };
}
