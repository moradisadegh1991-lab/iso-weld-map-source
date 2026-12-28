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
    if (!["payment", "payment-remove"].includes(kind)) return Response.json({ error: `unknown kind: ${kind}` }, { status: 400 });
    return await withProject(db, projectId, async () => {
      if (kind === "payment-remove") {
        if (!body.id) return Response.json({ error: "شناسهٔ پرداخت مشخص نشده است." }, { status: 400 });
        const { rows: [pay] } = await db.query("SELECT id, contract_id FROM contract_payment WHERE id = $1 AND project_id = $2", [body.id, projectId]);
        if (!pay) return Response.json({ error: "پرداخت یافت نشد." }, { status: 404 });
        if (pay.contract_id && !(await activeContractMember(db, { projectId, contractId: pay.contract_id, userId: user.id }))) {
          return Response.json({ error: "فقط قراردادهایی قابل انتخاب هستند که عضو فعال آن باشید." }, { status: 403 });
        }
        await db.query("DELETE FROM contract_payment WHERE id = $1 AND project_id = $2", [body.id, projectId]);
        return Response.json({ ok: true });
      }
      let targetContractId = body.contractId || null;
      if (!targetContractId && body.statementId) {
        const { rows: [st] } = await db.query("SELECT contract_id FROM payment_statement WHERE id = $1 AND project_id = $2", [body.statementId, projectId]);
        targetContractId = st?.contract_id || null;
      }
      if (targetContractId && !(await activeContractMember(db, { projectId, contractId: targetContractId, userId: user.id }))) {
        return Response.json({ error: "فقط قراردادهایی قابل انتخاب هستند که عضو فعال آن باشید." }, { status: 403 });
      }
      return Response.json({ payment: await recordPayment(db, { ...body, kind: body.paymentKind, projectId, userId: user.id }) });
    });
  } catch (e) { return errorResponse(e); }
}
