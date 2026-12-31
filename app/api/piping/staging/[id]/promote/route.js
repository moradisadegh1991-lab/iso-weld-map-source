export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../../../lib/server/session.mjs";
import { withProject } from "../../../../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../../../../lib/authz.mjs";
import { promoteStagingAtomically } from "../../../../../../lib/db/repos/piping-staging.mjs";

/**
 * POST /api/piping/staging/[id]/promote
 *
 * Mandatory Supervisory Engineer HITL Gate (`Approve & Commit to Production DB`).
 * Strictly RBAC-gated to `ACTIONS.APPROVE_REGISTER`.
 * Executes atomically in one short PostgreSQL transaction:
 *   SELECT ... FOR UPDATE -> optimistic version check -> deterministic 4-gate check ->
 *   production register commit -> Append-Only edit audit mirror -> Ed25519 attestation ->
 *   DB approval lock trigger -> `domain_outbox` (`iso.staging.promoted`) enqueue.
 */
export async function POST(request, ctx) {
  const params = await ctx.params;
  try {
    const body = await request.json().catch(() => ({}));
    const {
      projectId,
      contractId = null,
      expectedVersion = null,
      overrideJustification = "",
      strictBom = true,
    } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });

    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.APPROVE_REGISTER);

    const outcome = await withProject(
      db,
      projectId,
      () => promoteStagingAtomically(db, {
        projectId,
        contractId,
        stagingId: params.id,
        expectedVersion,
        overrideJustification,
        strictBom,
        userId: user.id,
      }),
      { contractId },
    );

    return Response.json(outcome, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
