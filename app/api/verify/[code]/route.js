export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import { lookupAndVerifyCode } from "../../../../lib/security/attestation.mjs";

export async function GET(request, context) {
  try {
    const params = await context.params;
    const code = params?.code;
    const url = new URL(request.url);
    const projectId = url.searchParams.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const res = await withProject(db, projectId, () => lookupAndVerifyCode(db, { verificationCode: code }));
    return Response.json(res, { status: res.found ? 200 : 404 });
  } catch (e) {
    return errorResponse(e);
  }
}
