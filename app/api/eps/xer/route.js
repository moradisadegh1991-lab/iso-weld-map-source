export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import { previewXerSchedule, importXerIntoEps, exportEpsToXer, listXerHistory } from "../../../../lib/db/repos/eps-xer.mjs";
import { logEvent } from "../../../../lib/db/repos/log.mjs";

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const projectId = params.get("projectId");
    const pmsId = params.get("pmsId");
    const history = params.get("history") === "1";
    const format = params.get("format") || "file";
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    if (history) {
      const rows = await withProject(db, projectId, () => listXerHistory(db, { projectId }));
      return Response.json({ history: rows });
    }
    if (!pmsId) return Response.json({ error: "projectId and pmsId are required" }, { status: 400 });

    const out = await withProject(db, projectId, async () => {
      const res = await exportEpsToXer(db, { projectId, pmsId });
      await logEvent(db, {
        projectId,
        section: "controls",
        entityType: "eps_pms",
        entityId: pmsId,
        label: `P6 XER Export: ${res.filename}`,
        action: "updated",
        comment: `WBS=${res.counts.wbs}, Activities=${res.counts.activities}, Relations=${res.counts.relations}`,
        userId: user?.id || null,
      }).catch(() => {});
      return res;
    });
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
    const { projectId, contractId = null, dryRun = false } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, dryRun ? ACTIONS.VIEW_PROJECT : ACTIONS.MANAGE_CONTROLS);

    if (dryRun) {
      const preview = previewXerSchedule(body.xerText);
      return Response.json(preview, { status: 200 });
    }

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
