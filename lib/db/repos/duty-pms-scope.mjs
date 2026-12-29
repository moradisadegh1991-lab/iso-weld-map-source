import { latestToday } from "../../civil/concrete.mjs";
import { effective } from "../../reports/contract-daily.mjs";

const denied = () => Object.assign(new Error("دسترسی مجاز به ردیف های جاری را ندارید"), { status: 403, code: "FORBIDDEN" });

/**
 * Null keeps existing contract access. Once a user has an assigned scoped
 * duty, only its currently effective PMS and WBS selections are allowed.
 */
export async function pmsScopeOf(db, { projectId, userId, form }) {
  const { rows } = await db.query(
    `SELECT d.pms_scope, d.planning_forms, COALESCE(d.contract_id, cr.contract_id) AS contract_id, (d.active AND dm.active AND appointment_active(dm.appointment_id) AND u.is_active
       AND (NOT dm.temporary OR $3::date BETWEEN dm.starts_on AND dm.ends_on)) AS applicable
       FROM duty_member dm JOIN duty d ON d.id = dm.duty_id JOIN app_user u ON u.id = dm.user_id
       LEFT JOIN contract_role cr ON cr.id = d.role_id
      WHERE dm.project_id = $1 AND dm.user_id = $2 AND (cardinality(d.pms_scope) > 0 OR d.planning_forms <> '{}'::jsonb)
     UNION ALL
     SELECT sda.pms_scope, sda.planning_forms, sda.contract_id,
       (u.is_active AND EXISTS (SELECT 1 FROM contract_member m WHERE m.contract_id = sda.contract_id AND m.user_id = $2 AND m.status = 'active' AND appointment_active(m.id))) AS applicable
       FROM shared_duty_access sda
       JOIN structure_extension se ON se.subscription_id = sda.subscription_id AND se.category = 'roles'
         AND se.parent_key = sda.source_duty_id::text AND se.local_key = $2::text
       JOIN app_user u ON u.id = $2
      WHERE sda.project_id = $1 AND (cardinality(sda.pms_scope) > 0 OR sda.planning_forms <> '{}'::jsonb)
     UNION ALL
     SELECT COALESCE(gd.pms_scope, '{}'::uuid[]) AS pms_scope, COALESCE(gd.planning_forms, '{}'::jsonb) AS planning_forms,
       COALESCE(w.contract_id, d.contract_id, cr.contract_id) AS contract_id,
       (d.active AND dm.active AND appointment_active(dm.appointment_id) AND u.is_active
         AND (NOT dm.temporary OR $3::date BETWEEN dm.starts_on AND dm.ends_on)) AS applicable
       FROM group_duty gd JOIN review_group g ON g.id = gd.group_id JOIN report_stage s ON s.id = g.stage_id JOIN workflow w ON w.id = s.workflow_id
       JOIN duty d ON d.id = gd.duty_id JOIN duty_member dm ON dm.duty_id = d.id JOIN app_user u ON u.id = dm.user_id
       LEFT JOIN contract_role cr ON cr.id = d.role_id
      WHERE gd.project_id = $1 AND dm.user_id = $2
        AND ((gd.pms_scope IS NOT NULL AND cardinality(gd.pms_scope) > 0) OR (gd.planning_forms IS NOT NULL AND gd.planning_forms <> '{}'::jsonb))
     UNION ALL
     SELECT COALESCE(sgd.pms_scope, '{}'::uuid[]) AS pms_scope, COALESCE(sgd.planning_forms, '{}'::jsonb) AS planning_forms,
       sgd.contract_id,
       (d.active AND dm.active AND appointment_active(dm.appointment_id) AND u.is_active
         AND (NOT dm.temporary OR $3::date BETWEEN dm.starts_on AND dm.ends_on)) AS applicable
       FROM shared_workflow_group_duty sgd
       JOIN duty d ON d.id = sgd.duty_id JOIN duty_member dm ON dm.duty_id = d.id JOIN app_user u ON u.id = dm.user_id
      WHERE sgd.project_id = $1 AND dm.user_id = $2
        AND ((sgd.pms_scope IS NOT NULL AND cardinality(sgd.pms_scope) > 0) OR (sgd.planning_forms IS NOT NULL AND sgd.planning_forms <> '{}'::jsonb))
     UNION ALL
     SELECT gm.pms_scope, gm.planning_forms, w.contract_id, u.is_active AS applicable
       FROM group_member gm JOIN review_group g ON g.id = gm.group_id JOIN report_stage s ON s.id = g.stage_id JOIN workflow w ON w.id = s.workflow_id
       JOIN app_user u ON u.id = gm.user_id
      WHERE gm.project_id = $1 AND gm.user_id = $2 AND (cardinality(gm.pms_scope) > 0 OR gm.planning_forms <> '{}'::jsonb)
     UNION ALL
     SELECT sgm.pms_scope, sgm.planning_forms, sgm.contract_id, u.is_active AS applicable
       FROM shared_workflow_group_member sgm JOIN app_user u ON u.id = sgm.user_id
      WHERE sgm.project_id = $1 AND sgm.user_id = $2 AND (cardinality(sgm.pms_scope) > 0 OR sgm.planning_forms <> '{}'::jsonb)`,
    [projectId, userId, latestToday()]);
  if (!rows.length) return null;
  const selected = new Set();
  const contracts = new Set();
  for (const duty of rows.filter((r) => r.applicable)) {
    const pForms = duty.planning_forms && typeof duty.planning_forms === "object" ? duty.planning_forms : {};
    const pfKeys = Object.keys(pForms);
    if (!pfKeys.length) {
      duty.pms_scope.forEach((id) => selected.add(id));
      continue;
    }
    if (form && Object.hasOwn(pForms, form)) {
      const ids = pForms[form];
      if (!Array.isArray(ids)) continue;
      if (!ids.length && duty.contract_id) contracts.add(duty.contract_id);
      ids.forEach((id) => selected.add(id));
    } else if (!form || !["wbs", "activity", "progress", "planning"].includes(form)) {
      // Apply selected PMS/WBS scope across non-planning PMS sub-tiles (e.g. "pms", "scope")
      duty.pms_scope.forEach((id) => selected.add(id));
      for (const ids of Object.values(pForms)) {
        if (!Array.isArray(ids)) continue;
        if (!ids.length && duty.contract_id) contracts.add(duty.contract_id);
        ids.forEach((id) => selected.add(id));
      }
    }
  }
  const { rows: plans } = await db.query(
    "SELECT id FROM eps_pms WHERE project_id = $1 AND (id = ANY($2::uuid[]) OR contract_id = ANY($3::uuid[]))",
    [projectId, [...selected], [...contracts]]);
  const { rows: branches } = await db.query(
    `WITH RECURSIVE branch AS (
       SELECT id, pms_id FROM wbs_node WHERE project_id = $1 AND id = ANY($2::uuid[])
       UNION
       SELECT n.id, n.pms_id FROM wbs_node n JOIN branch b ON b.id = n.parent_id AND b.pms_id = n.pms_id
       WHERE n.project_id = $1
     )
     SELECT b.id, b.pms_id, a.id AS activity_id FROM branch b LEFT JOIN wbs_activity a ON a.node_id = b.id`,
    [projectId, [...selected]]);
  return {
    pmsIds: new Set([...plans.map((p) => p.id), ...branches.map((b) => b.pms_id)]),
    whole: new Set(plans.map((p) => p.id)),
    nodes: new Set(branches.map((b) => b.id)),
    activities: new Set(branches.map((b) => b.activity_id).filter(Boolean)),
  };
}

