export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import { publishPidWithRevisionDelta } from "../../../../lib/db/repos/native-engineering.mjs";

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.APPROVE_REGISTER);

    const res = await withProject(db, projectId, () =>
      publishPidWithRevisionDelta(db, {
        projectId,
        dexpiXml: body.dexpiXml || null,
        payload: body.payload || null,
        subsystemId: body.subsystemId || null,
        userId: user.id,
      }),
    );
    return Response.json(res, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
