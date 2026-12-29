export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import { getJob } from "../../../../lib/jobs/queue.mjs";

export async function GET(request, context) {
  try {
    const params = new URL(request.url).searchParams;
    const projectId = params.get("projectId");
    const { id } = await context.params;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const job = await withProject(db, projectId, () => getJob(db, { projectId, id }));
    if (!job) return Response.json({ error: "not found" }, { status: 404 });
    return Response.json({ job });
  } catch (e) {
    return errorResponse(e);
  }
}
