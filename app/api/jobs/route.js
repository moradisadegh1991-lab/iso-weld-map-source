export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../lib/authz.mjs";
import { enqueueJob, listJobs, cancelJob, JOB_KINDS } from "../../../lib/jobs/queue.mjs";

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const projectId = params.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const jobs = await withProject(db, projectId, () =>
      listJobs(db, {
        projectId,
        status: params.get("status") || null,
        kind: params.get("kind") || null,
        limit: Number(params.get("limit") || 50),
      }),
    );
    return Response.json({ jobs, kinds: JOB_KINDS });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, action = "enqueue" } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);
    if (membership.role === "viewer") return Response.json({ error: "forbidden" }, { status: 403 });

    return await withProject(db, projectId, async () => {
      if (action === "cancel") {
        const cancelled = await cancelJob(db, { projectId, id: body.id });
        if (!cancelled) return Response.json({ error: "queued job not found" }, { status: 404 });
        return Response.json({ ok: true, job: cancelled });
      }
      const { job, deduplicated } = await enqueueJob(db, {
        projectId,
        contractId: body.contractId || null,
        kind: body.kind,
        dedupeKey: body.dedupeKey || null,
        priority: body.priority ?? 50,
        payload: body.payload || {},
        maxAttempts: body.maxAttempts ?? 3,
        userId: user.id,
      });
      return Response.json({ ok: true, job, deduplicated }, { status: deduplicated ? 200 : 201 });
    });
  } catch (e) {
    return errorResponse(e);
  }
}
