/**
 * A version's planning rows (activity_plan, migration 083; the rules are
 * lib/eps/planning.mjs): which of the PMS's activities the version carries,
 * with their start, finish, work done before and planned quantity. Rows are
 * added one or many at a time, edited where they stand, copied between
 * versions of one PMS and read from an Excel sheet. Call inside
 * `withProject`.
 */
import { visibleActivity } from "./duty-pms-scope.mjs";
import * as XLSX from "xlsx";
import { calendarById } from "./contract-calendars.mjs";
import * as eps from "./eps.mjs";
import { activityView, progressLines } from "./eps-activities.mjs";
import * as pl from "../../eps/planning.mjs";
import { logEvent } from "./log.mjs";
import { COST_COLS, PLAN_COST_FIELDS } from "../../eps/costs.mjs";

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_INPUT" });
const notFound = (x) => Object.assign(new Error(`${x} not found`), { status: 404 });
const iso = (d) => (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : d ? String(d).slice(0, 10) : null);
const n = (v) => (v === null || v === undefined ? null : Number(v));
/** The cost and float a call sends for a planning row (lib/eps/costs.mjs): left out, kept; a cost is never below zero. */
function planCosts(input) {
  const out = {};
  for (const f of PLAN_COST_FIELDS) {
    const v = input[f.key];
    if (v === undefined) continue;
    if (v === null || String(v).trim() === "") { out[f.col] = null; continue; }
    const x = Number(String(v).replace(/[٬,]/g, ""));
    if (!Number.isFinite(x)) throw bad(`${f.head}: «${v}» عدد نیست.`);
    if (f.cost && x < 0) throw bad(`${f.head} منفی نمی‌شود.`);
    out[f.col] = x;
  }
  return out;
}
const LOG = (db, projectId, label, comment, userId) => logEvent(db, { projectId, section: "controls", entityType: "eps", entityId: null, label, action: "updated", comment, userId });

/** Every activity of the version's PMS as the tree holds it (no version over it): id → activity with its node code. */
async function treeActs(db, projectId, v) {
  const view = await activityView(db, { projectId, pmsId: v.pms_id });
  const out = new Map();
  const walk = (node) => { for (const a of node.activities) out.set(a.id, { ...a, node_code: node.code, node_name: node.name }); node.children.forEach(walk); };
  view.roots.forEach(walk);
  return out;
}

async function versionOf(db, projectId, versionId) {
  const v = await eps.planOf(db, projectId, { versionId });
  if (!v.isVersion) throw bad("نسخه را انتخاب کنید.");
  return v;
}

/** Fetch stage-1 vs later-stage approved volume_plan changes from request_change_log for planning rows. */
async function planningStageDiffs(db, projectId, entityIds = []) {
  const map = new Map();
  if (!entityIds.length) return map;
  const { rows: logs } = await db.query(
    `SELECT l.entity_id, l.stage_seq, l.stage_color, l.before_data, l.after_data, r.status
       FROM request_change_log l
       JOIN report r ON r.id = l.report_id
      WHERE l.project_id = $1 AND l.form_key = 'planning' AND l.entity_id = ANY($2::uuid[])
        AND r.status <> 'cancelled'
      ORDER BY l.created_at ASC`,
    [projectId, entityIds]
  );
  for (const l of logs) {
    const cur = map.get(l.entity_id) || { stage1VolumePlan: null, stageColor: null, stageChanged: false };
    const beforeV = l.before_data?.volume_plan ?? null;
    const afterV = l.after_data?.volume_plan ?? null;
    if (l.stage_seq === 1) {
      if (afterV != null) cur.stage1VolumePlan = Number(afterV);
      else if (beforeV != null && cur.stage1VolumePlan == null) cur.stage1VolumePlan = Number(beforeV);
    } else if (l.stage_seq > 1 && afterV != null) {
      if (cur.stage1VolumePlan == null && beforeV != null) cur.stage1VolumePlan = Number(beforeV);
      if (cur.stage1VolumePlan != null && Number(afterV) !== cur.stage1VolumePlan) {
        cur.stageChanged = true;
        cur.stageColor = l.stage_color || cur.stageColor || "#1d4ed8";
      }
    }
    map.set(l.entity_id, cur);
  }
  return map;
}

