/**
 * Duties and the workflow tree (migration 079; owner's requirements of
 * 2026-10-18, items 1–3 — docs/digital-epc/12-owner-requirements.md).
 *
 *   duty         a post in the project with the access it carries, and who
 *                holds it now
 *   workflow     a node of the tree: with stages it is a workflow, without
 *                it is a folder; a form follows one workflow, and one
 *                workflow may serve several forms
 *   page         a numbered, named page of a workflow and the parts of the
 *                form it holds
 *   group duty   a duty in a review group: its rights there, its days to
 *                review, the pages it reaches and the tree rows it may change
 *
 * The rules a report follows are lib/reports/workflow.mjs. Call inside
 * `withProject`.
 */
import { DUTY_PLANNING_FORMS } from "../../eps/duty-forms.mjs";
import { PERMISSIONS, RETIRED_PERMISSIONS } from "../../reports/workflow.mjs";
import { cleanHeaderFields, cleanSubforms } from "../../reports/forms.mjs";

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_INPUT" });
const forbidden = (m) => Object.assign(new Error(m), { status: 403, code: "FORBIDDEN" });
const duplicate = (m) => Object.assign(new Error(m), { status: 409, code: "DUPLICATE" });
const notFound = (w) => Object.assign(new Error(`${w} not found`), { status: 404 });
const blank = (v) => { const s = String(v ?? "").trim(); return s || null; };
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

/** Rights as the workflow knows them: known, at least one, the retired ones dropped. */
export function cleanPermissions(list) {
  const perms = [...new Set(list || [])].filter((p) => !RETIRED_PERMISSIONS.includes(p));
  const unknown = perms.filter((p) => !PERMISSIONS[p]);
  if (unknown.length) throw bad(`دسترسی ناشناخته: ${unknown.join("، ")}`);
  if (!perms.length) throw bad("دست‌کم یک دسترسی لازم است.");
  return perms;
}

/**
 * The parts of each kind of form a page may hold, by the form's code — the
 * contract daily report (CR), the earlier project daily report (DR) — and
 * `form` for a handover form. A page that names none holds them all.
 */
export const FORM_PARTS = {
  CR: { header: "سربرگ", narrative: "شرح کار", problems: "مشکلات", resources: "منابع", activities: "فعالیت‌های انجام‌شده", files: "عکس‌ها و پیوست‌ها" },
  DR: { manpower: "نیروی انسانی", equipment: "ماشین‌آلات", materials: "مصالح", work: "کار انجام‌شده", stoppages: "توقف‌ها", hse: "HSE روز" },
  form: { header: "سربرگ", rows: "ردیف‌ها" },
};

// ── duties ───────────────────────────────────────────────────────────────

// ── roles under a contract (owner's requirements 2026-10-22, item 1) ─────

/** The roles of every contract of the project (or a single contract when `contractId` is given), in order. */
export async function roles(db, { projectId, contractId = null }) {
  const { rows } = await db.query(
    `SELECT r.id, r.contract_id, r.stakeholder_id, r.parent_id, r.name, r.description, r.seq, k.contract_no, k.title AS contract_title
       FROM contract_role r JOIN contract k ON k.id = r.contract_id
      WHERE r.project_id = $1 AND ($2::uuid IS NULL OR r.contract_id = $2::uuid)
      ORDER BY k.contract_no, r.seq, r.name`, [projectId, contractId]);
  return rows.map((r) => ({ ...r, ownerContractId: r.contract_id, sourceType: "local", inherited: false }));
}

/** Serialize hierarchy changes per contract before checking the chain of parents. */
export async function saveRole(db, { projectId, id = null, contractId, name, description, seq = null, parentId, stakeholderId }) {

  const write = async (tx) => {
    const { rows: [k] } = await tx.query("SELECT id FROM contract WHERE id = $1 AND project_id = $2 FOR NO KEY UPDATE", [contractId, projectId]);
    if (!k) throw notFound("contract");
    const { rows: [current] } = id
      ? await tx.query("SELECT * FROM contract_role WHERE id = $1 AND project_id = $2 FOR UPDATE", [id, projectId])
      : { rows: [] };
    if (id && !current) throw notFound("role");
    if (current && current.contract_id !== contractId) {
      throw forbidden("نقش اشتراکی یا متعلق به قرارداد دیگر قابل ویرایش یا تغییر مالکیت نیست.");
    }
    const cleanName = name === undefined ? current?.name : blank(name);
    if (!cleanName) throw bad("نام نقش لازم است.");
    if (cleanName.length > 80) throw bad("نام نقش تا ۸۰ نویسه.");
    const cleanDescription = description === undefined ? current?.description ?? null : blank(description);
    const parent = parentId === undefined ? current?.parent_id ?? null : parentId || null;
    let party = stakeholderId === undefined ? current?.stakeholder_id || null : stakeholderId || null;
    if (party && !(await tx.query("SELECT 1 FROM contract_stakeholder WHERE id=$1 AND project_id=$2 AND contract_id=$3", [party,projectId,contractId])).rows.length) throw bad("ذی‌نفع باید از قرارداد جاری باشد.");
    if (parent) {
      const { rows: ancestry } = await tx.query(
        `WITH RECURSIVE ancestors AS (
           SELECT id, parent_id FROM contract_role WHERE id = $1 AND contract_id = $2 AND project_id = $3
           UNION
           SELECT r.id, r.parent_id FROM contract_role r JOIN ancestors a ON a.parent_id = r.id
             WHERE r.contract_id = $2 AND r.project_id = $3
         ) SELECT id FROM ancestors`, [parent, contractId, projectId]);
      const { rows: [parentRole] } = await tx.query("SELECT stakeholder_id FROM contract_role WHERE id=$1 AND contract_id=$2", [parent,contractId]);
      party = parentRole?.stakeholder_id || null;
      if (!ancestry.length) throw bad("گره پدر باید از همین قرارداد باشد.");
      if (ancestry.some((a) => a.id === id)) throw bad("نقش زیر خودش یا زیرمجموعه‌اش قرار نمی‌گیرد.");
    }
    const { rows: [dup] } = await tx.query(
      "SELECT 1 FROM contract_role WHERE contract_id = $1 AND name = $2 AND id IS DISTINCT FROM $3", [contractId, cleanName, id]);
    if (dup) throw bad(`نقش «${cleanName}» در این قرارداد هست.`);
    const order = seq ?? (current?.parent_id === parent ? current.seq : null) ??
      (await tx.query("SELECT COALESCE(max(seq), 0) + 1 AS n FROM contract_role WHERE contract_id = $1 AND parent_id IS NOT DISTINCT FROM $2", [contractId, parent])).rows[0].n;
    const { rows: [r] } = id
      ? await tx.query("UPDATE contract_role SET name = $3, description = $4, seq = $5, parent_id = $6, stakeholder_id=$7 WHERE id = $1 AND project_id = $2 RETURNING *",
        [id, projectId, cleanName, cleanDescription, order, parent, party])
      : await tx.query("INSERT INTO contract_role (project_id, contract_id, name, description, seq, parent_id, stakeholder_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *",
        [projectId, contractId, cleanName, cleanDescription, order, parent, party]);
    if (current && current.stakeholder_id !== party) {
      await tx.query(`WITH RECURSIVE children AS (
        SELECT id FROM contract_role WHERE parent_id=$1 AND contract_id=$2
        UNION SELECT r.id FROM contract_role r JOIN children c ON r.parent_id=c.id WHERE r.contract_id=$2
      ) UPDATE contract_role SET stakeholder_id=$3 WHERE id IN (SELECT id FROM children)`, [id,contractId,party]);
    }
    return r;
  };
  return db.inTransaction || !db.transaction ? write(db) : db.transaction(write);
}

