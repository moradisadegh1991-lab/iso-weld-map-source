export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import { importPcfIsometric, previewPcfWithRevisionDiff, listPcfImports } from "../../../../lib/db/repos/native-engineering.mjs";

export async function GET(request) {
  try {
    const projectId = new URL(request.url).searchParams.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const out = await withProject(db, projectId, async () => {
      const [imports, { rows: subsystems }] = await Promise.all([
        listPcfImports(db, { projectId }),
        db.query(`SELECT id, code, name FROM subsystem WHERE project_id = $1 ORDER BY code`, [projectId]),
      ]);
      return { imports, subsystems };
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
    assertCan(membership, dryRun ? ACTIONS.VIEW_PROJECT : ACTIONS.UPLOAD_DOCUMENT);

    if (dryRun) {
      const res = await withProject(db, projectId, () =>
        previewPcfWithRevisionDiff(db, {
          projectId,
          pcfText: body.pcfText,
          docNo: body.docNo || null,
          revision: body.revision || null,
        }),
      );
      return Response.json(res, { status: 200 });
    }

    const res = await withProject(db, projectId, () =>
      importPcfIsometric(db, {
        projectId,
        pcfText: body.pcfText,
        docNo: body.docNo || null,
        revision: body.revision || null,
        subsystemId: body.subsystemId || null,
        approve: body.approve ?? true,
        userId: user.id,
      }),
    );
    return Response.json(res, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
