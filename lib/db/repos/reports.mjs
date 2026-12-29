import { approvedSharedSigners } from "./structure-sharing.mjs";
import { cleanFormRules, cleanPlanningBranches, cleanPlanningForms } from "./workflows.mjs";
import { mergeSharedWorkflowAdditions } from "./shared-workflows.mjs";
/**
 * Reports with a staged review: types and their workflow, and each report's
 * content, signatures and decisions (migration 058).
 *
 * The rules are lib/reports/workflow.mjs: this module loads a snapshot, asks
 * it, and writes only what it allows. Content, signatures and decisions are
 * only ever added; the current state is read from them.
 *
 * Every step goes to the «گزارش‌ها» log. Call inside `withProject`.
 */
import { visibleContractContent } from "./contract-report-rows.mjs";
import { createHash } from "node:crypto";
import { numberOr } from "./numbering.mjs";
import { logEvent } from "./log.mjs";
import { latestToday } from "../../civil/concrete.mjs";
import * as wf from "../../reports/workflow.mjs";
import { sendNotification } from "./notifications.mjs";
import { CONTRACT_MANAGER_ROLES, activeContractMember } from "./users.mjs";
import { currentSignature } from "./signatures.mjs";
import { READ_ONLY_BANNER } from "../../permissions/effective.mjs";

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_INPUT" });
const forbidden = (m) => Object.assign(new Error(m), { status: 403, code: "FORBIDDEN" });
const notFound = (w) => Object.assign(new Error(`${w} not found`), { status: 404 });
const blank = (v) => { const s = String(v ?? "").trim(); return s || null; };
const iso = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d ? String(d).slice(0, 10) : null);
const hash = (content) => createHash("sha256").update(wf.canonical(content), "utf8").digest("hex");
const T = "(extract(epoch from at) * 1000000)::bigint::text";   // ordering to the microsecond

export const STATUS_FA = { open: "در گردش", approved: "تأیید نهایی", cancelled: "لغو شده" };

const LOG = (db, projectId, r, action, extra = {}) =>
  logEvent(db, { projectId, section: "reports", entityType: "report", entityId: r.id, label: r.report_no, action, ...extra });

const allow = (verdict) => { if (!verdict.ok) throw forbidden(verdict.reason); return verdict; };

async function notifyWorkflowChange(db, { projectId, report, stages, stageSeq, userId, title, body, contractId = null }) {
  if (!userId) return;
  const st = (stages || []).find((s) => s.seq === stageSeq);
  const stageMembers = (st?.groups || []).flatMap((g) => (g.members || []).map((m) => m.userId));
  const approverUsers = [st?.approverId, st?.deputyId, ...(st?.approverIds || []), ...(st?.deputyIds || [])].filter(Boolean);
  const candidates = [...new Set([...stageMembers, ...approverUsers, report.created_by].filter(Boolean))]
    .filter((id) => id !== userId);
  if (!candidates.length) return;
  const { rows } = await db.query(
    `SELECT m.user_id FROM project_member m JOIN app_user u ON u.id = m.user_id
      JOIN report_type t ON t.project_id = m.project_id AND t.id = $5
      WHERE m.project_id = $1 AND m.user_id = ANY($2::uuid[]) AND u.is_active
        AND (COALESCE($3::uuid, t.form_contract_id) IS NULL OR u.is_developer OR m.role::text = ANY($4::text[])
          OR EXISTS (SELECT 1 FROM contract_member cm WHERE cm.contract_id = COALESCE($3::uuid, t.form_contract_id) AND cm.user_id = m.user_id))`,
    [projectId, candidates, contractId || report.contract_id || null, CONTRACT_MANAGER_ROLES, report.report_type_id]);
  if (rows.length) {
    await sendNotification(db, {
      projectId,
      userId,
      recipients: rows.map((row) => row.user_id),
      title: String(title || `به‌روزرسانی درخواست ${report.report_no}`).slice(0, 200),
      body: String(body || "").slice(0, 10000) || null,
    }).catch(() => {});
  }
}

async function notifyEditors(db, { projectId, report, current, previous, userId, contractId }) {
  if (!userId || current.status !== "open") return;
  const groups = current.stages.find((stage) => stage.seq === current.stageSeq)?.groups || [];
  const candidates = [...new Set(groups.flatMap((group) => group.members.map((person) => person.userId)))]
    .filter((id) => id !== userId && wf.checkEdit(current, id).ok && (!previous || !wf.checkEdit(previous, id).ok));
  if (!candidates.length) return;
  const { rows } = await db.query(
    `SELECT m.user_id FROM project_member m JOIN app_user u ON u.id = m.user_id
      JOIN report_type t ON t.project_id = m.project_id AND t.id = $5
      WHERE m.project_id = $1 AND m.user_id = ANY($2::uuid[]) AND u.is_active
        AND (COALESCE($3::uuid, t.form_contract_id) IS NULL OR u.is_developer OR m.role::text = ANY($4::text[])
          OR EXISTS (SELECT 1 FROM contract_member cm WHERE cm.contract_id = COALESCE($3::uuid, t.form_contract_id) AND cm.user_id = m.user_id))`,
    [projectId, candidates, contractId || report.contract_id || null, CONTRACT_MANAGER_ROLES, report.report_type_id]);
  if (rows.length) await sendNotification(db, { projectId, userId, recipients: rows.map((row) => row.user_id),
    title: `امکان ویرایش درخواست ${report.report_no}`.slice(0, 200),
    body: "این درخواست در میز کار، برای ویرایش شما در دسترس است." });
}

// ── workflow definition ──────────────────────────────────────────────────

export async function upsertReportType(db, { projectId, code, name, description = null, active = true }) {
  if (!blank(code) || !blank(name)) throw bad("کد و نام نوع گزارش لازم است.");
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,11}$/.test(code.trim())) throw bad("کد نوع گزارش: حروف و رقم لاتین، حداکثر ۱۲ نویسه.");
  const { rows: [t] } = await db.query(
    `INSERT INTO report_type (project_id, code, name, description, active) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (project_id, code) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, active = EXCLUDED.active
     RETURNING *`, [projectId, code.trim(), blank(name), blank(description), active !== false]);
  return t;
}

/**
 * The workflow a report type follows (migration 079). A type without one
 * gets a workflow of its own, named after it, the first time a stage is
 * given to it — so a type set up the old way still works.
 */
export async function workflowIdOf(db, { projectId, reportTypeId, create = false }) {
  const { rows: [t] } = await db.query("SELECT * FROM report_type WHERE id = $1 AND project_id = $2", [reportTypeId, projectId]);
  if (!t) throw notFound("report type");
  if (t.workflow_id || !create) return t.workflow_id || null;
  // the type's code names its workflow too, unless another workflow has it already
  const { rows: [taken] } = await db.query("SELECT 1 FROM workflow WHERE project_id = $1 AND code = $2", [projectId, t.code]);
  const { rows: [w] } = await db.query(
    "INSERT INTO workflow (project_id, code, name, description, contract_id) VALUES ($1,$2,$3,$4,$5) RETURNING id",
    [projectId, taken ? null : t.code, t.name, t.description, t.form_contract_id || null]);
  await db.query("UPDATE report_type SET workflow_id = $2 WHERE id = $1", [t.id, w.id]);
  return w.id;
}

export async function reorderStages(db, { projectId, workflowId, stageIds }) {
  return db.transaction(async (tx) => {
    const { rows: [flow] } = await tx.query("SELECT id FROM workflow WHERE id=$1 AND project_id=$2 FOR UPDATE", [workflowId, projectId]);
    if (!flow) throw notFound("workflow");
    const { rows: existing } = await tx.query("SELECT id, seq FROM report_stage WHERE workflow_id=$1 ORDER BY seq FOR UPDATE", [workflowId]);
    const ids = new Set(existing.map((r) => r.id));
    if (!Array.isArray(stageIds) || stageIds.length !== ids.size || new Set(stageIds).size !== ids.size ||
        stageIds.some((id) => !ids.has(id))) throw bad("فهرست مراحل تغییر کرده است؛ دوباره بارگذاری کنید.");
    const { rows: [inUse] } = await tx.query(
      `SELECT r.id FROM report r JOIN report_type t ON t.id=r.report_type_id
       LEFT JOIN approved_report_workflow archive ON archive.report_id=r.id
       WHERE r.project_id=$1 AND t.workflow_id=$2 AND archive.report_id IS NULL LIMIT 1`, [projectId, workflowId]);
    if (inUse) throw bad("این گردش کار گزارش باز یا سابقهٔ ثبت‌نشده دارد. اولویت مراحل آن قابل تغییر نیست.");
    const occupied = new Set(existing.map((r) => r.seq));
    let temporary = 1;
    for (const item of existing) {
      while (occupied.has(temporary)) temporary++;
      await tx.query("UPDATE report_stage SET seq=$2 WHERE id=$1", [item.id, temporary++]);
    }
    for (const [index, id] of stageIds.entries()) {
      await tx.query("UPDATE report_stage SET seq=$2 WHERE id=$1", [id, existing[index].seq]);
    }
    return flow;
  });
}

