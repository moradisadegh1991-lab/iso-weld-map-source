/**
 * Primavera P6 Standard `.xer` Parser & Serializer (PR-2.2).
 *
 * Pure functions only — zero database calls.
 * Supports P6 tables: PROJECT, CALENDAR, PROJWBS, TASK, TASKPRED, RSRC, TASKRSRC.
 * Preserves WBS hierarchy, activity dates/durations/floats, FS/SS/FF/SF relations
 * with lag hours, and round-trip serialization.
 */

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_XER" });

const P6_REL_TO_STD = { PR_FS: "FS", PR_SS: "SS", PR_FF: "FF", PR_SF: "SF", FS: "FS", SS: "SS", FF: "FF", SF: "SF" };
const STD_REL_TO_P6 = { FS: "PR_FS", SS: "PR_SS", FF: "PR_FF", SF: "PR_SF" };

const P6_TYPE_TO_ACT = {
  TT_Task: "Task Dependent",
  TT_Rsrc: "Resource Dependent",
  TT_Mile: "Start Milestone",
  TT_FinMile: "Finish Milestone",
  TT_LOE: "Level of Effort",
  TT_WBS: "WBS Summary",
};
const ACT_TO_P6_TYPE = Object.fromEntries(Object.entries(P6_TYPE_TO_ACT).map(([k, v]) => [v, k]));

function parseP6Date(v) {
  if (!v) return null;
  const s = String(v).trim();
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : null;
}