/** The version's planning rows, each with its activity and the figures it leads to. */
export async function planRows(db, { projectId, versionId, dutyScope = null }) {
  const v = await versionOf(db, projectId, versionId);
  const acts = await treeActs(db, projectId, v);
  const { rows } = await db.query("SELECT * FROM activity_plan WHERE version_id = $1 ORDER BY seq, created_at", [versionId]);
  const diffs = await planningStageDiffs(db, projectId, rows.flatMap((p) => [p.id, p.activity_id]));
  const list = rows.filter((p) => visibleActivity(dutyScope, v.pms_id, p.activity_id)).map((p) => {
    const a = acts.get(p.activity_id) || null;
    const d = diffs.get(p.id) || diffs.get(p.activity_id) || null;
    const row = { ...p, start_on: iso(p.start_on), end_on: iso(p.end_on), done_before: n(p.done_before), volume_plan: n(p.volume_plan),
      stage1VolumePlan: d?.stageChanged ? d.stage1VolumePlan : null,
      stageColor: d?.stageChanged ? d.stageColor : null,
      stageChanged: !!d?.stageChanged,
      ...Object.fromEntries(COST_COLS.map((c) => [c, n(p[c])])) };
    return { ...row, ...pl.planFigures(row, { ...a, calendar: v.calendars.find((c) => c.id === p.calendar_id) ?? v.calendar }), code: a?.code, name: a?.name, node_code: a?.node_code, node_name: a?.node_name, unit: a?.unit || null,
      activityNo: a?.activity_no || null, done: a?.done ?? null, pct: a?.pct ?? null };
  });
  return { version: { id: v.id, code: v.code, title: v.title, master: v.master, pms_id: v.pms_id, pms_code: v.pms_code, contract_id: v.contract_id }, rows: list };
}

/** History of the selected activity across planning versions of the same PMS.
 * Read-only: each version keeps its own planned values; execution quantities
 * are drawn from the latest non-cancelled daily reports.
 */
export async function activityPlanningHistory(db, { projectId, versionId, activityId }) {
  const v = await versionOf(db, projectId, versionId);
  const acts = await treeActs(db, projectId, v);
  const a = acts.get(activityId);
  if (!a) throw notFound("activity");
  const { rows: versions } = await db.query(
    `SELECT x.*, v.code AS version_code, v.title AS version_title,
            v.description AS version_description, v.seq AS version_seq, v.calendar_id AS version_calendar_id
       FROM activity_plan x JOIN eps_version v ON v.id = x.version_id
      WHERE x.project_id = $1 AND v.pms_id = $2 AND x.activity_id = $3
      ORDER BY v.seq, v.code`, [projectId, v.pms_id, activityId]);
  const diffs = await planningStageDiffs(db, projectId, [...versions.map((x) => x.id), activityId]);
  const lines = await progressLines(db, { projectId, contractId: v.contract_id });
  const done = lines.filter((l) => l.activityId === activityId)
    .reduce((sum, l) => sum + Number(l.qty || 0), 0);
  const doneToDate = a.done == null ? done : Number(a.done);
  const actualVolume = a.volumeActual == null ? null : Number(a.volumeActual);
  return {
    activity: { id: a.id, code: a.code, activityNo: a.activity_no || null, name: a.name, unit: a.unit || null },
    rows: pl.activityHistoryChanges(versions.map((x) => {
      const start = iso(x.start_on) || a.plan_start || null;
      const end = iso(x.end_on) || a.plan_end || null;
      const actualStart = a.actual_start || null, actualEnd = a.actual_end || null;
      const d = diffs.get(x.id) || diffs.get(activityId) || null;
      return {
        id: x.id, versionId: x.version_id, versionCode: x.version_code,
        versionTitle: x.version_title, versionDescription: x.version_description,
        current: x.version_id === versionId,
        plannedStart: start, plannedEnd: end, actualStart, actualEnd,
        stage1VolumePlan: d?.stageChanged ? d.stage1VolumePlan : null,
        stageColor: d?.stageChanged ? d.stageColor : null,
        ...pl.activityHistoryFigures({
          plannedStart: start, plannedEnd: end, actualStart, actualEnd,
          calendar: v.calendars.find((c) => c.id === x.calendar_id) ?? v.calendars.find((c) => c.id === x.version_calendar_id) ?? a.calendar,
          plannedVolume: x.volume_plan, actualVolume,
          doneBefore: x.done_before, doneToDate,
        }),
        remark: x.description || null,
        status: a.status_text || (actualEnd ? "completed" : actualStart ? "in_progress" : "not_started"),
      };
    })),
  };
}

/**
 * Activities into the version's planning, with the figures typed (the same
 * for each) and the rest from each activity. An activity the version
 * already carries is left as it is and named; the set is refused as a whole
 * if any row does not hold.
 */
