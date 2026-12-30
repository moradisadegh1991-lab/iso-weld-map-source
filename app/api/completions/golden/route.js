export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import { GOLDEN_WELD_TRAVEL_STEPS } from "../../../../lib/piping/golden-weld.mjs";
import {
  listBlinds,
  installBlind,
  removeBlind,
  upsertReinstatement,
  listGoldenWelds,
  createGoldenWeld,
  preApproveGoldenWeld,
  updateGoldenWeldProgress,
  listCleaningPreservation,
  recordCleaningPreservation,
} from "../../../../lib/db/repos/testpack-golden.mjs";

export async function GET(request) {
  try {
    const sp = new URL(request.url).searchParams;
    const projectId = sp.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const out = await withProject(db, projectId, async () => {
      const [blinds, goldenWelds, cleaning, { rows: testPackages }, { rows: subsystems }] = await Promise.all([
        listBlinds(db, { projectId, packageId: sp.get("packageId") || null }),
        listGoldenWelds(db, { projectId, subsystemId: sp.get("subsystemId") || null }),
        listCleaningPreservation(db, { projectId, subsystemId: sp.get("subsystemId") || null }),
        db.query(`SELECT id, pack_no, subsystem_id FROM test_package WHERE project_id = $1 ORDER BY pack_no`, [projectId]),
        db.query(`SELECT id, code, name FROM subsystem WHERE project_id = $1 ORDER BY code`, [projectId]),
      ]);
      return { blinds, goldenWelds, cleaning, testPackages, subsystems, travelSteps: GOLDEN_WELD_TRAVEL_STEPS };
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

    if (kind === "blind-install") {
      assertCan(membership, ACTIONS.RECORD_COMPLETIONS);
      const blind = await withProject(db, projectId, () => installBlind(db, { ...body, projectId, contractId, userId: user.id }));
      return Response.json({ blind }, { status: 201 });
    }
    if (kind === "blind-remove") {
      assertCan(membership, ACTIONS.RECORD_COMPLETIONS);
      const blind = await withProject(db, projectId, () => removeBlind(db, { projectId, blindId: body.blindId, removedOn: body.removedOn, userId: user.id }));
      return Response.json({ blind });
    }
    if (kind === "reinstatement") {
      assertCan(membership, ACTIONS.RECORD_COMPLETIONS);
      const out = await withProject(db, projectId, () => upsertReinstatement(db, { ...body, projectId, contractId, userId: user.id }));
      return Response.json(out);
    }
    if (kind === "golden-create") {
      assertCan(membership, ACTIONS.RECORD_COMPLETIONS);
      const out = await withProject(db, projectId, () => createGoldenWeld(db, { ...body, projectId, contractId, userId: user.id }));
      return Response.json(out, { status: 201 });
    }
    if (kind === "golden-preapprove") {
      assertCan(membership, ACTIONS.SIGN_MC);
      const goldenWeld = await withProject(db, projectId, () => preApproveGoldenWeld(db, { projectId, goldenId: body.goldenId, roleSlot: body.roleSlot, userId: user.id }));
      return Response.json({ goldenWeld });
    }
    if (kind === "golden-progress") {
      assertCan(membership, ACTIONS.RECORD_COMPLETIONS);
      const goldenWeld = await withProject(db, projectId, () => updateGoldenWeldProgress(db, { ...body, projectId, userId: user.id }));
      return Response.json({ goldenWeld });
    }
    if (kind === "cleaning-preservation") {
      assertCan(membership, ACTIONS.RECORD_COMPLETIONS);
      const out = await withProject(db, projectId, () => recordCleaningPreservation(db, { ...body, projectId, contractId, userId: user.id }));
      return Response.json(out, { status: 201 });
    }

    return Response.json({ error: `unknown kind: ${kind}` }, { status: 400 });
  } catch (e) {
    return errorResponse(e);
  }
}
