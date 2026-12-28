/**
 * Agentic Action Executor — Executes approved agent proposals transactionally
 * against the platform's real deterministic repositories, strictly scoped to
 * project_id & contract_id, with full Human-in-the-Loop (HITL) audit trail.
 */
import * as planning from "../db/repos/planning.mjs";
import * as notifications from "../db/repos/notifications.mjs";

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const notFound = (name) => Object.assign(new Error(`${name} یافت نشد.`), { status: 404 });

export const SAFE_AUTO_ACTIONS = new Set([
  "create_activity_comment",
  "send_notification",
  "draft_daily_summary",
  "advisory_only",
]);

export async function executeProposalAction(db, { projectId, proposal, userId }) {
  const payload = proposal.action_payload || {};
  switch (proposal.action_type) {
    case "create_activity_comment": {
      const saved = await planning.saveComment(db, {
        projectId,
        versionId: payload.versionId,
        activityId: payload.activityId,
        item: payload.item || proposal.summary,
        actionBy: payload.actionBy || null,
        actionDate: payload.actionDate || null,
        status: "open",
        department: payload.department || "برج کنترل هوشمند",
        userId,
      });
      return { kind: "activity_comment", commentId: saved?.id || null };
    }
    case "send_notification": {
      const recipients = (Array.isArray(payload.recipients) ? payload.recipients : []).filter((id) => id && id !== userId);
      if (recipients.length === 0) {
        return { kind: "notification_skipped", reason: "هیچ گیرندهٔ دیگری به‌جز کاربر اجراکننده در لیست نبود." };
      }
      const todayIso = new Date().toISOString().slice(0, 10);
      const rawDue = payload.replyDue ? String(payload.replyDue).slice(0, 10) : null;
      const safeDue = rawDue && rawDue < todayIso ? todayIso : rawDue;
      const sent = await notifications.sendNotification(db, {
        projectId,
        userId,
        recipients,
        title: payload.title || proposal.title,
        body: payload.body || proposal.summary,
        replyDue: safeDue,
      });
      return { kind: "notification", notificationId: sent?.id || null, recipientsCount: recipients.length };
    }
    case "draft_daily_summary": {
      return { kind: "daily_summary_approved", date: payload.date || null, approvedBy: userId };
    }
    case "advisory_only":
    default: {
      return { kind: "advisory_acknowledged", acknowledgedBy: userId };
    }
  }
}

export async function decideProposal(db, { projectId, contractId = null, proposalId, decision, note = null, userId }) {
  if (!["approve", "reject"].includes(decision)) {
    throw bad("تصمیم باید یکی از گزینه‌های approve یا reject باشد.");
  }
  const { rows: [proposal] } = await db.query(
    `SELECT * FROM agent_proposal
      WHERE id = $1 AND project_id = $2
        AND ($3::uuid IS NULL OR contract_id = $3)`,
    [proposalId, projectId, contractId || null],
  );
  if (!proposal) throw notFound("پیشنهاد هوشمند");
  if (proposal.status !== "pending") {
    throw bad("این پیشنهاد قبلاً تعیین تکلیف شده است.");
  }

  if (decision === "reject") {
    const { rows: [updated] } = await db.query(
      `UPDATE agent_proposal
          SET status = 'rejected', decided_by = $2, decided_at = now(), decision_note = $3, updated_at = now()
        WHERE id = $1
      RETURNING *`,
      [proposal.id, userId, note ? String(note).trim() : null],
    );
    return updated;
  }

  const executionResult = await executeProposalAction(db, { projectId, proposal, userId });
  const { rows: [updated] } = await db.query(
    `UPDATE agent_proposal
        SET status = 'executed',
            execution_result = $2::jsonb,
            decided_by = $3,
            decided_at = now(),
            decision_note = $4,
            updated_at = now()
      WHERE id = $1
    RETURNING *`,
    [proposal.id, JSON.stringify(executionResult), userId, note ? String(note).trim() : null],
  );
  return updated;
}
