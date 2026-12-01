/**
 * Central Effective Permission Engine (Phase 03).
 *
 * Resolution priority for form & workflow access:
 *   0. Explicit Deny (inactive user, non-contract member, company mismatch,
 *      tile exclusion, restrictive form_rules, or deactivated duty holding)
 *      -> strictly blocks Default Read-Only fallback.
 *   1. Current Contract Local Workflow / Local Extension on Shared Workflow
 *   2. Base Contract Shared Workflow (with active local membership)
 *   3. Default Read-Only with exact Persian banner:
 *      «سطح دسترسی به این فرم برای شما تعریف نشده است»
 */
import * as wf from "../reports/workflow.mjs";
import { activeContractMember, contractAccess } from "../db/repos/users.mjs";
import { formAllowed } from "../platform/tiles.mjs";
import { narrowed } from "../platform/navigation.mjs";

export const READ_ONLY_BANNER = "سطح دسترسی به این فرم برای شما تعریف نشده است";

const CACHE_TTL_MS = 15_000;
const cache = new Map();

function cacheKey({ projectId, contractId, userId, reportTypeId }) {
  return `${projectId || ""}|${contractId || ""}|${userId || ""}|${reportTypeId || ""}`;
}

export function invalidatePermissionCache(projectId = null, contractId = null) {
  if (!projectId) { cache.clear(); return; }
  for (const key of cache.keys()) {
    const [p, c] = key.split("|");
    if (p === projectId && (!contractId || !c || c === contractId)) cache.delete(key);
  }
}

async function hasExplicitWorkflowDeny(db, { projectId, reportTypeId, workflowId, userId }) {
  if (!workflowId || !reportTypeId || !userId) return false;
  // 1. Direct group_member with non-empty form_rules that exclude this reportTypeId
  const { rows: [directExcluded] } = await db.query(
    `SELECT 1
       FROM report_stage s
       JOIN review_group g ON g.stage_id = s.id
       JOIN group_member gm ON gm.group_id = g.id
      WHERE s.workflow_id = $1 AND s.project_id = $2 AND gm.user_id = $3
        AND jsonb_array_length(COALESCE(gm.form_rules, '[]'::jsonb)) > 0
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(gm.form_rules) r WHERE r ->> 'formId' = $4
        )
      LIMIT 1`,
    [workflowId, projectId, userId, reportTypeId]);
  if (directExcluded) return true;

  // 2. Duty holder in this workflow whose duty/group_duty has non-empty form_rules excluding this reportTypeId,
  //    or whose duty_member holding was explicitly deactivated (active = false).
  const { rows: [dutyExcluded] } = await db.query(
    `SELECT 1
       FROM report_stage s
       JOIN review_group g ON g.stage_id = s.id
       JOIN group_duty gd ON gd.group_id = g.id
       JOIN duty d ON d.id = gd.duty_id
       JOIN duty_member dm ON dm.duty_id = d.id AND dm.user_id = $3
      WHERE s.workflow_id = $1 AND s.project_id = $2
        AND (
          NOT dm.active
          OR NOT d.active
          OR (
            jsonb_array_length(COALESCE(gd.form_rules, d.form_rules, '[]'::jsonb)) > 0
            AND NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements(COALESCE(gd.form_rules, d.form_rules, '[]'::jsonb)) r
               WHERE r ->> 'formId' = $4
            )
          )
        )
      LIMIT 1`,
    [workflowId, projectId, userId, reportTypeId]);
  return !!dutyExcluded;
}

/**
 * Resolve effective permissions for a user on a form / report type in a contract context.
 *
 * @returns {Promise<{
 *   allowed: boolean,
 *   source: "deny" | "local_workflow" | "shared_workflow" | "default_read_only",
 *   denyReason: string | null,
 *   readOnly: boolean,
 *   hasWorkflowAccess: boolean,
 *   banner: string | null,
 *   permissions: string[],
 *   canCreate: boolean,
 * }>}
 */
export async function resolveFormPermission(db, {
  projectId,
  contractId = null,
  user,
  membership,
  reportType,
  stages = [],
  bypassCache = false,
}) {
  const userId = user?.id;
  const key = cacheKey({ projectId, contractId, userId, reportTypeId: reportType?.id });
  if (!bypassCache && reportType?.id) {
    const hit = cache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.value;
  }

  const deny = (denyReason) => ({
    allowed: false,
    source: "deny",
    denyReason,
    readOnly: false,
    hasWorkflowAccess: false,
    banner: null,
    permissions: [],
    canCreate: false,
  });

  // ── 0. Explicit Deny checks ─────────────────────────────────────────────
  if (!user || user.is_active === false) return deny("inactive_user");
  if (!membership) return deny("not_project_member");

  const isAdmin = membership.role === "admin" || membership.role === "developer";
  const formCode = reportType?.code || null;

  if (reportType?.form_company_id && !isAdmin && membership.company_id !== reportType.form_company_id) {
    return deny("company_mismatch");
  }

  if (formCode && formCode !== "CR" && formCode !== "DR") {
    if (!formAllowed(membership, formCode)) return deny("tile_excluded");
  } else if (narrowed(membership)) {
    const href = formCode === "CR" ? "/contract-reports" : formCode === "DR" ? "/daily-reports" : null;
    if (href && !(membership.tiles || []).includes(href)) return deny("tile_excluded");
  }

  if (contractId) {
    const isActiveMember = await activeContractMember(db, { projectId, contractId, userId });
    const hasAccess = isActiveMember || (await contractAccess(db, { projectId, contractId, userId, role: membership.role }));
    if (!hasAccess) return deny("non_contract_member");
  }

  // ── 1 & 2. Workflow Permissions (Priority 1 Local -> Priority 2 Shared) ─
  const localPerms = new Set();
  const sharedPerms = new Set();
  for (const st of stages || []) {
    for (const g of st.groups || []) {
      for (const m of g.members || []) {
        if (m.userId !== userId) continue;
        const target = m.inherited && !m.directLocal ? sharedPerms : localPerms;
        for (const p of m.permissions || []) target.add(p);
      }
    }
  }

  const canCreate = wf.checkCreate(stages || [], userId).ok;

  let result;
  if (localPerms.size > 0) {
    result = {
      allowed: true,
      source: "local_workflow",
      denyReason: null,
      readOnly: false,
      hasWorkflowAccess: true,
      banner: null,
      permissions: [...localPerms],
      canCreate,
    };
  } else if (sharedPerms.size > 0) {
    result = {
      allowed: true,
      source: "shared_workflow",
      denyReason: null,
      readOnly: false,
      hasWorkflowAccess: true,
      banner: null,
      permissions: [...sharedPerms],
      canCreate,
    };
  } else {
    // Before falling back to Priority 3 (Default Read-Only), verify no explicit workflow deny rule applies.
    if (await hasExplicitWorkflowDeny(db, {
      projectId,
      reportTypeId: reportType?.id || null,
      workflowId: reportType?.workflow_id || null,
      userId,
    })) {
      result = deny("explicit_workflow_rule");
    } else {
      // ── 3. Default Read-Only ────────────────────────────────────────────
      result = {
        allowed: true,
        source: "default_read_only",
        denyReason: null,
        readOnly: true,
        hasWorkflowAccess: false,
        banner: READ_ONLY_BANNER,
        permissions: ["view"],
        canCreate: false,
      };
    }
  }

  if (reportType?.id) {
    cache.set(key, { value: result, expiresAt: Date.now() + CACHE_TTL_MS });
  }
  return result;
}