/** A stage of a workflow — named directly, or through the report type that follows it. */
export async function upsertStage(db, { projectId, reportTypeId = null, workflowId = null, seq, name }) {
  if (!Number.isInteger(seq) || seq < 1) throw bad("شمارهٔ ترتیب مرحله باید عدد صحیح مثبت باشد.");
  if (!blank(name)) throw bad("نام مرحله لازم است.");
  const wid = workflowId || await workflowIdOf(db, { projectId, reportTypeId, create: true });
  const { rows: [s] } = await db.query(
    `INSERT INTO report_stage (project_id, workflow_id, seq, name) VALUES ($1,$2,$3,$4)
     ON CONFLICT (workflow_id, seq) DO UPDATE SET name = EXCLUDED.name RETURNING *`,
    [projectId, wid, seq, blank(name)]);
  return s;
}

export async function renameWorkflowNode(db, { projectId, kind, id, name }) {
  const title = blank(name);
  if (!title) throw bad("نام لازم است.");
  const sql = kind === "stage"
    ? "UPDATE report_stage SET name=$3 WHERE id=$1 AND project_id=$2 RETURNING id, name"
    : "UPDATE review_group SET name=$3 WHERE id=$1 AND project_id=$2 RETURNING id, name";
  const { rows: [row] } = await db.query(sql, [id, projectId, title]);
  if (!row) throw notFound(kind);
  return row;
}

export async function upsertGroup(db, { projectId, stageId, seq, name, title = null, description = null }) {
  if (!Number.isInteger(seq) || seq < 1) throw bad("اولویت گروه باید عدد صحیح مثبت باشد.");
  if (!blank(name)) throw bad("نام گروه لازم است.");
  const { rows: [g] } = await db.query(
    `INSERT INTO review_group (project_id, stage_id, seq, name, title, description) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (stage_id, name) DO UPDATE SET seq = EXCLUDED.seq, title = EXCLUDED.title, description = EXCLUDED.description
     RETURNING *`, [projectId, stageId, seq, blank(name), blank(title), blank(description)]);
  return g;
}

/** Add a user to a group, or change their rights in it. */
export async function setGroupMember(db, { projectId, groupId, userId, permissions,
  tiles = undefined, formRules = undefined, planningForms = undefined, pmsScope = undefined, contractId = null }) {
  const perms = [...new Set(permissions || [])].filter((p) => !wf.RETIRED_PERMISSIONS.includes(p));
  const unknown = perms.filter((p) => !wf.PERMISSIONS[p]);
  if (unknown.length) throw bad(`دسترسی ناشناخته: ${unknown.join("، ")}`);
  if (!perms.length) throw bad("دست‌کم یک دسترسی لازم است.");
  const { rows: [m] } = await db.query(
    "SELECT u.is_active FROM project_member pm JOIN app_user u ON u.id = pm.user_id WHERE pm.project_id = $1 AND pm.user_id = $2",
    [projectId, userId]);
  if (!m) throw bad("این کاربر عضو پروژه نیست.");
  if (!m.is_active) throw bad("فقط کاربران فعال قابل افزودن به گردش کار هستند.");
  const { rows: [g] } = await db.query(
    "SELECT w.contract_id FROM review_group g JOIN report_stage s ON s.id = g.stage_id JOIN workflow w ON w.id = s.workflow_id WHERE g.id = $1 AND g.project_id = $2",
    [groupId, projectId]);
  if (g?.contract_id && !(await activeContractMember(db, { projectId, contractId: g.contract_id, userId }))) {
    throw bad("فقط کاربران فعال و عضو قرارداد جاری قابل افزودن به گردش کار هستند.");
  }
  const effectiveContract = g?.contract_id || contractId || null;
  const setTiles = tiles !== undefined;
  const setForms = formRules !== undefined;
  const setPlan = planningForms !== undefined;
  const setPms = pmsScope !== undefined;
  const cleanedForms = !setForms ? null : JSON.stringify(await cleanFormRules(db, { projectId, contractId: effectiveContract, rules: formRules || [] }));
  const cleanedPlan = !setPlan ? null : JSON.stringify(await cleanPlanningForms(db, { projectId, contractId: effectiveContract, forms: planningForms || {} }));
  const cleanedPms = !setPms ? null : await cleanPlanningBranches(db, { projectId, contractId: effectiveContract, rows: pmsScope || [] });
  const { rows: [r] } = await db.query(
    `INSERT INTO group_member (project_id, group_id, user_id, permissions, tiles, form_rules, planning_forms, pms_scope)
     VALUES ($1,$2,$3,$4,COALESCE($5::text[],'{}'),COALESCE($7::jsonb,'[]'::jsonb),COALESCE($9::jsonb,'{}'::jsonb),COALESCE($11::uuid[],'{}'))
     ON CONFLICT (group_id, user_id) DO UPDATE SET
       permissions = EXCLUDED.permissions,
       tiles = CASE WHEN $6 THEN EXCLUDED.tiles ELSE group_member.tiles END,
       form_rules = CASE WHEN $8 THEN EXCLUDED.form_rules ELSE group_member.form_rules END,
       planning_forms = CASE WHEN $10 THEN EXCLUDED.planning_forms ELSE group_member.planning_forms END,
       pms_scope = CASE WHEN $12 THEN EXCLUDED.pms_scope ELSE group_member.pms_scope END
     RETURNING *`,
    [projectId, groupId, userId, perms, setTiles ? (tiles || []) : null, setTiles, cleanedForms, setForms, cleanedPlan, setPlan, cleanedPms, setPms]);
  return r;
}

export async function removeGroupMember(db, { projectId, groupId, userId }) {
  await db.query("DELETE FROM group_member WHERE project_id = $1 AND group_id = $2 AND user_id = $3", [projectId, groupId, userId]);
}

/**
 * A stage's one final approver and their deputy. Both must be able to sign
 * at the stage (a member of one of its groups with `sign`): final approval
 * needs the approver's own signature. Null clears.
 */
export async function setStageApprover(db, { projectId, stageId, approverId = null, deputyId = null, approverDutyId = null, deputyDutyId = null }) {
  const { rows: [st] } = await db.query("SELECT * FROM report_stage WHERE id = $1 AND project_id = $2", [stageId, projectId]);
  if (!st) throw notFound("stage");
  // named by a duty (owner's requirements 2026-10-22, item 2-a): whoever holds it acts; the duty must be able to sign at the stage
  if (approverDutyId || deputyDutyId) {
    if (approverId || deputyId) throw bad("تأییدکننده را یا با نام شخص تعیین کنید یا با وظیفه، نه هر دو.");
    if (deputyDutyId && !approverDutyId) throw bad("جانشین بدون تأییدکنندهٔ نهایی معنا ندارد.");
    if (deputyDutyId && deputyDutyId === approverDutyId) throw bad("وظیفهٔ جانشین نمی‌تواند همان وظیفهٔ تأییدکننده باشد.");
    for (const [d, label] of [[approverDutyId, "وظیفهٔ تأییدکنندهٔ نهایی"], [deputyDutyId, "وظیفهٔ جانشین"]]) {
      if (!d) continue;
      const { rows: [m] } = await db.query(
        `SELECT 1 FROM group_duty gd JOIN review_group g ON g.id = gd.group_id JOIN duty d ON d.id = gd.duty_id AND d.active WHERE g.stage_id = $1 AND gd.duty_id = $2 AND 'sign' = ANY(gd.permissions)`, [stageId, d]);
      if (!m) throw bad(`${label} باید در یکی از گروه‌های همین مرحله با حق امضا باشد.`);
    }
    const { rows: [r] } = await db.query(
      "UPDATE report_stage SET approver_id = NULL, deputy_id = NULL, approver_duty_id = $2, deputy_duty_id = $3 WHERE id = $1 RETURNING *", [stageId, approverDutyId, deputyDutyId]);
    return r;
  }
  if (deputyId && !approverId) throw bad("جانشین بدون تأییدکنندهٔ نهایی معنا ندارد.");
  if (deputyId && deputyId === approverId) throw bad("جانشین نمی‌تواند خود تأییدکنندهٔ نهایی باشد.");
  for (const [u, label] of [[approverId, "تأییدکنندهٔ نهایی"], [deputyId, "جانشین"]]) {
    if (!u) continue;
    const { rows: [m] } = await db.query(
      `SELECT 1 FROM group_member m JOIN review_group g ON g.id = m.group_id WHERE g.stage_id = $1 AND m.user_id = $2 AND 'sign' = ANY(m.permissions)
       UNION ALL
       SELECT 1 FROM group_duty gd JOIN review_group g ON g.id = gd.group_id JOIN duty_member dm ON dm.duty_id = gd.duty_id
        JOIN duty d ON d.id = gd.duty_id AND d.active JOIN app_user au ON au.id = dm.user_id AND au.is_active
        WHERE dm.active AND appointment_active(dm.appointment_id) AND (NOT dm.temporary OR $3::date BETWEEN dm.starts_on AND dm.ends_on) AND g.stage_id = $1 AND dm.user_id = $2 AND 'sign' = ANY(gd.permissions) AND (dm.permissions IS NULL OR 'sign' = ANY(dm.permissions))`, [stageId, u, latestToday()]);
    if (!m) throw bad(`${label} باید عضو یکی از گروه‌های همین مرحله با حق امضا باشد (خودش یا با وظیفه‌اش).`);
  }
  const { rows: [r] } = await db.query("UPDATE report_stage SET approver_id = $2, deputy_id = $3, approver_duty_id = NULL, deputy_duty_id = NULL WHERE id = $1 RETURNING *", [stageId, approverId, deputyId]);
  return r;
}

