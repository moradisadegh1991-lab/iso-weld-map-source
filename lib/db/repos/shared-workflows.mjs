import { cleanPermissions, cleanFormRules, cleanPlanningBranches, cleanPlanningForms } from "./workflows.mjs";
import { localSharedDutyHolders } from "./structure-sharing.mjs";
import { activeContractMember } from "./users.mjs";

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_INPUT" });
const notFound = (w) => Object.assign(new Error(`${w} not found`), { status: 404 });
const blank = (v) => { const s = String(v ?? "").trim(); return s || null; };
const latestToday = () => new Date().toISOString().slice(0, 10);

async function assertSubscription(db, { projectId, contractId, stakeholderId }) {
  if (!contractId || !stakeholderId) throw bad("قرارداد و ذی‌نفع اشتراک لازم است.");
  const { rows: [sub] } = await db.query(
    `SELECT x.id, s.project_id AS source_project_id
       FROM structure_subscription x JOIN structure_source s ON s.id = x.source_id
      WHERE x.project_id = $1 AND x.contract_id = $2 AND x.stakeholder_id = $3`,
    [projectId, contractId, stakeholderId]);
  if (!sub) throw bad("اشتراک ساختار برای این ذی‌نفع در قرارداد جاری پیدا نشد.");
  return sub;
}

export async function saveSharedStage(db, { projectId, contractId, stakeholderId, sourceWorkflowId, seq, name }) {
  const sub = await assertSubscription(db, { projectId, contractId, stakeholderId });
  const n = Number(seq);
  if (!Number.isInteger(n) || n < 1) throw bad("شمارهٔ ترتیب مرحله باید عدد صحیح مثبت باشد.");
  if (!blank(name)) throw bad("نام مرحله لازم است.");
  const checkCollision = async (tx) => {
    await tx.query("SELECT set_config('app.project_id', $1, true)", [sub.source_project_id]);
    const { rows: [sharedDup] } = await tx.query(
      "SELECT id, name FROM report_stage WHERE workflow_id = $1 AND seq = $2",
      [sourceWorkflowId, n]);
    await tx.query("SELECT set_config('app.project_id', $1, true)", [projectId]);
    if (sharedDup) {
      throw bad(`شمارهٔ ترتیب ${n} قبلاً برای مرحلهٔ اشتراکی «${sharedDup.name}» ثبت شده است و قابل تداخل نیست.`);
    }
  };
  await (db.inTransaction || !db.transaction ? checkCollision(db) : db.transaction(checkCollision));
  const { rows: [row] } = await db.query(
    `INSERT INTO shared_workflow_stage (project_id, contract_id, stakeholder_id, source_workflow_id, seq, name)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (contract_id, stakeholder_id, source_workflow_id, seq) DO UPDATE SET name = EXCLUDED.name
     RETURNING *`,
    [projectId, contractId, stakeholderId, sourceWorkflowId, n, blank(name)]);
  return row;
}

export async function renameSharedNode(db, { projectId, kind, id, name }) {
  const title = blank(name);
  if (!title) throw bad("نام لازم است.");
  const sql = kind === "stage"
    ? "UPDATE shared_workflow_stage SET name = $3 WHERE id = $1 AND project_id = $2 RETURNING id, name"
    : "UPDATE shared_workflow_group SET name = $3 WHERE id = $1 AND project_id = $2 RETURNING id, name";
  const { rows: [row] } = await db.query(sql, [id, projectId, title]);
  if (!row) throw notFound(kind);
  return row;
}

export async function removeSharedStage(db, { projectId, stageId }) {
  const { rows: [st] } = await db.query(
    "SELECT * FROM shared_workflow_stage WHERE id = $1 AND project_id = $2",
    [stageId, projectId]);
  if (!st) throw notFound("stage");
  const { rows: [{ n }] } = await db.query(
    `SELECT count(*)::int AS n
       FROM report r
       JOIN report_type t ON t.id = r.report_type_id
      WHERE r.project_id = $1
        AND t.workflow_id = $2
        AND COALESCE(r.contract_id, t.form_contract_id) = $3
        AND (
          r.stage_seq = $4
          OR EXISTS (SELECT 1 FROM report_decision d WHERE d.report_id = r.id AND d.stage_seq = $4)
          OR EXISTS (SELECT 1 FROM report_version v WHERE v.report_id = r.id AND v.stage_seq = $4)
        )`,
    [projectId, st.source_workflow_id, st.contract_id, st.seq]);
  if (n) throw bad(`در این مرحله ${n} گزارش یا سابقه ثبت شده است؛ مرحلهٔ محلی حذف نمی‌شود. نام آن را می‌توان تغییر داد.`);
  const { rowCount } = await db.query("DELETE FROM shared_workflow_stage WHERE id = $1 AND project_id = $2", [stageId, projectId]);
  if (!rowCount) throw notFound("stage");
}