/** A role that still gathers duties stays: its duties are moved or taken out of it first. */
export async function removeRole(db, { projectId, id, contractId = null }) {
  const { rows: [role] } = await db.query("SELECT id, contract_id FROM contract_role WHERE id = $1 AND project_id = $2", [id, projectId]);
  if (!role) throw notFound("role");
  if (contractId && role.contract_id !== contractId) {
    throw forbidden("نقش اشتراکی یا متعلق به قرارداد دیگر قابل حذف نیست.");
  }
  const { rows: [{ n }] } = await db.query("SELECT count(*)::int AS n FROM duty WHERE role_id = $1 AND project_id = $2", [id, projectId]);
  if (n) throw bad(`این نقش ${n} وظیفه دارد؛ اول وظیفه‌ها را به نقش دیگری ببرید یا از نقش بیرون بیاورید.`);
  const { rows: [child] } = await db.query("SELECT 1 FROM contract_role WHERE parent_id = $1 AND project_id = $2 LIMIT 1", [id, projectId]);
  if (child) throw bad("ابتدا نقش‌های زیرمجموعه را جابه‌جا یا حذف کنید.");
  const { rowCount } = await db.query("DELETE FROM contract_role WHERE id = $1 AND project_id = $2", [id, projectId]);
  if (!rowCount) throw notFound("role");
  await db.query("DELETE FROM structure_extension WHERE local_key = $1 AND project_id = $2 AND category = 'roles'", [id, projectId]);
}

/** Tree rows that a contract daily report can refer to. */
export async function scopeTrees(db, { projectId }) {
  const { rows: cats } = await db.query(
    `SELECT c.id, c.parent_id AS "parentId", c.tree, c.name, k.id AS "contractId", k.contract_no AS "group"
       FROM contract_category c JOIN contract k ON k.id = c.contract_id
      WHERE k.project_id = $1 ORDER BY k.contract_no, c.tree, c.name`, [projectId]);
  const { rows: resources } = await db.query(
    `SELECT r.id, r.category_id AS "parentId", r.name, k.id AS "contractId", k.contract_no AS "group"
       FROM contract_resource r JOIN contract k ON k.id = r.contract_id
      WHERE k.project_id = $1 ORDER BY k.contract_no, r.name`, [projectId]);
  const { rows: plans } = await db.query(
    `SELECT p.id, p.code || ' ' || p.title AS name, true AS "planningNode", k.id AS "contractId", k.contract_no AS "group"
       FROM eps_pms p JOIN contract k ON k.id = p.contract_id
      WHERE p.project_id = $1 ORDER BY k.contract_no, p.code`, [projectId]);
  const { rows: wbs } = await db.query(
    `SELECT n.id, COALESCE(n.parent_id, p.id) AS "parentId", n.code || ' ' || n.name AS name, true AS "planningNode", p.contract_id AS "contractId"
       FROM wbs_node n JOIN eps_pms p ON p.id = n.pms_id
      WHERE p.project_id = $1 ORDER BY n.code`, [projectId]);
  const { rows: activities } = await db.query(
    `SELECT a.id, n.id AS "parentId", a.code || ' ' || a.name AS name, p.contract_id AS "contractId"
       FROM wbs_activity a JOIN wbs_node n ON n.id = a.node_id JOIN eps_pms p ON p.id = n.pms_id
      WHERE p.project_id = $1 ORDER BY a.code`, [projectId]);
  return {
    narrative: cats.filter((c) => c.tree === "narrative"),
    resource: [...cats.filter((c) => c.tree === "resource"), ...resources],
    work_group: cats.filter((c) => c.tree === "work_group"),
    wbs: [...plans, ...wbs, ...activities],
  };
}

export async function cleanFormRules(db, { projectId, contractId, rules }) {
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const isId = (id) => typeof id === "string" && uuid.test(id);
  if (!Array.isArray(rules) || rules.some((r) => !isId(r?.formId) || !Array.isArray(r.rows) || r.rows.some((id) => !isId(id)))) {
    throw bad("فرم‌ها و ردیف‌های وظیفه معتبر نیستند.");
  }
  if (!rules.length) return [];
  const ids = rules.map((r) => r.formId.toLowerCase());
  if (new Set(ids).size !== ids.length) throw bad("هر فرم را یک بار برای وظیفه انتخاب کنید.");
  const { rows: types } = await db.query(
    "SELECT id, code, form_contract_id FROM report_type WHERE project_id = $1 AND active AND id = ANY($2::uuid[])", [projectId, ids]);
  if (types.length !== ids.length) throw bad("فرم وظیفه باید از همین پروژه باشد.");
  if (types.some((t) => t.form_contract_id && t.form_contract_id !== contractId)) throw bad("فرم قراردادی باید از قرارداد نقش وظیفه باشد.");
  const scoped = rules.filter((r) => r.rows.length);
  if (scoped.some((r) => types.find((t) => t.id === r.formId.toLowerCase()).code !== "CR")) {
    throw bad("انتخاب ردیف برای فرم گزارش روزانهٔ قرارداد در دسترس است.");
  }
  if (scoped.length) {
    const trees = await scopeTrees(db, { projectId });
    const valid = new Set(Object.values(trees).flat().filter((n) => !contractId || n.contractId === contractId).map((n) => n.id));
    if (scoped.some((r) => r.rows.some((id) => !valid.has(id.toLowerCase())))) {
      throw bad("ردیف وظیفه باید از همین پروژه و در صورت انتخاب نقش، از قرارداد همان نقش باشد.");
    }
  }
  return rules.map((r) => ({ formId: r.formId.toLowerCase(), rows: [...new Set(r.rows.map((id) => id.toLowerCase()))] }));
}

export async function cleanPlanningBranches(db, { projectId, contractId, rows }) {
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  if (!Array.isArray(rows) || rows.some((id) => typeof id !== "string" || !uuid.test(id))) {
    throw bad("محدودهٔ PMS معتبر نیست.");
  }
  const ids = [...new Set(rows.map((id) => id.toLowerCase()))];
  if (ids.length) {
    if (!contractId) throw bad("برای انتخاب PMS، وظیفه باید نقش قراردادی داشته باشد.");
    const { rows: matches } = await db.query(
      `SELECT p.id FROM eps_pms p WHERE p.project_id = $1 AND p.contract_id = $2 AND p.id = ANY($3::uuid[])
       UNION SELECT n.id FROM wbs_node n JOIN eps_pms p ON p.id = n.pms_id
        WHERE n.project_id = $1 AND p.contract_id = $2 AND n.id = ANY($3::uuid[])`, [projectId, contractId, ids]);
    if (matches.length !== ids.length) throw bad("PMS یا گرهٔ WBS باید از قرارداد همان نقش باشد.");
  }
  return ids;
}