const targetQueries = {
  version: "SELECT pms_id FROM eps_version WHERE id = $1 AND project_id = $2 FOR SHARE",
  node: "SELECT pms_id, id AS node_id FROM wbs_node WHERE id = $1 AND project_id = $2 FOR SHARE",
  activity: `SELECT n.pms_id, a.id AS activity_id FROM wbs_activity a JOIN wbs_node n ON n.id = a.node_id
             WHERE a.id = $1 AND a.project_id = $2 FOR SHARE OF a, n`,
  plan: `SELECT v.pms_id, x.activity_id FROM activity_plan x JOIN eps_version v ON v.id = x.version_id
         WHERE x.id = $1 AND x.project_id = $2 FOR SHARE OF x, v`,
  requirement: `SELECT v.pms_id, x.activity_id, x.pred_activity_id AS second_activity_id FROM activity_requirement x JOIN eps_version v ON v.id = x.version_id
                WHERE x.id = $1 AND x.project_id = $2 FOR SHARE OF x, v`,
  comment: `SELECT v.pms_id, x.activity_id FROM activity_comment x JOIN eps_version v ON v.id = x.version_id
            WHERE x.id = $1 AND x.project_id = $2 FOR SHARE OF x, v`,
  relation: `SELECT n.pms_id, r.pred_id AS activity_id, r.succ_id AS second_activity_id FROM activity_relation r JOIN wbs_activity a ON a.id = r.pred_id
             JOIN wbs_node n ON n.id = a.node_id WHERE r.id = $1 AND r.project_id = $2 FOR SHARE OF r, a, n`,
  role: `SELECT n.pms_id, r.activity_id FROM activity_role r JOIN wbs_activity a ON a.id = r.activity_id
         JOIN wbs_node n ON n.id = a.node_id WHERE r.id = $1 AND r.project_id = $2 FOR SHARE OF r, a, n`,
  delay: `SELECT n.pms_id, r.activity_id FROM activity_delay r JOIN wbs_activity a ON a.id = r.activity_id
          JOIN wbs_node n ON n.id = a.node_id WHERE r.id = $1 AND r.project_id = $2 FOR SHARE OF r, a, n`,
  rule: "SELECT pms_id, activity_id, node_id FROM scope_rule WHERE id = $1 AND project_id = $2 FOR SHARE",
};

