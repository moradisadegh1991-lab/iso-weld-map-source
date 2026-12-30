export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { assertCan, can, ACTIONS } from "../../../lib/authz.mjs";
import { recomputeProjectDag } from "../../../lib/intelligence/dag-builder.mjs";
import { runBlastRadius } from "../../../lib/intelligence/blast-radius.mjs";
import { findMaterialSwapCandidates, executeMaterialSwap } from "../../../lib/intelligence/material-swap.mjs";
import { computeSilentDelays } from "../../../lib/intelligence/silent-delays.mjs";

const canExecuteSwap = (m) => can(m, ACTIONS.MANAGE_PROCUREMENT) || can(m, ACTIONS.MANAGE_CONTROLS);
const canMutateDag = (m) => can(m, ACTIONS.MANAGE_CONTROLS) || can(m, ACTIONS.APPROVE_REGISTER);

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
      const [nodesRes, edgesRes, runsRes, itemsRes, spoolsRes, silentDelays] = await Promise.all([
        db.query(
          `SELECT * FROM dep_node
            WHERE project_id = $1
              AND ($2::uuid IS NULL OR contract_id IS NULL OR contract_id = $2)
            ORDER BY is_critical DESC, total_float_days ASC NULLS LAST, label ASC
            LIMIT 250`,
          [projectId, contractId],
        ),
        db.query(
          `SELECT id, from_node, to_node, edge_type, lag_days, source_ref
             FROM dep_edge
            WHERE project_id = $1
            LIMIT 600`,
          [projectId],
        ),
        db.query(
          `SELECT br.*, dn.label AS trigger_label, dn.node_type AS trigger_type
             FROM blast_radius_run br
             JOIN dep_node dn ON dn.id = br.trigger_node
            WHERE br.project_id = $1
            ORDER BY br.created_at DESC
            LIMIT 25`,
          [projectId],
        ),
        db.query(
          `SELECT id, code, description, uom, mesc_code
             FROM material_item
            WHERE project_id = $1
            ORDER BY code ASC
            LIMIT 200`,
          [projectId],
        ),
        db.query(
          `SELECT s.id, s.spool_no, l.line_no, sub.code AS subsystem_code
             FROM spool s
             LEFT JOIN line l ON l.id = s.line_id
             LEFT JOIN subsystem sub ON sub.id = l.subsystem_id
            WHERE s.project_id = $1
            ORDER BY s.spool_no ASC
            LIMIT 200`,
          [projectId],
        ),
        computeSilentDelays(db, { projectId, contractId }),
      ]);

      const nodes = nodesRes.rows;
      const criticalCount = nodes.filter((n) => n.is_critical).length;
      return Response.json({
        nodes,
        edges: edgesRes.rows,
        criticalCount,
        recentRuns: runsRes.rows,
        silentDelays,
        swapCatalog: {
          items: itemsRes.rows,
          spools: spoolsRes.rows,
        },
        permissions: {
          canSwap: canExecuteSwap(membership),
          canRunOfficial: canMutateDag(membership),
        },
      });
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

    if (kind === "execute-material-swap" && !canExecuteSwap(membership)) {
      return Response.json({ error: "forbidden: requires procurement or controls authority", code: "FORBIDDEN" }, { status: 403 });
    }
    if ((kind === "recompute-dag" || kind === "blast-radius") && !canMutateDag(membership)) {
      return Response.json({ error: "forbidden: requires controls or engineering authority", code: "FORBIDDEN" }, { status: 403 });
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