function fmtP6Date(v) {
  if (!v) return "";
  const s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s} 08:00` : "";
}

function numOrNull(v) {
  if (v === undefined || v === null || String(v).trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parse a Primavera P6 `.xer` file into structured tables + normalized schedule objects.
 */
export function parseXer(text) {
  if (!text || typeof text !== "string") throw bad("محتوای فایل .xer خالی یا نامعتبر است.");
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  if (!lines[0]?.startsWith("ERMHDR")) {
    throw bad("فایل ورودی سرآیند استاندارد Primavera P6 (ERMHDR) ندارد.");
  }

  const tables = {};
  let curTable = null;
  let curFields = null;

  for (const raw of lines) {
    if (!raw) continue;
    const cols = raw.split("\t");
    const tag = cols[0];
    if (tag === "%T") {
      curTable = cols[1]?.trim();
      if (curTable && !tables[curTable]) tables[curTable] = [];
      curFields = null;
    } else if (tag === "%F") {
      curFields = cols.slice(1).map((f) => f.trim());
    } else if (tag === "%R" && curTable && curFields) {
      const rec = {};
      for (let i = 0; i < curFields.length; i++) {
        rec[curFields[i]] = cols[i + 1] ?? "";
      }
      tables[curTable].push(rec);
    } else if (tag === "%E") {
      break;
    }
  }

  const projects = tables.PROJECT || [];
  const project = projects[0] || {};
  const calendars = (tables.CALENDAR || []).map((c) => ({
    clndrId: c.clndr_id,
    name: c.clndr_name || "Standard 8h",
    dayHrCnt: numOrNull(c.day_hr_cnt) || 8,
    weekHrCnt: numOrNull(c.week_hr_cnt) || 40,
  }));
  const defaultDayHr = calendars[0]?.dayHrCnt || 8;

  const wbs = (tables.PROJWBS || []).map((w, idx) => ({
    wbsId: w.wbs_id,
    projId: w.proj_id,
    parentWbsId: w.parent_wbs_id || null,
    code: (w.wbs_short_name || `W${idx + 1}`).trim(),
    name: (w.wbs_name || w.wbs_short_name || `WBS ${idx + 1}`).trim(),
    seq: numOrNull(w.seq_num) ?? (idx + 1),
  }));

  const tasks = (tables.TASK || []).map((t) => {
    const dayHr = calendars.find((c) => c.clndrId === t.clndr_id)?.dayHrCnt || defaultDayHr;
    const durHr = numOrNull(t.target_drtn_hr_cnt) ?? 0;
    const tfHr = numOrNull(t.total_float_hr_cnt);
    const ffHr = numOrNull(t.free_float_hr_cnt);
    return {
      taskId: t.task_id,
      wbsId: t.wbs_id,
      code: (t.task_code || t.task_id || "").trim(),
      name: (t.task_name || t.task_code || "Activity").trim(),
      actType: P6_TYPE_TO_ACT[t.task_type] || "Task Dependent",
      statusCode: t.status_code || "TK_NotStart",
      durationHours: durHr,
      durationDays: Math.round((durHr / dayHr) * 100) / 100,
      dayHr,
      planStart: parseP6Date(t.target_start_date) || parseP6Date(t.early_start_date),
      planEnd: parseP6Date(t.target_end_date) || parseP6Date(t.early_end_date),
      actualStart: parseP6Date(t.act_start_date),
      actualEnd: parseP6Date(t.act_end_date),
      totalFloatHours: tfHr,
      totalFloatDays: tfHr != null ? Math.round((tfHr / dayHr) * 100) / 100 : null,
      freeFloatHours: ffHr,
      freeFloatDays: ffHr != null ? Math.round((ffHr / dayHr) * 100) / 100 : null,
      physCompletePct: numOrNull(t.phys_complete_pct) ?? 0,
    };
  });

  const relations = (tables.TASKPRED || []).map((p) => {
    const relType = P6_REL_TO_STD[p.pred_type] || "FS";
    const lagHr = numOrNull(p.lag_hr_cnt) ?? 0;
    return {
      predTaskId: p.pred_task_id,
      succTaskId: p.task_id,
      relType,
      lagHours: lagHr,
      lagDays: Math.round((lagHr / defaultDayHr) * 100) / 100,
    };
  });

  const resources = (tables.RSRC || []).map((r) => ({
    rsrcId: r.rsrc_id,
    code: r.rsrc_short_name || r.rsrc_id,
    name: r.rsrc_name || r.rsrc_short_name || "Resource",
    type: r.rsrc_type || "RT_Labor",
  }));

  const taskResources = (tables.TASKRSRC || []).map((tr) => ({
    taskId: tr.task_id,
    rsrcId: tr.rsrc_id,
    targetQty: numOrNull(tr.target_qty) ?? 0,
    targetCost: numOrNull(tr.target_cost) ?? 0,
    actualCost: numOrNull(tr.act_reg_cost) ?? 0,
  }));

  return {
    header: lines[0],
    project: {
      projId: project.proj_id || "1",
      shortName: (project.proj_short_name || "P6-IMP").trim(),
      title: (project.proj_name || project.proj_short_name || "Primavera P6 Schedule").trim(),
      planStart: parseP6Date(project.plan_start_date),
      dayHr: defaultDayHr,
    },
    calendars,
    wbs,
    tasks,
    relations,
    resources,
    taskResources,
  };
}

/**
 * Serialize a schedule structure back to a valid Primavera P6 `.xer` string.
 */
export function serializeXer({
  project = {},
  calendars = [],
  wbs = [],
  tasks = [],
  relations = [],
  resources = [],
  taskResources = [],
}) {
  const projId = String(project.projId || "1001");
  const dayHr = Number(project.dayHr || 8);
  const today = new Date().toISOString().slice(0, 10);

  const out = [];
  out.push(`ERMHDR\t20.12\t${today}\tProject\tepc\tEPC Platform\tdbxDatabaseNoName\tProject Management\tUSD`);

  const emitTable = (name, fields, rows) => {
    out.push(`%T\t${name}`);
    out.push(`%F\t${fields.join("\t")}`);
    for (const r of rows) {
      out.push(`%R\t${fields.map((f) => (r[f] === undefined || r[f] === null ? "" : String(r[f]).replace(/[\t\r\n]/g, " "))).join("\t")}`);
    }
  };

  const cals = calendars.length
    ? calendars
    : [{ clndrId: "1", name: "Standard 8h/d", dayHrCnt: dayHr, weekHrCnt: dayHr * 5 }];

  emitTable("CALENDAR", ["clndr_id", "clndr_name", "day_hr_cnt", "week_hr_cnt"], cals.map((c) => ({
    clndr_id: c.clndrId || "1",
    clndr_name: c.name || "Standard",
    day_hr_cnt: c.dayHrCnt || dayHr,
    week_hr_cnt: c.weekHrCnt || (c.dayHrCnt || dayHr) * 5,
  })));

  emitTable("PROJECT", ["proj_id", "proj_short_name", "proj_name", "plan_start_date", "clndr_id"], [{
    proj_id: projId,
    proj_short_name: project.shortName || "EPC-P6",
    proj_name: project.title || project.shortName || "EPC Schedule",
    plan_start_date: fmtP6Date(project.planStart),
    clndr_id: cals[0].clndrId || "1",
  }]);

  emitTable("PROJWBS", ["wbs_id", "proj_id", "wbs_short_name", "wbs_name", "parent_wbs_id", "seq_num"], wbs.map((w, i) => ({
    wbs_id: w.wbsId,
    proj_id: projId,
    wbs_short_name: w.code,
    wbs_name: w.name,
    parent_wbs_id: w.parentWbsId || "",
    seq_num: w.seq ?? (i + 1),
  })));

  emitTable("TASK", [
    "task_id", "proj_id", "wbs_id", "clndr_id", "task_code", "task_name", "task_type", "status_code",
    "target_drtn_hr_cnt", "total_float_hr_cnt", "free_float_hr_cnt",
    "target_start_date", "target_end_date", "early_start_date", "early_end_date",
    "act_start_date", "act_end_date", "phys_complete_pct",
  ], tasks.map((t) => ({
    task_id: t.taskId,
    proj_id: projId,
    wbs_id: t.wbsId,
    clndr_id: cals[0].clndrId || "1",
    task_code: t.code,
    task_name: t.name,
    task_type: ACT_TO_P6_TYPE[t.actType] || "TT_Task",
    status_code: t.statusCode || "TK_NotStart",
    target_drtn_hr_cnt: t.durationHours ?? ((t.durationDays ?? 0) * dayHr),
    total_float_hr_cnt: t.totalFloatHours ?? (t.totalFloatDays != null ? t.totalFloatDays * dayHr : ""),
    free_float_hr_cnt: t.freeFloatHours ?? (t.freeFloatDays != null ? t.freeFloatDays * dayHr : ""),
    target_start_date: fmtP6Date(t.planStart),
    target_end_date: fmtP6Date(t.planEnd),
    early_start_date: fmtP6Date(t.planStart),
    early_end_date: fmtP6Date(t.planEnd),
    act_start_date: fmtP6Date(t.actualStart),
    act_end_date: fmtP6Date(t.actualEnd),
    phys_complete_pct: t.physCompletePct ?? 0,
  })));

  emitTable("TASKPRED", ["task_pred_id", "task_id", "pred_task_id", "proj_id", "pred_proj_id", "pred_type", "lag_hr_cnt"], relations.map((r, i) => ({
    task_pred_id: String(i + 1),
    task_id: r.succTaskId,
    pred_task_id: r.predTaskId,
    proj_id: projId,
    pred_proj_id: projId,
    pred_type: STD_REL_TO_P6[r.relType] || "PR_FS",
    lag_hr_cnt: r.lagHours ?? ((r.lagDays ?? 0) * dayHr),
  })));

  if (resources.length) {
    emitTable("RSRC", ["rsrc_id", "rsrc_short_name", "rsrc_name", "rsrc_type"], resources.map((r) => ({
      rsrc_id: r.rsrcId,
      rsrc_short_name: r.code,
      rsrc_name: r.name,
      rsrc_type: r.type || "RT_Labor",
    })));
  }

  if (taskResources.length) {
    emitTable("TASKRSRC", ["taskrsrc_id", "task_id", "proj_id", "rsrc_id", "target_qty", "target_cost", "act_reg_cost"], taskResources.map((tr, i) => ({
      taskrsrc_id: String(i + 1),
      task_id: tr.taskId,
      proj_id: projId,
      rsrc_id: tr.rsrcId,
      target_qty: tr.targetQty ?? 0,
      target_cost: tr.targetCost ?? 0,
      act_reg_cost: tr.actualCost ?? 0,
    })));
  }

  out.push("%E");
  return out.join("\n") + "\n";
}
