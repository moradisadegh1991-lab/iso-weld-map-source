export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import { importXerIntoEps, exportEpsToXer } from "../../../../lib/db/repos/eps-xer.mjs";

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const projectId = params.get("projectId");
    const pmsId = params.get("pmsId");
    const format = params.get("format") || "file";
    if (!projectId || !pmsId) return Response.json({ error: "projectId and pmsId are required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const out = await withProject(db, projectId, () => exportEpsToXer(db, { projectId, pmsId }));
    if (format === "json") return Response.json(out);
    return new Response(out.xerText, {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="${out.filename}"`,
      },
    });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, contractId = null } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.RECORD_EXECUTION);

    const res = await withProject(db, projectId, () =>
      importXerIntoEps(db, {
        projectId,
        contractId,
        xerText: body.xerText,
        pmsCode: body.pmsCode || null,
        pmsTitle: body.pmsTitle || null,
        userId: user.id,
      }),
    { contractId });
    return Response.json(res, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
