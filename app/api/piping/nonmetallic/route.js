export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import {
  listQualifications,
  upsertQualification,
  listNonMetallicJoints,
  recordNonMetallicJoint,
} from "../../../../lib/db/repos/nonmetallic.mjs";

export async function GET(request) {
  try {
    const sp = new URL(request.url).searchParams;
    const projectId = sp.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const out = await withProject(db, projectId, async () => {
      const [qualifications, joints, { rows: lines }, { rows: subsystems }, { rows: testPackages }] = await Promise.all([
        listQualifications(db, { projectId, materialFamily: sp.get("materialFamily") || null }),
        listNonMetallicJoints(db, { projectId, subsystemId: sp.get("subsystemId") || null, materialFamily: sp.get("materialFamily") || null }),
        db.query(`SELECT id, line_no FROM line WHERE project_id = $1 ORDER BY line_no`, [projectId]),
        db.query(`SELECT id, code, name FROM subsystem WHERE project_id = $1 ORDER BY code`, [projectId]),
        db.query(`SELECT id, pack_no FROM test_package WHERE project_id = $1 ORDER BY pack_no`, [projectId]),
      ]);
      return { qualifications, joints, lines, subsystems, testPackages };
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

    if (kind === "qualification") {
      assertCan(membership, ACTIONS.MANAGE_WELDERS);
      const qualification = await withProject(db, projectId, () =>
        upsertQualification(db, { ...body, projectId, contractId, userId: user.id }),
      );
      return Response.json({ qualification }, { status: 201 });
    }
    if (kind === "joint-qc") {
      assertCan(membership, ACTIONS.RECORD_NDT);
      const out = await withProject(db, projectId, () =>
        recordNonMetallicJoint(db, {
          projectId, contractId,
          materialFamily: body.materialFamily,
          jointId: body.jointId,
          lineId: body.lineId || null,
          testPackageId: body.testPackageId || null,
          subsystemId: body.subsystemId || null,
          qualificationId: body.qualificationId || null,
          inspectedOn: body.inspectedOn,
          data: body.data || body,
          userId: user.id,
        }),
      );
      return Response.json(out, { status: 201 });
    }

    return Response.json({ error: `unknown kind: ${kind}` }, { status: 400 });
  } catch (e) {
    return errorResponse(e);
  }
}
