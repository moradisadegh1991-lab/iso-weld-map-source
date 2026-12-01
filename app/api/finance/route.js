export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../lib/authz.mjs";
import { financeBoard } from "../../../lib/db/repos/finance.mjs";
import { recordPayment } from "../../../lib/db/repos/contracts.mjs";
import { activeContractMember, visibleContracts } from "../../../lib/db/repos/users.mjs";

/** Committed, certified, paid — by contract, by WBS element, by month. */
export async function GET(request) {
  try {
    const projectId = new URL(request.url).searchParams.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);
    return await withProject(db, projectId, async () => {
      const [board, memberContracts] = await Promise.all([
        financeBoard(db, { projectId }),
        visibleContracts(db, { projectId, userId: user.id, role: membership.role }),
      ]);
      return Response.json({ ...board, activeContractIds: memberContracts.map((c) => c.id) });
    });
  } catch (e) { return errorResponse(e); }
}

/** kind "payment": an advance, a statement's payment, or retention released. */
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, kind } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.MANAGE_FINANCE);
    if (kind !== "payment") return Response.json({ error: `unknown kind: ${kind}` }, { status: 400 });
    return await withProject(db, projectId, async () => {
      if (body.paymentKind !== "statement" && !(await activeContractMember(db, { projectId, contractId: body.contractId, userId: user.id }))) {
        return Response.json({ error: "فقط قراردادهایی قابل انتخاب هستند که عضو فعال آن باشید." }, { status: 403 });
      }
      return Response.json({ payment: await recordPayment(db, { ...body, kind: body.paymentKind, projectId, userId: user.id }) });
    });
  } catch (e) { return errorResponse(e); }
}
