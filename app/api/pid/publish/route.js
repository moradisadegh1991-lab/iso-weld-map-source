export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import { publishPidWithRevisionDelta, previewDexpiDelta, listDexpiHistory } from "../../../../lib/db/repos/native-engineering.mjs";

export async function GET(request) {
  try {
    const projectId = new URL(request.url).searchParams.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const out = await withProject(db, projectId, async () => {
      const [history, { rows: subsystems }] = await Promise.all([
        listDexpiHistory(db, { projectId }),
        db.query(`SELECT id, code, name FROM subsystem WHERE project_id = $1 ORDER BY code`, [projectId]),
      ]);
      return { history, subsystems };
    });
    return Response.json(out);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, dryRun = false } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, dryRun ? ACTIONS.VIEW_PROJECT : ACTIONS.APPROVE_REGISTER);

    if (dryRun) {
      const res = await withProject(db, projectId, () =>
        previewDexpiDelta(db, {
          projectId,
          dexpiXml: body.dexpiXml || null,
          payload: body.payload || null,
        }),
      );
      return Response.json(res, { status: 200 });
    }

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
