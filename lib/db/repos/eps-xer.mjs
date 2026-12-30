/**
 * Primavera P6 `.xer` Database Import & Export Bridge (PR-2.2).
 *
 * Imports `.xer` files directly into `eps_pms`, `wbs_node`, `wbs_activity`,
 * and `activity_relation`, verifies CPM Total Float parity via `solveCpm`,
 * and exports any `eps_pms` back to a standard Primavera P6 `.xer` file.
 */
import { parseXer, serializeXer } from "../../eps/xer.mjs";
import { solveCpm } from "../../intelligence/cpm.mjs";
import * as eps from "./eps.mjs";
import { logEvent } from "./log.mjs";

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_INPUT" });
const notFound = (w) => Object.assign(new Error(`${w} not found`), { status: 404 });

function daysBetween(a, b) {
  if (!a || !b) return 1;
  const da = Date.parse(`${String(a).slice(0, 10)}T00:00:00Z`);
  const db = Date.parse(`${String(b).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(da) || !Number.isFinite(db)) return 1;
  return Math.max(0, Math.round((db - da) / 86400000));
}

function isoDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

/**
 * Deterministic read-only validation & preview of a Primavera P6 `.xer` file
 * prior to committing to EPS/PMS. Zero database writes.
 */
export function previewXerSchedule(xerText) {
  const parsed = parseXer(xerText);
  if (!parsed.tasks.length) throw bad("فایل .xer هیچ فعالیتی (TASK) ندارد.");

  const wbsById = new Map(parsed.wbs.map((w) => [w.wbsId, w]));
  const taskById = new Map(parsed.tasks.map((t) => [t.taskId, t]));
  const warnings = [];
  const seenCodes = new Set();

  for (const t of parsed.tasks) {
    if (!t.code) {
      warnings.push({ severity: "error", kind: "missing_code", task: t.taskId, message: `Task ${t.taskId} has no task_code` });
    } else if (seenCodes.has(t.code)) {
      warnings.push({ severity: "warn", kind: "duplicate_code", task: t.code, message: `Duplicate activity code: ${t.code}` });
    } else {
      seenCodes.add(t.code);
    }
    if (t.planStart && t.planEnd && t.planEnd < t.planStart) {
      warnings.push({ severity: "error", kind: "invalid_dates", task: t.code, message: `${t.code}: finish (${t.planEnd}) is earlier than start (${t.planStart})` });
    }
    if (parsed.wbs.length > 0 && t.wbsId && !wbsById.has(t.wbsId)) {
      warnings.push({ severity: "warn", kind: "orphan_wbs", task: t.code, message: `${t.code}: references unknown WBS ${t.wbsId} (will fall back to root WBS)` });
    }
  }

  const cpmEdges = [];
  let danglingRelations = 0;
  for (const r of parsed.relations) {
    if (!taskById.has(r.predTaskId) || !taskById.has(r.succTaskId)) {
      danglingRelations += 1;
      continue;
    }
    cpmEdges.push({ from: r.predTaskId, to: r.succTaskId, type: r.relType, lag: Math.round(r.lagDays || 0) });
  }
  if (danglingRelations > 0) {
    warnings.push({ severity: "warn", kind: "dangling_relations", task: "-", message: `${danglingRelations} relation(s) reference missing activities and will be skipped` });
  }

  const starts = parsed.tasks.map((t) => t.planStart).filter(Boolean).sort();
  const ends = parsed.tasks.map((t) => t.planEnd).filter(Boolean).sort();
  const planStart = parsed.project.planStart || starts[0] || "2026-01-01";
  const dayHr = parsed.project.dayHr || 8;
  const cpmTasks = parsed.tasks.map((t) => ({
    id: t.taskId,
    durationDays: t.durationDays > 0 ? t.durationDays : daysBetween(t.planStart, t.planEnd),
  }));
  const cpm = solveCpm(cpmTasks, cpmEdges, { projectStart: planStart });
  if (cpm.hasCycle) {
    warnings.push({ severity: "error", kind: "cycle", task: "-", message: "Circular logic loop detected in TASKPRED relations" });
  }

  const floatDiffs = [];
  for (const t of parsed.tasks) {
    const r = cpm.results.get(t.taskId);
    if (!r) continue;
    const computedHr = Math.round(r.totalFloatDays * dayHr * 100) / 100;
    if (t.totalFloatHours != null && Math.abs(computedHr - t.totalFloatHours) > 0.01) {
      floatDiffs.push({ code: t.code, xerFloatHours: t.totalFloatHours, cpmFloatHours: computedHr });
    }
  }
  if (floatDiffs.length > 0) {
    warnings.push({ severity: "warn", kind: "float_diff", task: "-", message: `${floatDiffs.length} activity float(s) differ from deterministic CPM calculation` });
  }

  return {
    dryRun: true,
    project: {
      ...parsed.project,
      planStart,
      planEnd: ends[ends.length - 1] || planStart,
    },
    counts: {
      wbs: parsed.wbs.length,
      activities: parsed.tasks.length,
      relations: cpmEdges.length,
      resources: parsed.resources.length,
    },
    cpmSummary: {
      projectDurationDays: cpm.projectDurationDays,
      criticalCount: cpm.criticalIds.length,
      floatDiffCount: floatDiffs.length,
      floatDiffs: floatDiffs.slice(0, 20),
      hasCycle: !!cpm.hasCycle,
    },
    warnings,
    sampleTasks: parsed.tasks.slice(0, 50).map((t) => {
      const r = cpm.results.get(t.taskId);
      return {
        code: t.code,
        name: t.name,
        wbsCode: wbsById.get(t.wbsId)?.code || "ROOT",
        planStart: t.planStart,
        planEnd: t.planEnd,
        durationDays: t.durationDays,
        totalFloatDays: r ? r.totalFloatDays : t.totalFloatDays,
        isCritical: !!r?.isCritical,
      };
    }),
  };
}

/**
 * Import a Primavera P6 `.xer` text into a new `eps_pms` under `contractId`.
 */
export async function importXerIntoEps(db, {
  projectId,
  contractId,
  xerText,
  pmsCode = null,
  pmsTitle = null,
  userId = null,
}) {
  if (!contractId) throw bad("شناسه قرارداد (contractId) برای ایمپورت فایل .xer الزامی است.");
  const parsed = parseXer(xerText);
  if (!parsed.tasks.length) throw bad("فایل .xer هیچ فعالیتی (TASK) ندارد.");

  const rawCode = (pmsCode || parsed.project.shortName || "P6IMP")
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "")
    .slice(0, 18) || "P6IMP";

  // Compute planned start/end bounds across tasks
  const starts = parsed.tasks.map((t) => t.planStart).filter(Boolean).sort();
  const ends = parsed.tasks.map((t) => t.planEnd).filter(Boolean).sort();
  const planStart = parsed.project.planStart || starts[0] || null;
  const planEnd = ends[ends.length - 1] || planStart;

  const pms = await eps.savePms(db, {
    projectId,
    contractId,
    code: rawCode,
    title: pmsTitle || parsed.project.title || `برنامه P6 (${rawCode})`,
    pmsType: "Baseline",
    planStart,
    planEnd,
    budgetPlan: 100,
    budgetActual: 0,
    userId,
  });

  // Topological order for WBS nodes (parents before children)
  const wbsById = new Map(parsed.wbs.map((w) => [w.wbsId, w]));
  const insertedWbs = new Map(); // xer wbsId -> db wbs_node.id
  const pending = [...parsed.wbs];
  let guard = 0;

  // Identify root WBS nodes (parent is null or not present in PROJWBS)
  while (pending.length && guard++ < 5000) {
    let progressed = false;
    for (let i = 0; i < pending.length; i++) {
      const w = pending[i];
      const hasParentInList = w.parentWbsId && wbsById.has(w.parentWbsId);
      if (hasParentInList && !insertedWbs.has(w.parentWbsId)) continue;

      const parentDbId = hasParentInList ? insertedWbs.get(w.parentWbsId) : null;
      const siblings = parsed.wbs.filter((x) => (x.parentWbsId || null) === (hasParentInList ? w.parentWbsId : null));
      const equalWf = Math.round((100 / Math.max(1, siblings.length)) * 1000) / 1000;
      const cleanCode = String(w.code || `W${i + 1}`).replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 20) || `W${i + 1}`;
      const node = await eps.saveNode(db, {
        projectId,
        pmsId: pms.id,
        parentId: parentDbId,
        code: cleanCode,
        name: w.name,
        wf: equalWf,
        userId,
      });
      insertedWbs.set(w.wbsId, node.id);
      pending.splice(i, 1);
      i--;
      progressed = true;
    }
    if (!progressed) break;
  }

  // Fallback root WBS node if `.xer` had tasks without PROJWBS
  let fallbackNodeId = [...insertedWbs.values()][0] || null;
  if (!fallbackNodeId) {
    const rootNode = await eps.saveNode(db, {
      projectId, pmsId: pms.id, parentId: null, code: "WBS01", name: pms.title, wf: 100, userId,
    });
    fallbackNodeId = rootNode.id;
  }

  // Insert activities
  const taskIdToDb = new Map();
  const tasksByWbs = new Map();
  for (const t of parsed.tasks) {
    const nodeId = insertedWbs.get(t.wbsId) || fallbackNodeId;
    const list = tasksByWbs.get(nodeId) || [];
    list.push(t);
    tasksByWbs.set(nodeId, list);
  }

  for (const [nodeId, list] of tasksByWbs.entries()) {
    const wf = Math.round((100 / Math.max(1, list.length)) * 1000) / 1000;
    for (const t of list) {
      const act = await eps.saveActivity(db, {
        projectId,
        nodeId,
        code: t.code,
        name: t.name,
        wf,
        actType: t.actType,
        userId,
      });
      await db.query(
        `UPDATE wbs_activity
            SET plan_start = $2, plan_end = $3, actual_start = $4, actual_end = $5,
                total_float_hr_cnt = $6, free_float_hr_cnt = $7
          WHERE id = $1 AND project_id = $8`,
        [act.id, t.planStart, t.planEnd, t.actualStart, t.actualEnd,
         t.totalFloatHours, t.freeFloatHours, projectId],
      );
      taskIdToDb.set(t.taskId, { dbId: act.id, task: t });
    }
  }

  // Insert relations
  let relCount = 0;
  const cpmEdges = [];
  for (const r of parsed.relations) {
    const pred = taskIdToDb.get(r.predTaskId);
    const succ = taskIdToDb.get(r.succTaskId);
    if (!pred || !succ) continue;
    await db.query(
      `INSERT INTO activity_relation (project_id, pred_id, succ_id, rel_type, lag)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT DO NOTHING`,
      [projectId, pred.dbId, succ.dbId, r.relType, Math.round(r.lagDays || 0)],
    );
    cpmEdges.push({ from: pred.dbId, to: succ.dbId, type: r.relType, lag: Math.round(r.lagDays || 0) });
    relCount++;
  }

  // Deterministic CPM verification & float parity check
  const dayHr = parsed.project.dayHr || 8;
  const cpmTasks = [...taskIdToDb.values()].map(({ dbId, task }) => ({
    id: dbId,
    durationDays: task.durationDays > 0 ? task.durationDays : daysBetween(task.planStart, task.planEnd),
  }));
  const cpm = solveCpm(cpmTasks, cpmEdges, { projectStart: planStart || "2026-01-01" });

  const floatDiffs = [];
  for (const { dbId, task } of taskIdToDb.values()) {
    const r = cpm.results.get(dbId);
    if (!r) continue;
    const computedHr = Math.round(r.totalFloatDays * dayHr * 100) / 100;
    const computedFreeHr = Math.round(r.freeFloatDays * dayHr * 100) / 100;
    if (task.totalFloatHours != null) {
      const diff = Math.abs(computedHr - task.totalFloatHours);
      if (diff > 0.01) {
        floatDiffs.push({ code: task.code, xerFloatHours: task.totalFloatHours, cpmFloatHours: computedHr, diff });
      }
    } else {
      // Backfill computed float when `.xer` omitted it
      await db.query(
        `UPDATE wbs_activity SET total_float_hr_cnt = $2, free_float_hr_cnt = $3 WHERE id = $1 AND project_id = $4`,
        [dbId, computedHr, computedFreeHr, projectId],
      );
    }
  }

  const auditEvent = await logEvent(db, {
    projectId,
    section: "controls",
    entityType: "eps_pms",
    entityId: pms.id,
    label: `P6 XER Import: ${pms.code}`,
    action: "imported",
    comment: `WBS=${insertedWbs.size || 1}, Activities=${taskIdToDb.size}, Relations=${relCount}, Critical=${cpm.criticalIds.length}`,
    userId,
  });

  return {
    pms,
    auditEventId: auditEvent?.id || null,
    counts: {
      wbs: insertedWbs.size || 1,
      activities: taskIdToDb.size,
      relations: relCount,
      resources: parsed.resources.length,
    },
    cpmSummary: {
      projectDurationDays: cpm.projectDurationDays,
      criticalCount: cpm.criticalIds.length,
      floatDiffCount: floatDiffs.length,
      floatDiffs,
    },
  };
}

export async function listXerHistory(db, { projectId }) {
  const { rows } = await db.query(
    `SELECT e.id, e.entity_id AS pms_id, e.entity_label AS label, e.action, e.comment, e.at AS created_at,
            u.display_name AS actor_name, p.code AS pms_code, p.title AS pms_title
       FROM workflow_event e
       LEFT JOIN app_user u ON u.id = e.user_id
       LEFT JOIN eps_pms p ON p.id = e.entity_id
      WHERE e.project_id = $1
        AND e.section = 'controls'
        AND e.entity_type = 'eps_pms'
        AND e.entity_label LIKE 'P6 XER%'
      ORDER BY e.at DESC
      LIMIT 30`,
    [projectId],
  );
  return rows;
}

/**
 * Export an existing `eps_pms` to a valid Primavera P6 `.xer` file.
 */
export async function exportEpsToXer(db, { projectId, pmsId }) {
  const { rows: [pms] } = await db.query(`SELECT * FROM eps_pms WHERE id = $1 AND project_id = $2`, [pmsId, projectId]);
  if (!pms) throw notFound("eps_pms");

  const { rows: nodes } = await db.query(
    `SELECT * FROM wbs_node WHERE project_id = $1 AND pms_id = $2 ORDER BY seq, code`,
    [projectId, pmsId],
  );
  const { rows: acts } = await db.query(
    `SELECT a.* FROM wbs_activity a
       JOIN wbs_node n ON n.id = a.node_id
      WHERE a.project_id = $1 AND n.pms_id = $2
      ORDER BY a.seq, a.code`,
    [projectId, pmsId],
  );
  const actIds = acts.map((a) => a.id);
  const { rows: rels } = actIds.length
    ? await db.query(
        `SELECT * FROM activity_relation WHERE project_id = $1 AND pred_id = ANY($2::uuid[]) AND succ_id = ANY($2::uuid[])`,
        [projectId, actIds],
      )
    : { rows: [] };

  // Stable numeric IDs for P6 compatibility
  const wbsNumId = new Map(nodes.map((n, i) => [n.id, String(1000 + i)]));
  const actNumId = new Map(acts.map((a, i) => [a.id, String(10000 + i)]));
  const dayHr = 8;

  const xerText = serializeXer({
    project: {
      projId: "1001",
      shortName: pms.code,
      title: pms.title,
      planStart: isoDate(pms.plan_start),
      dayHr,
    },
    wbs: nodes.map((n, i) => ({
      wbsId: wbsNumId.get(n.id),
      parentWbsId: n.parent_id ? wbsNumId.get(n.parent_id) : null,
      code: n.code,
      name: n.name,
      seq: n.seq ?? (i + 1),
    })),
    tasks: acts.map((a) => {
      const ps = isoDate(a.plan_start);
      const pe = isoDate(a.plan_end);
      const durDays = daysBetween(ps, pe);
      return {
        taskId: actNumId.get(a.id),
        wbsId: wbsNumId.get(a.node_id),
        code: a.code,
        name: a.name,
        actType: a.act_type || "Task Dependent",
        durationDays: durDays,
        durationHours: durDays * dayHr,
        totalFloatHours: a.total_float_hr_cnt != null ? Number(a.total_float_hr_cnt) : null,
        freeFloatHours: a.free_float_hr_cnt != null ? Number(a.free_float_hr_cnt) : null,
        planStart: ps,
        planEnd: pe,
        actualStart: isoDate(a.actual_start),
        actualEnd: isoDate(a.actual_end),
      };
    }),
    relations: rels.map((r) => ({
      predTaskId: actNumId.get(r.pred_id),
      succTaskId: actNumId.get(r.succ_id),
      relType: r.rel_type || "FS",
      lagDays: Number(r.lag || 0),
      lagHours: Number(r.lag || 0) * dayHr,
    })),
  });

  return {
    filename: `${pms.code}.xer`,
    xerText,
    counts: { wbs: nodes.length, activities: acts.length, relations: rels.length },
  };
}
