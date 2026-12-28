export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../lib/authz.mjs";
import { hrBoard, upsertPersonnel, recordTimesheet } from "../../../lib/db/repos/hr.mjs";

/** Personnel, headcount and hours. */
export async function GET(request) {
  try {
    const url = new URL(request.url);
    const projectId = url.searchParams.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);
    return await withProject(db, projectId, async () => {
      const board = await hrBoard(db, { projectId, onDate: url.searchParams.get("on") });
      const { rows: contractors } = await db.query("SELECT id, code, name FROM contractor WHERE project_id = $1 ORDER BY code", [projectId]);
      const { rows: accounts } = await db.query("SELECT id, code, title FROM control_account WHERE project_id = $1 ORDER BY code", [projectId]);
      return Response.json({ ...board, contractors, accounts });
    });
  } catch (e) { return errorResponse(e); }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, kind } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.MANAGE_HR);
    return await withProject(db, projectId, async () => {
      const args = { ...body, projectId, userId: user.id };
      if (kind === "person") return Response.json({ person: await upsertPersonnel(db, args) });
      if (kind === "timesheet") return Response.json({ timesheet: await recordTimesheet(db, args) });
      if (kind === "timesheet-remove") {
        if (!body.id) return Response.json({ error: "شناسهٔ کارکرد مشخص نشده است." }, { status: 400 });
        await db.query("DELETE FROM hr_timesheet WHERE id = $1 AND project_id = $2", [body.id, projectId]);
        return Response.json({ ok: true });
      }
      if (kind === "person-remove") {
        if (!body.id) return Response.json({ error: "شناسهٔ فرد مشخص نشده است." }, { status: 400 });
        const { rows: [{ n }] } = await db.query("SELECT count(*)::int AS n FROM hr_timesheet WHERE personnel_id = $1 AND project_id = $2", [body.id, projectId]);
        if (n > 0) return Response.json({ error: `برای این فرد ${n} رکورد کارکرد ثبت شده؛ ابتدا کارکردها را حذف کنید یا فرد را ترخیص کنید.` }, { status: 409 });
        await db.query("DELETE FROM hr_personnel WHERE id = $1 AND project_id = $2", [body.id, projectId]);
        return Response.json({ ok: true });
      }
      return Response.json({ error: `unknown kind: ${kind}` }, { status: 400 });
    });
  } catch (e) { return errorResponse(e); }
}
