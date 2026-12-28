export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../lib/authz.mjs";
import { subsystemReadiness, unfiled, unfiledLines, fileLine, upsertSubsystem } from "../../../lib/db/repos/spine.mjs";

export async function GET(request) {
  try {
    const projectId = new URL(request.url).searchParams.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);
    return await withProject(db, projectId, async () => Response.json({
      readiness: await subsystemReadiness(db, { projectId }),
      unfiled: await unfiled(db, { projectId }),
      unfiledLines: await unfiledLines(db, { projectId }),
      subsystems: (await db.query(
        "SELECT id, code, system_code, name, handover_seq, target_mc_date::text AS target_mc_date FROM subsystem WHERE project_id = $1 ORDER BY system_code, code",
        [projectId])).rows,
    }));
  } catch (e) { return errorResponse(e); }
}

/** File a line under a subsystem, or create/update/delete a subsystem. */
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, kind, lineId, subsystemId } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.EDIT_EXTRACTION);
    return await withProject(db, projectId, async () => {
      if (kind === "file-line") {
        if (!lineId || !subsystemId) return Response.json({ error: "خط و ساب‌سیستم را انتخاب کنید.", code: "INVALID_INPUT" }, { status: 400 });
        return Response.json({ line: await fileLine(db, { projectId, lineId, subsystemId }) });
      }
      if (kind === "save-subsystem") {
        const code = String(body.code || "").trim();
        if (!code) return Response.json({ error: "کد ساب‌سیستم الزامی است.", code: "INVALID_INPUT" }, { status: 400 });
        if (body.id) {
          const { rows: [updated] } = await db.query(
            `UPDATE subsystem
                SET code = $3,
                    system_code = COALESCE($4, system_code),
                    name = $5,
                    handover_seq = $6,
                    target_mc_date = $7
              WHERE id = $1 AND project_id = $2
              RETURNING *`,
            [body.id, projectId, code, String(body.systemCode || "").trim() || null, String(body.name || "").trim() || null,
              body.handoverSeq === "" || body.handoverSeq == null ? null : Number(body.handoverSeq), body.targetMcDate || null]);
          if (!updated) return Response.json({ error: "ساب‌سیستم یافت نشد." }, { status: 404 });
          return Response.json({ subsystem: updated });
        }
        const created = await upsertSubsystem(db, {
          projectId,
          code,
          systemCode: String(body.systemCode || "").trim() || null,
          name: String(body.name || "").trim() || null,
          handoverSeq: body.handoverSeq === "" || body.handoverSeq == null ? null : Number(body.handoverSeq),
          targetMcDate: body.targetMcDate || null,
        });
        return Response.json({ subsystem: created });
      }
      if (kind === "delete-subsystem") {
        const id = body.id || subsystemId;
        if (!id) return Response.json({ error: "شناسهٔ ساب‌سیستم مشخص نشده است." }, { status: 400 });
        const { rows: [{ l }] } = await db.query("SELECT count(*)::int AS l FROM line WHERE project_id = $1 AND subsystem_id = $2", [projectId, id]);
        const { rows: [{ t }] } = await db.query("SELECT count(*)::int AS t FROM tag WHERE project_id = $1 AND subsystem_id = $2", [projectId, id]);
        if (l > 0 || t > 0) {
          return Response.json({ error: `این ساب‌سیستم دارای ${l} خط و ${t} تگ ثبت‌شده است و قابل حذف نیست.` }, { status: 409 });
        }
        await db.query("DELETE FROM subsystem WHERE id = $1 AND project_id = $2", [id, projectId]);
        return Response.json({ ok: true });
      }
      return Response.json({ error: "unknown kind" }, { status: 400 });
    });
  } catch (e) { return errorResponse(e); }
}
