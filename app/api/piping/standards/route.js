export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import { assertIsometricDocument } from "../../../../lib/db/run-scope.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import {
  getPipingStandards,
  upsertPipingStandards,
  listIfcChecklists,
  upsertIfcChecklist,
  releaseDocumentForShop,
} from "../../../../lib/db/repos/piping-standards.mjs";

export async function GET(request) {
  try {
    const projectId = new URL(request.url).searchParams.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const out = await withProject(db, projectId, async () => {
      const [profile, checklists] = await Promise.all([
        getPipingStandards(db, { projectId }),
        listIfcChecklists(db, { projectId }),
      ]);
      return { ...profile, checklists };
    });
    return Response.json(out);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, kind = "standards" } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });

    if (kind === "standards") {
      assertCan(membership, ACTIONS.MANAGE_PROJECT);
      const out = await withProject(db, projectId, () =>
        upsertPipingStandards(db, { projectId, patch: body.standards || body, userId: user.id }),
      );
      return Response.json(out);
    }

    if (kind === "ifc-check") {
      assertCan(membership, ACTIONS.APPROVE_EXTRACTION);
      const out = await withProject(db, projectId, async () => {
        await assertIsometricDocument(db, { projectId, documentId: body.documentId });
        return upsertIfcChecklist(db, {
          projectId,
          documentId: body.documentId,
          contractId: membership.contract_id || null,
          pidChecked: body.pidChecked,
          pidRef: body.pidRef,
          lineListChecked: body.lineListChecked,
          lineListRef: body.lineListRef,
          pipingClassChecked: body.pipingClassChecked,
          pipingClassRef: body.pipingClassRef,
          stressGaChecked: body.stressGaChecked,
          stressGaRef: body.stressGaRef,
          notes: body.notes,
          userId: user.id,
        });
      });
      return Response.json({ checklist: out });
    }

    if (kind === "ifc-release") {
      assertCan(membership, ACTIONS.APPROVE_EXTRACTION);
      const out = await withProject(db, projectId, async () => {
        await assertIsometricDocument(db, { projectId, documentId: body.documentId });
        return releaseDocumentForShop(db, { projectId, documentId: body.documentId, userId: user.id });
      });
      return Response.json({ checklist: out });
    }

    return Response.json({ error: `unknown kind: ${kind}` }, { status: 400 });
  } catch (e) {
    return errorResponse(e);
  }
}