export async function cleanPlanningForms(db, { projectId, contractId, forms }) {
  if (!forms || typeof forms !== "object" || Array.isArray(forms) || Object.keys(forms).some((key) => !DUTY_PLANNING_FORMS.includes(key))) {
    throw bad("فرم‌های محدودهٔ برنامه‌ریزی معتبر نیستند.");
  }
  if (Object.keys(forms).length && !contractId) throw bad("برای تعیین محدودهٔ فرم، وظیفه باید نقش قراردادی داشته باشد.");
  const rules = {};
  for (const [form, rows] of Object.entries(forms)) {
    rules[form] = await cleanPlanningBranches(db, { projectId, contractId, rows });
  }
  return rules;
}

/** Every duty of the project (or contract when `contractId` is given) with its role, who holds it and the groups it sits in. */
export async function duties(db, { projectId, contractId = null }) {
  const { rows } = await db.query(
    `SELECT d.*, r.name AS role_name, COALESCE(d.contract_id, r.contract_id) AS eff_contract_id, k.contract_no
       FROM duty d
       LEFT JOIN contract_role r ON r.id = d.role_id
       LEFT JOIN contract k ON k.id = COALESCE(d.contract_id, r.contract_id)
      WHERE d.project_id = $1
        AND ($2::uuid IS NULL OR COALESCE(d.contract_id, r.contract_id) IS NULL OR COALESCE(d.contract_id, r.contract_id) = $2::uuid)
      ORDER BY k.contract_no NULLS FIRST, r.seq NULLS FIRST, d.name`, [projectId, contractId]);
  const { rows: held } = await db.query(
    `SELECT dm.duty_id, dm.user_id, dm.appointment_id, dm.permissions, dm.active, dm.temporary, dm.starts_on::text, dm.ends_on::text, u.display_name, u.email
       FROM duty_member dm LEFT JOIN app_user u ON u.id = dm.user_id WHERE dm.project_id = $1 ORDER BY u.display_name`, [projectId]);
  const { rows: used } = await db.query(
    `SELECT gd.duty_id, w.name AS workflow, s.name AS stage, g.name AS grp FROM group_duty gd
       JOIN review_group g ON g.id = gd.group_id JOIN report_stage s ON s.id = g.stage_id JOIN workflow w ON w.id = s.workflow_id
      WHERE gd.project_id = $1 ORDER BY w.name, s.seq`, [projectId]);
  return rows.map((d) => ({
    id: d.id, code: d.code, name: d.name, description: d.description, permissions: d.permissions,
    tiles: d.tiles, formRules: d.form_rules, pmsScope: d.pms_scope, planningForms: d.planning_forms,
    active: d.active, roleId: d.role_id, roleName: d.role_name || null,
    contractId: d.eff_contract_id || null, ownerContractId: d.eff_contract_id || null,
    contractNo: d.contract_no || null, sourceType: "local", inherited: false,
    members: held.filter((h) => h.duty_id === d.id).map((h) => ({ userId: h.user_id, appointmentId: h.appointment_id, name: h.display_name || h.email,
      permissions: h.permissions || null, active: h.active, temporary: h.temporary, startsOn: h.starts_on, endsOn: h.ends_on })),
    usedIn: used.filter((u) => u.duty_id === d.id).map((u) => `${u.workflow} › ${u.stage} › ${u.grp}`),
  }));
}

export async function saveDuty(db, { projectId, id = null, contractId: requestedContractId = null, code = null, name, description = null, permissions = ["view"], roleId = null, active = null, formRules = undefined, pmsScope = undefined, planningForms = undefined, tiles = undefined }) {
  if (!blank(name)) throw bad("نام وظیفه لازم است.");
  const c = blank(code);
  if (c && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,23}$/.test(c)) throw bad("کد وظیفه: حروف و رقم لاتین، حداکثر ۲۴ نویسه.");
  const perms = cleanPermissions(permissions);
  let prior = null;
  if (id) {
    const { rows: [existing] } = await db.query(
      `SELECT d.*, COALESCE(d.contract_id, r.contract_id) AS owner_contract_id
         FROM duty d LEFT JOIN contract_role r ON r.id = d.role_id
        WHERE d.id = $1 AND d.project_id = $2`, [id, projectId]);
    if (!existing) throw notFound("duty");
    prior = existing;
    if (requestedContractId && prior.owner_contract_id && prior.owner_contract_id !== requestedContractId) {
      throw forbidden("وظیفهٔ اشتراکی یا متعلق به قرارداد دیگر قابل ویرایش نیست.");
    }
  }
  let roleContractId = null;
  if (roleId) {
    const { rows: [r] } = await db.query("SELECT contract_id FROM contract_role WHERE id = $1 AND project_id = $2", [roleId, projectId]);
    if (!r) throw notFound("role");
    roleContractId = r.contract_id;
    if (requestedContractId && roleContractId !== requestedContractId) {
      throw forbidden("نقش انتخاب‌شده متعلق به قرارداد جاری نیست.");
    }
    if (prior?.owner_contract_id && roleContractId !== prior.owner_contract_id) {
      throw forbidden("مالکیت قرارداد وظیفه قابل تغییر نیست.");
    }
  }
  const contractId = roleContractId || (prior ? prior.owner_contract_id : requestedContractId) || null;
  if (contractId) {
    const { rows: [ctr] } = await db.query("SELECT 1 FROM contract WHERE id = $1 AND project_id = $2", [contractId, projectId]);
    if (!ctr) throw notFound("contract");
  }
  const { rows: [dup] } = await db.query(
    `SELECT name FROM duty
      WHERE project_id = $1
        AND COALESCE(contract_id, $5::uuid) = COALESCE($6::uuid, $5::uuid)
        AND (name = $2 OR ($3::text IS NOT NULL AND code = $3))
        AND id IS DISTINCT FROM $4`,
    [projectId, blank(name), c, id, ZERO_UUID, contractId]);
  if (dup) throw bad(`وظیفهٔ «${dup.name}» با همین نام یا کد ثبت شده است.`);
  // Keep older callers' rules; changing the role revalidates its contract.
  if (prior && prior.role_id !== (roleId || null)) {
    if (formRules === undefined) formRules = prior.form_rules;
    if (pmsScope === undefined) pmsScope = prior.pms_scope;
    if (planningForms === undefined) planningForms = prior.planning_forms;
  }
  const rules = formRules === undefined ? null : JSON.stringify(await cleanFormRules(db, { projectId, contractId, rules: formRules }));
  const scopedPms = pmsScope === undefined ? null : await cleanPlanningBranches(db, { projectId, contractId, rows: pmsScope });
  const configuredForms = planningForms === undefined ? null : JSON.stringify(await cleanPlanningForms(db, { projectId, contractId, forms: planningForms }));
  const enabled = typeof active === "boolean" ? active : null;
  const { rows: [d] } = id
    ? await db.query(`UPDATE duty SET code = $3, name = $4, description = $5, permissions = $6, role_id = $7, contract_id = $8,
        active = COALESCE($9, active), form_rules = COALESCE($10::jsonb, form_rules), pms_scope = COALESCE($11::uuid[], pms_scope), planning_forms = COALESCE($12::jsonb, planning_forms), tiles = COALESCE($13::text[], tiles) WHERE id = $1 AND project_id = $2 RETURNING *`,
      [id, projectId, c, blank(name), blank(description), perms, roleId || null, contractId, enabled, rules, scopedPms, configuredForms, tiles ?? null])
    : await db.query(`INSERT INTO duty (project_id, code, name, description, permissions, role_id, contract_id, active, form_rules, pms_scope, planning_forms, tiles)
        VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8,true),COALESCE($9::jsonb,'[]'::jsonb),COALESCE($10::uuid[],'{}'),COALESCE($11::jsonb,'{}'),COALESCE($12::text[],'{}')) RETURNING *`,
      [projectId, c, blank(name), blank(description), perms, roleId || null, contractId, enabled, rules, scopedPms, configuredForms, tiles ?? null]);
  if (!d) throw notFound("duty");
  return d;
}

