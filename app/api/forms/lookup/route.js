export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { withProject } from "../../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import { LOOKUP_TILE_TREE, LOOKUP_TILES_FLAT } from "../../../../lib/forms/field-types.mjs";
import { formCodes } from "../../../../lib/db/repos/numbering.mjs";

const TILE_QUERIES = {
  "/eps": {
    sql: `SELECT code, title, pms_type, plan_start::text, plan_end::text, budget_plan, budget_actual
            FROM eps_pms WHERE project_id = $1 AND ($2::uuid IS NULL OR contract_id = $2) ORDER BY code LIMIT 250`,
    contractScoped: true,
  },
  "/eps/wbs": {
    sql: `SELECT n.code, n.name, n.wf, n.level
            FROM wbs_node n JOIN eps_pms p ON p.id = n.pms_id
           WHERE n.project_id = $1 AND ($2::uuid IS NULL OR p.contract_id = $2) ORDER BY n.code LIMIT 400`,
    contractScoped: true,
  },
  "/eps/activities": {
    sql: `SELECT a.code, a.name, a.unit, a.wf, a.volume_plan, a.volume_actual, a.plan_start::text, a.plan_end::text, a.total_float_hr_cnt
            FROM wbs_activity a JOIN wbs_node n ON n.id = a.node_id JOIN eps_pms p ON p.id = n.pms_id
           WHERE a.project_id = $1 AND ($2::uuid IS NULL OR p.contract_id = $2) ORDER BY a.code LIMIT 500`,
    contractScoped: true,
  },
  "/eps/planning": {
    sql: `SELECT a.code, a.name, ap.start_on::text, ap.end_on::text, ap.days, ap.done_before, ap.volume_plan, ap.description
            FROM activity_plan ap JOIN wbs_activity a ON a.id = ap.activity_id JOIN eps_version v ON v.id = ap.version_id JOIN eps_pms p ON p.id = v.pms_id
           WHERE ap.project_id = $1 AND ($2::uuid IS NULL OR p.contract_id = $2) ORDER BY a.code LIMIT 500`,
    contractScoped: true,
  },
  "/project": {
    sql: `SELECT form, code, title, version, description FROM form_code WHERE project_id = $1 ORDER BY seq, form LIMIT 250`,
    contractScoped: false,
  },
  "/contracts": {
    sql: `SELECT contract_no, title, currency, value, status FROM contract WHERE project_id = $1 ORDER BY contract_no LIMIT 250`,
    contractScoped: false,
  },
  "/subsystems": {
    sql: `SELECT code, name, system_code, handover_seq FROM subsystem WHERE project_id = $1 ORDER BY code LIMIT 300`,
    contractScoped: false,
  },
  "/contractors": {
    sql: `SELECT code, name FROM contractor WHERE project_id = $1 ORDER BY code LIMIT 250`,
    contractScoped: false,
  },
  "/equipment": {
    sql: `SELECT tag_no, discipline, kind, description FROM tag WHERE project_id = $1 ORDER BY tag_no LIMIT 500`,
    contractScoped: false,
  },
  "/piping": {
    sql: `SELECT line_no, piping_class, service, schedule FROM line WHERE project_id = $1 ORDER BY line_no LIMIT 500`,
    contractScoped: false,
  },
  "/warehouse": {
    sql: `SELECT code, mesc_code, description, uom, category FROM material_item WHERE project_id = $1 ORDER BY code LIMIT 500`,
    contractScoped: false,
  },
  "/procurement": {
    sql: `SELECT po_no, title, currency, status FROM purchase_order WHERE project_id = $1 ORDER BY po_no LIMIT 300`,
    contractScoped: false,
  },
};

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const projectId = params.get("projectId");
    if (!projectId) return Response.json({ error: "projectId is required" }, { status: 400 });
    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const mode = params.get("mode") || "rows";
    return await withProject(db, projectId, async () => {
      if (mode === "catalog") {
        const numberingCodes = await formCodes(db, { projectId });
        return Response.json({ tileTree: LOOKUP_TILE_TREE, tiles: LOOKUP_TILES_FLAT, numberingCodes });
      }
      const tile = params.get("tile") || "";
      const q = TILE_QUERIES[tile];
      if (!q) return Response.json({ rows: [], fields: [] });
      const contractId = params.get("contractId") || null;
      const valueField = params.get("valueField") || "";
      const guideFields = (params.get("guideFields") || "").split(",").map((s) => s.trim()).filter(Boolean);
      const tileMeta = LOOKUP_TILES_FLAT.find((t) => t.id === tile);
      const allowedFields = new Set((tileMeta?.fields || []).map((f) => f.key));
      const { rows: raw } = q.contractScoped
        ? await db.query(q.sql, [projectId, contractId])
        : await db.query(q.sql, [projectId]);

      const primary = allowedFields.has(valueField) ? valueField : tileMeta?.fields?.[0]?.key;
      const guides = guideFields.filter((g) => allowedFields.has(g) && g !== primary);
      const items = raw
        .map((r) => ({
          value: r[primary] == null ? "" : String(r[primary]),
          guides: guides.map((g) => ({ key: g, value: r[g] == null ? "" : String(r[g]) })),
          raw: r,
        }))
        .filter((it) => it.value !== "");
      return Response.json({ tile, primaryField: primary, guideFields: guides, items });
    });
  } catch (e) {
    return errorResponse(e);
  }
}
