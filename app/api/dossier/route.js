export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { assertCan, can, ACTIONS } from "../../../lib/authz.mjs";
import { compileSubsystemDossier, listDossiers, dossierReadiness, getDossierManifest } from "../../../lib/dossier/compiler.mjs";
import { createDelegation, activeDelegationsForDelegate, revokeDelegation } from "../../../lib/security/attestation.mjs";
import { enqueueJob } from "../../../lib/jobs/queue.mjs";

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const projectId = params.get("projectId");
    const subsystemId = params.get("subsystemId");
    const downloadId = params.get("download");
    const readiness = params.get("readiness") === "1";
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    if (downloadId) {
      const manifest = await withProject(db, projectId, () => getDossierManifest(db, { projectId, dossierId: downloadId }));
      return new Response(JSON.stringify(manifest, null, 2), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="${manifest.filename}"`,
        },
      });
    }

    if (readiness && subsystemId) {
      const check = await withProject(db, projectId, () => dossierReadiness(db, { projectId, subsystemId }));
      return Response.json(check);
    }

    const data = await withProject(db, projectId, async () => {
      const [dossiers, activeDelegations, { rows: subsystems }] = await Promise.all([
        listDossiers(db, { projectId }),
        activeDelegationsForDelegate(db, { projectId, delegateUserId: user.id }),
        db.query(`SELECT id, code, name, target_mc_date FROM subsystem WHERE project_id = $1 ORDER BY handover_seq NULLS LAST, code`, [projectId]),
      ]);
      return {
        dossiers,
        activeDelegations,
        subsystems,
        permissions: { canCompile: can(membership, ACTIONS.MANAGE_HANDOVER) },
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
            kind: "dossier_pdfa",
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
