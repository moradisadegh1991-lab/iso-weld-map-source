export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import {
  upsertExchangeRate, listExchangeRates,
  createServiceTender, addTenderCriterion, submitServiceBid,
  evaluateServiceTender, awardServiceTender, listServiceTenders,
} from "../../../../lib/db/repos/service-tender.mjs";
import {
  saveContractBond, listContractBonds,
  saveContractClaim, decideContractClaim, listContractClaims,
} from "../../../../lib/db/repos/contract-claims.mjs";

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const projectId = params.get("projectId");
    const contractId = params.get("contractId") || null;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const data = await withProject(db, projectId, async () => {
      const [tenders, rates, bonds, claims] = await Promise.all([
        listServiceTenders(db, { projectId }),
        listExchangeRates(db, { projectId }),
        listContractBonds(db, { projectId, contractId }),
        listContractClaims(db, { projectId, contractId }),
      ]);
      return { tenders, rates, bonds, claims };
    }, { contractId });
    return Response.json(data);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, contractId = null, op = "create_tender" } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.RECORD_EXECUTION);

    const data = await withProject(db, projectId, async () => {
      if (op === "upsert_rate") return { rate: await upsertExchangeRate(db, { ...body, projectId, userId: user.id }) };
      if (op === "create_tender") return { tender: await createServiceTender(db, { ...body, projectId, userId: user.id }) };
      if (op === "add_criterion") return { criterion: await addTenderCriterion(db, { ...body, projectId }) };
      if (op === "submit_bid") return { bid: await submitServiceBid(db, { ...body, projectId }) };
      if (op === "evaluate_tender") return { evaluation: await evaluateServiceTender(db, { projectId, tenderId: body.tenderId }) };
      if (op === "award_tender") return await awardServiceTender(db, { ...body, projectId, userId: user.id });
      if (op === "save_bond") return { bond: await saveContractBond(db, { ...body, projectId, userId: user.id }) };
      if (op === "save_claim") return { claim: await saveContractClaim(db, { ...body, projectId, userId: user.id }) };
      if (op === "decide_claim") return { claim: await decideContractClaim(db, { ...body, projectId, userId: user.id }) };
      throw Object.assign(new Error(`Unknown tender op: ${op}`), { status: 400 });
    }, { contractId });
    return Response.json(data, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
