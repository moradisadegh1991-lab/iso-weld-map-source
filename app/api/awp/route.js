export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../lib/authz.mjs";
import * as awp from "../../../lib/db/repos/awp.mjs";

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const projectId = params.get("projectId");
    const contractId = params.get("contractId") || null;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const data = await withProject(
      db,
      projectId,
      () => awp.awpBoard(db, { projectId, contractId, weeklyCapacityHours: Number(params.get("weeklyCapacityHours") || 400) }),
      { contractId },
    );
    return Response.json(data);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, contractId = null, kind } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);
    if (membership.role === "viewer") return Response.json({ error: "forbidden" }, { status: 403 });

    return await withProject(db, projectId, async () => {
      if (kind === "save-cwa") return Response.json({ ok: true, cwa: await awp.saveCwa(db, { projectId, ...body }) });
      if (kind === "save-cwp") return Response.json({ ok: true, cwp: await awp.saveCwp(db, { projectId, contractId, ...body }) });
      if (kind === "save-iwp") return Response.json({ ok: true, iwp: await awp.saveIwp(db, { projectId, contractId, userId: user.id, ...body }) });
      if (kind === "attach-items") return Response.json({ ok: true, items: await awp.attachIwpItems(db, { projectId, iwpId: body.iwpId, items: body.items || [] }) });
      if (kind === "constraint") return Response.json({ ok: true, constraint: await awp.upsertConstraint(db, { projectId, userId: user.id, ...body }) });
      if (kind === "evaluate") return Response.json({ ok: true, ...(await awp.evaluateIwp(db, { projectId, iwpId: body.iwpId })) });
      if (kind === "evaluate-all") return Response.json({ ok: true, ...(await awp.evaluateAllIwps(db, { projectId, contractId })) });
      if (kind === "release") return Response.json({ ok: true, ...(await awp.releaseIwp(db, { projectId, iwpId: body.iwpId, userId: user.id })) });
      return Response.json({ error: `unknown kind: ${kind}` }, { status: 400 });
    }, { contractId });
  } catch (e) {
    return errorResponse(e);
  }
}