export async function setSharedStageApprover(db, { projectId, stageId, approverId = null, deputyId = null, approverDutyId = null, deputyDutyId = null }) {
  const { rows: [st] } = await db.query("SELECT * FROM shared_workflow_stage WHERE id = $1 AND project_id = $2", [stageId, projectId]);
  if (!st) throw notFound("stage");
  if (approverDutyId || deputyDutyId) {
    if (approverId || deputyId) throw bad("تأییدکننده را یا با نام شخص تعیین کنید یا با وظیفه، نه هر دو.");
    if (deputyDutyId && !approverDutyId) throw bad("جانشین بدون تأییدکنندهٔ نهایی معنا ندارد.");
    if (deputyDutyId && deputyDutyId === approverDutyId) throw bad("وظیفهٔ جانشین نمی‌تواند همان وظیفهٔ تأییدکننده باشد.");
    for (const [d, label] of [[approverDutyId, "وظیفهٔ تأییدکنندهٔ نهایی"], [deputyDutyId, "وظیفهٔ جانشین"]]) {
      if (!d) continue;
      const { rows: [m] } = await db.query(
        `SELECT 1 FROM shared_workflow_group_duty gd JOIN shared_workflow_group g ON g.id = gd.local_group_id
          JOIN duty d ON d.id = gd.duty_id AND d.active
         WHERE g.local_stage_id = $1 AND gd.duty_id = $2 AND 'sign' = ANY(gd.permissions)`, [stageId, d]);
      if (!m) throw bad(`${label} باید در یکی از گروه‌های همین مرحله با حق امضا باشد.`);
    }
    const { rows: [r] } = await db.query(
      "UPDATE shared_workflow_stage SET approver_id = NULL, deputy_id = NULL, approver_duty_id = $2, deputy_duty_id = $3 WHERE id = $1 RETURNING *",
      [stageId, approverDutyId, deputyDutyId]);
    return r;
  }
  if (deputyId && !approverId) throw bad("جانشین بدون تأییدکنندهٔ نهایی معنا ندارد.");
  if (deputyId && deputyId === approverId) throw bad("جانشین نمی‌تواند خود تأییدکنندهٔ نهایی باشد.");
  for (const [u, label] of [[approverId, "تأییدکنندهٔ نهایی"], [deputyId, "جانشین"]]) {
    if (!u) continue;
    const { rows: [m] } = await db.query(
      `SELECT 1 FROM shared_workflow_group_member m JOIN shared_workflow_group g ON g.id = m.local_group_id
        WHERE g.local_stage_id = $1 AND m.user_id = $2 AND 'sign' = ANY(m.permissions)
       UNION ALL
       SELECT 1 FROM shared_workflow_group_duty gd JOIN shared_workflow_group g ON g.id = gd.local_group_id
        JOIN duty_member dm ON dm.duty_id = gd.duty_id JOIN duty d ON d.id = gd.duty_id AND d.active
        JOIN app_user au ON au.id = dm.user_id AND au.is_active
        WHERE dm.active AND appointment_active(dm.appointment_id)
          AND (NOT dm.temporary OR $3::date BETWEEN dm.starts_on AND dm.ends_on)
          AND g.local_stage_id = $1 AND dm.user_id = $2 AND 'sign' = ANY(gd.permissions)
          AND (dm.permissions IS NULL OR 'sign' = ANY(dm.permissions))`, [stageId, u, latestToday()]);
    if (!m) throw bad(`${label} باید عضو یکی از گروه‌های همین مرحله با حق امضا باشد (خودش یا با وظیفه‌اش).`);
  }
  const { rows: [r] } = await db.query(
    "UPDATE shared_workflow_stage SET approver_id = $2, deputy_id = $3, approver_duty_id = NULL, deputy_duty_id = NULL WHERE id = $1 RETURNING *",
    [stageId, approverId, deputyId]);
  return r;
}

