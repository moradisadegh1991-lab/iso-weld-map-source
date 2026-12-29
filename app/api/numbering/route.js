export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../lib/authz.mjs";
import { FORMS } from "../../../lib/numbering.mjs";
import { peekNumber, formCodes, setFormCode, removeFormCode } from "../../../lib/db/repos/numbering.mjs";
import { assertRequestWriteAccess, recordChange } from "../../../lib/db/repos/request-changes.mjs";

/**
 * ?forms=permit,pour → the number each form would take next (not issued);
 * no `forms` → every form (built-in + custom tree nodes) with its code and metadata.
 */
export async function GET(request) {
  try {
    const url = new URL(request.url);
    const projectId = url.searchParams.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);
    return await withProject(db, projectId, async () => {
      const forms = (url.searchParams.get("forms") || "").split(",").map((f) => f.trim()).filter(Boolean);
      if (!forms.length) return Response.json({ forms: await formCodes(db, { projectId }) });
      const scope = url.searchParams.get("scope");
      const next = {};
      for (const form of forms) next[form] = await peekNumber(db, { projectId, form, scope });
      return Response.json({ next });
    });
  } catch (e) { return errorResponse(e); }
}

/** Save / create / remove a form code node (supports workflow-request gating & change history). */
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, kind = "save", reportId = null, requireRequest = false } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    return await withProject(db, projectId, async () => {
      let wfCtx = null;
      const action = kind === "remove" ? "delete" : kind === "create" ? "create" : "update";
      if (reportId || requireRequest) {
        wfCtx = await assertRequestWriteAccess(db, {
          projectId, userId: user.id, reportId, formKey: "numbering", action,
        });
      } else {
        assertCan(membership, ACTIONS.MANAGE_MEMBERS);
      }

      const beforeList = await formCodes(db, { projectId });
      const beforeMatch = beforeList.find((x) => (body.id && x.id === body.id) || (body.form && x.form === body.form)) || null;

      let forms;
      if (kind === "remove") {
        forms = await removeFormCode(db, { projectId, id: body.id || null, form: body.form || null, userId: user.id });
      } else {
        forms = await setFormCode(db, {
          projectId,
          id: body.id || null,
          form: body.form || null,
          code: body.code,
          title: body.title ?? null,
          description: body.description ?? null,
          version: body.version ?? null,
          parentId: body.parentId,
          seq: body.seq,
          isCustom: kind === "create" || !!body.isCustom,
          userId: user.id,
        });
      }

      if (wfCtx) {
        const afterMatch = kind === "remove"
          ? null
          : forms.find((x) => (body.id && x.id === body.id) || (body.form && x.form === body.form) || (!beforeMatch && x.code === String(body.code || "").trim())) || null;
        const entityId = afterMatch?.dbId || beforeMatch?.dbId || null;
        if (entityId) {
          await recordChange(db, {
            projectId,
            reportId: wfCtx.reportId,
            workflowId: wfCtx.workflowId,
            formKey: "numbering",
            entityId,
            parentId: afterMatch?.parentId || beforeMatch?.parentId || null,
            action,
            stageSeq: wfCtx.stageSeq,
            stageName: wfCtx.stageName,
            stageColor: wfCtx.stageColor,
            beforeData: beforeMatch ? { code: beforeMatch.code, title: beforeMatch.title, version: beforeMatch.version, description: beforeMatch.description } : null,
            afterData: afterMatch ? { code: afterMatch.code, title: afterMatch.title, version: afterMatch.version, description: afterMatch.description } : null,
            userId: user.id,
          });
        }
      }

      return Response.json({ forms });
    });
  } catch (e) { return errorResponse(e); }
}