export async function addToPlan(db, { projectId, versionId, activityIds = [], startOn = null, days = null, endOn = null, doneBefore = null, volumePlan = null, description = null, userId }) {
  const ids = [...new Set(activityIds)];
  if (!ids.length) throw bad("فعالیتی انتخاب نشده است.");
  const v = await versionOf(db, projectId, versionId);
  const acts = await treeActs(db, projectId, v);
  const lines = await progressLines(db, { projectId, contractId: v.contract_id });
  const { rows: have } = await db.query("SELECT activity_id FROM activity_plan WHERE version_id = $1", [versionId]);
  const already = new Set(have.map((x) => x.activity_id));
  const rows = [], problems = [], skipped = [];
  for (const id of ids) {
    const a = acts.get(id);
    if (!a) { problems.push("فعالیت از WBS این PMS نیست."); continue; }
    if (already.has(id)) { skipped.push(a.code); continue; }
    const r = pl.planRow({ startOn, days, endOn, doneBefore, volumePlan, description }, { ...a, calendar: v.calendar }, { lines });
    if (r.problem) problems.push(r.problem); else rows.push({ id, ...r.row });
  }
  if (problems.length) throw bad(problems.join(" "));
  const { rows: [m] } = await db.query("SELECT COALESCE(max(seq), 0) AS n FROM activity_plan WHERE version_id = $1", [versionId]);
  let seq = m.n;
  for (const r of rows) {
    await db.query(
      `INSERT INTO activity_plan (project_id, version_id, activity_id, start_on, end_on, done_before, volume_plan, description, seq, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [projectId, versionId, r.id, r.start_on, r.end_on, r.done_before, r.volume_plan, r.description, ++seq, userId]);
  }
  if (rows.length) await LOG(db, projectId, `برنامهٔ نسخهٔ ${v.code}`, `${rows.length} فعالیت افزوده شد`, userId);
  return { added: rows.length, skipped };
}

/**
 * Change a planning row's identifiers or transactionally rebind it to another
 * activity in the same PMS & contract, preserving all schedule/quantity/cost
 * fields and migrating version-scoped requirements/comments safely.
 * Records full before/after metadata in `planning_identifier_audit` and `workflow_event`.
 */
export async function changePlanIdentifiers(db, input) {
  const run = (tx) => applyPlanIdentifiers(tx, input);
  return db.inTransaction || !db.transaction ? run(db) : db.transaction(run);
}

async function applyPlanIdentifiers(db, { projectId, id, targetActivityId = null, code, activityNo, userId }) {
  const { rows: [cur] } = await db.query(
    `SELECT p.id AS plan_id, p.version_id, p.activity_id, v.pms_id, m.contract_id,
            a.id AS act_id, a.node_id, a.code AS old_code, a.activity_no AS old_activity_no,
            a.name, a.wf, a.progress, a.description
       FROM activity_plan p
       JOIN eps_version v ON v.id = p.version_id
       JOIN eps_pms m ON m.id = v.pms_id
       JOIN wbs_activity a ON a.id = p.activity_id
      WHERE p.id = $1 AND p.project_id = $2 AND a.project_id = $2
      FOR UPDATE OF p, a`,
    [id, projectId]
  );
  if (!cur) throw notFound("activity");

  const nextCode = code !== undefined ? String(code || "").trim() : cur.old_code;
  if (!nextCode) throw bad("کد فعالیت لازم است.");
  const nextActivityNoInput = activityNo === undefined ? undefined : (String(activityNo || "").trim() || null);

  // Resolve whether this is a PMS activity rebinding (targetActivityId provided and different)
  let rebindTarget = null;
  if (targetActivityId && targetActivityId !== cur.activity_id) {
    const { rows: [t] } = await db.query(
      `SELECT a.*
         FROM wbs_activity a
         JOIN wbs_node n ON n.id = a.node_id
        WHERE a.id = $1 AND a.project_id = $2 AND n.pms_id = $3
        FOR UPDATE OF a`,
      [targetActivityId, projectId, cur.pms_id]
    );
    if (!t) throw bad("فعالیت انتخاب‌شده در ساختار PMS این قرارداد نیست.");
    rebindTarget = t;
  }

  let finalActivityId = cur.activity_id;
  let finalCode = nextCode;
  let finalActivityNo = cur.old_activity_no || null;

  if (rebindTarget) {
    // Ensure target activity is not already planned in the same version
    const { rows: [dup] } = await db.query(
      "SELECT 1 FROM activity_plan WHERE version_id = $1 AND activity_id = $2 AND id <> $3",
      [cur.version_id, rebindTarget.id, cur.plan_id]
    );
    if (dup) throw bad(`فعالیت «${rebindTarget.code}» قبلاً در برنامهٔ این نسخه ثبت شده است.`);

    // Rebind plan row (ON UPDATE CASCADE atomically migrates version-scoped requirements & comments)
    await db.query(
      "UPDATE activity_requirement SET pred_activity_id = NULL WHERE project_id = $1 AND version_id = $2 AND activity_id = $3 AND pred_activity_id = $4",
      [projectId, cur.version_id, cur.activity_id, rebindTarget.id]
    );
    await db.query("UPDATE activity_plan SET activity_id = $2 WHERE id = $1", [cur.plan_id, rebindTarget.id]);

    finalActivityId = rebindTarget.id;
    finalCode = rebindTarget.code;
    finalActivityNo = rebindTarget.activity_no || null;

    // If user also explicitly modified activityNo while rebinding, persist it on the target activity
    if (nextActivityNoInput !== undefined && nextActivityNoInput !== (rebindTarget.activity_no || null)) {
      const updated = await eps.saveActivity(db, {
        projectId,
        nodeId: rebindTarget.node_id,
        id: rebindTarget.id,
        code: rebindTarget.code,
        activityNo: nextActivityNoInput,
        name: rebindTarget.name,
        wf: rebindTarget.wf,
        progress: rebindTarget.progress,
        description: rebindTarget.description,
      });
      finalActivityNo = updated.activity_no || null;
    }
  } else {
    // In-place identifier edit on the current activity
    const changed = await eps.saveActivity(db, {
      projectId,
      nodeId: cur.node_id,
      id: cur.activity_id,
      code: nextCode,
      activityNo: nextActivityNoInput === undefined ? cur.old_activity_no : nextActivityNoInput,
      name: cur.name,
      wf: cur.wf,
      progress: cur.progress,
      description: cur.description,
    });
    finalActivityId = changed.id;
    finalCode = changed.code;
    finalActivityNo = changed.activity_no || null;
  }

  const { rows: [audit] } = await db.query(
    `INSERT INTO planning_identifier_audit
       (project_id, contract_id, version_id, plan_id, old_activity_id, new_activity_id,
        old_activity_code, new_activity_code, old_activity_no, new_activity_no, changed_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     RETURNING *`,
    [
      projectId, cur.contract_id, cur.version_id, cur.plan_id,
      cur.activity_id, finalActivityId,
      cur.old_code, finalCode,
      cur.old_activity_no || null, finalActivityNo,
      userId || null,
    ]
  );

  await LOG(
    db, projectId,
    "ویرایش شناسهٔ فعالیت",
    `${cur.old_code}${cur.old_activity_no ? ` (${cur.old_activity_no})` : ""} ← ${finalCode}${finalActivityNo ? ` (${finalActivityNo})` : ""}`,
    userId
  );

  return {
    id: finalActivityId,
    planId: cur.plan_id,
    code: finalCode,
    activity_no: finalActivityNo,
    activityNo: finalActivityNo,
    rebound: !!rebindTarget,
    auditId: audit.id,
  };
}

/** Audit trail of planning identifier changes for a plan row or version. */
export async function planIdentifierAudit(db, { projectId, versionId = null, planId = null }) {
  const { rows } = await db.query(
    `SELECT a.*, COALESCE(u.display_name, u.email) AS changed_by_name
       FROM planning_identifier_audit a
       LEFT JOIN app_user u ON u.id = a.changed_by
      WHERE a.project_id = $1
        AND ($2::uuid IS NULL OR a.version_id = $2)
        AND ($3::uuid IS NULL OR a.plan_id = $3)
      ORDER BY a.changed_at DESC`,
    [projectId, versionId, planId]
  );
  return rows;
}

export async function savePlanRow(db, { projectId, id, userId, ...input }) {
  const { rows: [p] } = await db.query("SELECT * FROM activity_plan WHERE id = $1 AND project_id = $2", [id, projectId]);
  if (!p) throw notFound("plan row");
  const v = await versionOf(db, projectId, p.version_id);
  const a = (await treeActs(db, projectId, v)).get(p.activity_id);
  const keep = (k, col) => (input[k] === undefined ? (col.endsWith("_on") ? iso(p[col]) : p[col]) : input[k]);
  const calendarId = input.calendarId === undefined ? p.calendar_id :
    (await calendarById(db, { projectId, contractId: v.contract_id, calendarId: input.calendarId }))?.id ?? null;
  const calendar = v.calendars.find((c) => c.id === calendarId) ?? v.calendar;
  const typed = { startOn: keep("startOn", "start_on"), endOn: keep("endOn", "end_on"), days: input.days, doneBefore: keep("doneBefore", "done_before"),
    volumePlan: keep("volumePlan", "volume_plan"), description: keep("description", "description") };
  // a field emptied on purpose goes back to what the activity gives
  const r = pl.planRow(typed, { ...a, calendar }, { lines: await progressLines(db, { projectId, contractId: v.contract_id }) });
  if (r.problem) throw bad(r.problem);
  // the cost and float typed (091); the two percentages follow from them in the database
  const costs = planCosts(input), ck = Object.keys(costs);
  const { rows: [row] } = await db.query(
    `UPDATE activity_plan SET start_on = $2, end_on = $3, done_before = $4, volume_plan = $5, description = $6, calendar_id = $7${ck.map((c, i) => `, ${c} = $${8 + i}`).join("")}
      WHERE id = $1 RETURNING *`,
    [id, r.row.start_on, r.row.end_on, r.row.done_before, r.row.volume_plan, r.row.description, calendarId, ...ck.map((c) => costs[c])]);
  await LOG(db, projectId, `برنامهٔ نسخهٔ ${v.code}`, `${a?.code || ""} ویرایش شد`, userId);
  return row;
}

/** Planning rows out of their versions (the activities stay on the WBS); a row requirements or comments hang on is kept. */
export async function removePlanRows(db, { projectId, ids = [], userId }) {
  if (!ids.length) throw bad("ردیفی انتخاب نشده است.");
  const { rows: hang } = await db.query(
    `SELECT a.code FROM activity_plan x JOIN wbs_activity a ON a.id = x.activity_id
      WHERE x.id = ANY($1) AND (EXISTS (SELECT 1 FROM activity_requirement q WHERE q.version_id = x.version_id AND q.activity_id = x.activity_id)
        OR EXISTS (SELECT 1 FROM activity_comment c WHERE c.version_id = x.version_id AND c.activity_id = x.activity_id))`, [ids]);
  if (hang.length) throw bad(`نیازمندی یا کامنت روی این ردیف‌ها هست و حذف نمی‌شوند: ${hang.map((x) => x.code).join("، ")}`);
  const { rowCount } = await db.query("DELETE FROM activity_plan WHERE id = ANY($1) AND project_id = $2", [ids, projectId]);
  if (!rowCount) throw notFound("plan row");
  await LOG(db, projectId, "برنامهٔ نسخه", `${rowCount} ردیف حذف شد`, userId);
  return { removed: rowCount };
}

/**
 * Everything one version plans into another of the same PMS: rows the
 * target lacks are added; rows it has are overwritten only with `replace`.
 */
const TYPED = PLAN_COST_FIELDS.map((f) => f.col);
export async function copyPlan(db, { projectId, fromVersionId, toVersionId, replace = false, userId }) {
  if (fromVersionId === toVersionId) throw bad("نسخهٔ مبدأ و مقصد یکی است.");
  const from = await versionOf(db, projectId, fromVersionId), to = await versionOf(db, projectId, toVersionId);
  if (from.pms_id !== to.pms_id) throw bad("برنامه فقط میان نسخه‌های یک PMS کپی می‌شود؛ فعالیت‌های PMS دیگر در WBS مقصد نیستند.");
  const { rows: src } = await db.query("SELECT * FROM activity_plan WHERE version_id = $1 ORDER BY seq", [fromVersionId]);
  const { rows: dst } = await db.query("SELECT activity_id FROM activity_plan WHERE version_id = $1", [toVersionId]);
  const there = new Set(dst.map((x) => x.activity_id));
  const { rows: [m] } = await db.query("SELECT COALESCE(max(seq), 0) AS n FROM activity_plan WHERE version_id = $1", [toVersionId]);
  let seq = m.n, added = 0, replaced = 0, kept = 0;
  for (const p of src) {
    const vals = [p.start_on, p.end_on, p.done_before, p.volume_plan, p.description, p.calendar_id, ...TYPED.map((c) => p[c])];
    if (there.has(p.activity_id)) {
      if (!replace) { kept++; continue; }
      await db.query(`UPDATE activity_plan SET start_on = $3, end_on = $4, done_before = $5, volume_plan = $6, description = $7, calendar_id = $8${TYPED.map((c, i) => `, ${c} = $${9 + i}`).join("")}
        WHERE version_id = $1 AND activity_id = $2`, [toVersionId, p.activity_id, ...vals]);
      replaced++;
    } else {
      await db.query(
        `INSERT INTO activity_plan (project_id, version_id, activity_id, start_on, end_on, done_before, volume_plan, description, calendar_id, ${TYPED.join(", ")}, seq, created_by)
         VALUES ($1,$2,$3,${[...vals, 0, 0].map((_, i) => `$${4 + i}`).join(",")})`, [projectId, toVersionId, p.activity_id, ...vals, ++seq, userId]);
      added++;
    }
  }
  await LOG(db, projectId, `برنامهٔ نسخهٔ ${to.code}`, `کپی از ${from.code}: ${added} افزوده، ${replaced} جایگزین، ${kept} دست‌نخورده`, userId);
  return { added, replaced, kept };
}

/**
 * A planning sheet into the version: each line names an activity of the
 * PMS's WBS by its code (and its WBS code where the code repeats). A line
 * for an activity the version carries rewrites its row; a new one adds it.
 * Refused as a whole when any line does not hold.
 */
export async function importPlanSheet(db, input) {
  const run = (tx) => applyPlanSheet(tx, input);
  return db.inTransaction || !db.transaction ? run(db) : db.transaction(run);
}
async function applyPlanSheet(db, { projectId, versionId, content, userId, calendarId }) {
  const v = await versionOf(db, projectId, versionId);
  let rows;
  try {
    const wb = XLSX.read(Buffer.isBuffer(content) ? content : Buffer.from(content), { type: "buffer", cellDates: true });
    const name = wb.SheetNames.find((s) => /^plan(ning)?$/i.test(s.trim())) || wb.SheetNames[0];
    rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null, blankrows: false });
  } catch { throw bad("فایل اکسل خوانده نشد."); }
  const importedCalendar = calendarId ? await calendarById(db, { projectId, contractId: v.contract_id, calendarId }) : null;
  const { lines, problems } = pl.fromPlanSheet(rows);
  if (!lines.length) throw bad(problems.join(" ") || "در فایل هیچ ردیفی با کد فعالیت نبود.");
  const acts = [...(await treeActs(db, projectId, v)).values()];
  const progress = await progressLines(db, { projectId, contractId: v.contract_id });
  const { rows: have } = await db.query("SELECT id, activity_id, calendar_id FROM activity_plan WHERE version_id = $1", [versionId]);
  const rowOf = new Map(have.map((x) => [x.activity_id, x.id]));
  const out = [];
  for (const l of lines) {
    const hits = acts.filter((a) => a.code === l.code && (!l.wbs || a.node_code === l.wbs));
    if (!hits.length) { problems.push(`ردیف ${l.row}: فعالیت ${l.wbs ? `${l.wbs} / ` : ""}${l.code} در WBS این PMS نیست.`); continue; }
    if (hits.length > 1) { problems.push(`ردیف ${l.row}: کد ${l.code} زیر چند گره هست؛ ستون «WBS code» را پر کنید.`); continue; }
    const calendar = v.calendars.find((c) => c.id === have.find((p) => p.activity_id === hits[0].id)?.calendar_id) ?? importedCalendar ?? v.calendar;
    const r = pl.planRow(l, { ...hits[0], calendar }, { lines: progress });
    if (r.problem) problems.push(`ردیف ${l.row}: ${r.problem}`); else out.push({ act: hits[0], ...r.row });
  }
  if (problems.length) throw bad(problems.slice(0, 30).join(" "));
  if (importedCalendar) await db.query("UPDATE eps_version SET calendar_id = $2 WHERE id = $1", [versionId, importedCalendar.id]);
  const { rows: [m] } = await db.query("SELECT COALESCE(max(seq), 0) AS n FROM activity_plan WHERE version_id = $1", [versionId]);
  let seq = m.n, added = 0, updated = 0;
  for (const r of out) {
    const vals = [r.start_on, r.end_on, r.done_before, r.volume_plan, r.description];
    if (rowOf.has(r.act.id)) {
      await db.query("UPDATE activity_plan SET start_on = $2, end_on = $3, done_before = $4, volume_plan = $5, description = $6 WHERE id = $1", [rowOf.get(r.act.id), ...vals]);
      updated++;
    } else {
      await db.query(
        `INSERT INTO activity_plan (project_id, version_id, activity_id, start_on, end_on, done_before, volume_plan, description, seq, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [projectId, versionId, r.act.id, ...vals, ++seq, userId]);
      rowOf.set(r.act.id, true);
      added++;
    }
  }
  await LOG(db, projectId, `برنامهٔ نسخهٔ ${v.code}`, `ورود از اکسل: ${added} افزوده، ${updated} به‌روز`, userId);
  return { added, updated };
}

// ── the preview's sub-forms (items 13–28; migration 084) ─────────────────

const text = (v) => (v === undefined || v === null || String(v).trim() === "" ? null : String(v).replace(/\s+/g, " ").trim());
const dateIn = (v, what) => {
  const x = text(v);
  if (!x) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(x)) throw bad(`${what}: تاریخ به شکل YYYY-MM-DD.`);
  return x;
};
const numIn = (v, what) => {
  if (v === undefined || v === null || String(v).trim() === "") return null;
  const x = Number(String(v).replace(/[٬,]/g, ""));
  if (!Number.isFinite(x) || x < 0) throw bad(`${what}: عددی صفر یا بیشتر.`);
  return x;
};