/** A duty that sits in a group is taken out of it first: the workflow would otherwise lose a signer without anyone deciding so. */
export async function removeDuty(db, { projectId, id, contractId = null }) {
  const { rows: [existing] } = await db.query(
    `SELECT d.id, COALESCE(d.contract_id, r.contract_id) AS owner_contract_id
       FROM duty d LEFT JOIN contract_role r ON r.id = d.role_id
      WHERE d.id = $1 AND d.project_id = $2`, [id, projectId]);
  if (!existing) throw notFound("duty");
  if (contractId && existing.owner_contract_id && existing.owner_contract_id !== contractId) {
    throw forbidden("وظیفهٔ اشتراکی یا متعلق به قرارداد دیگر قابل حذف نیست.");
  }
  const { rows: [{ n }] } = await db.query(
    `SELECT ((SELECT count(*)::int FROM group_duty WHERE duty_id = $1 AND project_id = $2)
           + (SELECT count(*)::int FROM shared_workflow_group_duty WHERE duty_id = $1 AND project_id = $2)) AS n`,
    [id, projectId]);
  if (n) throw bad(`این وظیفه در ${n} گروه گردش کار است؛ اول آن را از گروه‌ها بردارید.`);
  const { rowCount } = await db.query("DELETE FROM duty WHERE id = $1 AND project_id = $2", [id, projectId]);
  if (!rowCount) throw notFound("duty");
  await db.query("DELETE FROM structure_extension WHERE local_key = $1 AND project_id = $2 AND category = 'roles'", [id, projectId]);
}

/** Who holds a duty: the list replaces the one before. Every holder is a member of the project. */
export async function setDutyMembers(db, { projectId, dutyId, userIds = [], contractId = null }) {
  const ids = [...new Set(userIds.filter(Boolean))];
  const { rows: [d] } = await db.query(
    `SELECT d.id, COALESCE(d.contract_id, r.contract_id) AS owner_contract_id, r.stakeholder_id
       FROM duty d LEFT JOIN contract_role r ON r.id = d.role_id
      WHERE d.id = $1 AND d.project_id = $2`, [dutyId, projectId]);
  if (!d) throw notFound("duty");
  if (contractId && d.owner_contract_id && d.owner_contract_id !== contractId) {
    throw forbidden("تغییر مستقیم کاربران وظیفهٔ اشتراکی یا قرارداد دیگر مجاز نیست.");
  }
  if (d.stakeholder_id) throw bad("دارندگان وظیفه را بر اساس شماره حکم کارگزینی تخصیص دهید.");
  if (ids.length) {
    const { rows } = await db.query(
      "SELECT pm.user_id FROM project_member pm JOIN app_user u ON u.id = pm.user_id AND u.is_active WHERE pm.project_id = $1 AND pm.user_id = ANY($2::uuid[])",
      [projectId, ids]);
    if (rows.length !== ids.length) throw bad("هر کسی که وظیفه‌ای می‌گیرد باید کاربر فعال و عضو پروژه باشد.");
  }
  await db.query("DELETE FROM duty_member WHERE duty_id = $1 AND NOT (user_id = ANY($2::uuid[]))", [dutyId, ids]);
  for (const u of ids) {
    await db.query("INSERT INTO duty_member (project_id, duty_id, user_id) VALUES ($1,$2,$3) ON CONFLICT (duty_id, user_id) DO NOTHING", [projectId, dutyId, u]);
  }
  return ids.length;
}

/**
 * One holder of a duty, with their own access level (owner's requirements
 * 2026-10-22, item 1): `permissions` — of the rights the duty has in each
 * group, only these (null: all of them) — and, when `temporary`, the first
 * and last day the holding counts; both days are required then.
 */
export async function setDutyMember(db, { projectId, dutyId, userId, decree, permissions = null, temporary = false, startsOn = null, endsOn = null, active = null, contractId = null, mode = null }) {
  const { rows: [d] } = await db.query(`SELECT d.id, COALESCE(d.contract_id, r.contract_id) AS contract_id, s.company_id FROM duty d
    LEFT JOIN contract_role r ON r.id=d.role_id LEFT JOIN contract_stakeholder s ON s.id=r.stakeholder_id
    WHERE d.id=$1 AND d.project_id=$2`, [dutyId,projectId]);
  if (!d) throw notFound("duty");
  if (contractId && d.contract_id && d.contract_id !== contractId) {
    throw forbidden("تغییر مستقیم کاربران وظیفهٔ اشتراکی یا قرارداد دیگر مجاز نیست.");
  }
  const { rows: [userRow] } = await db.query("SELECT is_active FROM app_user WHERE id = $1", [userId]);
  if (!userRow?.is_active) throw bad("کاربر غیرفعال قابل تخصیص به وظیفه نیست.");
  if (mode === "add") {
    const { rows: [dupHolder] } = await db.query("SELECT 1 FROM duty_member WHERE duty_id = $1 AND user_id = $2", [dutyId, userId]);
    if (dupHolder) throw duplicate("این کاربر قبلاً به این وظیفه تخصیص داده شده است.");
  }
  let appointment = null;
  if (decree != null || d.company_id) {
    const { rows: [holder] } = await db.query(`SELECT m.id FROM contract_member m JOIN app_user u ON u.id=m.user_id AND u.is_active
      WHERE m.project_id=$1 AND m.contract_id=$2 AND m.decree=$3 AND m.user_id=$4
        AND ($5::uuid IS NULL OR u.company_id=$5) AND m.status='active' AND appointment_active(m.id)`, [projectId,d.contract_id,decree || null,userId,d.company_id]);
    if (!holder) throw bad("شماره حکم فعال به این کاربر، شرکت و قرارداد تعلق ندارد.");
    appointment = holder.id;
  } else if (d.contract_id) {
    const { rows: [hasMembers] } = await db.query("SELECT 1 FROM contract_member WHERE project_id = $1 AND contract_id = $2 LIMIT 1", [projectId, d.contract_id]);
    if (hasMembers) {
      const { rows: [holder] } = await db.query(
        `SELECT m.id FROM contract_member m JOIN app_user u ON u.id = m.user_id AND u.is_active
          WHERE m.project_id = $1 AND m.contract_id = $2 AND m.user_id = $3 AND m.status = 'active' AND appointment_active(m.id)
          ORDER BY (m.decree IS NOT NULL) DESC, m.created_at DESC LIMIT 1`,
        [projectId, d.contract_id, userId]);
      if (!holder) throw bad("فقط کاربران فعال و عضو قرارداد جاری قابل تخصیص هستند.");
      appointment = holder.id;
    }
  }
  const { rows: [m] } = await db.query("SELECT 1 FROM project_member WHERE project_id = $1 AND user_id = $2", [projectId, userId]);
  if (!m) throw bad("هر کسی که وظیفه‌ای می‌گیرد باید عضو پروژه باشد.");
  const perms = permissions == null ? null : cleanPermissions(permissions);
  const temp = temporary === true;
  const day = (v, what) => { const x = blank(v); if (!x) return null; if (!/^\d{4}-\d{2}-\d{2}$/.test(x)) throw bad(`${what}: تاریخ به شکل YYYY-MM-DD.`); return x; };
  const [from, to] = [day(startsOn, "شروع دسترسی"), day(endsOn, "پایان دسترسی")];
  if (temp && (!from || !to)) throw bad("دسترسی موقت تاریخ شروع و پایان لازم دارد.");
  if (temp && to < from) throw bad("پایان دسترسی موقت پیش از شروع آن است.");
  await db.query(
    `INSERT INTO duty_member (project_id, duty_id, user_id, permissions, temporary, starts_on, ends_on, active, appointment_id) VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8,true),$9)
     ON CONFLICT (duty_id, user_id) DO UPDATE SET permissions = EXCLUDED.permissions, temporary = EXCLUDED.temporary,
       starts_on = EXCLUDED.starts_on, ends_on = EXCLUDED.ends_on, active = COALESCE($8,duty_member.active), appointment_id=COALESCE($9,duty_member.appointment_id)`,
    [projectId, dutyId, userId, perms, temp, temp ? from : null, temp ? to : null, typeof active === "boolean" ? active : null,appointment]);
}

