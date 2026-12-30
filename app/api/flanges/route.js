export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../lib/authz.mjs";
import {
  listFlangeTools,
  upsertFlangeTool,
  listFlangeJoints,
  upsertFlangeJoint,
  recordFlangeStep,
  flangeHistory,
} from "../../../lib/db/repos/flanges.mjs";

export async function GET(request) {
  try {
    const sp = new URL(request.url).searchParams;
    const projectId = sp.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const out = await withProject(db, projectId, async () => {
      const flangeId = sp.get("flangeId");
      if (flangeId) {
        return { history: await flangeHistory(db, { projectId, flangeId }) };
      }
      const [flanges, tools, { rows: lines }, { rows: testPackages }] = await Promise.all([
        listFlangeJoints(db, {
          projectId,
          testPackageId: sp.get("testPackageId") || null,
          qrCode: sp.get("qrCode") || null,
        }),
        listFlangeTools(db, { projectId }),
        db.query(`SELECT id, line_no FROM line WHERE project_id = $1 ORDER BY line_no`, [projectId]),
        db.query(`SELECT id, pack_no FROM test_package WHERE project_id = $1 ORDER BY pack_no`, [projectId]),
      ]);
      return { flanges, tools, lines, testPackages };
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

    if (kind === "tool-upsert") {
      assertCan(membership, ACTIONS.RECORD_COMPLETIONS);
      const tool = await withProject(db, projectId, () =>
        upsertFlangeTool(db, { ...body, projectId, contractId, userId: user.id }),
      );
      return Response.json({ tool }, { status: 201 });
    }
    if (kind === "flange-upsert") {
      assertCan(membership, ACTIONS.RECORD_COMPLETIONS);
      const flange = await withProject(db, projectId, () =>
        upsertFlangeJoint(db, { ...body, projectId, contractId, userId: user.id }),
      );
      return Response.json({ flange }, { status: 201 });
    }
    if (kind === "flange-step") {
      assertCan(membership, ACTIONS.RECORD_COMPLETIONS);
      const out = await withProject(db, projectId, () =>
        recordFlangeStep(db, { ...body, projectId, contractId, userId: user.id }),
      );
      return Response.json(out, { status: 201 });
    }

    return Response.json({ error: `unknown kind: ${kind}` }, { status: 400 });
  } catch (e) {
    return errorResponse(e);
  }
}
