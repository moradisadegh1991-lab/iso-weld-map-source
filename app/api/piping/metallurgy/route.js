export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import {
  listWeldRepairs,
  registerWeldRepair,
  closeWeldRepair,
  recordMetallurgyGate,
  listConsumableBatches,
  upsertConsumableBatch,
  rebakeConsumableBatch,
  listOffcuts,
  registerOffcut,
} from "../../../../lib/db/repos/piping-metallurgy.mjs";
import { weeklyRepairRates } from "../../../../lib/db/repos/execution.mjs";

export async function GET(request) {
  try {
    const sp = new URL(request.url).searchParams;
    const projectId = sp.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const out = await withProject(db, projectId, async () => {
      const [repairs, weeklyRates, consumables, offcuts] = await Promise.all([
        listWeldRepairs(db, { projectId, weldUid: sp.get("weldUid") || null }),
        weeklyRepairRates(db, { projectId }),
        listConsumableBatches(db, { projectId }),
        listOffcuts(db, { projectId }),
      ]);
      return { repairs, weeklyRates, consumables, offcuts };
    });
    return Response.json(out);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, kind } = body;
    if (!projectId || !kind) return Response.json({ error: "projectId and kind are required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    const contractId = membership.contract_id || null;

    if (kind === "repair-register") {
      assertCan(membership, ACTIONS.RECORD_NDT);
      const out = await withProject(db, projectId, () =>
        registerWeldRepair(db, { ...body, projectId, contractId, userId: user.id }),
      );
      return Response.json(out, { status: 201 });
    }
    if (kind === "repair-close") {
      assertCan(membership, ACTIONS.RECORD_NDT);
      const repair = await withProject(db, projectId, () =>
        closeWeldRepair(db, { ...body, projectId, userId: user.id }),
      );
      return Response.json({ repair });
    }
    if (kind === "metallurgy") {
      assertCan(membership, ACTIONS.RECORD_NDT);
      const out = await withProject(db, projectId, () =>
        recordMetallurgyGate(db, {
          projectId,
          weldUid: body.weldUid,
          gateType: body.gateType,
          payload: body.payload || body,
          userId: user.id,
        }),
      );
      return Response.json(out);
    }
    if (kind === "consumable-upsert") {
      assertCan(membership, ACTIONS.ASSIGN_WELD);
      const batch = await withProject(db, projectId, () =>
        upsertConsumableBatch(db, { ...body, projectId, contractId, userId: user.id }),
      );
      return Response.json({ batch }, { status: 201 });
    }
    if (kind === "consumable-rebake") {
      assertCan(membership, ACTIONS.ASSIGN_WELD);
      const batch = await withProject(db, projectId, () =>
        rebakeConsumableBatch(db, { projectId, batchId: body.batchId, bakeTempC: body.bakeTempC, userId: user.id }),
      );
      return Response.json({ batch });
    }
    if (kind === "offcut-register") {
      assertCan(membership, ACTIONS.ASSIGN_WELD);
      const offcut = await withProject(db, projectId, () =>
        registerOffcut(db, { ...body, projectId, contractId, userId: user.id }),
      );
      return Response.json({ offcut }, { status: 201 });
    }

    return Response.json({ error: `unknown kind: ${kind}` }, { status: 400 });
  } catch (e) {
    return errorResponse(e);
  }
}
