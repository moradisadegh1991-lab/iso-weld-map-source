export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import { CONTRACT_MANAGER_ROLES, contractAccess } from "../../../../lib/db/repos/users.mjs";
import { decideProposal } from "../../../../lib/agents/executor.mjs";

/**
 * POST /api/agents/proposals
 * Human-in-the-Loop (HITL) decision endpoint: approve & execute or reject
 * an agent proposal within the active contract.
 */
export async function POST(request) {
  try {
    const body = await request.json();
    const { projectId, contractId = null, proposalId, proposalIds, decision, note = null } = body || {};
    const ids = Array.isArray(proposalIds) ? [...new Set(proposalIds.filter(Boolean))] : (proposalId ? [proposalId] : []);
    if (!projectId || !ids.length) {
      return Response.json({ error: "projectId و proposalId الزامی هستند." }, { status: 400 });
    }

    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);
    if (membership.role === "viewer") {
      return Response.json({ error: "کاربر مشاهده‌گر مجاز به تأیید یا رد پیشنهادهای عامل هوشمند نیست." }, { status: 403 });
    }

    return await withProject(db, projectId, async () => {
      if (contractId && !CONTRACT_MANAGER_ROLES.includes(membership.role)) {
        const access = await contractAccess(db, { projectId, contractId, userId: user.id, role: membership.role });
        if (!access) {
          return Response.json({ error: "دسترسی فعال به این قرارداد ندارید." }, { status: 403 });
        }
      }
      if (Array.isArray(proposalIds)) {
        const proposals = [];
        for (const pid of ids) {
          proposals.push(await decideProposal(db, { projectId, contractId, proposalId: pid, decision, note, userId: user.id }));
        }
        return Response.json({ proposals, count: proposals.length });
      }
      const proposal = await decideProposal(db, {
        projectId,
        contractId,
        proposalId: ids[0],
        decision,
        note,
        userId: user.id,
      });
      return Response.json({ proposal });
    });
  } catch (err) {
    return errorResponse(err);
  }
}
