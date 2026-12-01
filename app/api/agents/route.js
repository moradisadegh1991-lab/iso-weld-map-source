export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../lib/authz.mjs";
import { CONTRACT_MANAGER_ROLES, contractAccess } from "../../../lib/db/repos/users.mjs";
import { listAgentsState, listProposals, runAgents, savePolicy } from "../../../lib/agents/orchestrator.mjs";

async function checkContract(db, { projectId, contractId, userId, role }) {
  if (!contractId) return null;
  if (CONTRACT_MANAGER_ROLES.includes(role)) return contractId;
  const access = await contractAccess(db, { projectId, contractId, userId, role });
  if (!access) {
    throw Object.assign(new Error("دسترسی فعال به این قرارداد ندارید."), { status: 403 });
  }
  return contractId;
}

/**
 * GET /api/agents?projectId=...&contractId=...&status=...
 * Returns Agentic Control Tower state: agents, policies, EPS health score,
 * recent runs, and HITL proposal queue.
 */
export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const projectId = params.get("projectId");
    const contractId = params.get("contractId") || null;
    const status = params.get("status") || null;
    const moduleFilter = params.get("module") || null;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });

    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    return await withProject(db, projectId, async () => {
      await checkContract(db, { projectId, contractId, userId: user.id, role: membership.role });
      const state = await listAgentsState(db, { projectId, contractId });
      const proposals = await listProposals(db, { projectId, contractId, status, module: moduleFilter, limit: 60 });
      const canManagePolicy = CONTRACT_MANAGER_ROLES.includes(membership.role) || membership.role === "admin";
      const canDecide = membership.role !== "viewer";
      return Response.json({ ...state, proposals, canManagePolicy, canDecide });
    });
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * POST /api/agents
 *   - kind: "run"    -> Runs one or all enabled agents for the active contract
 *   - kind: "policy" -> Updates an agent's autonomy level (L0-L3), enabled flag, or LLM toggle
 */
export async function POST(request) {
  try {
    const body = await request.json();
    const { projectId, contractId = null, kind = "run" } = body || {};
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });

    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    return await withProject(db, projectId, async () => {
      await checkContract(db, { projectId, contractId, userId: user.id, role: membership.role });

      if (kind === "policy") {
        if (!CONTRACT_MANAGER_ROLES.includes(membership.role) && membership.role !== "admin") {
          return Response.json({ error: "فقط مدیران پروژه/قرارداد مجاز به تغییر سیاست خودمختاری عامل‌ها هستند." }, { status: 403 });
        }
        const policy = await savePolicy(db, {
          projectId,
          contractId,
          agentCode: body.agentCode,
          enabled: body.enabled ?? true,
          autonomyLevel: body.autonomyLevel || "L2",
          useLlm: body.useLlm ?? true,
          config: body.config || {},
          userId: user.id,
        });
        return Response.json({ policy });
      }

      if (membership.role === "viewer") {
        return Response.json({ error: "کاربر با نقش مشاهده‌گر مجاز به اجرای عامل‌های هوشمند نیست." }, { status: 403 });
      }

      const runs = await runAgents(db, {
        projectId,
        contractId,
        agentCodes: body.agentCodes || (body.agentCode ? [body.agentCode] : null),
        userId: user.id,
        triggerKind: body.triggerKind || "manual",
        today: body.today || undefined,
        useLlm: body.useLlm ?? true,
      });
      const state = await listAgentsState(db, { projectId, contractId });
      const proposals = await listProposals(db, { projectId, contractId, limit: 60 });
      return Response.json({ runs, ...state, proposals });
    });
  } catch (err) {
    return errorResponse(err);
  }
}