export async function removeDutyMember(db, { projectId, dutyId, userId, contractId = null }) {
  if (contractId) {
    const { rows: [d] } = await db.query(
      `SELECT COALESCE(d.contract_id, r.contract_id) AS owner_contract_id
         FROM duty d LEFT JOIN contract_role r ON r.id = d.role_id
        WHERE d.id = $1 AND d.project_id = $2`, [dutyId, projectId]);
    if (d?.owner_contract_id && d.owner_contract_id !== contractId) {
      throw forbidden("تغییر مستقیم کاربران وظیفهٔ اشتراکی یا قرارداد دیگر مجاز نیست.");
    }
  }
  const { rowCount } = await db.query("DELETE FROM duty_member WHERE duty_id = $1 AND user_id = $2 AND project_id = $3", [dutyId, userId, projectId]);
  if (!rowCount) throw notFound("holder");
}

// ── the workflow tree ────────────────────────────────────────────────────

const SUBFORM_KEYS = ["details", "stages", "pages", "headers"];
const cleanSubformOrder = (order) => {
  const raw = Array.isArray(order) ? order.map(String) : [];
  const valid = raw.filter((k, i) => SUBFORM_KEYS.includes(k) && raw.indexOf(k) === i);
  for (const k of SUBFORM_KEYS) if (!valid.includes(k)) valid.push(k);
  return valid;
};

/** Every node of the tree, flat, each with its stage count, its pages and the forms that follow it. */
export async function workflowTree(db, { projectId, contractId = null }) {
  const { rows } = await db.query(
    `SELECT w.*, k.contract_no, k.title AS contract_title,
            (SELECT count(*)::int FROM report_stage s WHERE s.workflow_id = w.id) AS stages
       FROM workflow w LEFT JOIN contract k ON k.id = w.contract_id
      WHERE w.project_id = $1
        AND ($2::uuid IS NULL OR w.contract_id IS NULL OR w.contract_id = $2::uuid)
      ORDER BY w.seq, w.name`, [projectId, contractId]);
  const { rows: forms } = await db.query(
    `SELECT t.id, t.code, t.name, t.workflow_id, (SELECT count(*)::int FROM report r WHERE r.report_type_id = t.id) AS reports
       FROM report_type t WHERE t.project_id = $1 AND t.workflow_id IS NOT NULL ORDER BY t.code`, [projectId]);
  return rows.map((w) => ({ id: w.id, parentId: w.parent_id, contractId: w.contract_id || null, contractNo: w.contract_no || null, contractTitle: w.contract_title || null,
    code: w.code, name: w.name, description: w.description, seq: w.seq, active: w.active !== false,
    docNo: w.doc_no || null, revisionNo: w.revision_no || null,
    revisionDate: w.revision_date ? String(w.revision_date).slice(0, 10) : null,
    requesterName: w.requester_name || null,
    headerFields: Array.isArray(w.header_fields) ? w.header_fields : [],
    subforms: Array.isArray(w.subforms) ? w.subforms : [],
    subformOrder: cleanSubformOrder(w.subform_order),
    coverEnabled: !!w.cover_enabled,
    stages: w.stages, forms: forms.filter((f) => f.workflow_id === w.id).map((f) => ({ id: f.id, code: f.code, name: f.name, reports: f.reports })) }));
}

export async function saveWorkflowHeaders(db, { projectId, workflowId, headerFields = [], subforms = undefined, coverEnabled = undefined }) {
  const { header, problems } = cleanHeaderFields(headerFields);
  if (problems.length) throw bad(problems.join(" "));
  let nextSubforms = null;
  if (subforms !== undefined) {
    const sf = cleanSubforms(subforms);
    if (sf.problems.length) throw bad(sf.problems.join(" "));
    nextSubforms = JSON.stringify(sf.subforms);
  }
  const { rows: [cur] } = await db.query("SELECT id, cover_enabled FROM workflow WHERE id = $1 AND project_id = $2", [workflowId, projectId]);
  if (!cur) throw notFound("workflow");
  const cover = typeof coverEnabled === "boolean" ? coverEnabled : !!cur.cover_enabled;
  const { rows: [w] } = await db.query(
    `UPDATE workflow
        SET header_fields = $3::jsonb,
            cover_enabled = $4,
            subforms = COALESCE($5::jsonb, subforms)
      WHERE id = $1 AND project_id = $2
      RETURNING *`,
    [workflowId, projectId, JSON.stringify(header), cover, nextSubforms]);
  return w;
}

function applyListDelta(current, delta) {
  if (!delta) return current;
  const removed = new Set(Array.isArray(delta.removed) ? delta.removed : []);
  const added = Array.isArray(delta.added) ? delta.added : [];
  const base = (Array.isArray(current) ? current : []).filter((x) => !removed.has(x));
  for (const x of added) if (!base.includes(x)) base.push(x);
  return base;
}

function applyPlanningFormsDelta(current, delta) {
  if (!delta) return current;
  const next = { ...(current && typeof current === "object" ? current : {}) };
  for (const k of delta.removedKeys || []) delete next[k];
  for (const k of delta.addedKeys || []) if (!Object.hasOwn(next, k)) next[k] = [];
  for (const [k, d] of Object.entries(delta.perKey || {})) {
    if (Object.hasOwn(next, k)) next[k] = applyListDelta(next[k], d);
  }
  return next;
}

function applyFormRulesDelta(current, delta) {
  if (!delta) return current;
  const removedIds = new Set(delta.removed || []);
  const next = (Array.isArray(current) ? current : []).filter((r) => !removedIds.has(r.formId));
  for (const rule of delta.added || []) {
    const idx = next.findIndex((r) => r.formId === rule.formId);
    if (idx >= 0) next[idx] = rule;
    else next.push(rule);
  }
  return next;
}