export async function setSharedStageColor(db, { projectId, stageId, color }) {
  if (!/^#[0-9a-fA-F]{6}$/.test(String(color || ""))) throw bad("رنگ باید به شکل ‎#rrggbb باشد.");
  const { rows: [r] } = await db.query(
    "UPDATE shared_workflow_stage SET change_color = $3 WHERE id = $1 AND project_id = $2 RETURNING *", [stageId, projectId, color]);
  if (!r) throw notFound("stage");
  return r;
}

export async function setSharedStageDeadline(db, { projectId, stageId, days = null, text = null }) {
  const d = days === "" || days == null ? null : Number(days);
  if (d != null && (!Number.isInteger(d) || d < 1 || d > 365)) throw bad("مهلت مرحله: عدد درست ۱ تا ۳۶۵ روز.");
  const tx = blank(text);
  if (d != null && !tx) throw bad("با تعیین مهلت، متنی که به جای امضا نشان داده می‌شود لازم است.");
  if (tx && tx.length > 200) throw bad("متن مهلت تا ۲۰۰ نویسه.");
  const { rows: [r] } = await db.query(
    "UPDATE shared_workflow_stage SET deadline_days = $3, deadline_text = $4 WHERE id = $1 AND project_id = $2 RETURNING *",
    [stageId, projectId, d, d == null ? null : tx]);
  if (!r) throw notFound("stage");
  return r;
}

export async function saveSharedGroup(db, { projectId, contractId, stakeholderId, sourceWorkflowId, sourceStageId = null, localStageId = null, seq, name, title = null, description = null }) {
  await assertSubscription(db, { projectId, contractId, stakeholderId });
  const n = Number(seq);
  if (!Number.isInteger(n) || n < 1) throw bad("اولویت گروه باید عدد صحیح مثبت باشد.");
  if (!blank(name)) throw bad("نام گروه لازم است.");
  if (Boolean(sourceStageId) === Boolean(localStageId)) throw bad("مرحلهٔ گروه مشخص نیست.");
  if (localStageId) {
    const { rows: [st] } = await db.query(
      "SELECT id FROM shared_workflow_stage WHERE id = $1 AND project_id = $2 AND contract_id = $3 AND stakeholder_id = $4 AND source_workflow_id = $5",
      [localStageId, projectId, contractId, stakeholderId, sourceWorkflowId]);
    if (!st) throw notFound("stage");
  }
  const sql = sourceStageId
    ? `INSERT INTO shared_workflow_group (project_id, contract_id, stakeholder_id, source_workflow_id, source_stage_id, seq, name, title, description)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (contract_id, stakeholder_id, source_stage_id, name) WHERE source_stage_id IS NOT NULL
       DO UPDATE SET seq = EXCLUDED.seq, title = EXCLUDED.title, description = EXCLUDED.description RETURNING *`
    : `INSERT INTO shared_workflow_group (project_id, contract_id, stakeholder_id, source_workflow_id, local_stage_id, seq, name, title, description)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (local_stage_id, name) WHERE local_stage_id IS NOT NULL
       DO UPDATE SET seq = EXCLUDED.seq, title = EXCLUDED.title, description = EXCLUDED.description RETURNING *`;
  const { rows: [g] } = await db.query(sql, [projectId, contractId, stakeholderId, sourceWorkflowId, sourceStageId || localStageId, n, blank(name), blank(title), blank(description)]);
  return g;
}

export async function removeSharedGroup(db, { projectId, groupId }) {
  const { rowCount } = await db.query("DELETE FROM shared_workflow_group WHERE id = $1 AND project_id = $2", [groupId, projectId]);
  if (!rowCount) throw notFound("group");
}

export async function setSharedGroupDuty(db, { projectId, contractId, stakeholderId, sourceWorkflowId, sourceGroupId = null, localGroupId = null,
  dutyId, permissions = null, reviewDays = null, pages = [], scope = [],
  tiles = undefined, formRules = undefined, planningForms = undefined, pmsScope = undefined }) {
  const sub = await assertSubscription(db, { projectId, contractId, stakeholderId });
  if (Boolean(sourceGroupId) === Boolean(localGroupId)) throw bad("گروه مقصد مشخص نیست.");
  if (localGroupId) {
    const { rows: [g] } = await db.query(
      "SELECT id FROM shared_workflow_group WHERE id = $1 AND project_id = $2 AND contract_id = $3 AND stakeholder_id = $4",
      [localGroupId, projectId, contractId, stakeholderId]);
    if (!g) throw notFound("group");
  }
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
    const checkPages = async (tx) => {
      await tx.query("SELECT set_config('app.project_id', $1, true)", [sub.source_project_id]);
      const { rows } = await tx.query("SELECT id FROM workflow_page WHERE workflow_id = $1 AND id = ANY($2::uuid[])", [sourceWorkflowId, pg]);
      await tx.query("SELECT set_config('app.project_id', $1, true)", [projectId]);
      if (rows.length !== pg.length) throw bad("صفحه‌ها باید از همین گردش کار باشند.");
    };
    await (db.inTransaction || !db.transaction ? checkPages(db) : db.transaction(checkPages));
  }
  const sc = [...new Set((scope || []).map(String).filter(Boolean))];
  const effectiveContract = d.role_contract_id || contractId || null;
  const setTiles = tiles !== undefined;
  const setForms = formRules !== undefined;
  const setPlan = planningForms !== undefined;
  const setPms = pmsScope !== undefined;
  const cleanedForms = !setForms || formRules === null ? null : JSON.stringify(await cleanFormRules(db, { projectId, contractId: effectiveContract, rules: formRules }));
  const cleanedPlan = !setPlan || planningForms === null ? null : JSON.stringify(await cleanPlanningForms(db, { projectId, contractId: effectiveContract, forms: planningForms }));
  const cleanedPms = !setPms || pmsScope === null ? null : await cleanPlanningBranches(db, { projectId, contractId: effectiveContract, rows: pmsScope });
  const sql = sourceGroupId
    ? `INSERT INTO shared_workflow_group_duty (
         project_id, contract_id, stakeholder_id, source_workflow_id, source_group_id,
         duty_id, permissions, review_days, pages, scope, tiles, form_rules, planning_forms, pms_scope
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$13::jsonb,$15::jsonb,$17::uuid[])
       ON CONFLICT (contract_id, stakeholder_id, source_group_id, duty_id) WHERE source_group_id IS NOT NULL
       DO UPDATE SET permissions = EXCLUDED.permissions, review_days = EXCLUDED.review_days,
         pages = EXCLUDED.pages, scope = EXCLUDED.scope,
         tiles = CASE WHEN $12 THEN EXCLUDED.tiles ELSE shared_workflow_group_duty.tiles END,
         form_rules = CASE WHEN $14 THEN EXCLUDED.form_rules ELSE shared_workflow_group_duty.form_rules END,
         planning_forms = CASE WHEN $16 THEN EXCLUDED.planning_forms ELSE shared_workflow_group_duty.planning_forms END,
         pms_scope = CASE WHEN $18 THEN EXCLUDED.pms_scope ELSE shared_workflow_group_duty.pms_scope END
       RETURNING *`
    : `INSERT INTO shared_workflow_group_duty (
         project_id, contract_id, stakeholder_id, source_workflow_id, local_group_id,
         duty_id, permissions, review_days, pages, scope, tiles, form_rules, planning_forms, pms_scope
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$13::jsonb,$15::jsonb,$17::uuid[])
       ON CONFLICT (local_group_id, duty_id) WHERE local_group_id IS NOT NULL
       DO UPDATE SET permissions = EXCLUDED.permissions, review_days = EXCLUDED.review_days,
         pages = EXCLUDED.pages, scope = EXCLUDED.scope,
         tiles = CASE WHEN $12 THEN EXCLUDED.tiles ELSE shared_workflow_group_duty.tiles END,
         form_rules = CASE WHEN $14 THEN EXCLUDED.form_rules ELSE shared_workflow_group_duty.form_rules END,
         planning_forms = CASE WHEN $16 THEN EXCLUDED.planning_forms ELSE shared_workflow_group_duty.planning_forms END,
         pms_scope = CASE WHEN $18 THEN EXCLUDED.pms_scope ELSE shared_workflow_group_duty.pms_scope END
       RETURNING *`;
  const { rows: [r] } = await db.query(sql, [
    projectId, contractId, stakeholderId, sourceWorkflowId, sourceGroupId || localGroupId,
    dutyId, perms, days, pg, sc,
    setTiles ? tiles : null, setTiles, cleanedForms, setForms, cleanedPlan, setPlan, cleanedPms, setPms,
  ]);
  return r;
}

