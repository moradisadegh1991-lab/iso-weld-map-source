export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../../lib/server/session.mjs";
import { withProject } from "../../../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../../../lib/authz.mjs";
import { getStaging, patchStagingWithAudit, rejectStaging } from "../../../../../lib/db/repos/piping-staging.mjs";

export async function GET(request, ctx) {
  const params = await ctx.params;
  try {
    const url = new URL(request.url);
    const projectId = url.searchParams.get("projectId");
    const contractId = url.searchParams.get("contractId") || null;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });

    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const data = await withProject(
      db,
      projectId,
      () => getStaging(db, { projectId, stagingId: params.id }),
      { contractId },
    );
    return Response.json(data);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function PATCH(request, ctx) {
  const params = await ctx.params;
  try {
    const body = await request.json().catch(() => ({}));
    const {
      projectId,
      contractId = null,
      expectedVersion = null,
      payload,
      somAnchors = undefined,
      reason = null,
      strictBom = true,
    } = body;
    if (!projectId || !payload) {
      return Response.json({ error: "projectId و payload الزامی است." }, { status: 400 });
    }

    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.EDIT_EXTRACTION);

    const res = await withProject(
      db,
      projectId,
      () => patchStagingWithAudit(db, {
        projectId,
        contractId,
        stagingId: params.id,
        expectedVersion,
        payload,
        somAnchors,
        reason,
        strictBom,
        userId: user.id,
      }),
      { contractId },
    );
    return Response.json(res);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE(request, ctx) {
  const params = await ctx.params;
  try {
    const body = await request.json().catch(() => ({}));
    const url = new URL(request.url);
    const projectId = body.projectId || url.searchParams.get("projectId");
    const contractId = body.contractId || url.searchParams.get("contractId") || null;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });

    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.EDIT_EXTRACTION);

    const staging = await withProject(
      db,
      projectId,
      () => rejectStaging(db, {
        projectId,
        stagingId: params.id,
        expectedVersion: body.expectedVersion ?? null,
        reason: body.reason || null,
        userId: user.id,
      }),
      { contractId },
    );
    return Response.json({ staging });
  } catch (e) {
    return errorResponse(e);
  }
}