/**
 * A stage's days to review a report in, and the text shown where its
 * signature would be when they run out (owner's requirements 2026-10-22,
 * item 2-a). Both or neither: no days, no limit.
 */
export async function setStageDeadline(db, { projectId, stageId, days = null, text = null }) {
  const d = days === "" || days == null ? null : Number(days);
  if (d != null && (!Number.isInteger(d) || d < 1 || d > 365)) throw bad("مهلت مرحله: عدد درست ۱ تا ۳۶۵ روز.");
  const tx = blank(text);
  if (d != null && !tx) throw bad("با تعیین مهلت، متنی که به جای امضا نشان داده می‌شود لازم است.");
  if (tx && tx.length > 200) throw bad("متن مهلت تا ۲۰۰ نویسه.");
  const { rows: [r] } = await db.query("UPDATE report_stage SET deadline_days = $3, deadline_text = $4 WHERE id = $1 AND project_id = $2 RETURNING *",
    [stageId, projectId, d, d == null ? null : tx]);
  if (!r) throw notFound("stage");
  return r;
}

/** The colour a stage's changed rows are shown in (#rrggbb). */
export async function setStageColor(db, { projectId, stageId, color }) {
  if (!/^#[0-9a-fA-F]{6}$/.test(String(color || ""))) throw bad("رنگ باید به شکل ‎#rrggbb باشد.");
  const { rows: [r] } = await db.query("UPDATE report_stage SET change_color = $3 WHERE id = $1 AND project_id = $2 RETURNING *", [stageId, projectId, color]);
  if (!r) throw notFound("stage");
  return r;
}

/**
 * Remove a stage — only from a type no report has used yet: a report's
 * history names its stages by their order, and that must keep meaning the same.
 */
export async function removeStage(db, { projectId, stageId }) {
  const { rows: [st] } = await db.query("SELECT * FROM report_stage WHERE id = $1 AND project_id = $2", [stageId, projectId]);
  if (!st) throw notFound("stage");
  const { rows: [{ n }] } = await db.query(
    "SELECT count(*)::int AS n FROM report r JOIN report_type t ON t.id = r.report_type_id WHERE t.workflow_id = $1", [st.workflow_id]);
  if (n) throw bad(`با این گردش کار ${n} گزارش ثبت شده است؛ مرحله حذف نمی‌شود. نام آن را می‌توان تغییر داد.`);
  await db.query("DELETE FROM report_stage WHERE id = $1", [stageId]);
}

/** Remove a group — only one nobody has signed for. Its members go with it. */
export async function removeGroup(db, { projectId, groupId }) {
  const { rows: [{ n }] } = await db.query("SELECT count(*)::int AS n FROM report_signature WHERE group_id = $1 AND project_id = $2", [groupId, projectId]);
  if (n) throw bad("برای این گروه امضا ثبت شده است؛ حذف نمی‌شود. اعضایش را می‌توان برداشت.");
  await db.query("DELETE FROM review_group WHERE id = $1 AND project_id = $2", [groupId, projectId]);
}

/**
 * The daily report as agreed with the owner: contractor (planning, then site
 * management) → supervision → client. Groups only — who sits in them is the
 * project's to decide. Running it again changes nothing that exists.
 */
export const DAILY_TEMPLATE = {
  code: "DR", name: "گزارش روزانه", description: "گزارش روزانهٔ کارگاه: نیرو، ماشین‌آلات، مصالح، کار انجام‌شده، توقف‌ها و HSE",
  stages: [
    { seq: 1, name: "پیمانکار", groups: [
      { seq: 1, name: "برنامه‌ریزی", title: "دفتر فنی و برنامه‌ریزی پیمانکار" },
      { seq: 2, name: "مدیریت کارگاه", title: "رئیس کارگاه پیمانکار" }] },
    { seq: 2, name: "نظارت", groups: [{ seq: 1, name: "نظارت مقیم", title: "دستگاه نظارت" }] },
    { seq: 3, name: "کارفرما", groups: [{ seq: 1, name: "نمایندهٔ کارفرما", title: "کارفرما" }] },
  ],
};

export async function applyDailyTemplate(db, { projectId }) {
  const T = DAILY_TEMPLATE;
  const { rows: [have] } = await db.query("SELECT * FROM report_type WHERE project_id = $1 AND code = $2", [projectId, T.code]);
  const type = have || await upsertReportType(db, { projectId, code: T.code, name: T.name, description: T.description });
  if ((await workflowOf(db, { projectId, reportTypeId: type.id })).length) return { type, created: false };      // a workflow already set up is the project's, left alone
  for (const st of T.stages) {
    const s = await upsertStage(db, { projectId, reportTypeId: type.id, seq: st.seq, name: st.name });
    for (const g of st.groups) await upsertGroup(db, { projectId, stageId: s.id, ...g });
  }
  return { type, created: true };
}

/** Every report type of the project, each with its workflow. */
export async function reportTypes(db, { projectId, contractId = null }) {
  const { rows } = await db.query(
    `SELECT t.*, w.name AS workflow_name, (SELECT count(*)::int FROM report r WHERE r.report_type_id = t.id) AS reports
       FROM report_type t LEFT JOIN workflow w ON w.id = t.workflow_id WHERE t.project_id = $1 ORDER BY t.code`, [projectId]);
  return Promise.all(rows.map(async (t) => ({ ...t,
    stages: await workflowOf(db, { projectId, reportTypeId: t.id, workflowId: t.workflow_id, contractId: contractId || t.form_contract_id || null }),
    pages: await pagesOf(db, { workflowId: t.workflow_id }) })));
}

/** A workflow's pages in order: each a number, a name and the parts of the form it holds (none → all). */
export async function pagesOf(db, { workflowId }) {
  if (!workflowId) return [];
  const { rows } = await db.query("SELECT id, page_no, name, sections FROM workflow_page WHERE workflow_id = $1 ORDER BY page_no", [workflowId]);
  return rows.map((p) => ({ id: p.id, pageNo: p.page_no, name: p.name, sections: p.sections || [] }));
}

/**
 * A workflow's stages in order, each with its groups in priority order and
 * their members — the people named in a group and the holders of the duties
 * attached to it. A person who is both is one member: the rights add up, and
 * a reach limited by one entry is lifted by another that reaches everything.
 * Named by `workflowId`, or by the report type that follows it.
 */
export async function workflowOf(db, { projectId, reportTypeId = null, workflowId = null, contractId = null }) {
  const wid = workflowId || (reportTypeId ? await workflowIdOf(db, { projectId, reportTypeId }) : null);
  if (!wid) return [];
  const { rows: stages } = await db.query(
    `SELECT s.id, s.seq, s.name, s.approver_id, s.deputy_id, s.change_color, a.display_name AS approver_name, d.display_name AS deputy_name,
            s.approver_duty_id, s.deputy_duty_id, ad.name AS approver_duty_name, dd.name AS deputy_duty_name, s.deadline_days, s.deadline_text
       FROM report_stage s LEFT JOIN app_user a ON a.id = s.approver_id LEFT JOIN app_user d ON d.id = s.deputy_id
       LEFT JOIN duty ad ON ad.id = s.approver_duty_id LEFT JOIN duty dd ON dd.id = s.deputy_duty_id
      WHERE s.project_id = $1 AND s.workflow_id = $2 ORDER BY s.seq`, [projectId, wid]);
  const { rows: groups } = await db.query(
    `SELECT g.id, g.stage_id, g.seq, g.name, g.title, g.description FROM review_group g
       JOIN report_stage s ON s.id = g.stage_id WHERE s.workflow_id = $1 ORDER BY g.seq`, [wid]);
  const { rows: members } = await db.query(
    `SELECT m.group_id, m.user_id, m.permissions, m.tiles, m.form_rules, m.planning_forms, m.pms_scope, u.display_name, u.email FROM group_member m
       JOIN review_group g ON g.id = m.group_id JOIN report_stage s ON s.id = g.stage_id
       JOIN app_user u ON u.id = m.user_id AND u.is_active WHERE s.workflow_id = $1`, [wid]);
  const sharedMembers = await approvedSharedSigners(db, projectId, reportTypeId, contractId);
  const { rows: duties } = await db.query(
    `SELECT gd.id, gd.group_id, gd.duty_id, gd.permissions, gd.review_days, gd.pages, gd.scope,
            gd.tiles, gd.form_rules, gd.planning_forms, gd.pms_scope,
            d.name AS duty_name, d.code AS duty_code,
            d.tiles AS duty_tiles, d.form_rules AS duty_form_rules, d.planning_forms AS duty_planning_forms, d.pms_scope AS duty_pms_scope
       FROM group_duty gd JOIN duty d ON d.id = gd.duty_id JOIN review_group g ON g.id = gd.group_id JOIN report_stage s ON s.id = g.stage_id
      WHERE s.workflow_id = $1 ORDER BY d.name`, [wid]);
  // who holds a duty today: a temporary holding counts from its first day to its last (owner's requirements 2026-10-22, item 1)
  const dutyIds = [...new Set([...duties.map((d) => d.duty_id), ...stages.flatMap((x) => [x.approver_duty_id, x.deputy_duty_id]).filter(Boolean)])];
  const { rows: holders } = dutyIds.length ? await db.query(
    `SELECT dm.duty_id, dm.user_id, dm.permissions, d.form_rules, u.display_name, u.email FROM duty_member dm JOIN duty d ON d.id = dm.duty_id AND d.active JOIN app_user u ON u.id = dm.user_id AND u.is_active
      LEFT JOIN contract_role cr ON cr.id = d.role_id
      WHERE dm.active AND appointment_active(dm.appointment_id) AND dm.duty_id = ANY($1::uuid[]) AND (NOT dm.temporary OR $2::date BETWEEN dm.starts_on AND dm.ends_on)
        AND ($3::uuid IS NULL OR COALESCE(d.contract_id, cr.contract_id) IS NULL OR COALESCE(d.contract_id, cr.contract_id) = $3::uuid)`, [dutyIds, latestToday(), contractId]) : { rows: [] };
  const rulesMatch = (rules) => !reportTypeId || !rules?.length || rules.some((rule) => rule.formId === reportTypeId);
  const directEligible = members.filter((m) => rulesMatch(m.form_rules));
  const dutyEligibleUsers = new Set();
  for (const d of duties) {
    const rules = d.form_rules ?? d.duty_form_rules ?? [];
    if (!rulesMatch(rules)) continue;
    for (const h of holders.filter((x) => x.duty_id === d.duty_id)) dutyEligibleUsers.add(h.user_id);
  }
  const priority1Users = new Set([
    ...directEligible.map((m) => m.user_id),
    ...dutyEligibleUsers,
    ...stages.flatMap((s) => [s.approver_id, s.deputy_id]).filter(Boolean),
  ]);
  const allMembers = [...directEligible.map((m) => ({ ...m, direct: true })), ...sharedMembers.filter((m) => !priority1Users.has(m.user_id))];
  const holdersOf = (stageId, dutyId) => {
    const stageGroupIds = new Set(groups.filter((g) => g.stage_id === stageId).map((g) => g.id));
    const stageDuties = duties.filter((d) => stageGroupIds.has(d.group_id) && d.duty_id === dutyId);
    const allowed = stageDuties.length
      ? stageDuties.some((d) => rulesMatch(d.form_rules ?? d.duty_form_rules ?? []))
      : holders.filter((h) => h.duty_id === dutyId).some((h) => rulesMatch(h.form_rules));
    return allowed ? holders.filter((h) => h.duty_id === dutyId).map((h) => h.user_id) : [];
  };
  const membersOf = (groupId) => {
    const by = new Map();
    const add = (userId, name, e) => {
      const m = by.get(userId);
      const grant = {
        permissions: e.permissions, pages: e.pages, scope: e.scope, formRows: e.formRows || [],
        tiles: e.tiles || [], planningForms: e.planningForms || {}, pmsScope: e.pmsScope || [],
      };
      if (!m) {
        by.set(userId, { userId, name, permissions: [...e.permissions], pages: e.pages, scope: e.scope,
          reviewDays: e.reviewDays, via: e.via ? [e.via] : [], grants: [grant],
          ...(e.direct ? { tiles: e.tiles || [], formRules: e.formRules || [], planningForms: e.planningForms || {}, pmsScope: e.pmsScope || [] } : {}) });
        return;
      }
      m.grants.push(grant);
      m.permissions = [...new Set([...m.permissions, ...e.permissions])];
      const open = (x) => !x.pages.length && !x.scope.length;
      if (open(m) || open(e)) { m.pages = []; m.scope = []; }
      else { m.pages = [...new Set([...m.pages, ...e.pages])]; m.scope = [...new Set([...m.scope, ...e.scope])]; }
      if (e.reviewDays && (!m.reviewDays || e.reviewDays < m.reviewDays)) m.reviewDays = e.reviewDays;
      if (e.via) m.via.push(e.via);
      if (e.direct) {
        m.tiles = e.tiles || [];
        m.formRules = e.formRules || [];
        m.planningForms = e.planningForms || {};
        m.pmsScope = e.pmsScope || [];
      }
    };
    for (const m of allMembers.filter((x) => x.group_id === groupId)) {
      add(m.user_id, m.display_name || m.email || null, {
        permissions: m.permissions, pages: [], scope: [], reviewDays: null, via: null,
        formRows: (m.form_rules || []).find((rule) => rule.formId === reportTypeId)?.rows,
        direct: !!m.direct, tiles: m.tiles, formRules: m.form_rules, planningForms: m.planning_forms, pmsScope: m.pms_scope,
      });
    }
    for (const d of duties.filter((x) => x.group_id === groupId)) {
      const effectiveRules = d.form_rules ?? d.duty_form_rules ?? [];
      if (!rulesMatch(effectiveRules)) continue;
      for (const h of holders.filter((x) => x.duty_id === d.duty_id)) {
        // a holder's own access level: of the duty's rights in this group, only those (none set: all of them)
        const perms = h.permissions ? d.permissions.filter((x) => h.permissions.includes(x)) : d.permissions;
        if (!perms.length) continue;
        add(h.user_id, h.display_name || h.email || null, {
          permissions: perms, pages: d.pages || [], scope: d.scope || [], reviewDays: d.review_days, via: d.duty_name,
          formRows: effectiveRules.find((rule) => rule.formId === reportTypeId)?.rows,
          tiles: d.tiles ?? d.duty_tiles ?? [],
          planningForms: d.planning_forms ?? d.duty_planning_forms ?? {},
          pmsScope: d.pms_scope ?? d.duty_pms_scope ?? [],
        });
      }
    }
    return [...by.values()];
  };
  const stageList = stages.map((s) => ({
    id: s.id, seq: s.seq, name: s.name, approverId: s.approver_id, deputyId: s.deputy_id, changeColor: s.change_color || null,
    approverDutyId: s.approver_duty_id, deputyDutyId: s.deputy_duty_id,
    // who acts as the stage's approver and deputy: the person named, or whoever holds the duty named today
    approverIds: s.approver_duty_id ? holdersOf(s.id, s.approver_duty_id) : s.approver_id ? [s.approver_id] : [],
    deputyIds: s.deputy_duty_id ? holdersOf(s.id, s.deputy_duty_id) : s.deputy_id ? [s.deputy_id] : [],
    approverName: s.approver_duty_name || s.approver_name || null, deputyName: s.deputy_duty_name || s.deputy_name || null,
    deadlineDays: s.deadline_days ?? null, deadlineText: s.deadline_text || null,
    groups: groups.filter((g) => g.stage_id === s.id).map((g) => ({
      id: g.id, seq: g.seq, name: g.name, title: g.title, description: g.description,
      members: membersOf(g.id),
      duties: duties.filter((d) => d.group_id === g.id).map((d) => {
        const effectiveRules = d.form_rules ?? d.duty_form_rules ?? [];
        return {
          id: d.id, dutyId: d.duty_id, name: d.duty_name, code: d.duty_code,
          permissions: d.permissions, reviewDays: d.review_days, pages: d.pages || [], scope: d.scope || [],
          tiles: d.tiles ?? d.duty_tiles ?? [],
          formRules: effectiveRules,
          planningForms: d.planning_forms ?? d.duty_planning_forms ?? {},
          pmsScope: d.pms_scope ?? d.duty_pms_scope ?? [],
          holders: holders.filter((h) => h.duty_id === d.duty_id && rulesMatch(effectiveRules)).map((h) => h.display_name || h.email),
        };
      }),
    })),
  }));
  if (contractId) {
    const { rows: [hasShared] } = await db.query(
      `SELECT 1 FROM structure_subscription x JOIN structure_source s ON s.id = x.source_id
        WHERE x.project_id = $1 AND x.contract_id = $2 AND s.contract_id IS DISTINCT FROM $2 LIMIT 1`,
      [projectId, contractId]);
    if (hasShared) {
      const [merged] = await mergeSharedWorkflowAdditions(db, {
        projectId, contractId, reportTypeId,
        items: [{ workflowKey: wid, stageList, pages: [] }],
      });
      return merged.stageList;
    }
  }
  return stageList;
}

// ── a report ─────────────────────────────────────────────────────────────

async function archiveWorkflow(db, { report, snapshot }, finalUserId = null) {
  const users = [...new Set([...snapshot.signatures.flatMap((x) => [x.userId, x.onBehalfOf]),
    ...snapshot.decisions.map((x) => x.userId), finalUserId].filter(Boolean))];
  const { rows } = await db.query("SELECT id, COALESCE(display_name,email) AS name FROM app_user WHERE id=ANY($1::uuid[])", [users]);
  const record = { stages: snapshot.stages, pages: snapshot.pages, names: Object.fromEntries(rows.map((u) => [u.id,u.name])) };
  await db.query("INSERT INTO approved_report_workflow(report_id,project_id,record) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
    [report.id, report.project_id, JSON.stringify(record)]);
}

/**
 * A report's snapshot, its stage deadlines applied first: a stage whose days
 * ran out with the report still there is approved then, by no one, and the
 * report goes on (lib/reports/workflow.mjs `deadlinesPassed`). Written when
 * the report is next read — what is written is when the days ran out, not
 * when someone looked.
 */
export async function snapshotOf(db, { projectId, reportId }) {
  const s = await loadSnapshot(db, { projectId, reportId });
  const passed = wf.deadlinesPassed(s.snapshot, BigInt(Date.now()) * 1000n);
  if (!passed.length) return s;
  return db.transaction(async (tx) => {
    await tx.query("SELECT id FROM report WHERE id=$1 AND project_id=$2 FOR UPDATE", [reportId, projectId]);
    return applyDeadlines(tx, await loadSnapshot(tx, { projectId, reportId }));
  });
}

async function applyDeadlines(db, s) {
  const { id: reportId, project_id: projectId } = s.report;
  const passed = wf.deadlinesPassed(s.snapshot, BigInt(Date.now()) * 1000n);
  if (!passed.length) return s;
  for (const x of passed) {
    const at = new Date(Number(x.t / 1000n)).toISOString();
    await db.query(
      `INSERT INTO report_decision (project_id, report_id, stage_seq, action, version_no, user_id, comment, auto, at)
       VALUES ($1,$2,$3,'approved',$4,NULL,NULL,true,$5)`, [projectId, reportId, x.stageSeq, s.snapshot.versionNo, at]);
    const stage = s.snapshot.stages.find((q) => q.seq === x.stageSeq);
    if (x.final) {
      const { finalizePendingDeletes } = await import("./request-changes.mjs");
      await finalizePendingDeletes(db, { projectId, reportId, snapshot: s.snapshot, userId: null });
      await archiveWorkflow(db, s);
      await db.query(`UPDATE report SET status = 'approved', approved_version = $2, approved_hash = $3, approved_at = $4 WHERE id = $1`,
        [reportId, s.snapshot.versionNo, s.contentHash, at]);
    } else await db.query("UPDATE report SET stage_seq = $2 WHERE id = $1", [reportId, x.next]);
    await LOG(db, projectId, s.report, "approved", { from: stage.name, to: x.final ? STATUS_FA.approved : s.snapshot.stages.find((q) => q.seq === x.next).name,
      comment: `مهلت ${stage.deadlineDays} روزه گذشت: ${stage.deadlineText}`, userId: null });
  }
  const next = await loadSnapshot(db, { projectId, reportId });
  await notifyEditors(db, { projectId, report: next.report, previous: s.snapshot, current: next.snapshot, userId: next.report.created_by });
  return next;
}

async function loadSnapshot(db, { projectId, reportId }) {
  const { rows: [r] } = await db.query(
    `SELECT r.*, (extract(epoch from r.created_at) * 1000000)::bigint::text AS created_t, t.code AS type_code, t.name AS type_name, t.workflow_id, t.form_contract_id
       FROM report r JOIN report_type t ON t.id = r.report_type_id WHERE r.id = $1 AND r.project_id = $2`, [reportId, projectId]);
  if (!r) throw notFound("report");
  const stages = await workflowOf(db, { projectId, reportTypeId: r.report_type_id, workflowId: r.workflow_id, contractId: r.contract_id || r.form_contract_id || null });
  const pages = await pagesOf(db, { workflowId: r.workflow_id });
  const { rows: vers } = await db.query("SELECT version_no, stage_seq FROM report_version WHERE report_id = $1 ORDER BY version_no", [reportId]);
  const { rows: [v] } = await db.query(
    "SELECT version_no, content, content_hash FROM report_version WHERE report_id = $1 ORDER BY version_no DESC LIMIT 1", [reportId]);
  const { rows: sigs } = await db.query(
    `SELECT stage_seq, group_id, user_id, action, version_no, signature_id, on_behalf_of, accept_changes, ${T} AS t FROM report_signature WHERE report_id = $1 ORDER BY at`, [reportId]);
  const { rows: decs } = await db.query(
    `SELECT stage_seq, action, version_no, user_id, comment, auto, ${T} AS t FROM report_decision WHERE report_id = $1 ORDER BY at`, [reportId]);
  const { rows: rec } = await db.query("SELECT DISTINCT user_id FROM report_recipient WHERE report_id = $1", [reportId]);
  return {
    report: r, content: v.content, contentHash: v.content_hash,
    snapshot: {
      status: r.status, stageSeq: r.stage_seq, versionNo: v.version_no, createdT: BigInt(r.created_t), stages, pages,
      versions: vers.map((x) => ({ no: x.version_no, stageSeq: x.stage_seq })),
      signatures: sigs.map((s) => ({ stageSeq: s.stage_seq, groupId: s.group_id, userId: s.user_id, action: s.action, versionNo: s.version_no,
        signatureId: s.signature_id, onBehalfOf: s.on_behalf_of, acceptChanges: s.accept_changes, t: BigInt(s.t) })),
      decisions: decs.map((d) => ({ stageSeq: d.stage_seq, action: d.action, versionNo: d.version_no, userId: d.user_id, comment: d.comment, auto: d.auto, t: BigInt(d.t) })),
    },
    recipients: rec.map((x) => x.user_id),
  };
}

export async function createReport(db, input) {
  return db.transaction((tx) => createReportLocked(tx, input));
}
async function createReportLocked(db, { projectId, reportTypeId, reportDate, title = null, content = {}, reportNo = null, userId, checkRows = null, contractId = null }) {
  const { rows: [type] } = await db.query("SELECT * FROM report_type WHERE id = $1 AND project_id = $2", [reportTypeId, projectId]);
  if (!type) throw notFound("report type");
  if (!type.active) throw bad(`نوع گزارش «${type.name}» غیرفعال است.`);
  // a form is written only while it has a workflow to go through (owner's requirements 2026-10-18, item 3)
  if (!type.workflow_id) throw bad(`برای «${type.name}» گردش کاری تعیین نشده است؛ فرم بدون گردش کار فعال ثبت نمی‌شود.`);
  await db.query("SELECT id FROM workflow WHERE id=$1 FOR KEY SHARE", [type.workflow_id]);
  if (!reportDate) throw bad("تاریخ گزارش لازم است.");
  if (iso(reportDate) > latestToday()) throw bad(`تاریخ ${iso(reportDate)} هنوز نرسیده است.`);
  const effectiveContractId = contractId || type.form_contract_id || null;
  const stages = await workflowOf(db, { projectId, reportTypeId, contractId: effectiveContractId });
  allow(wf.checkCreate(stages, userId));
  if (checkRows) await checkRows(stages);
  const no = await numberOr(db, { projectId, form: "report", scope: type.code, typed: reportNo });
  const { rows: [r] } = await db.query(
    `INSERT INTO report (project_id, report_type_id, contract_id, report_no, report_date, title, stage_seq, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [projectId, reportTypeId, effectiveContractId, no, reportDate, blank(title), stages[0].seq, userId]);
  await db.query(
    `INSERT INTO report_version (project_id, report_id, version_no, stage_seq, content, content_hash, edited_by)
     VALUES ($1,$2,1,$3,$4,$5,$6)`, [projectId, r.id, stages[0].seq, JSON.stringify(content), hash(content), userId]);
  await LOG(db, projectId, r, "created", { to: stages[0].name, comment: blank(title), userId });
  await notifyEditors(db, { projectId, report: r, current: { stages, status: r.status, stageSeq: r.stage_seq, versionNo: 1, signatures: [], decisions: [] }, userId, contractId: effectiveContractId });
  await notifyWorkflowChange(db, {
    projectId, report: r, stages, stageSeq: r.stage_seq, userId, contractId: effectiveContractId,
    title: `ثبت درخواست جدید ${r.report_no}${r.title ? ` — ${r.title}` : ""}`,
    body: `درخواست جدید ${r.report_no} در مرحلهٔ «${stages[0].name}» ثبت شد.`,
  });
  return r;
}

/** A new version of the content. The same content again is refused: it would only make signatures lapse. */
export async function editReport(db, { projectId, reportId, content, userId, inspect = null }) {
  const s = await snapshotOf(db, { projectId, reportId });
  // a report kind with row rules says what this change does (rows added / changed / removed), or refuses it
  const change = inspect ? await inspect(s.content, s.snapshot) : null;
  const verdict = allow(wf.checkEdit(s.snapshot, userId, change));
  if (hash(content) === s.contentHash) throw bad("محتوا تغییری نکرده است.");
  const versionNo = s.snapshot.versionNo + 1;
  await db.query(
    `INSERT INTO report_version (project_id, report_id, version_no, stage_seq, content, content_hash, edited_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`, [projectId, reportId, versionNo, s.snapshot.stageSeq, JSON.stringify(content), hash(content), userId]);
  await LOG(db, projectId, s.report, "updated", {
    comment: verdict.lapses.length ? `نسخهٔ ${versionNo}؛ ${verdict.lapses.length} امضا باید دوباره داده شود` : `نسخهٔ ${versionNo}`, userId });
  await notifyWorkflowChange(db, {
    projectId, report: s.report, stages: s.snapshot.stages, stageSeq: s.snapshot.stageSeq, userId,
    title: `تغییر در درخواست ${s.report.report_no} (نسخهٔ ${versionNo})`,
    body: `محتوای درخواست ${s.report.report_no} ویرایش و نسخهٔ ${versionNo} ثبت شد.`,
  });
  return { versionNo, lapsed: verdict.lapses.length };
}

export async function signReport(db, { projectId, reportId, groupId = null, acceptChanges = false, userId }) {
  const s = await snapshotOf(db, { projectId, reportId });
  const v = allow(wf.checkSign(s.snapshot, userId, groupId));
  // the image in use now goes with the signature: changing it later does not change what was signed
  const image = await currentSignature(db, { userId });
  await db.query(
    `INSERT INTO report_signature (project_id, report_id, stage_seq, group_id, user_id, action, version_no, signature_id, on_behalf_of, accept_changes)
     VALUES ($1,$2,$3,$4,$5,'sign',$6,$7,$8,$9)`, [projectId, reportId, s.snapshot.stageSeq, v.groupId, userId, s.snapshot.versionNo, image?.id || null,
      wf.onBehalfOf(s.snapshot, s.snapshot.stageSeq, userId), acceptChanges === true]);
  await LOG(db, projectId, s.report, "signed", { comment: `نسخهٔ ${s.snapshot.versionNo}${acceptChanges === true ? "؛ تغییرات مرحله را می‌پذیرد" : ""}`, userId });
}

export async function withdrawSignature(db, { projectId, reportId, groupId = null, userId }) {
  const s = await snapshotOf(db, { projectId, reportId });
  const v = allow(wf.checkWithdraw(s.snapshot, userId, groupId));
  const own = wf.signaturesAt(s.snapshot, s.snapshot.stageSeq).find((x) => x.userId === userId && x.groupId === v.groupId);
  await db.query(
    `INSERT INTO report_signature (project_id, report_id, stage_seq, group_id, user_id, action, version_no)
     VALUES ($1,$2,$3,$4,$5,'withdraw',$6)`, [projectId, reportId, s.snapshot.stageSeq, v.groupId, userId, own.versionNo]);
  await LOG(db, projectId, s.report, "withdrawn", { userId });
}

/** Final approval of the stage the report is at: on to the next stage, or — at the last — the record. */
export async function approveStage(db, input) {
  return db.transaction(async (tx) => {
    await tx.query("SELECT id FROM report WHERE id=$1 AND project_id=$2 FOR UPDATE", [input.reportId, input.projectId]);
    return approveStageLocked(tx, input);
  });
}
async function approveStageLocked(db, { projectId, reportId, comment = null, userId }) {
  const s = await snapshotOf(db, { projectId, reportId });
  const v = allow(wf.checkApprove(s.snapshot, userId));
  const stage = s.snapshot.stages.find((x) => x.seq === s.snapshot.stageSeq);
  await db.query(
    `INSERT INTO report_decision (project_id, report_id, stage_seq, action, version_no, user_id, comment, on_behalf_of)
     VALUES ($1,$2,$3,'approved',$4,$5,$6,$7)`, [projectId, reportId, s.snapshot.stageSeq, s.snapshot.versionNo, userId, blank(comment), v.onBehalfOf || null]);
  let r;
  if (v.final) {
    const { finalizePendingDeletes } = await import("./request-changes.mjs");
    await finalizePendingDeletes(db, { projectId, reportId, snapshot: s.snapshot, userId });
    await archiveWorkflow(db, s, userId);
    ({ rows: [r] } = await db.query(
      `UPDATE report SET status = 'approved', approved_version = $2, approved_hash = $3, approved_at = now() WHERE id = $1 RETURNING *`,
      [reportId, s.snapshot.versionNo, s.contentHash]));
  } else {
    ({ rows: [r] } = await db.query("UPDATE report SET stage_seq = $2 WHERE id = $1 RETURNING *", [reportId, v.next]));
  }
  const to = v.final ? STATUS_FA.approved : s.snapshot.stages.find((x) => x.seq === v.next).name;
  await LOG(db, projectId, s.report, "approved", { from: stage.name, to, comment: blank(comment), userId });
  if (!v.final) {
    await notifyEditors(db, { projectId, report: r, previous: s.snapshot, current: { ...s.snapshot, stageSeq: r.stage_seq }, userId });
  } else {
    await notifyWorkflowChange(db, {
      projectId, report: r, stages: s.snapshot.stages, stageSeq: s.snapshot.stageSeq, userId,
      title: `تأیید نهایی درخواست ${r.report_no}`,
      body: `درخواست ${r.report_no} به تأیید نهایی رسید.`,
    });
  }
  return r;
}

export async function returnReport(db, { projectId, reportId, comment, userId }) {
  const s = await snapshotOf(db, { projectId, reportId });
  const v = allow(wf.checkReturn(s.snapshot, userId, comment));
  await db.query(
    `INSERT INTO report_decision (project_id, report_id, stage_seq, action, version_no, user_id, comment)
     VALUES ($1,$2,$3,'returned',$4,$5,$6)`, [projectId, reportId, s.snapshot.stageSeq, s.snapshot.versionNo, userId, blank(comment)]);
  const { rows: [r] } = await db.query("UPDATE report SET stage_seq = $2 WHERE id = $1 RETURNING *", [reportId, v.to]);
  const name = (seq) => s.snapshot.stages.find((x) => x.seq === seq).name;
  await LOG(db, projectId, s.report, "returned", { from: name(s.snapshot.stageSeq), to: name(v.to), comment: blank(comment), userId });
  await notifyEditors(db, { projectId, report: r, previous: s.snapshot, current: { ...s.snapshot, stageSeq: r.stage_seq }, userId });
  await notifyWorkflowChange(db, {
    projectId, report: r, stages: s.snapshot.stages, stageSeq: r.stage_seq, userId,
    title: `برگشت درخواست ${r.report_no} به مرحلهٔ «${name(v.to)}»`,
    body: blank(comment) || "درخواست برای اصلاح برگشت داده شد.",
  });
  return r;
}

/** Cancel — marks request cancelled and registers a 24-hour restore record. */
export async function cancelReport(db, { projectId, reportId, comment, userId }) {
  const s = await snapshotOf(db, { projectId, reportId });
  allow(wf.checkCancel(s.snapshot, userId, comment));
  await db.query(
    `INSERT INTO report_decision (project_id, report_id, stage_seq, action, version_no, user_id, comment)
     VALUES ($1,$2,$3,'cancelled',$4,$5,$6)`, [projectId, reportId, s.snapshot.stageSeq, s.snapshot.versionNo, userId, blank(comment)]);
  const { rows: [r] } = await db.query("UPDATE report SET status = 'cancelled' WHERE id = $1 RETURNING *", [reportId]);
  const { rejectPendingDeletes } = await import("./request-changes.mjs");
  await rejectPendingDeletes(db, { projectId, reportId });
  const { rows: [rt] } = await db.query("SELECT workflow_id FROM report_type WHERE id = $1", [r.report_type_id]);
  await db.query(
    `INSERT INTO report_recovery (project_id, contract_id, report_id, report_type_id, workflow_id, report_no, title, delete_mode, reason, snapshot_json, deleted_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'cancelled',$8,$9::jsonb,$10)`,
    [projectId, r.contract_id || null, r.id, r.report_type_id, rt?.workflow_id || null, r.report_no, r.title || null, blank(comment), JSON.stringify({ prevStageSeq: s.snapshot.stageSeq }), userId]);
  await LOG(db, projectId, s.report, "cancelled", { comment: blank(comment), userId });
  await notifyWorkflowChange(db, {
    projectId, report: r, stages: s.snapshot.stages, stageSeq: s.snapshot.stageSeq, userId,
    title: `لغو درخواست ${r.report_no}`,
    body: blank(comment) || "درخواست لغو شد (تا ۲۴ ساعت قابل بازیابی است).",
  });
  return r;
}

/**
 * Hard-delete an unapproved request completely from active tables (including history),
 * while retaining a 24-hour restorable snapshot in `report_recovery`.
 */
export async function hardDeleteReport(db, { projectId, reportId, comment = "حذف کامل درخواست از سیستم", userId }) {
  const s = await snapshotOf(db, { projectId, reportId });
  allow(wf.checkCancel(s.snapshot, userId, comment || "حذف کامل"));
  const run = async (tx) => {
    const [{ rows: [rep] }, { rows: versions }, { rows: signatures }, { rows: decisions }, { rows: changes }] = await Promise.all([
      tx.query("SELECT * FROM report WHERE id = $1 AND project_id = $2", [reportId, projectId]),
      tx.query("SELECT * FROM report_version WHERE report_id = $1 ORDER BY version_no", [reportId]),
      tx.query("SELECT * FROM report_signature WHERE report_id = $1 ORDER BY at", [reportId]),
      tx.query("SELECT * FROM report_decision WHERE report_id = $1 ORDER BY at", [reportId]),
      tx.query("SELECT * FROM request_change_log WHERE report_id = $1 AND project_id = $2 ORDER BY created_at", [reportId, projectId]),
    ]);
    if (!rep) throw notFound("report");
    const { rows: [rt] } = await tx.query("SELECT workflow_id FROM report_type WHERE id = $1", [rep.report_type_id]);
    const snapshotJson = { report: rep, versions, signatures, decisions, changes };
    const { rows: [rec] } = await tx.query(
      `INSERT INTO report_recovery (project_id, contract_id, report_id, report_type_id, workflow_id, report_no, title, delete_mode, reason, snapshot_json, deleted_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'hard_deleted',$8,$9::jsonb,$10) RETURNING *`,
      [projectId, rep.contract_id || null, rep.id, rep.report_type_id, rt?.workflow_id || null, rep.report_no, rep.title || null, blank(comment), JSON.stringify(snapshotJson), userId]);
    await tx.query("DELETE FROM request_change_log WHERE report_id = $1 AND project_id = $2", [reportId, projectId]);
    await tx.query("DELETE FROM report WHERE id = $1 AND project_id = $2", [reportId, projectId]);
    await LOG(tx, projectId, rep, "deleted", { comment: `حذف کامل درخواست (${blank(comment) || "—"})`, userId });
    return { deleted: true, hardDeleted: true, recoveryId: rec.id, expiresAt: rec.expires_at };
  };
  return db.inTransaction || !db.transaction ? run(db) : db.transaction(run);
}

/** List cancelled and hard-deleted requests still within their 24-hour restore window. */
export async function listRecoverableRequests(db, { projectId, workflowId = null } = {}) {
  const { rows } = await db.query(
    `SELECT rr.id, rr.report_id, rr.workflow_id, rr.report_no, rr.title, rr.delete_mode, rr.reason,
            rr.deleted_at, rr.expires_at, COALESCE(u.display_name, u.email) AS deleted_by_name
       FROM report_recovery rr
       LEFT JOIN app_user u ON u.id = rr.deleted_by
      WHERE rr.project_id = $1
        AND rr.restored_at IS NULL
        AND rr.expires_at > now()
        AND ($2::uuid IS NULL OR rr.workflow_id = $2::uuid)
      ORDER BY rr.deleted_at DESC`,
    [projectId, workflowId || null]);
  return rows;
}

/** Restore a cancelled or hard-deleted request within 24 hours. */
export async function restoreDeletedRequest(db, { projectId, recoveryId, userId }) {
  const run = async (tx) => {
    const { rows: [rec] } = await tx.query(
      `SELECT * FROM report_recovery WHERE id = $1 AND project_id = $2 AND restored_at IS NULL`,
      [recoveryId, projectId]);
    if (!rec) throw bad("رکورد بازیابی یافت نشد یا پیش‌تر بازیابی شده است.");
    if (new Date(rec.expires_at).getTime() <= Date.now()) {
      throw bad("مهلت ۲۴ ساعته بازیابی این درخواست به پایان رسیده است.");
    }
    if (rec.delete_mode === "cancelled") {
      await tx.query(`UPDATE report SET status = 'open' WHERE id = $1 AND project_id = $2`, [rec.report_id, projectId]);
    } else {
      const snap = rec.snapshot_json || {};
      const r = snap.report;
      if (!r) throw bad("اطلاعات پشتیبان این درخواست کامل نیست.");
      await tx.query(
        `INSERT INTO report (id, project_id, report_type_id, contract_id, report_no, report_date, title, status, stage_seq, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'open',$8,$9,$10) ON CONFLICT (id) DO NOTHING`,
        [r.id, r.project_id, r.report_type_id, r.contract_id || null, r.report_no, r.report_date, r.title || null, r.stage_seq, r.created_by, r.created_at]);
      for (const v of snap.versions || []) {
        await tx.query(
          `INSERT INTO report_version (project_id, report_id, version_no, stage_seq, content, content_hash, edited_by, edited_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
          [v.project_id, v.report_id, v.version_no, v.stage_seq, typeof v.content === "string" ? v.content : JSON.stringify(v.content || {}), v.content_hash, v.edited_by, v.edited_at]);
      }
      for (const sig of snap.signatures || []) {
        await tx.query(
          `INSERT INTO report_signature (project_id, report_id, stage_seq, group_id, user_id, action, version_no, signature_id, on_behalf_of, accept_changes, at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING`,
          [sig.project_id, sig.report_id, sig.stage_seq, sig.group_id, sig.user_id, sig.action, sig.version_no, sig.signature_id, sig.on_behalf_of, !!sig.accept_changes, sig.at]);
      }
      for (const dec of snap.decisions || []) {
        await tx.query(
          `INSERT INTO report_decision (project_id, report_id, stage_seq, action, version_no, user_id, comment, on_behalf_of, at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
          [dec.project_id, dec.report_id, dec.stage_seq, dec.action, dec.version_no, dec.user_id, dec.comment, dec.on_behalf_of, dec.at]);
      }
      for (const ch of snap.changes || []) {
        await tx.query(
          `INSERT INTO request_change_log (id, project_id, contract_id, report_id, workflow_id, form_key, entity_id, pms_id, version_id, parent_id, action, stage_seq, stage_name, stage_color, before_data, after_data, changed_fields, summary_value, comment, created_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16::jsonb,$17::jsonb,$18,$19,$20,$21) ON CONFLICT (id) DO NOTHING`,
          [ch.id, ch.project_id, ch.contract_id || null, ch.report_id, ch.workflow_id || null, ch.form_key, ch.entity_id, ch.pms_id || null, ch.version_id || null, ch.parent_id || null, ch.action, ch.stage_seq, ch.stage_name || null, ch.stage_color || null, ch.before_data ? JSON.stringify(ch.before_data) : null, ch.after_data ? JSON.stringify(ch.after_data) : null, JSON.stringify(ch.changed_fields || {}), ch.summary_value || null, ch.comment || null, ch.created_by || null, ch.created_at]);
      }
    }
    await tx.query(`UPDATE report_recovery SET restored_at = now(), restored_by = $2 WHERE id = $1`, [recoveryId, userId]);
    await LOG(tx, projectId, { id: rec.report_id, report_no: rec.report_no }, "restored", { comment: "بازیابی درخواست در بازه ۲۴ ساعته", userId });
    return { restored: true, reportId: rec.report_id, reportNo: rec.report_no };
  };
  return db.inTransaction || !db.transaction ? run(db) : db.transaction(run);
}

/** Send to one or more project members at once; they may then read it. */
export async function sendReport(db, { projectId, reportId, userIds = [], note = null, userId }) {
  const s = await snapshotOf(db, { projectId, reportId });
  if (!wf.canView(s.snapshot.stages, userId, s.recipients)) throw forbidden("شما به این گزارش دسترسی ندارید.");
  if (s.report.contract_id && wf.reportRowReader(s.snapshot.stages, s.snapshot.pages, userId)) {
    throw forbidden("ارسال گزارش به دسترسی کامل به ردیف‌های آن نیاز دارد.");
  }
  const ids = [...new Set(userIds)].filter((x) => x && x !== userId);
  if (!ids.length) throw bad("دست‌کم یک گیرنده انتخاب کنید.");
  const { rows: members } = await db.query(
    "SELECT user_id FROM project_member WHERE project_id = $1 AND user_id = ANY($2::uuid[])", [projectId, ids]);
  if (members.length !== ids.length) throw bad("همهٔ گیرنده‌ها باید عضو پروژه باشند.");
  for (const id of ids) {
    await db.query(
      "INSERT INTO report_recipient (project_id, report_id, user_id, sent_by, stage_seq, note) VALUES ($1,$2,$3,$4,$5,$6)",
      [projectId, reportId, id, userId, s.snapshot.stageSeq, blank(note)]);
  }
  await LOG(db, projectId, s.report, "sent", { comment: `${ids.length} گیرنده`, userId });
  return ids.length;
}

/**
 * One report as `userId` may see it: content, what they may do now, the
 * signature boxes, versions and decisions. Refused to anyone not in its
 * workflow and not sent it.
 */
export async function reportView(db, { projectId, reportId, userId, allowReadOnly = false }) {
  return reportViewFromSnapshot(db, await snapshotOf(db, { projectId, reportId }), userId, { allowReadOnly });
}

export async function reportViewFromSnapshot(db, s, userId, { allowReadOnly = false } = {}) {
  const reportId = s.report.id;
  const inWorkflow = wf.canView(s.snapshot.stages, userId, s.recipients);
  const isCreator = s.report.created_by === userId;
  if (!inWorkflow && !isCreator && !allowReadOnly) throw forbidden("شما به این گزارش دسترسی ندارید.");
  const readOnlyFallback = !inWorkflow && !isCreator && allowReadOnly;
  const { rows: versions } = await db.query(
    `SELECT v.version_no, v.stage_seq, v.content_hash, v.edited_at, u.display_name AS edited_by
       FROM report_version v LEFT JOIN app_user u ON u.id = v.edited_by WHERE v.report_id = $1 ORDER BY v.version_no`, [reportId]);
  const { rows: names } = await db.query(
    "SELECT id, display_name, email FROM app_user WHERE id = ANY($1::uuid[])",
    [[...new Set(s.snapshot.signatures.flatMap((x) => [x.userId, x.onBehalfOf]).concat(s.snapshot.decisions.map((d) => d.userId)).filter(Boolean))]]);
  const archive = s.report.status === "approved" && (await db.query(
    "SELECT record FROM approved_report_workflow WHERE report_id=$1", [reportId])).rows[0]?.record;
  const who = new Map(names.map((n) => [n.id, n.display_name || n.email || null]));
  const displayName = (id) => archive ? archive.names[id] ?? null : who.get(id) ?? null;
  const at = (t) => new Date(Number(t / 1000n)).toISOString();
  const can = (v) => v.ok;
  const snap = archive ? { ...s.snapshot, stages: archive.stages, pages: archive.pages } : s.snapshot;
  const content = await visibleContractContent(db, { contractId: s.report.contract_id, content: s.content, stages: s.snapshot.stages, pages: s.snapshot.pages, userId });
  const edit = wf.checkEdit(snap, userId, {});
  const rights = wf.editRights(snap, userId);
  const cancelVerdict = wf.checkCancel(snap, userId, "-");
  return {
    report: { ...s.report, created_t: undefined, status_fa: STATUS_FA[s.report.status],
      stage_name: snap.stages.find((x) => x.seq === snap.stageSeq)?.name || null },
    content, versionNo: snap.versionNo, contentHash: s.contentHash,
    record: s.report.status === "approved" ? { versionNo: s.report.approved_version, hash: s.report.approved_hash } : null,
    may: {
      edit: edit.ok,
      // why not, when the user works at the stage but the content is signed: the page says it is view-only
      editWhy: edit.ok ? null : edit.reason,
      addContent: edit.ok && rights.has("add_content"),
      editContent: edit.ok && rights.has("edit"),
      deleteContent: edit.ok && rights.has("delete_content"),
      // the groups the user can sign for now (ordered by stage/group priority, with approver fallback)
      signFor: (() => {
        const direct = wf.groupsOf(snap.stages, userId, snap.stageSeq)
          .sort((a, b) => (a.groupSeq ?? 0) - (b.groupSeq ?? 0))
          .filter((g) => can(wf.checkSign(snap, userId, g.groupId)))
          .map((g) => g.groupId);
        if (direct.length) return direct;
        const fallback = wf.checkSign(snap, userId);
        return fallback.ok && fallback.groupId ? [fallback.groupId] : [];
      })(),
      withdraw: can(wf.checkWithdraw(snap, userId)) || wf.signaturesAt(snap, snap.stageSeq).filter((x) => x.userId === userId).length > 1,
      approve: can(wf.checkApprove(snap, userId)), return: can(wf.checkReturn(snap, userId, "-")),
      cancel: cancelVerdict.ok,
      cancelWhy: cancelVerdict.ok ? null : cancelVerdict.reason,
      hasWorkflowAccess: !readOnlyFallback,
      readOnlyBanner: readOnlyFallback ? READ_ONLY_BANNER : null,
    },
    signatureBoxes: wf.signatureBoxes(snap).map((st) => {
      const due = st.stageSeq === snap.stageSeq && s.report.status === "open" ? wf.reviewDue(snap, st.stageSeq) : [];
      return { ...st, auto: st.auto ? { text: st.auto.text, at: at(st.auto.t) } : null,
        deadlineDays: snap.stages.find((x) => x.seq === st.stageSeq)?.deadlineDays ?? null,
        // when a stage with days runs out of them, if the report is there now
        deadlineAt: st.stageSeq === snap.stageSeq && s.report.status === "open" && snap.stages.find((x) => x.seq === st.stageSeq)?.deadlineDays
          ? at(wf.arrivedAt(snap, st.stageSeq) + BigInt(snap.stages.find((x) => x.seq === st.stageSeq).deadlineDays) * 86400000000n) : null,
        groups: st.groups.map((g) => {
        const d = due.find((x) => x.groupId === g.groupId);
        return { ...g, reviewDays: d?.reviewDays ?? null, due: d?.due ?? null, autoText: st.auto?.text || null,
          overdue: !!d?.due && Date.parse(d.due) < Date.now() && !g.signatures.some((x) => x.current),
          signatures: g.signatures.map((x) => ({ userId: x.userId, name: displayName(x.userId), versionNo: x.versionNo, current: x.current,
            acceptChanges: x.acceptChanges, signatureId: x.signatureId, at: at(x.t), onBehalfOf: x.onBehalfOf ? (displayName(x.onBehalfOf) || "—") : null })) };
      }) };
    }),
    pages: snap.pages,
    versions,
    decisions: snap.decisions.map((d) => ({ stageSeq: d.stageSeq, action: d.action, versionNo: d.versionNo, by: displayName(d.userId),
      signatureId: d.action === "approved" && d.userId ? snap.signatures.filter((entry) => entry.action === "sign" && entry.stageSeq === d.stageSeq &&
        entry.userId === d.userId && entry.versionNo === d.versionNo && entry.t <= d.t).at(-1)?.signatureId ?? null : null,
      comment: d.comment, auto: !!d.auto,
      // a deadline's approval says so, in the stage's own words
      autoText: d.auto ? snap.stages.find((x) => x.seq === d.stageSeq)?.deadlineText || null : null, at: at(d.t) })),
  };
}

/** The content of one version, for comparing or printing an earlier state. */
export async function reportVersion(db, { projectId, reportId, versionNo, userId }) {
  const s = await snapshotOf(db, { projectId, reportId });
  if (!wf.canView(s.snapshot.stages, userId, s.recipients)) throw forbidden("شما به این گزارش دسترسی ندارید.");
  const { rows: [v] } = await db.query(
    "SELECT version_no, stage_seq, content, content_hash, edited_by, edited_at FROM report_version WHERE report_id = $1 AND version_no = $2",
    [reportId, versionNo]);
  if (!v) throw notFound("version");
  const content = await visibleContractContent(db, { contractId: s.report.contract_id, content: v.content,
    stages: s.snapshot.stages, pages: s.snapshot.pages, userId });
  return { ...v, content };
}

/** The reports of a type that `userId` may see, newest first. */
export async function listReports(db, { projectId, reportTypeId, userId, contractId = null, allowReadOnly = false }) {
  const stages = await workflowOf(db, { projectId, reportTypeId, contractId });
  const inWorkflow = wf.canView(stages, userId);
  const canSeeAll = inWorkflow || allowReadOnly;
  // a stage whose days run out moves its reports on: settled before they are listed
  if (stages.some((x) => x.deadlineDays)) {
    const { rows: open } = await db.query("SELECT id FROM report WHERE project_id = $1 AND report_type_id = $2 AND status = 'open'", [projectId, reportTypeId]);
    for (const r of open) await snapshotOf(db, { projectId, reportId: r.id });
  }
  const { rows } = await db.query(
    `SELECT r.id, r.report_no, r.report_date, r.title, r.status, r.stage_seq, COALESCE((SELECT saved ->> 'name' FROM jsonb_array_elements(a.record -> 'stages') saved
              WHERE (saved ->> 'seq')::int = r.stage_seq), s.name) AS stage_name,
            (SELECT max(version_no) FROM report_version v WHERE v.report_id = r.id) AS version_no
       FROM report r JOIN report_type t ON t.id = r.report_type_id
       LEFT JOIN report_stage s ON s.workflow_id = t.workflow_id AND s.seq = r.stage_seq
       LEFT JOIN approved_report_workflow a ON a.report_id=r.id
      WHERE r.project_id = $1 AND r.report_type_id = $2
        AND ($3 OR r.created_by = $4 OR EXISTS (SELECT 1 FROM report_recipient x WHERE x.report_id = r.id AND x.user_id = $4))
        AND ($5::uuid IS NULL OR COALESCE(r.contract_id, t.form_contract_id) IS NULL OR COALESCE(r.contract_id, t.form_contract_id) = $5::uuid)
      ORDER BY r.report_date DESC, r.report_no DESC`, [projectId, reportTypeId, canSeeAll, userId, contractId || null]);
  return rows.map((r) => ({ ...r, status_fa: STATUS_FA[r.status] }));
}