/** A blank target list is reserved for shared operations. */
export async function assertPmsTargets(db, projectId, scope, targets, { whole = false } = {}) {
  if (!scope) return;
  const present = targets.filter(([, id]) => id);
  if (!present.length) throw denied();
  const pmsIds = new Set();
  for (const [kind, id] of present) {
    const t = kind === "pms" ? { pms_id: id } : (await db.query(targetQueries[kind], [id, projectId])).rows[0];
    if (scope.whole.has(t?.pms_id)) { pmsIds.add(t.pms_id); continue; }
    if (whole || !scope.pmsIds.has(t?.pms_id)) throw denied();
    if (t.node_id && !scope.nodes.has(t.node_id)) throw denied();
    if (t.activity_id && !scope.activities.has(t.activity_id)) throw denied();
    if (t.second_activity_id && !scope.activities.has(t.second_activity_id)) throw denied();
    pmsIds.add(t.pms_id);
  }
  return pmsIds;
}

export async function assertPmsContractScope(db, { projectId, contractId, scope }) {
  if (!scope) return;
  const { rows } = await db.query(
    "SELECT 1 FROM eps_pms WHERE project_id = $1 AND contract_id = $2 AND id = ANY($3::uuid[]) LIMIT 1",
    [projectId, contractId, [...scope.pmsIds]]);
  if (!rows.length) throw denied();
}

export function visibleActivity(scope, pmsId, activityId) {
  return !scope || scope.whole.has(pmsId) || scope.activities.has(activityId);
}
export async function progressActivityOf(db, { projectId, reportId, rowId }) {
  const { rows: [version] } = await db.query(
    `SELECT v.content FROM report_version v JOIN report r ON r.id = v.report_id
      WHERE r.id = $1 AND r.project_id = $2 ORDER BY v.version_no DESC LIMIT 1`, [reportId, projectId]);
  const line = version?.content?.activities?.find((row) => row.id === rowId);
  const activityId = line && effective(line).activityId;
  if (!activityId) throw denied();
  return activityId;
}

export async function transferRights(db, { projectId, userId, contractId, form, role }) {
  if (["admin", "developer"].includes(role)) return { import: true, export: true };
  const { rows } = await db.query(
    `SELECT CASE WHEN d.active AND dm.active AND appointment_active(dm.appointment_id) AND (NOT dm.temporary OR $4::date BETWEEN dm.starts_on AND dm.ends_on)
       THEN ARRAY(SELECT p FROM unnest(d.permissions) p WHERE dm.permissions IS NULL OR p = ANY(dm.permissions))
       ELSE '{}'::text[] END AS permissions
       FROM duty_member dm JOIN duty d ON d.id = dm.duty_id LEFT JOIN contract_role r ON r.id = d.role_id
      WHERE dm.project_id = $1 AND dm.user_id = $2 AND (r.contract_id IS NULL OR r.contract_id = $3)
        AND (d.planning_forms ? $5 OR (d.planning_forms = '{}'::jsonb AND
          (cardinality(d.pms_scope) > 0 OR r.contract_id IS NOT NULL OR d.permissions && ARRAY['import', 'export'])))`,
    [projectId, userId, contractId, latestToday(), form]);
  return {
    import: !rows.length || rows.some((duty) => duty.permissions.includes("import")),
    export: !rows.length || rows.some((duty) => duty.permissions.includes("export")),
  };
}

export async function assertImport(db, context) {
  if (!(await transferRights(db, context)).import) {
    throw Object.assign(new Error("وظیفهٔ شما مجوز ورود فایل ندارد."), { status: 403, code: "IMPORT_FORBIDDEN" });
  }
}
