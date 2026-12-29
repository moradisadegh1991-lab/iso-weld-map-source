export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../lib/authz.mjs";
import { buildCfihosExchangePackage } from "../../../lib/cmms/cfihos-export.mjs";
import { mapToSapPm, mapToMaximo, dispatchCmmsSync } from "../../../lib/cmms/connector.mjs";
import {
  createWorkOrder, completeWorkOrder, recordFailureReport,
  saveTurnaroundEvent, recordRbiAssessment, maintenanceBoard,
} from "../../../lib/db/repos/cmms-ops.mjs";

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const projectId = params.get("projectId");
    const mode = params.get("mode") || "board";
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const data = await withProject(db, projectId, async () => {
      if (mode === "cfihos_export") {
        return buildCfihosExchangePackage(db, { projectId, subsystemId: params.get("subsystemId") || null });
      }
      return maintenanceBoard(db, { projectId });
    });
    return Response.json(data);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, op = "create_wo" } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.MANAGE_HANDOVER);

    const data = await withProject(db, projectId, async () => {
      if (op === "create_wo") return { workOrder: await createWorkOrder(db, { ...body, projectId, userId: user.id }) };
      if (op === "complete_wo") return { workOrder: await completeWorkOrder(db, { ...body, projectId }) };
      if (op === "record_failure") return { failure: await recordFailureReport(db, { ...body, projectId, userId: user.id }) };
      if (op === "save_tar") return { turnaround: await saveTurnaroundEvent(db, { ...body, projectId, userId: user.id }) };
      if (op === "record_rbi") return { rbi: await recordRbiAssessment(db, { ...body, projectId, userId: user.id }) };
      if (op === "sync_cmms") {
        const { rows: [tag] } = await db.query(`SELECT * FROM tag WHERE id = $1 AND project_id = $2`, [body.tagId, projectId]);
        if (!tag) throw Object.assign(new Error("tag not found"), { status: 404 });
        const { rows: [am] } = await db.query(`SELECT * FROM asset_master WHERE tag_id = $1`, [tag.id]);
        const targetSystem = body.targetSystem || "sap_pm";
        const payload = targetSystem === "ibm_maximo"
          ? mapToMaximo({ tag, assetMaster: am || {}, workOrder: body.workOrder || null })
          : mapToSapPm({ tag, assetMaster: am || {}, workOrder: body.workOrder || null });
        return dispatchCmmsSync(db, {
          projectId, targetSystem, entityType: "tag", entityId: tag.id, payload, webhookUrl: body.webhookUrl || null,
        });
      }
      throw Object.assign(new Error(`Unknown maintenance op: ${op}`), { status: 400 });
    });
    return Response.json(data, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
