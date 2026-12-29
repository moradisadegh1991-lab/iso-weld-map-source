/**
 * Agent 2: Workflow SLA & Bottleneck Watchdog (`workflow-sla-watchdog`)
 *
 * Scans open workflow reports in the active contract, identifies stalled
 * requests or approaching stage deadlines, resolves the exact active stage
 * assignees, and proposes one-click escalation notifications.
 */
import * as reports from "../db/repos/reports.mjs";
import * as wf from "../reports/workflow.mjs";
import { assigneesOf } from "../db/repos/desk.mjs";

function isoDay(d = new Date()) {
  return (d instanceof Date ? d : new Date(d)).toISOString().slice(0, 10);
}

function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return isoDay(d);
}

function daysSince(ts, nowMs = Date.now()) {
  if (!ts) return 0;
  return Math.max(0, Math.floor((nowMs - new Date(ts).getTime()) / 86400000));
}

export async function runWorkflowSlaWatchdog(db, { projectId, contractId = null, today = isoDay(), stallDaysThreshold = 2 }) {
  const { rows: openReports } = await db.query(
    `SELECT r.id, r.report_no, r.title, r.report_date, r.stage_seq, r.created_at,
            r.contract_id, r.created_by,
            rt.code AS form_code, rt.name AS form_name
       FROM report r
       JOIN report_type rt ON rt.id = r.report_type_id
      WHERE r.project_id = $1
        AND r.status = 'open'
        AND ($2::uuid IS NULL OR r.contract_id = $2)
      ORDER BY r.created_at ASC
      LIMIT 100`,
    [projectId, contractId || null],
  );

  const proposals = [];
  let stalledCount = 0;

  for (const rep of openReports) {
    let stageEnteredAt = rep.created_at;
    let stageName = `مرحله ${rep.stage_seq}`;
    let recipientIds = [];
    let assigneeNames = [];

    try {
      const snap = await reports.snapshotOf(db, { projectId, reportId: rep.id });
      const stageObj = (snap?.snapshot?.stages || []).find((s) => s.seq === snap.snapshot.stageSeq) || null;
      // For stage 2+, measure idle time since entering the current stage (not report creation);
      // for stage 1, created_at is the exact entry time.
      const arrived = snap?.snapshot && snap.snapshot.stageSeq > 1
        ? wf.arrivedAt(snap.snapshot, snap.snapshot.stageSeq)
        : null;
      if (arrived) stageEnteredAt = arrived;
      if (stageObj) {
        stageName = stageObj.name || stageName;
        assigneeNames = assigneesOf(stageObj);
        const ids = new Set();
        for (const g of stageObj.groups || []) {
          for (const m of g.members || []) if (m.userId) ids.add(m.userId);
        }
        recipientIds = [...ids];
      }
    } catch {
      // Keep graceful fallback if snapshot cannot be resolved
    }

    const idleDays = daysSince(stageEnteredAt);

    const isStalled = idleDays >= stallDaysThreshold;
    if (isStalled || (openReports.length > 0 && recipientIds.length === 0)) {
      stalledCount += 1;
      const noAssignees = recipientIds.length === 0;
      const severity = noAssignees ? "critical" : idleDays >= 7 ? "high" : "medium";
      proposals.push({
        module: "workflow",
        fingerprint: `wf-sla:${rep.id}:st${rep.stage_seq}`,
        severity,
        title: noAssignees
          ? `درخواست «${rep.title || rep.report_no}» در مرحله «${stageName}» بدون امضاکننده است`
          : `درخواست «${rep.title || rep.report_no}» به مدت ${idleDays} روز در مرحله «${stageName}» منتظر است`,
        summary: noAssignees
          ? `فرم «${rep.form_name}» (${rep.form_code}) در مرحله «${stageName}» هیچ کاربر فعال منتصبی ندارد و گردش‌کار متوقف شده است.`
          : `فرم «${rep.form_name}» (${rep.form_code}) به مدت ${idleDays} روز در انتظار اقدام ${assigneeNames.length ? assigneeNames.join("، ") : "اعضای مرحله"} است.`,
        rationale: noAssignees
          ? "باید در بخش تنظیم گردش‌کار برای این مرحله کاربر یا وظیفه فعال قرارداد تخصیص داده شود."
          : "ارسال اعلان یادآوری رسمی با مهلت پاسخ ۲ روزه باعث رفع گلوگاه امضا می‌شود.",
        evidence: [
          {
            kind: "report",
            reportId: rep.id,
            reportNo: rep.report_no,
            formCode: rep.form_code,
            stageSeq: rep.stage_seq,
            stageName,
            idleDays,
            assignees: assigneeNames,
          },
        ],
        actionType: noAssignees ? "advisory_only" : "send_notification",
        actionPayload: noAssignees
          ? { reportId: rep.id, stageSeq: rep.stage_seq }
          : {
            recipients: recipientIds,
            title: `یادآوری پیگیری گردش‌کار: ${rep.title || rep.report_no}`,
            body: `درخواست «${rep.title || rep.report_no}» (فرم ${rep.form_name}) به مدت ${idleDays} روز در مرحله «${stageName}» منتظر بررسی و امضای شماست. لطفاً در میز کار اقدام فرمایید.`,
            replyDue: addDays(today, 2),
          },
      });
    }
  }

  const totalOpen = openReports.length;
  const healthScore = totalOpen === 0
    ? 100
    : Math.max(25, 100 - Math.min(65, Math.round((stalledCount / totalOpen) * 75)));

  return {
    findingsCount: proposals.length,
    proposals: proposals.slice(0, 20),
    metrics: {
      totalOpenRequests: totalOpen,
      stalledRequests: stalledCount,
      healthScore,
    },
    summary: totalOpen === 0
      ? "هیچ درخواست باز در انتظار تأیید در این قرارداد وجود ندارد."
      : `پایش ${totalOpen} درخواست باز انجام شد: ${stalledCount} گلوگاه یا درخواست منتظر شناسایی شد (امتیاز سلامت گردش‌کار: ${healthScore}/100).`,
  };
}
