export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import {
  getProjectPipingAiSettings,
  upsertAiRoutingProfile,
  resetProjectBreakerState,
  recordSettingsAudit,
} from "../../../../lib/db/repos/ai-routing.mjs";
import { probeRapidOcr } from "../../../../lib/piping/rapidocr-client.mjs";

/**
 * GET /api/settings/piping-ai?projectId=...
 * Returns project Piping, AI Dual-Router, OCR & 3D settings.
 * API keys are NEVER returned in plaintext — only `{ hasKey, maskedKey, source: "db"|"env"|"none" }`.
 */
export async function GET(request) {
  try {
    const url = new URL(request.url);
    const projectId = url.searchParams.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const [settings, rapidOcr] = await Promise.all([
      withProject(db, projectId, () => getProjectPipingAiSettings(db, { projectId })),
      probeRapidOcr().catch(() => ({ available: false, engine: null, license: "Apache-2.0", reason: "probe error" })),
    ]);

    return Response.json({
      ...settings,
      rapidOcr,
      canEdit: membership.role === "admin" || membership.role === "developer",
    });
  } catch (e) {
    return errorResponse(e);
  }
}

/**
 * PUT /api/settings/piping-ai
 * Restricted strictly to Project Admin / Developer (`ACTIONS.MANAGE_MEMBERS`).
 * Encrypts API keys with AES-256-GCM (never stored plaintext), validates URLs against SSRF,
 * updates `ai_routing_profile` + `project_piping_standards`, and appends to `project_ai_settings_audit`.
 */
export async function PUT(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, contractId = null } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.MANAGE_MEMBERS);

    const saved = await withProject(db, projectId, () =>
      upsertAiRoutingProfile(db, {
        projectId,
        contractId,
        patch: body.patch || body,
        userId: user.id,
      }),
    );

    const refreshed = await withProject(db, projectId, () =>
      getProjectPipingAiSettings(db, { projectId }),
    );
    return Response.json({ ok: true, changedFields: saved.changedFields, ...refreshed });
  } catch (e) {
    return errorResponse(e);
  }
}

/**
 * POST /api/settings/piping-ai
 * Supports operational actions such as manual Circuit Breaker reset (`action: "reset_breaker"`).
 */
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, contractId = null, action = "" } = body;
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, user, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.MANAGE_MEMBERS);

    if (action === "reset_breaker") {
      const breaker = resetProjectBreakerState(projectId);
      await withProject(db, projectId, () =>
        recordSettingsAudit(db, {
          projectId,
          contractId,
          action: "breaker_reset",
          changedFields: ["circuit_breaker_state"],
          summary: "Manual Circuit Breaker reset to CLOSED",
          userId: user.id,
        }),
      );
      return Response.json({ ok: true, breaker });
    }

    return Response.json({ error: `unsupported action: ${action}` }, { status: 400 });
  } catch (e) {
    return errorResponse(e);
  }
}