export async function removeSharedGroupDuty(db, { projectId, contractId, stakeholderId, sourceGroupId = null, localGroupId = null, dutyId }) {
  if (sourceGroupId) {
    await db.query(
      "DELETE FROM shared_workflow_group_duty WHERE project_id = $1 AND contract_id = $2 AND stakeholder_id = $3 AND source_group_id = $4 AND duty_id = $5",
      [projectId, contractId, stakeholderId, sourceGroupId, dutyId]);
  } else if (localGroupId) {
    await db.query(
      "DELETE FROM shared_workflow_group_duty WHERE project_id = $1 AND contract_id = $2 AND stakeholder_id = $3 AND local_group_id = $4 AND duty_id = $5",
      [projectId, contractId, stakeholderId, localGroupId, dutyId]);
  }
}

export async function setSharedGroupMember(db, { projectId, contractId, stakeholderId, sourceWorkflowId, sourceGroupId = null, localGroupId = null,
  userId, permissions, tiles = undefined, formRules = undefined, planningForms = undefined, pmsScope = undefined }) {
  await assertSubscription(db, { projectId, contractId, stakeholderId });
  if (Boolean(sourceGroupId) === Boolean(localGroupId)) throw bad("گروه مقصد مشخص نیست.");
  if (localGroupId) {
    const { rows: [g] } = await db.query(
      "SELECT id FROM shared_workflow_group WHERE id = $1 AND project_id = $2 AND contract_id = $3 AND stakeholder_id = $4",
      [localGroupId, projectId, contractId, stakeholderId]);
    if (!g) throw notFound("group");
  }
  const perms = cleanPermissions(permissions);
  const { rows: [m] } = await db.query(
    "SELECT u.is_active FROM project_member pm JOIN app_user u ON u.id = pm.user_id WHERE pm.project_id = $1 AND pm.user_id = $2",
    [projectId, userId]);
  if (!m) throw bad("این کاربر عضو پروژه نیست.");
  if (!m.is_active) throw bad("فقط کاربران فعال قابل افزودن به گردش کار هستند.");
  if (!(await activeContractMember(db, { projectId, contractId, userId }))) {
    throw bad("فقط کاربران فعال و عضو قرارداد جاری قابل افزودن به گردش کار هستند.");
  }
  const setTiles = tiles !== undefined;
  const setForms = formRules !== undefined;
  const setPlan = planningForms !== undefined;
  const setPms = pmsScope !== undefined;
  const cleanedForms = !setForms ? null : JSON.stringify(await cleanFormRules(db, { projectId, contractId, rules: formRules || [] }));
  const cleanedPlan = !setPlan ? null : JSON.stringify(await cleanPlanningForms(db, { projectId, contractId, forms: planningForms || {} }));
  const cleanedPms = !setPms ? null : await cleanPlanningBranches(db, { projectId, contractId, rows: pmsScope || [] });
  const sql = sourceGroupId
    ? `INSERT INTO shared_workflow_group_member (
         project_id, contract_id, stakeholder_id, source_workflow_id, source_group_id,
         user_id, permissions, tiles, form_rules, planning_forms, pms_scope
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8::text[],'{}'),COALESCE($10::jsonb,'[]'::jsonb),COALESCE($12::jsonb,'{}'::jsonb),COALESCE($14::uuid[],'{}'))
       ON CONFLICT (contract_id, stakeholder_id, source_group_id, user_id) WHERE source_group_id IS NOT NULL
       DO UPDATE SET permissions = EXCLUDED.permissions,
         tiles = CASE WHEN $9 THEN EXCLUDED.tiles ELSE shared_workflow_group_member.tiles END,
         form_rules = CASE WHEN $11 THEN EXCLUDED.form_rules ELSE shared_workflow_group_member.form_rules END,
         planning_forms = CASE WHEN $13 THEN EXCLUDED.planning_forms ELSE shared_workflow_group_member.planning_forms END,
         pms_scope = CASE WHEN $15 THEN EXCLUDED.pms_scope ELSE shared_workflow_group_member.pms_scope END
       RETURNING *`
    : `INSERT INTO shared_workflow_group_member (
         project_id, contract_id, stakeholder_id, source_workflow_id, local_group_id,
         user_id, permissions, tiles, form_rules, planning_forms, pms_scope
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8::text[],'{}'),COALESCE($10::jsonb,'[]'::jsonb),COALESCE($12::jsonb,'{}'::jsonb),COALESCE($14::uuid[],'{}'))
       ON CONFLICT (local_group_id, user_id) WHERE local_group_id IS NOT NULL
       DO UPDATE SET permissions = EXCLUDED.permissions,
         tiles = CASE WHEN $9 THEN EXCLUDED.tiles ELSE shared_workflow_group_member.tiles END,
         form_rules = CASE WHEN $11 THEN EXCLUDED.form_rules ELSE shared_workflow_group_member.form_rules END,
         planning_forms = CASE WHEN $13 THEN EXCLUDED.planning_forms ELSE shared_workflow_group_member.planning_forms END,
         pms_scope = CASE WHEN $15 THEN EXCLUDED.pms_scope ELSE shared_workflow_group_member.pms_scope END
       RETURNING *`;
  const { rows: [r] } = await db.query(sql, [
    projectId, contractId, stakeholderId, sourceWorkflowId, sourceGroupId || localGroupId,
    userId, perms,
    setTiles ? (tiles || []) : null, setTiles, cleanedForms, setForms, cleanedPlan, setPlan, cleanedPms, setPms,
  ]);
  return r;
}

