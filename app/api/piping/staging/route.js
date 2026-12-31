export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import { assertIsometricDocument } from "../../../../lib/db/run-scope.mjs";
import { createStaging, listStaging } from "../../../../lib/db/repos/piping-staging.mjs";

/**
 * GET /api/piping/staging?projectId=...&status=...
 * Returns project/contract-isolated piping staging queue (worst gate failures first).
 */
export async function GET(request) {
  try {
    const url = new URL(request.url);
    const projectId = url.searchParams.get("projectId");
    const status = url.searchParams.get("status") || null;
    const contractId = url.searchParams.get("contractId") || null;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });

    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const items = await withProject(db, projectId, () => listStaging(db, { projectId, status }), { contractId });
    return Response.json({ items });
  } catch (e) {
    return errorResponse(e);
  }
}

/**
 * POST /api/piping/staging
 * Persists a raw AI/OCR/PCF extraction strictly into `piping_extraction_staging` (`STAGING_DRAFT`).
 * NEVER writes directly to production weld/spool/BOM register tables.
 */
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const {
      projectId,
      contractId = null,
      documentId = null,
      sourceTrack = "GROUNDED_AI",
      payload,
      somAnchors = [],
      extractionMeta = {},
      strictBom = true,
    } = body;
    if (!projectId || !payload) {
      return Response.json({ error: "projectId و payload الزامی است." }, { status: 400 });
    }

    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.RUN_EXTRACTION);

    const staging = await withProject(
      db,
      projectId,
      async () => {
        if (documentId) await assertIsometricDocument(db, { projectId, documentId });
        return createStaging(db, {
          projectId,
          contractId,
          documentId,
          sourceTrack,
          payload,
          somAnchors,
          extractionMeta,
          strictBom,
          userId: user.id,
        });
      },
      { contractId },
    );
    return Response.json({ staging }, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