/**
 * Propagate ONLY the changed access delta of a duty to every workflow group
 * where that duty is attached, preserving workflow-specific overrides.
 */
export async function syncDutyDeltaToWorkflows(db, { projectId, dutyId, delta = {} }) {
  const { rows: [duty] } = await db.query("SELECT * FROM duty WHERE id = $1 AND project_id = $2", [dutyId, projectId]);
  if (!duty) throw notFound("duty");
  let updatedCount = 0;

  const updateTable = async (table) => {
    const { rows } = await db.query(`SELECT * FROM ${table} WHERE project_id = $1 AND duty_id = $2`, [projectId, dutyId]);
    for (const row of rows) {
      let nextPerms = row.permissions;
      if (delta.permissions && (delta.permissions.added?.length || delta.permissions.removed?.length)) {
        const merged = applyListDelta(row.permissions || duty.permissions || ["view"], delta.permissions);
        nextPerms = cleanPermissions(merged.length ? merged : ["view"]);
      }
      const nextTiles = row.tiles != null && delta.tiles
        ? applyListDelta(row.tiles, delta.tiles)
        : row.tiles;
      const nextPmsScope = row.pms_scope != null && delta.pmsScope
        ? applyListDelta(row.pms_scope, delta.pmsScope)
        : row.pms_scope;
      const nextPlanningForms = row.planning_forms != null && delta.planningForms
        ? applyPlanningFormsDelta(row.planning_forms, delta.planningForms)
        : row.planning_forms;
      const nextFormRules = row.form_rules != null && delta.formRules
        ? applyFormRulesDelta(row.form_rules, delta.formRules)
        : row.form_rules;

      await db.query(
        `UPDATE ${table}
            SET permissions = $3,
                tiles = $4,
                pms_scope = $5,
                planning_forms = $6::jsonb,
                form_rules = $7::jsonb
          WHERE id = $1 AND project_id = $2`,
        [
          row.id,
          projectId,
          nextPerms,
          nextTiles,
          nextPmsScope,
          nextPlanningForms == null ? null : JSON.stringify(nextPlanningForms),
          nextFormRules == null ? null : JSON.stringify(nextFormRules),
        ]);
      updatedCount += 1;
    }
  };

  await updateTable("group_duty");
  await updateTable("shared_workflow_group_duty");
  return { updatedCount };
}

export async function saveWorkflowSubformOrder(db, { projectId, workflowId, subformOrder }) {
  const cleaned = cleanSubformOrder(subformOrder);
  const { rows: [w] } = await db.query(
    "UPDATE workflow SET subform_order = $3::jsonb WHERE id = $1 AND project_id = $2 RETURNING *",
    [workflowId, projectId, JSON.stringify(cleaned)]);
  if (!w) throw notFound("workflow");
  return w;
}

export async function assertWorkflowEditable(db, { projectId, contractId = null, workflowId = null, stageId = null, groupId = null, pageId = null }) {
  if (!contractId) return;
  const lookup = workflowId ? ["SELECT contract_id FROM workflow WHERE id = $1 AND project_id = $2", workflowId]
    : stageId ? ["SELECT w.contract_id FROM report_stage s JOIN workflow w ON w.id = s.workflow_id WHERE s.id = $1 AND s.project_id = $2", stageId]
      : groupId ? ["SELECT w.contract_id FROM review_group g JOIN report_stage s ON s.id = g.stage_id JOIN workflow w ON w.id = s.workflow_id WHERE g.id = $1 AND g.project_id = $2", groupId]
        : pageId ? ["SELECT w.contract_id FROM workflow_page p JOIN workflow w ON w.id = p.workflow_id WHERE p.id = $1 AND p.project_id = $2", pageId] : null;
  if (!lookup) return;
  const { rows: [row] } = await db.query(lookup[0], [lookup[1], projectId]);
  if (row?.contract_id && row.contract_id !== contractId) {
    throw Object.assign(new Error("فقط گردش کارهای مربوط به قرارداد جاری قابل ویرایش هستند."), { status: 403, code: "FORBIDDEN" });
  }
}