/** The planning row of an activity in a version, with the version's contract — or not found. */
async function planOf(db, projectId, versionId, activityId) {
  const { rows: [x] } = await db.query(
    `SELECT x.*, p.contract_id, a.code FROM activity_plan x JOIN eps_version v ON v.id = x.version_id JOIN eps_pms p ON p.id = v.pms_id
       JOIN wbs_activity a ON a.id = x.activity_id WHERE x.version_id = $1 AND x.activity_id = $2 AND x.project_id = $3`, [versionId, activityId, projectId]);
  if (!x) throw bad("این فعالیت در برنامهٔ این نسخه نیست؛ اول در Planning افزوده شود.");
  return x;
}

/** The contract's requirement kinds; a contract that has none starts with the owner's five. */
export async function requirementTypes(db, { projectId, contractId }) {
  const { rows } = await db.query("SELECT * FROM requirement_type WHERE contract_id = $1 ORDER BY seq, name", [contractId]);
  if (rows.length) return rows;
  for (const [i, [name, group]] of pl.DEFAULT_TYPES.entries()) {
    await db.query("INSERT INTO requirement_type (project_id, contract_id, name, hold_group, seq) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [projectId, contractId, name, group, i + 1]);
  }
  return (await db.query("SELECT * FROM requirement_type WHERE contract_id = $1 ORDER BY seq, name", [contractId])).rows;
}

/** A requirement kind of the contract, new or renamed, with the hold column it counts in. */
export async function saveRequirementType(db, { projectId, contractId, id = null, name, holdGroup = "others" }) {
  if (!text(name)) throw bad("نام نوع نیازمندی لازم است.");
  if (!pl.HOLD_GROUPS.includes(holdGroup)) throw bad("ستون هولد نامعتبر است.");
  const { rows: [dup] } = await db.query("SELECT 1 FROM requirement_type WHERE contract_id = $1 AND name = $2 AND id IS DISTINCT FROM $3", [contractId, text(name), id]);
  if (dup) throw bad(`نوع «${text(name)}» هست.`);
  if (id) {
    const { rows: [r] } = await db.query("UPDATE requirement_type SET name = $3, hold_group = $4 WHERE id = $1 AND contract_id = $2 RETURNING *", [id, contractId, text(name), holdGroup]);
    if (!r) throw notFound("requirement type");
    return r;
  }
  const { rows: [m] } = await db.query("SELECT COALESCE(max(seq), 0) + 1 AS n FROM requirement_type WHERE contract_id = $1", [contractId]);
  const { rows: [r] } = await db.query("INSERT INTO requirement_type (project_id, contract_id, name, hold_group, seq) VALUES ($1,$2,$3,$4,$5) RETURNING *",
    [projectId, contractId, text(name), holdGroup, m.n]);
  return r;
}

export async function removeRequirementType(db, { projectId, id }) {
  const { rows: [{ n }] } = await db.query("SELECT count(*)::int AS n FROM activity_requirement WHERE type_id = $1", [id]);
  if (n) throw bad(`این نوع در ${n} نیازمندی به کار رفته و حذف نمی‌شود.`);
  const { rowCount } = await db.query("DELETE FROM requirement_type WHERE id = $1 AND project_id = $2", [id, projectId]);
  if (!rowCount) throw notFound("requirement type");
}

/**
 * A requirement of an activity in a version (image 2). Making one active
 * makes the others of that activity and version inactive: one at a time.
 */
export async function saveRequirement(db, { projectId, versionId, activityId, id = null, name, docNo = null, typeId, holdWeight = null, targetDate = null, doneDate = null,
  status = null, active = false, predActivityId = null, remark = null, userId }) {
  const x = await planOf(db, projectId, versionId, activityId);
  if (!text(name)) throw bad("شرح نیازمندی لازم است.");
  const { rows: [ty] } = await db.query("SELECT 1 FROM requirement_type WHERE id = $1 AND contract_id = $2", [typeId, x.contract_id]);
  if (!ty) throw bad("نوع نیازمندی را از فهرست همین قرارداد انتخاب کنید.");
  if (predActivityId) {
    if (predActivityId === activityId) throw bad("فعالیت پیش‌نیاز خودش نیست.");
    const { rows: [pa] } = await db.query(
      `SELECT 1 FROM wbs_activity a JOIN wbs_node n ON n.id = a.node_id JOIN eps_version v ON v.pms_id = n.pms_id WHERE a.id = $1 AND v.id = $2`, [predActivityId, versionId]);
    if (!pa) throw bad("فعالیت پیش‌نیاز از WBS همین PMS نیست.");
  }
  const on = active === true || active === "true";
  const vals = [text(name), text(docNo), typeId, numIn(holdWeight, "وزن هولد"), dateIn(targetDate, "تاریخ برنامه‌ای رفع"), dateIn(doneDate, "تاریخ رفع واقعی"),
    text(status), on, predActivityId || null, text(remark)];
  if (on) await db.query("UPDATE activity_requirement SET active = false WHERE version_id = $1 AND activity_id = $2 AND active AND id IS DISTINCT FROM $3", [versionId, activityId, id]);
  if (id) {
    const { rows: [r] } = await db.query(
      `UPDATE activity_requirement SET name = $4, doc_no = $5, type_id = $6, hold_weight = $7, target_date = $8, done_date = $9, status = $10, active = $11,
         pred_activity_id = $12, remark = $13 WHERE id = $1 AND version_id = $2 AND activity_id = $3 RETURNING *`, [id, versionId, activityId, ...vals]);
    if (!r) throw notFound("requirement");
    return r;
  }
  const { rows: [m] } = await db.query("SELECT COALESCE(max(seq), 0) + 1 AS n FROM activity_requirement WHERE version_id = $1 AND activity_id = $2", [versionId, activityId]);
  const { rows: [r] } = await db.query(
    `INSERT INTO activity_requirement (project_id, version_id, activity_id, name, doc_no, type_id, hold_weight, target_date, done_date, status, active, pred_activity_id, remark, seq, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`, [projectId, versionId, activityId, ...vals, m.n, userId]);
  return r;
}

export async function removeRequirement(db, { projectId, id }) {
  const { rowCount } = await db.query("DELETE FROM activity_requirement WHERE id = $1 AND project_id = $2", [id, projectId]);
  if (!rowCount) throw notFound("requirement");
}

/** A comment, action or follow-up on an activity in a version (image 5); rows numbered in order. */
export async function saveComment(db, { projectId, versionId, activityId, id = null, item, actionBy = null, actionDate = null, status = "open", department = null,
  doneDate = null, remark = null, userId }) {
  await planOf(db, projectId, versionId, activityId);
  if (!text(item)) throw bad("موضوع بحث (Item Discussed) لازم است.");
  if (!pl.COMMENT_STATUS.includes(status)) throw bad("وضعیت نامعتبر است.");
  if (actionBy) {
    const { rows: [m] } = await db.query("SELECT 1 FROM project_member WHERE project_id = $1 AND user_id = $2", [projectId, actionBy]);
    if (!m) throw bad("اقدام‌کننده از اعضای این پروژه نیست.");
  }
  const vals = [text(item), actionBy || null, dateIn(actionDate, "تاریخ اقدام"), status, text(department), dateIn(doneDate, "تاریخ تکمیل"), text(remark)];
  if (id) {
    const { rows: [r] } = await db.query(
      `UPDATE activity_comment SET item = $4, action_by = $5, action_date = $6, status = $7, department = $8, done_date = $9, remark = $10
        WHERE id = $1 AND version_id = $2 AND activity_id = $3 RETURNING *`, [id, versionId, activityId, ...vals]);
    if (!r) throw notFound("comment");
    return r;
  }
  const { rows: [m] } = await db.query("SELECT COALESCE(max(row_no), 0) + 1 AS n FROM activity_comment WHERE version_id = $1 AND activity_id = $2", [versionId, activityId]);
  const { rows: [r] } = await db.query(
    `INSERT INTO activity_comment (project_id, version_id, activity_id, row_no, item, action_by, action_date, status, department, done_date, remark, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`, [projectId, versionId, activityId, m.n, ...vals, userId]);
  return r;
}

export async function removeComment(db, { projectId, id }) {
  const { rowCount } = await db.query("DELETE FROM activity_comment WHERE id = $1 AND project_id = $2", [id, projectId]);
  if (!rowCount) throw notFound("comment");
}

/**
 * What the preview's own sub-forms show for an activity in a version: its
 * requirements and comments, the status row with the holds (lib/eps/
 * planning.mjs statusRow), the requirement kinds and the people who may act.
 */
export async function previewDetail(db, { projectId, versionId, activityId, today = null, dutyScope = null }) {
  // an activity the version does not plan (the daily report preview reads any): no plan, no requirements, its own dates
  const x = await planOf(db, projectId, versionId, activityId).catch(() => null);
  const v = await versionOf(db, projectId, versionId);
  const types = await requirementTypes(db, { projectId, contractId: v.contract_id });
  const { rows: reqs } = await db.query(
    `SELECT q.*, t.name AS type_name, t.hold_group, pa.code AS pred_code FROM activity_requirement q JOIN requirement_type t ON t.id = q.type_id
       LEFT JOIN wbs_activity pa ON pa.id = q.pred_activity_id WHERE q.version_id = $1 AND q.activity_id = $2 ORDER BY q.seq`, [versionId, activityId]);
  const { rows: comments } = await db.query(
    `SELECT c.*, u.display_name AS action_by_name FROM activity_comment c LEFT JOIN app_user u ON u.id = c.action_by
      WHERE c.version_id = $1 AND c.activity_id = $2 ORDER BY c.row_no`, [versionId, activityId]);
  const { rows: people } = await db.query(
    "SELECT u.id, u.display_name FROM project_member m JOIN app_user u ON u.id = m.user_id WHERE m.project_id = $1 ORDER BY u.display_name", [projectId]);
  // the activity as the version plans it, and its whole quantity as the tree holds it
  const view = await activityView(db, { projectId, versionId });
  let act = null;
  const walk = (n) => { for (const a of n.activities) if (a.id === activityId) act = a; n.children.forEach(walk); };
  view.roots.forEach(walk);
  const bare = (await treeActs(db, projectId, v)).get(activityId);
  if (!act) throw notFound("activity");
  const plan = x ? { start_on: iso(x.start_on), end_on: iso(x.end_on), done_before: n(x.done_before), volume_plan: n(x.volume_plan) } : null;
  const fixReq = (q) => ({ ...q,
    ...(q.pred_activity_id && !visibleActivity(dutyScope, v.pms_id, q.pred_activity_id) ? { pred_activity_id: null, pred_code: null } : {}),
    hold_weight: n(q.hold_weight), target_date: iso(q.target_date), done_date: iso(q.done_date) });
  const day = today || new Date().toISOString().slice(0, 10);
  return {
    version: { id: v.id, code: v.code, title: v.title, pms_code: v.pms_code }, contractId: v.contract_id, planned: !!x,
    requirements: reqs.map(fixReq), comments: comments.map((c) => ({ ...c, action_date: iso(c.action_date), done_date: iso(c.done_date) })),
    types, people,
    status: pl.statusRow({ act, plan, total: bare?.volumeActual ?? bare?.volumePlan ?? null, done: act?.done ?? 0, requirements: reqs.map(fixReq), today: day }),
  };
}
