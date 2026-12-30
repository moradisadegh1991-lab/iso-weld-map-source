export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { assertCan, can, ACTIONS } from "../../../lib/authz.mjs";
import {
  savePoMilestone, savePreservationPlan, recordPreservationCheck,
  saveLotoCertificate, verifyLotoCertificate, deisolateLotoCertificate, saveTieInPackage, listPreservationBoard,
} from "../../../lib/db/repos/preservation-loto.mjs";
import { attachWeldHeatLots, mtcRecallImpact, upsertCfihosClass, upsertCfihosProperty, setAssetPropertyValue } from "../../../lib/db/repos/cfihos.mjs";

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const projectId = params.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const data = await withProject(db, projectId, async () => {
      const [board, recall] = await Promise.all([
        listPreservationBoard(db, { projectId }),
        mtcRecallImpact(db, { projectId }),
      ]);
      return {
        ...board,
        recall,
        permissions: {
          canPreservation: can(membership, ACTIONS.RECORD_COMPLETIONS),
          canLoto: can(membership, ACTIONS.RECORD_HSE) || can(membership, ACTIONS.ISSUE_PERMIT) || can(membership, ACTIONS.RECORD_COMPLETIONS),
          canVerifyLoto: can(membership, ACTIONS.ISSUE_PERMIT) || can(membership, ACTIONS.RECORD_COMPLETIONS),
          canMilestone: can(membership, ACTIONS.MANAGE_PROCUREMENT) || can(membership, ACTIONS.RECORD_COMPLETIONS),
        },
      };
    });
    return Response.json(data);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, op } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });

    if (op === "save_milestone") {
      if (!can(membership, ACTIONS.MANAGE_PROCUREMENT) && !can(membership, ACTIONS.RECORD_COMPLETIONS)) {
        return Response.json({ error: "forbidden", code: "FORBIDDEN" }, { status: 403 });
      }
    } else if (["save_loto", "verify_loto", "deisolate_loto"].includes(op)) {
      const need = op === "save_loto"
        ? (can(membership, ACTIONS.RECORD_HSE) || can(membership, ACTIONS.ISSUE_PERMIT) || can(membership, ACTIONS.RECORD_COMPLETIONS))
        : (can(membership, ACTIONS.ISSUE_PERMIT) || can(membership, ACTIONS.RECORD_COMPLETIONS));
      if (!need) return Response.json({ error: "forbidden", code: "FORBIDDEN" }, { status: 403 });
    } else {
      assertCan(membership, ACTIONS.RECORD_COMPLETIONS);
    }

    const data = await withProject(db, projectId, async () => {
      if (op === "save_milestone") return { milestone: await savePoMilestone(db, { ...body, projectId, userId: user.id }) };
      if (op === "save_preservation_plan") return { plan: await savePreservationPlan(db, { ...body, projectId, userId: user.id }) };
      if (op === "record_preservation") return await recordPreservationCheck(db, { ...body, projectId, userId: user.id });
      if (op === "save_loto") return { loto: await saveLotoCertificate(db, { ...body, projectId, userId: user.id }) };
      if (op === "verify_loto") return { loto: await verifyLotoCertificate(db, { ...body, projectId, userId: user.id }) };
      if (op === "deisolate_loto") return { loto: await deisolateLotoCertificate(db, { ...body, projectId, userId: user.id }) };
      if (op === "save_tie_in") return { tieIn: await saveTieInPackage(db, { ...body, projectId, userId: user.id }) };
      if (op === "attach_weld_heat") return { weldExecution: await attachWeldHeatLots(db, { ...body, projectId }) };
      if (op === "upsert_cfihos_class") return { cfihosClass: await upsertCfihosClass(db, { ...body, projectId }) };
      if (op === "upsert_cfihos_property") return { cfihosProperty: await upsertCfihosProperty(db, { ...body, projectId }) };
      if (op === "set_asset_property") return { value: await setAssetPropertyValue(db, { ...body, projectId, userId: user.id }) };
      throw Object.assign(new Error(`Unknown preservation/cfihos op: ${op}`), { status: 400 });
    });
    return Response.json(data, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