/** Add a node, or rename or move one. A move under itself or its own branch is refused. */
export async function saveWorkflow(db, { projectId, id = null, parentId = null, code = null, name, description = null, seq = 1, contractId = null, active = undefined, docNo = undefined, revisionNo = undefined, revisionDate = undefined, requesterName = undefined }) {
  if (!blank(name)) throw bad("نام گردش کار لازم است.");
  const c = blank(code);
  if (c && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,23}$/.test(c)) throw bad("کد گردش کار: حروف و رقم لاتین، حداکثر ۲۴ نویسه.");
  if (c) {
    const { rows: [dup] } = await db.query("SELECT name FROM workflow WHERE project_id = $1 AND code = $2 AND id IS DISTINCT FROM $3", [projectId, c, id]);
    if (dup) throw bad(`کد ${c} برای گردش کار «${dup.name}» ثبت شده است.`);
  }
  if (contractId) {
    const { rows: [ctr] } = await db.query("SELECT id FROM contract WHERE id = $1 AND project_id = $2", [contractId, projectId]);
    if (!ctr) throw notFound("contract");
  }
  let current = null;
  if (id) {
    ({ rows: [current] } = await db.query("SELECT * FROM workflow WHERE id = $1 AND project_id = $2", [id, projectId]));
    if (!current) throw notFound("workflow");
    if (contractId && current.contract_id && current.contract_id !== contractId) {
      throw Object.assign(new Error("فقط گردش کارهای مربوط به قرارداد جاری قابل ویرایش هستند."), { status: 403, code: "FORBIDDEN" });
    }
  }
  let targetContract = id ? (current.contract_id || null) : (contractId || null);
  const nextActive = typeof active === "boolean" ? active : (current ? current.active !== false : true);
  if (parentId) {
    const { rows: [p] } = await db.query("SELECT id, contract_id FROM workflow WHERE id = $1 AND project_id = $2", [parentId, projectId]);
    if (!p) throw notFound("parent workflow");
    if (!id && !targetContract && p.contract_id) targetContract = p.contract_id;
    if (p.contract_id && targetContract && p.contract_id !== targetContract) throw bad("گره پدر باید از همین قرارداد باشد.");
    if (id) {
      const { rows: [loop] } = await db.query(
        `WITH RECURSIVE up AS (SELECT id, parent_id FROM workflow WHERE id = $1
                               UNION ALL SELECT w.id, w.parent_id FROM workflow w JOIN up ON w.id = up.parent_id)
         SELECT 1 FROM up WHERE id = $2`, [parentId, id]);
      if (loop) throw bad("گره زیر خودش یا زیر شاخهٔ خودش نمی‌رود.");
    }
  }
  const nextDocNo = docNo === undefined ? (current?.doc_no || null) : blank(docNo);
  const nextRevNo = revisionNo === undefined ? (current?.revision_no || null) : blank(revisionNo);
  const nextRevDate = revisionDate === undefined ? (current?.revision_date || null) : (blank(revisionDate) || null);
  const nextRequester = requesterName === undefined ? (current?.requester_name || null) : blank(requesterName);
  const { rows: [w] } = id
    ? await db.query(
      `UPDATE workflow SET parent_id = $3, code = $4, name = $5, description = $6, seq = $7, active = $8,
         doc_no = $9, revision_no = $10, revision_date = $11, requester_name = $12
        WHERE id = $1 AND project_id = $2 RETURNING *`,
      [id, projectId, parentId, c, blank(name), blank(description), Number(seq) || 1, nextActive, nextDocNo, nextRevNo, nextRevDate, nextRequester])
    : await db.query(
      `INSERT INTO workflow (project_id, parent_id, code, name, description, seq, contract_id, active, doc_no, revision_no, revision_date, requester_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [projectId, parentId, c, blank(name), blank(description), Number(seq) || 1, targetContract, nextActive, nextDocNo, nextRevNo, nextRevDate, nextRequester]);
  if (!w) throw notFound("workflow");
  return w;
}

/** Only a node no form follows and nothing hangs under; its stages, groups and pages go with it. */
export async function removeWorkflow(db, { projectId, id }) {
  const { rows: [{ kids, forms }] } = await db.query(
    `SELECT (SELECT count(*)::int FROM workflow WHERE parent_id = $1) AS kids,
            (SELECT count(*)::int FROM report_type WHERE workflow_id = $1) AS forms`, [id]);
  if (kids) throw bad("زیر این گره گره‌های دیگری هست؛ اول آن‌ها را جابه‌جا یا حذف کنید.");
  if (forms) throw bad(`${forms} فرم از این گردش کار پیروی می‌کند؛ اول گردش کار آن‌ها را عوض کنید.`);
  const { rowCount } = await db.query("DELETE FROM workflow WHERE id = $1 AND project_id = $2", [id, projectId]);
  if (!rowCount) throw notFound("workflow");
}

/**
 * The workflow a form follows. Changed only while the form has no report: a
 * report's history names stages by their order and signatures by their
 * group, and that has to keep meaning the same thing.
 */
export async function attachWorkflow(db, { projectId, reportTypeId, workflowId }) {
  const { rows: [t] } = await db.query(
    "SELECT t.*, (SELECT count(*)::int FROM report r WHERE r.report_type_id = t.id) AS reports FROM report_type t WHERE t.id = $1 AND t.project_id = $2",
    [reportTypeId, projectId]);
  if (!t) throw notFound("report type");
  if (workflowId) {
    const { rows: [w] } = await db.query(
      "SELECT w.id, (SELECT count(*)::int FROM report_stage s WHERE s.workflow_id = w.id) AS stages FROM workflow w WHERE w.id = $1 AND w.project_id = $2",
      [workflowId, projectId]);
    if (!w) throw notFound("workflow");
    if (!w.stages) throw bad("این گره مرحله‌ای ندارد؛ اول مراحل گردش کار را بسازید.");
  }
  if ((t.workflow_id || null) === (workflowId || null)) return t;
  if (t.reports) throw bad(`با «${t.name}» ${t.reports} گزارش ثبت شده است؛ گردش کار آن عوض نمی‌شود (تاریخچهٔ گزارش‌ها به مراحل همین گردش کار بسته است).`);
  const { rows: [r] } = await db.query("UPDATE report_type SET workflow_id = $2 WHERE id = $1 RETURNING *", [t.id, workflowId || null]);
  return r;
}

// ── pages ────────────────────────────────────────────────────────────────

export async function savePage(db, { projectId, workflowId, id = null, pageNo, name, sections = [] }) {
  const no = Number(pageNo);
  if (!Number.isInteger(no) || no < 1) throw bad("شمارهٔ صفحه عدد صحیح مثبت است.");
  if (!blank(name)) throw bad("نام صفحه لازم است.");
  const secs = [...new Set((sections || []).map((x) => String(x).trim()).filter(Boolean))];
  const { rows: [dup] } = await db.query("SELECT name FROM workflow_page WHERE workflow_id = $1 AND page_no = $2 AND id IS DISTINCT FROM $3", [workflowId, no, id]);
  if (dup) throw bad(`صفحهٔ ${no} («${dup.name}») در این گردش کار هست.`);
  const { rows: [p] } = id
    ? await db.query("UPDATE workflow_page SET page_no = $3, name = $4, sections = $5 WHERE id = $1 AND project_id = $2 RETURNING *", [id, projectId, no, blank(name), secs])
    : await db.query("INSERT INTO workflow_page (project_id, workflow_id, page_no, name, sections) VALUES ($1,$2,$3,$4,$5) RETURNING *",
      [projectId, workflowId, no, blank(name), secs]);
  if (!p) throw notFound("page");
  return p;
}

/** The page is taken out of every duty's reach with it. */
export async function removePage(db, { projectId, id }) {
  await db.query("UPDATE group_duty SET pages = array_remove(pages, $1::uuid) WHERE project_id = $2 AND $1::uuid = ANY(pages)", [id, projectId]);
  const { rowCount } = await db.query("DELETE FROM workflow_page WHERE id = $1 AND project_id = $2", [id, projectId]);
  if (!rowCount) throw notFound("page");
}

// ── a duty in a group ────────────────────────────────────────────────────

/**
 * Put a duty in a review group, or change what it may do there: its rights
 * (the duty's own when none are given), its days to review, the pages it
 * reaches and the tree rows it may change. Pages must be the workflow's own.
 */
export async function setGroupDuty(db, { projectId, groupId, dutyId, permissions = null, reviewDays = null, pages = [], scope = [],
  tiles = undefined, formRules = undefined, planningForms = undefined, pmsScope = undefined, contractId = null }) {
  const { rows: [g] } = await db.query(
    `SELECT g.id, s.workflow_id, w.contract_id FROM review_group g
       JOIN report_stage s ON s.id = g.stage_id JOIN workflow w ON w.id = s.workflow_id
      WHERE g.id = $1 AND g.project_id = $2`, [groupId, projectId]);
  if (!g) throw notFound("group");
  const { rows: [d] } = await db.query(
    "SELECT d.*, r.contract_id AS role_contract_id FROM duty d LEFT JOIN contract_role r ON r.id = d.role_id WHERE d.id = $1 AND d.project_id = $2",
    [dutyId, projectId]);
  if (!d) throw notFound("duty");
  if (!d.active) throw bad("فقط وظیفهٔ فعال را می‌توان به گردش کار افزود.");
  const perms = cleanPermissions(permissions && permissions.length ? permissions : d.permissions);
  const days = reviewDays === null || reviewDays === undefined || reviewDays === "" ? null : Number(reviewDays);
  if (days !== null && (!Number.isInteger(days) || days < 1)) throw bad("مهلت بررسی تعداد روز است: عدد صحیح، دست‌کم ۱.");
  const pg = [...new Set((pages || []).filter(Boolean))];
  if (pg.length) {
    const { rows } = await db.query("SELECT id FROM workflow_page WHERE workflow_id = $1 AND id = ANY($2::uuid[])", [g.workflow_id, pg]);
    if (rows.length !== pg.length) throw bad("صفحه‌ها باید از همین گردش کار باشند.");
  }
  const sc = [...new Set((scope || []).map(String).filter(Boolean))];
  const effectiveContract = d.role_contract_id || g.contract_id || contractId || null;
  const setTiles = tiles !== undefined;
  const setForms = formRules !== undefined;
  const setPlan = planningForms !== undefined;
  const setPms = pmsScope !== undefined;
  const cleanedForms = !setForms || formRules === null ? null : JSON.stringify(await cleanFormRules(db, { projectId, contractId: effectiveContract, rules: formRules }));
  const cleanedPlan = !setPlan || planningForms === null ? null : JSON.stringify(await cleanPlanningForms(db, { projectId, contractId: effectiveContract, forms: planningForms }));
  const cleanedPms = !setPms || pmsScope === null ? null : await cleanPlanningBranches(db, { projectId, contractId: effectiveContract, rows: pmsScope });
  const { rows: [r] } = await db.query(
    `INSERT INTO group_duty (project_id, group_id, duty_id, permissions, review_days, pages, scope, tiles, form_rules, planning_forms, pms_scope)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$10::jsonb,$12::jsonb,$14::uuid[])
     ON CONFLICT (group_id, duty_id) DO UPDATE SET
       permissions = EXCLUDED.permissions, review_days = EXCLUDED.review_days,
       pages = EXCLUDED.pages, scope = EXCLUDED.scope,
       tiles = CASE WHEN $9 THEN EXCLUDED.tiles ELSE group_duty.tiles END,
       form_rules = CASE WHEN $11 THEN EXCLUDED.form_rules ELSE group_duty.form_rules END,
       planning_forms = CASE WHEN $13 THEN EXCLUDED.planning_forms ELSE group_duty.planning_forms END,
       pms_scope = CASE WHEN $15 THEN EXCLUDED.pms_scope ELSE group_duty.pms_scope END
     RETURNING *`,
    [projectId, groupId, dutyId, perms, days, pg, sc,
      setTiles ? tiles : null, setTiles, cleanedForms, setForms, cleanedPlan, setPlan, cleanedPms, setPms]);
  return r;
}

export async function removeGroupDuty(db, { projectId, groupId, dutyId }) {
  await db.query("DELETE FROM group_duty WHERE project_id = $1 AND group_id = $2 AND duty_id = $3", [projectId, groupId, dutyId]);
}

const REQUEST_STATUS_FA = { open: "در جریان", approved: "تأیید نهایی", cancelled: "لغو شده" };
const requestHref = (type, reportId) => (
  type.code === "CR" ? `/contract-reports?report=${reportId}`
  : type.code === "DR" ? `/daily-reports?report=${reportId}`
  : type.has_form ? `/forms/${encodeURIComponent(type.code)}?report=${reportId}`
  : null
);

/**
 * Created requests (reports) grouped by workflowId, with live stage/status and
 * decision + version flow history for displaying inside workflow views.
 */
export async function workflowRequests(db, { projectId, workflowIds = [], contractId = null }) {
  const uuidRe = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const ids = [...new Set((workflowIds || []).filter((id) => typeof id === "string" && uuidRe.test(id)))];
  if (!ids.length) return {};
  const { rows: reports } = await db.query(
    `SELECT r.id, r.report_no, r.report_date::text AS report_date, r.title, r.status, r.stage_seq, r.created_at,
            t.workflow_id, t.code AS type_code, t.name AS type_name, (t.form IS NOT NULL) AS has_form,
            COALESCE(r.contract_id, t.form_contract_id) AS eff_contract_id,
            k.contract_no,
            COALESCE(cu.display_name, cu.email) AS creator_name,
            st.name AS stage_name,
            (SELECT max(v.version_no)::int FROM report_version v WHERE v.report_id = r.id) AS version_no
       FROM report r
       JOIN report_type t ON t.id = r.report_type_id
       LEFT JOIN contract k ON k.id = COALESCE(r.contract_id, t.form_contract_id)
       LEFT JOIN app_user cu ON cu.id = r.created_by
       LEFT JOIN report_stage st ON st.workflow_id = t.workflow_id AND st.seq = r.stage_seq
      WHERE r.project_id = $1 AND t.workflow_id = ANY($2::uuid[])
        AND ($3::uuid IS NULL OR COALESCE(r.contract_id, t.form_contract_id) IS NULL OR COALESCE(r.contract_id, t.form_contract_id) = $3::uuid)
      ORDER BY r.created_at DESC, r.report_date DESC, r.report_no DESC`,
    [projectId, ids, contractId || null]);
  const out = Object.fromEntries(ids.map((id) => [id, []]));
  if (!reports.length) return out;

  const rids = reports.map((r) => r.id);
  const { rows: stages } = await db.query(
    "SELECT workflow_id, seq, name FROM report_stage WHERE workflow_id = ANY($1::uuid[])", [ids]);
  const stageMap = new Map(stages.map((s) => [`${s.workflow_id}:${s.seq}`, s.name]));

  const { rows: decisions } = await db.query(
    `SELECT d.report_id, d.stage_seq, d.action, d.version_no, d.comment, d.auto, d.at,
            COALESCE(u.display_name, u.email) AS by_name
       FROM report_decision d
       LEFT JOIN app_user u ON u.id = d.user_id
      WHERE d.report_id = ANY($1::uuid[])
      ORDER BY d.at, d.id`, [rids]);
  const { rows: versions } = await db.query(
    `SELECT v.report_id, v.version_no, v.stage_seq, v.edited_at,
            COALESCE(u.display_name, u.email) AS edited_by
       FROM report_version v
       LEFT JOIN app_user u ON u.id = v.edited_by
      WHERE v.report_id = ANY($1::uuid[])
      ORDER BY v.version_no`, [rids]);

  const decByReport = new Map();
  for (const d of decisions) {
    if (!decByReport.has(d.report_id)) decByReport.set(d.report_id, []);
    decByReport.get(d.report_id).push(d);
  }
  const verByReport = new Map();
  for (const v of versions) {
    if (!verByReport.has(v.report_id)) verByReport.set(v.report_id, []);
    verByReport.get(v.report_id).push(v);
  }

  for (const r of reports) {
    const sName = (seq) => stageMap.get(`${r.workflow_id}:${seq}`) || null;
    const item = {
      id: r.id,
      workflowId: r.workflow_id,
      reportNo: r.report_no,
      reportDate: r.report_date,
      title: r.title,
      typeCode: r.type_code,
      typeName: r.type_name,
      contractId: r.eff_contract_id || null,
      contractNo: r.contract_no || null,
      href: requestHref({ code: r.type_code, has_form: r.has_form }, r.id),
      status: r.status,
      statusFa: REQUEST_STATUS_FA[r.status] || r.status,
      stageSeq: r.stage_seq,
      stageName: r.stage_name || sName(r.stage_seq),
      versionNo: r.version_no || 1,
      createdBy: r.creator_name || "—",
      createdAt: r.created_at,
      decisions: (decByReport.get(r.id) || []).map((d) => ({
        stageSeq: d.stage_seq,
        stageName: sName(d.stage_seq),
        action: d.action,
        versionNo: d.version_no,
        by: d.by_name || null,
        comment: d.comment || null,
        auto: !!d.auto,
        at: d.at,
      })),
      versions: (verByReport.get(r.id) || []).map((v) => ({
        versionNo: v.version_no,
        stageSeq: v.stage_seq,
        stageName: sName(v.stage_seq),
        editedBy: v.edited_by || null,
        editedAt: v.edited_at,
      })),
    };
    (out[r.workflow_id] || (out[r.workflow_id] = [])).push(item);
  }
  return out;
}
