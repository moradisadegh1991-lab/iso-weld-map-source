export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../lib/authz.mjs";
import { compileSubsystemDossier, listDossiers } from "../../../lib/dossier/compiler.mjs";
import { createDelegation, activeDelegationsForDelegate, revokeDelegation } from "../../../lib/security/attestation.mjs";
import { enqueueJob } from "../../../lib/jobs/queue.mjs";

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const projectId = params.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const data = await withProject(db, projectId, async () => {
      const [dossiers, activeDelegations] = await Promise.all([
        listDossiers(db, { projectId }),
        activeDelegationsForDelegate(db, { projectId, delegateUserId: user.id }),
      ]);
      return { dossiers, activeDelegations };
    });
    return Response.json(data);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, op = "compile" } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.MANAGE_HANDOVER);

    const data = await withProject(db, projectId, async () => {
      if (op === "compile") {
        if (body.async) {
          const job = await enqueueJob(db, {
            projectId,
            kind: "dossier_compile",
            dedupeKey: `dossier:${body.subsystemId}:${body.revision || "0"}`,
            payload: { subsystemId: body.subsystemId, revision: body.revision || "0" },
            userId: user.id,
          });
          return { queued: true, job };
        }
        return await compileSubsystemDossier(db, {
          projectId,
          subsystemId: body.subsystemId,
          revision: body.revision || "0",
          userId: user.id,
          onBehalfOfUserId: body.onBehalfOfUserId || null,
        });
      }
      if (op === "create_delegation") {
        return {
          delegation: await createDelegation(db, {
            projectId,
            delegatorUserId: body.delegatorUserId || user.id,
            delegateUserId: body.delegateUserId,
            startsOn: body.startsOn,
            endsOn: body.endsOn,
            reason: body.reason || null,
            scopeJson: body.scopeJson || {},
          }),
        };
      }
      if (op === "revoke_delegation") {
        return { delegation: await revokeDelegation(db, { projectId, delegationId: body.delegationId }) };
      }
      throw Object.assign(new Error(`Unknown dossier op: ${op}`), { status: 400 });
    });
    return Response.json(data, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
