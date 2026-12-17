export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import { assertContractAccess } from "../../../../lib/db/repos/users.mjs";
import {
  eligibleRequestsForForm,
  entityChangeHistory,
  changedEntitiesForRequests,
} from "../../../../lib/db/repos/request-changes.mjs";

/**
 * Workflow request change-tracking & eligibility queries for EPS/PMS/WBS/Activities/Planning.
 *
 *   GET ?projectId&contractId&formKey&mode=eligible[&includeClosed=1][&matchTiles=a,b]
 *   GET ?projectId&formKey&entityId[&pmsId&includePmsChildren=1]
 *   GET ?projectId&formKey&reportIds=id1,id2
 */
export async function GET(request) {
  try {
    const url = new URL(request.url);
    const q = (k) => url.searchParams.get(k) || null;
    const projectId = q("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    return await withProject(db, projectId, async () => {
      const contractId = q("contractId");
      if (contractId) await assertContractAccess(db, { projectId, contractId, userId: user.id, role: membership.role });

      const formKey = q("formKey") || "pms";
      const mode = q("mode");
      if (mode === "eligible") {
        const matchTiles = q("matchTiles") ? q("matchTiles").split(",").map((s) => s.trim()).filter(Boolean) : null;
        const requests = await eligibleRequestsForForm(db, {
          projectId,
          contractId,
          userId: user.id,
          formKey,
          includeClosed: q("includeClosed") === "1",
          matchTiles,
        });
        return Response.json({ requests });
      }

      const reportIdsRaw = q("reportIds");
      if (reportIdsRaw !== null) {
        const reportIds = reportIdsRaw.split(",").map((s) => s.trim()).filter(Boolean);
        return Response.json(await changedEntitiesForRequests(db, { projectId, formKey, reportIds }));
      }

      const entityId = q("entityId");
      const pmsId = q("pmsId");
      const includePmsChildren = q("includePmsChildren") === "1";
      const history = await entityChangeHistory(db, {
        projectId,
        formKey,
        entityId,
        pmsId,
        includePmsChildren,
      });
      return Response.json({ history });
    });
  } catch (e) { return errorResponse(e); }
}