export async function removeSharedGroupMember(db, { projectId, contractId, stakeholderId, sourceGroupId = null, localGroupId = null, userId }) {
  if (sourceGroupId) {
    await db.query(
      "DELETE FROM shared_workflow_group_member WHERE project_id = $1 AND contract_id = $2 AND stakeholder_id = $3 AND source_group_id = $4 AND user_id = $5",
      [projectId, contractId, stakeholderId, sourceGroupId, userId]);
  } else if (localGroupId) {
    await db.query(
      "DELETE FROM shared_workflow_group_member WHERE project_id = $1 AND contract_id = $2 AND stakeholder_id = $3 AND local_group_id = $4 AND user_id = $5",
      [projectId, contractId, stakeholderId, localGroupId, userId]);
  }
}

export async function mergeSharedWorkflowAdditions(db, { projectId, contractId, items, reportTypeId = null }) {
  if (!contractId || !items.length) return items;
  const wfIds = [...new Set(items.map((item) => item.workflowKey))];
  const { rows: localStages } = await db.query(
    `SELECT s.*, a.display_name AS approver_name, d.display_name AS deputy_name, ad.name AS approver_duty_name, dd.name AS deputy_duty_name
       FROM shared_workflow_stage s
       LEFT JOIN app_user a ON a.id = s.approver_id LEFT JOIN app_user d ON d.id = s.deputy_id
       LEFT JOIN duty ad ON ad.id = s.approver_duty_id LEFT JOIN duty dd ON dd.id = s.deputy_duty_id
      WHERE s.project_id = $1 AND s.contract_id = $2 AND s.source_workflow_id = ANY($3::uuid[])
      ORDER BY s.seq`, [projectId, contractId, wfIds]);
  const { rows: localGroups } = await db.query(
    `SELECT * FROM shared_workflow_group
      WHERE project_id = $1 AND contract_id = $2 AND source_workflow_id = ANY($3::uuid[])
      ORDER BY seq, name`, [projectId, contractId, wfIds]);
  const { rows: localDuties } = await db.query(
    `SELECT gd.*, d.name AS duty_name, d.code AS duty_code,
            d.tiles AS duty_tiles, d.form_rules AS duty_form_rules, d.planning_forms AS duty_planning_forms, d.pms_scope AS duty_pms_scope
       FROM shared_workflow_group_duty gd JOIN duty d ON d.id = gd.duty_id
      WHERE gd.project_id = $1 AND gd.contract_id = $2 AND gd.source_workflow_id = ANY($3::uuid[])
      ORDER BY d.name`, [projectId, contractId, wfIds]);
  const { rows: localMembers } = await db.query(
    `SELECT gm.*, u.display_name, u.email
       FROM shared_workflow_group_member gm JOIN app_user u ON u.id = gm.user_id AND u.is_active
      WHERE gm.project_id = $1 AND gm.contract_id = $2 AND gm.source_workflow_id = ANY($3::uuid[])`,
    [projectId, contractId, wfIds]);

  const dutyIds = [...new Set([
    ...localDuties.map((d) => d.duty_id),
    ...localStages.flatMap((s) => [s.approver_duty_id, s.deputy_duty_id]).filter(Boolean),
  ])];
  const sharedDutyIds = [...new Set(
    items.flatMap((it) => (it.stageList || []).flatMap((st) => (st.groups || []).flatMap((g) => (g.duties || []).map((d) => d.dutyId)))).filter(Boolean),
  )];
  const { rows: holders } = dutyIds.length ? await db.query(
    `SELECT dm.duty_id, dm.user_id, dm.permissions, d.form_rules AS duty_form_rules, u.display_name, u.email
       FROM duty_member dm JOIN duty d ON d.id = dm.duty_id AND d.active JOIN app_user u ON u.id = dm.user_id AND u.is_active
       LEFT JOIN contract_role cr ON cr.id = d.role_id
      WHERE dm.active AND appointment_active(dm.appointment_id) AND dm.duty_id = ANY($1::uuid[])
        AND (NOT dm.temporary OR $2::date BETWEEN dm.starts_on AND dm.ends_on)
        AND (COALESCE(d.contract_id, cr.contract_id) IS NULL OR COALESCE(d.contract_id, cr.contract_id) = $3::uuid)`, [dutyIds, latestToday(), contractId]) : { rows: [] };
  const localSharedHolders = await localSharedDutyHolders(db, { projectId, contractId, dutyIds: sharedDutyIds });

  const matchParty = (row, item) => !item.stakeholderId || row.stakeholder_id === item.stakeholderId;
  const rulesMatch = (rules) => !reportTypeId || !rules?.length || rules.some((rule) => rule.formId === reportTypeId);

  const formatDuty = (d) => {
    const effectiveRules = d.form_rules ?? d.duty_form_rules ?? [];
    return {
      id: d.id, dutyId: d.duty_id, name: d.duty_name, code: d.duty_code,
      permissions: d.permissions, reviewDays: d.review_days, pages: d.pages || [], scope: d.scope || [],
      tiles: d.tiles ?? d.duty_tiles ?? [],
      formRules: effectiveRules,
      planningForms: d.planning_forms ?? d.duty_planning_forms ?? {},
      pmsScope: d.pms_scope ?? d.duty_pms_scope ?? [],
      holders: holders.filter((h) => h.duty_id === d.duty_id && rulesMatch(effectiveRules)).map((h) => h.display_name || h.email),
      inherited: false,
    };
  };

  const mergeMembers = (baseMembers, directRows, dutyRows) => {
    const by = new Map();
    for (const m of baseMembers) {
      by.set(m.userId, { ...m, permissions: [...(m.permissions || [])], via: [...(m.via || [])], grants: [...(m.grants || [])], inherited: true, directLocal: false });
    }
    const addLocal = (userId, name, e) => {
      const m = by.get(userId);
      const grant = { permissions: e.permissions, pages: e.pages || [], scope: e.scope || [], formRows: e.formRows || [] };
      if (!m) {
        by.set(userId, {
          userId, name, permissions: [...e.permissions], pages: e.pages || [], scope: e.scope || [],
          reviewDays: e.reviewDays ?? null, via: e.via ? [e.via] : [], grants: [grant],
          inherited: false, directLocal: !!e.directLocal,
          ...(e.directLocal ? { tiles: e.tiles || [], formRules: e.formRules || [], planningForms: e.planningForms || {}, pmsScope: e.pmsScope || [] } : {}),
        });
        return;
      }
      m.grants.push(grant);
      m.permissions = [...new Set([...m.permissions, ...e.permissions])];
      const open = (x) => !(x.pages || []).length && !(x.scope || []).length;
      if (open(m) || open(e)) { m.pages = []; m.scope = []; }
      else { m.pages = [...new Set([...(m.pages || []), ...(e.pages || [])])]; m.scope = [...new Set([...(m.scope || []), ...(e.scope || [])])]; }
      if (e.reviewDays && (!m.reviewDays || e.reviewDays < m.reviewDays)) m.reviewDays = e.reviewDays;
      if (e.via && !m.via.includes(e.via)) m.via.push(e.via);
      if (e.directLocal) {
        m.directLocal = true;
        m.inherited = false;
        m.tiles = e.tiles || [];
        m.formRules = e.formRules || [];
        m.planningForms = e.planningForms || {};
        m.pmsScope = e.pmsScope || [];
      }
    };
    for (const m of directRows) {
      if (!rulesMatch(m.form_rules)) continue;
      addLocal(m.user_id, m.display_name || m.email, {
        permissions: m.permissions, pages: [], scope: [], reviewDays: null, via: null,
        formRows: (m.form_rules || []).find((rule) => rule.formId === reportTypeId)?.rows || [],
        directLocal: true, tiles: m.tiles || [], formRules: m.form_rules || [],
        planningForms: m.planning_forms || {}, pmsScope: m.pms_scope || [],
      });
    }
    for (const d of dutyRows) {
      const effectiveRules = d.form_rules ?? d.duty_form_rules ?? [];
      if (!rulesMatch(effectiveRules)) continue;
      for (const h of holders.filter((x) => x.duty_id === d.duty_id)) {
        const perms = h.permissions?.length ? d.permissions.filter((p) => h.permissions.includes(p)) : d.permissions;
        if (!perms.length) continue;
        addLocal(h.user_id, h.display_name || h.email, {
          permissions: perms, pages: d.pages || [], scope: d.scope || [], reviewDays: d.review_days,
          via: d.duty_name, formRows: effectiveRules.find((rule) => rule.formId === reportTypeId)?.rows || [],
        });
      }
    }
    return [...by.values()];
  };

  for (const item of items) {
    const itemStages = localStages.filter((s) => s.source_workflow_id === item.workflowKey && matchParty(s, item));
    const itemGroups = localGroups.filter((g) => g.source_workflow_id === item.workflowKey && matchParty(g, item));
    const itemDuties = localDuties.filter((d) => d.source_workflow_id === item.workflowKey && matchParty(d, item));
    const itemMembers = localMembers.filter((m) => m.source_workflow_id === item.workflowKey && matchParty(m, item));

    const formatLocalGroup = (g) => {
      const gDuties = itemDuties.filter((d) => d.local_group_id === g.id);
      const gMembers = itemMembers.filter((m) => m.local_group_id === g.id);
      return {
        id: g.id, seq: g.seq, name: g.name, title: g.title, description: g.description,
        inherited: false,
        duties: gDuties.map(formatDuty),
        members: mergeMembers([], gMembers, gDuties),
      };
    };

    item.pages = (item.pages || []).map((p) => ({ ...p, inherited: true }));
    item.stageList = (item.stageList || []).map((st) => {
      const sharedGroups = (st.groups || []).map((g) => {
        const gDuties = itemDuties.filter((d) => d.source_group_id === g.id);
        const gMembers = itemMembers.filter((m) => m.source_group_id === g.id);
        const mergedMembers = mergeMembers(g.members || [], gMembers, gDuties);
        const byUser = new Map(mergedMembers.map((m) => [m.userId, m]));
        for (const sd of g.duties || []) {
          for (const lh of localSharedHolders.filter((h) => h.duty_id === sd.dutyId)) {
            const effRules = lh.local_form_rules ?? sd.formRules ?? [];
            if (!rulesMatch(effRules)) continue;
            const effPerms = lh.local_permissions?.length ? lh.local_permissions : sd.permissions || ["view"];
            const prev = byUser.get(lh.user_id);
            const grant = { permissions: effPerms, pages: sd.pages || [], scope: sd.scope || [], formRows: effRules.find((rule) => rule.formId === reportTypeId)?.rows || [] };
            if (!prev) {
              byUser.set(lh.user_id, {
                userId: lh.user_id, name: lh.display_name || lh.email,
                permissions: [...effPerms], pages: sd.pages || [], scope: sd.scope || [],
                reviewDays: sd.reviewDays ?? null, via: sd.name ? [sd.name] : [], grants: [grant],
                inherited: false, directLocal: false,
              });
            } else {
              prev.grants.push(grant);
              prev.permissions = [...new Set([...prev.permissions, ...effPerms])];
              if (sd.name && !prev.via.includes(sd.name)) prev.via.push(sd.name);
            }
          }
        }
        return {
          ...g,
          inherited: true,
          duties: [...(g.duties || []).map((d) => {
            const extraHolders = localSharedHolders.filter((h) => h.duty_id === d.dutyId).map((h) => h.display_name || h.email);
            return { ...d, holders: [...new Set([...(d.holders || []), ...extraHolders])], inherited: true };
          }), ...gDuties.map(formatDuty)],
          members: [...byUser.values()],
        };
      });
      const addedGroups = itemGroups.filter((g) => g.source_stage_id === st.id).map(formatLocalGroup);
      return {
        ...st,
        inherited: true,
        groups: [...sharedGroups, ...addedGroups].sort((a, b) => a.seq - b.seq),
      };
    });

    const holdersOf = (dutyId) => holders.filter((h) => h.duty_id === dutyId).map((h) => h.user_id);
    const addedStages = itemStages.map((s) => ({
      id: s.id, seq: s.seq, name: s.name,
      approverId: s.approver_id, approverName: s.approver_duty_name || s.approver_name || null,
      deputyId: s.deputy_id, deputyName: s.deputy_duty_name || s.deputy_name || null,
      approverDutyId: s.approver_duty_id, approverDutyName: s.approver_duty_name,
      deputyDutyId: s.deputy_duty_id, deputyDutyName: s.deputy_duty_name,
      approverIds: s.approver_duty_id ? holdersOf(s.approver_duty_id) : s.approver_id ? [s.approver_id] : [],
      deputyIds: s.deputy_duty_id ? holdersOf(s.deputy_duty_id) : s.deputy_id ? [s.deputy_id] : [],
      changeColor: s.change_color, deadlineDays: s.deadline_days ?? null, deadlineText: s.deadline_text || null,
      inherited: false,
      groups: itemGroups.filter((g) => g.local_stage_id === s.id).map(formatLocalGroup).sort((a, b) => a.seq - b.seq),
    }));
    item.stageList = [...item.stageList, ...addedStages].sort((a, b) => a.seq - b.seq);
    item.stages = item.stageList.length;
  }
  return items;
}
