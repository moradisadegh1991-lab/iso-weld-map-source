/**
 * Agent 3: Workfront & Daily Report Synthesizer (`workfront-daily-synthesizer`)
 *
 * Audits contractor work claims waiting for employer approval, checks workfront
 * readiness, and drafts a daily executive synthesis for human supervision.
 */
import * as claims from "../db/repos/claims.mjs";
import * as workfront from "../db/repos/workfront.mjs";

function isoDay(d = new Date()) {
  return (d instanceof Date ? d : new Date(d)).toISOString().slice(0, 10);
}

export async function runWorkfrontDailySynthesizer(db, { projectId, contractId = null, today = isoDay() }) {
  const proposals = [];

  // 1. Check pending contractor claims waiting for employer verification
  let pendingClaims = [];
  try {
    const board = await claims.claimsBoard(db, { projectId, limit: 100 });
    pendingClaims = (board?.rows || board?.items || []).filter((c) => !c.decision || c.status === "claimed" || c.status === "pending");
  } catch {
    pendingClaims = [];
  }

  // 2. Check workfront readiness
  let wfReady = 0;
  let wfBlocked = 0;
  try {
    const wf = await workfront.workFront(db, { projectId, today });
    const list = wf?.items || wf?.rows || wf?.spools || [];
    for (const item of list) {
      if (item.ready || item.status === "ready" || item.canStart) wfReady += 1;
      else wfBlocked += 1;
    }
  } catch {
    // Graceful fallback if workfront tables are empty
  }

  // 3. Check today's submitted reports in scope
  const { rows: [repStats] } = await db.query(
    `SELECT count(*)::int AS total_today,
            count(*) FILTER (WHERE status = 'approved')::int AS approved_today,
            count(*) FILTER (WHERE status = 'open')::int AS open_today
       FROM report
      WHERE project_id = $1
        AND ($2::uuid IS NULL OR contract_id = $2)
        AND report_date = $3::date`,
    [projectId, contractId || null, today],
  );

  if (pendingClaims.length > 0) {
    const severity = pendingClaims.length >= 10 ? "high" : "medium";
    proposals.push({
      module: "workfront",
      fingerprint: `wf-pending-claims:${today}`,
      severity,
      title: `${pendingClaims.length} ادعای کار پیمانکار در انتظار تأیید کارفرما است`,
      summary: `تعداد ${pendingClaims.length} مورد کار ثبت‌شده توسط پیمانکار هنوز توسط نظارت کارفرما بررسی و تأیید نشده است؛ تا پیش از تأیید، این کارها در پیشرفت رسمی و صورت‌وضعیت لحاظ نمی‌شوند.`,
      rationale: "بررسی و تعیین تکلیف روزانه ادعاهای کار پیمانکار از انباشت صف تحویل کار و تأخیر در صدور صورت‌وضعیت جلوگیری می‌کند.",
      evidence: pendingClaims.slice(0, 6).map((c) => ({
        kind: "work_claim",
        id: c.id || c.item_id,
        table: c.table || c.kind,
        label: c.label || c.code || c.title || "آیتم اجرایی",
      })),
      actionType: "advisory_only",
      actionPayload: { targetPage: "/work-approval", pendingCount: pendingClaims.length },
    });
  }

  // Always offer a crisp Daily Executive Synthesis proposal when there is activity or blocked workfront
  const totalWf = wfReady + wfBlocked;
  if (totalWf > 0 || (repStats?.total_today || 0) > 0 || pendingClaims.length > 0) {
    const summaryText = [
      `گزارش خلاصه هوشمند روز ${today}:`,
      `• گزارش‌های ثبت‌شده امروز: ${repStats?.total_today || 0} (تأییدشده: ${repStats?.approved_today || 0}، باز: ${repStats?.open_today || 0})`,
      `• ادعاهای کار پیمانکار در انتظار تأیید: ${pendingClaims.length}`,
      `• وضعیت جبهه کاری: ${wfReady} آماده اجرا / ${wfBlocked} قفل‌شده`,
    ].join("\n");

    proposals.push({
      module: "workfront",
      fingerprint: `wf-daily-synthesis:${today}`,
      severity: wfBlocked > wfReady ? "medium" : "low",
      title: `پیش‌نویس خلاصه اجرایی روزانه (${today})`,
      summary: summaryText,
      rationale: "این خلاصه به‌صورت خودکار از داده‌های قطعی جبهه کاری، ادعاها و گزارش‌های امروز تجمیع شده و آماده تأیید مدیریت است.",
      evidence: [
        { kind: "daily_metrics", date: today, reportsToday: repStats?.total_today || 0, pendingClaims: pendingClaims.length, workfrontReady: wfReady, workfrontBlocked: wfBlocked },
      ],
      actionType: "draft_daily_summary",
      actionPayload: { date: today, text: summaryText },
    });
  }

  const healthScore = Math.max(
    30,
    100 - Math.min(40, pendingClaims.length * 4) - (totalWf > 0 ? Math.round((wfBlocked / totalWf) * 30) : 0),
  );

  return {
    findingsCount: proposals.length,
    proposals,
    metrics: {
      pendingClaims: pendingClaims.length,
      workfrontReady: wfReady,
      workfrontBlocked: wfBlocked,
      reportsToday: repStats?.total_today || 0,
      healthScore,
    },
    summary: `جبهه کاری و گزارش روزانه بررسی شد: ${pendingClaims.length} ادعای منتظر تأیید، ${wfReady} جبهه آماده، ${repStats?.total_today || 0} گزارش امروز (امتیاز سلامت: ${healthScore}/100).`,
  };
}
