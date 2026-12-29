export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../lib/authz.mjs";
import { savePqEvaluation, listPqEvaluations, upsertAvlEntry, listAvlEntries } from "../../../lib/db/repos/avl.mjs";

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const projectId = params.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const vendorId = params.get("vendorId") || null;
    const subjectKind = params.get("subjectKind") || null;
    const data = await withProject(db, projectId, async () => {
      const [pq, avl] = await Promise.all([
        listPqEvaluations(db, { projectId, subjectKind }),
        listAvlEntries(db, { projectId, vendorId }),
      ]);
      return { pq, avl };
    });
    return Response.json(data);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, op = "upsert_avl" } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.MANAGE_PROCUREMENT);

    const data = await withProject(db, projectId, async () => {
      if (op === "save_pq") return { pq: await savePqEvaluation(db, { ...body, projectId, userId: user.id }) };
      if (op === "upsert_avl") return { avl: await upsertAvlEntry(db, { ...body, projectId, userId: user.id }) };
      throw Object.assign(new Error(`Unknown AVL op: ${op}`), { status: 400 });
    });
    return Response.json(data, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
