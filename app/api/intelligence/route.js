export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../lib/authz.mjs";
import { recomputeProjectDag } from "../../../lib/intelligence/dag-builder.mjs";
import { runBlastRadius } from "../../../lib/intelligence/blast-radius.mjs";
import { findMaterialSwapCandidates, executeMaterialSwap } from "../../../lib/intelligence/material-swap.mjs";

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const projectId = params.get("projectId");
    const contractId = params.get("contractId") || null;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    return await withProject(db, projectId, async () => {
      const { rows: nodes } = await db.query(
        `SELECT * FROM dep_node
          WHERE project_id = $1
            AND ($2::uuid IS NULL OR contract_id IS NULL OR contract_id = $2)
          ORDER BY is_critical DESC, total_float_days ASC NULLS LAST, label ASC
          LIMIT 250`,
        [projectId, contractId],
      );
      const { rows: recentRuns } = await db.query(
        `SELECT br.*, dn.label AS trigger_label, dn.node_type AS trigger_type
           FROM blast_radius_run br
           JOIN dep_node dn ON dn.id = br.trigger_node
          WHERE br.project_id = $1
          ORDER BY br.created_at DESC
          LIMIT 25`,
        [projectId],
      );
      const criticalCount = nodes.filter((n) => n.is_critical).length;
      return Response.json({ nodes, criticalCount, recentRuns });
    }, { contractId });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, contractId = null, kind } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);
    if (membership.role === "viewer" && kind !== "what-if" && kind !== "material-swap-candidates") {
      return Response.json({ error: "forbidden" }, { status: 403 });
    }

    return await withProject(db, projectId, async () => {
      if (kind === "recompute-dag") {
        return Response.json({ ok: true, ...(await recomputeProjectDag(db, { projectId, contractId })) });
      }
      if (kind === "blast-radius" || kind === "what-if") {
        const result = await runBlastRadius(db, {
          projectId,
          contractId,
          triggerNodeId: body.triggerNodeId,
          delayDays: Number(body.delayDays || 0),
          isWhatIf: kind === "what-if",
          userId: user.id,
        });
        return Response.json({ ok: true, result });
      }
      if (kind === "material-swap-candidates") {
        const out = await findMaterialSwapCandidates(db, {
          projectId,
          itemId: body.itemId,
          neededQty: Number(body.neededQty || 1),
          targetSpoolId: body.targetSpoolId || null,
          minDonorFloatDays: Number(body.minDonorFloatDays ?? 15),
        });
        return Response.json({ ok: true, ...out });
      }
      if (kind === "execute-material-swap") {
        const out = await executeMaterialSwap(db, {
          projectId,
          donorReservationId: body.donorReservationId,
          targetSpoolId: body.targetSpoolId,
          qty: Number(body.qty),
          reason: body.reason || undefined,
          userId: user.id,
        });
        return Response.json(out);
      }
      return Response.json({ error: `unknown kind: ${kind}` }, { status: 400 });
    }, { contractId });
  } catch (e) {
    return errorResponse(e);
  }
}
