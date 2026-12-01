#!/usr/bin/env node
/**
 * The WBS on the PMS and a version's planning (owner's requirements of
 * 2026-10-22, «PLANING»; migration 083): one tree for all of a PMS's
 * versions; a version carries the activities it plans, each with its own
 * start, finish, work done before and planned quantity, and those stand over
 * the activity's own when the version is read; the defaults a row takes from
 * its activity; copying between versions of one PMS only; the Excel sheet.
 */
import { test, run, assert, equal, throws, scratchDir } from "./harness.mjs";
import * as XLSX from "xlsx";
import { workingDays, workingFinish } from "../../lib/eps/calendar.mjs";
import * as ea from "../../lib/eps/activities.mjs";
import * as pl from "../../lib/eps/planning.mjs";
import * as w from "../../lib/eps/wbs.mjs";

// ── the rules ────────────────────────────────────────────────────────────

test("a row takes from its activity what was not typed: start, finish, work done before the start, planned = whole − done before", () => {
  const act = { id: "a", code: "A1", plan_start: "2026-03-01", plan_end: "2026-03-20", volumeActual: 100, volumePlan: 90 };
  const lines = [{ activityId: "a", date: "2026-02-27", qty: 12 }, { activityId: "a", date: "2026-03-01", qty: 3 }, { activityId: "a", date: "2026-03-05", qty: 8 }, { activityId: "b", date: "2026-02-01", qty: 50 }];
  equal(pl.planRow({}, act, { lines }).row, { start_on: "2026-03-01", end_on: "2026-03-20", done_before: 12, volume_plan: 88, description: null },
    "only the work before the 1st (not on it), only this activity's; the whole is the actual volume");
  equal(pl.planRow({ startOn: "2026-03-10", days: 5 }, act, { lines }).row.end_on, "2026-03-14", "start + days − 1");
  equal(pl.planRow({ startOn: "2026-03-10", days: 1 }, act).row.end_on, "2026-03-10", "a one-day activity starts and finishes the same day");
  equal(pl.planRow({ startOn: "2026-03-10", days: 5 }, act, { lines }).row.done_before, 23, "done before follows the start typed");
  equal(pl.planRow({ doneBefore: 30, volumePlan: 10 }, act).row, { start_on: "2026-03-01", end_on: "2026-03-20", done_before: 30, volume_plan: 10, description: null }, "typed figures stand");
  equal(pl.planRow({}, { ...act, volumeActual: null, volumePlan: null }).row.volume_plan, null, "no quantity to plan from: empty, not a guess");
  equal(pl.planRow({}, { ...act, volumeActual: null }).row.volume_plan, 90, "no actual volume: the planned one is the whole");
  equal(pl.planRow({ volumePlan: "0.1234567891" }, act).row.volume_plan, 0.1234567891, "ten decimals kept");
  assert(pl.planRow({ startOn: "2026-03-10", endOn: "2026-03-01" }, act).problem.includes("پیش از شروع"));
  assert(pl.planRow({ days: 0, startOn: "2026-03-01" }, act).problem.includes("عدد صحیح"));
  assert(pl.planRow({ days: 3 }, { ...act, plan_start: null }).problem.includes("بی‌تاریخ شروع"));
  assert(pl.planRow({ doneBefore: 101 }, act).problem.includes("بیش از حجم کل"));
  equal(w.finishOf("2026-12-30", 3), "2027-01-01", "across a year");
});

test("selected activity history: durations, period quantity and percentages are derived", () => {
  const f = pl.activityHistoryFigures({
    plannedStart: "2026-03-01", plannedEnd: "2026-03-10",
    actualStart: "2026-03-03", actualEnd: "2026-03-12",
    plannedVolume: 40, actualVolume: 100, doneBefore: 20, doneToDate: 55,
  });
  equal([f.plannedDays, f.actualDays, f.doneThisPeriod, f.remainingVolume, f.progressPct, f.periodProgressPct],
    [10, 10, 35, 45, 55, 87.5]);
  const missing = pl.activityHistoryFigures({ plannedVolume: 0, actualVolume: null, doneBefore: 0, doneToDate: 0 });
  equal([missing.plannedDays, missing.actualDays, missing.doneThisPeriod, missing.remainingVolume, missing.progressPct, missing.periodProgressPct],
    [null, null, 0, null, null, null], "missing or zero denominator must not become a fabricated percentage");
  equal(pl.activityHistoryFigures({ plannedVolume: 12, actualVolume: 80, doneBefore: 50, doneToDate: 40 }).doneThisPeriod, -10,
    "negative correction remains visible rather than being silently clamped");
});

test("successive planning versions expose exact schedule and quantity changes, preserving unknowns", () => {
  const changes = pl.activityHistoryChanges([
    { versionCode: "R1", plannedStart: "2026-12-30", plannedEnd: "2026-12-31", plannedVolume: 5.25, doneBefore: 3 },
    { versionCode: "R2", plannedStart: "2027-01-02", plannedEnd: "2027-01-01", plannedVolume: 9.125, doneBefore: 1.5 },
    { versionCode: "R3", plannedStart: null, plannedEnd: "invalid", plannedVolume: null, doneBefore: 0 },
  ]);
  equal([changes[0].previousVersionCode, changes[0].planChanges], [null, null], "first version has no invented baseline");
  equal(changes[1].previousVersionCode, "R1");
  equal(changes[1].planChanges, { startDays: 3, finishDays: 1, volume: 3.875, doneBefore: -1.5 },
    "date shifts cross calendar years using whole UTC days; quantities keep decimal precision");
  equal(changes[2].planChanges, { startDays: null, finishDays: null, volume: null, doneBefore: -1.5 },
    "missing or invalid values remain unknown, never zero");
  equal(pl.activityHistoryChanges([
    { versionCode: "R1", plannedStart: "2024-02-28" },
    { versionCode: "R2", plannedStart: "2024-03-01" },
  ])[1].planChanges.startDays, 2, "leap day is counted");
  equal(pl.activityHistoryChanges([]), [], "no versions means no comparisons");
});

test("an activity under a version: the plan's dates and quantity stand over its own; without a plan it keeps its own", () => {
  const a = { id: "a", plan_start: "2026-01-01", plan_end: "2026-01-31", volume_plan: 100, volume_actual: 100 };
  const o = w.overlayPlan(a, { id: "p", start_on: "2026-02-01", end_on: "2026-02-10", volume_plan: 40, done_before: 60 });
  equal([o.plan_start, o.plan_end, o.volume_plan, o.volume_actual, o.plan.days, o.plan.done_before], ["2026-02-01", "2026-02-10", 40, 100, 10, 60]);
  equal(w.overlayPlan(a, { id: "p", start_on: null, end_on: null, volume_plan: null }).plan_start, "2026-01-01", "a plan without a date leaves the activity's");
  equal(w.overlayPlan(a, null), { ...a, plan: null });
});

test("the planning sheet: headers in either language, ten decimals, a date it cannot read named and left empty", () => {
  const r = pl.fromPlanSheet([
    ["Planning of PM01-R2"],
    ["WBS code", "Activity code", "Start", "Days", "Finish", "Done before", "Planned", "Description"],
    ["PM01.C.01", "A-1", "2026-03-01", 10, "", 5, 12.0000000001, "first"],
    ["", "A-2", 46082, "", "2026-04-01", "", "", ""],
    ["", "A-3", "1405/01/10", "", "", "x", "", ""],
    ["", "", "2026-01-01"],
  ]);
  equal(r.lines.map((l) => [l.row, l.wbs, l.code, l.startOn, l.days, l.endOn, l.doneBefore, l.volumePlan, l.description]), [
    [3, "PM01.C.01", "A-1", "2026-03-01", 10, null, 5, 12.0000000001, "first"],
    [4, null, "A-2", "2026-03-01", null, "2026-04-01", null, null, null],
    [5, null, "A-3", null, null, null, null, null, null],
  ]);
  assert(r.problems.some((p) => p.includes("1405/01/10")) && r.problems.some((p) => p.includes("«x»")), "named, not guessed");
  equal(pl.fromPlanSheet([["کد فعالیت", "تاریخ شروع", "تعداد روز"], ["A-1", "2026-01-05", 2]]).lines[0].days, 2);
  equal(pl.fromPlanSheet([["a", "b"], [1, 2]]).lines, []);
});

test("status: plan weight spread over the version's days, holds of unreleased requirements by column, front = remain − holds, never below zero", () => {
  const act = { wf: 60, wv: 0.00037, unit: "m", volumeActual: 100, plan_start: "2026-01-01", plan_end: "2026-01-10", planDays: 10 };
  const plan = { start_on: "2026-03-01", end_on: "2026-03-10", done_before: 20, volume_plan: 50 };
  const reqs = [{ hold_group: "engineering", hold_weight: 5 }, { hold_group: "material", hold_weight: 7.5 }, { hold_group: "material", hold_weight: 3, done_date: "2026-03-02" },
    { hold_group: "unknown", hold_weight: 1 }, { hold_group: "site", hold_weight: null }];
  const r = pl.statusRow({ act, plan, total: 100, done: 30, requirements: reqs, today: "2026-03-04" });
  equal([r.start, r.end, r.days, r.percent, r.originalWeight, r.planWeight, r.planProgress, r.doneWeight, r.actualProgress, r.remainWeight],
    ["2026-03-01", "2026-03-10", 10, 60, 100, 40, 40, 30, 30, 70], "20 before + 50 × 4 of 10 days");
  equal([r.holds, r.totalHold, r.frontWeight], [{ engineering: 5, material: 7.5, site: 0, others: 1, contractor: 0 }, 13.5, 56.5],
    "a released requirement holds nothing; an unknown column counts as others; an unknown weight adds nothing");
  equal(pl.statusRow({ act, plan, total: 100, done: 95, requirements: [{ hold_group: "site", hold_weight: 10 }], today: "2026-03-04" }).frontWeight, 0, "never below zero");
  const u = pl.statusRow({ act: { ...act, volumeActual: null }, plan: { ...plan, volume_plan: null }, total: null, done: 0, today: "2026-03-04" });
  equal([u.planWeight, u.planProgress, u.remainWeight, u.frontWeight, u.actualProgress], [null, 40, null, null, null], "planned progress falls back to elapsed days while actual progress stays unknown");
  equal([pl.spanShare("2026-03-01", "2026-03-10", "2026-02-27"), pl.spanShare("2026-03-01", "2026-03-10", "2026-03-10"), pl.spanShare(null, "2026-03-10", "2026-03-05")], [0, 1, null]);
});

test("activity detail (image 1): duration, schedule and cost percentages from what is stored; total float left unknown", () => {
  const a = { planDays: 10, plan_start: "2026-03-01", plan_end: "2026-03-10", actual_start: "2026-03-02", actual_end: null, budgetPlan: 1000, budgetActual: 300, pct: 40,
    constraint_start: "2026-03-05", constraint_end: "2026-03-07" };
  const f = pl.detailFigures(a, { today: "2026-03-06" });
  equal([f.goneDays, f.durationPct, f.schedulePct, f.remainDays, f.atCompletionDays, f.constraintDays], [5, 50, 60, 5, 10, 3]);
  equal([f.remainingCost, f.atCompletionCost, f.costPct, f.costOfBudgetPct, f.totalFloat], [600, 900, 33.33, 30, null]);
  const done = pl.detailFigures({ ...a, actual_end: "2026-03-13", actualDays: 12 }, { today: "2026-03-20" });
  equal([done.remainDays, done.atCompletionDays, done.originalPct, done.durationPct], [0, 12, 120, 100], "finished late: 12 of 10 planned days");
  equal(pl.detailFigures({ ...a, pct: null }, { today: "2026-03-06" }).remainingCost, null, "no progress: no remaining cost");
});

// ── in the database ──────────────────────────────────────────────────────

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("planning-db-");
const { getDb } = await import("../../lib/server/db.mjs");
const { withProject } = await import("../../lib/db/scope.mjs");
const projects = await import("../../lib/db/repos/projects.mjs");
const ctr = await import("../../lib/db/repos/contracts.mjs");
const eps = await import("../../lib/db/repos/eps.mjs");
const act = await import("../../lib/db/repos/eps-activities.mjs");
const plan = await import("../../lib/db/repos/planning.mjs");
const db = await getDb();
const U = await projects.ensureUser(db, { subject: "kc|plan", displayName: "planner" });
const P = (await projects.createProject(db, { code: "PL1", name: "PL", ownerUserId: U.id })).id;
const inP = (fn) => withProject(db, P, fn);
let C, PM, PM2, V1, V2, VX, N, N2, A, B, X;
const flat = (v) => { const out = []; const walk = (n) => { out.push(...n.activities); n.children.forEach(walk); }; v.roots.forEach(walk); return out; };
const one = async (versionId, id) => flat(await act.activityView(db, { projectId: P, versionId })).find((a) => a.id === id);

await inP(async () => {
  const { rows: [k] } = await db.query("INSERT INTO contractor (project_id, code, name) VALUES ($1, 'K', 'K') RETURNING id", [P]);
  C = await ctr.upsertContract(db, { projectId: P, contractNo: "SC-1", title: "x", kind: "subcontract", contractorId: k.id, currency: "USD", userId: U.id });
  PM = await eps.savePms(db, { projectId: P, contractId: C.id, code: "PM01", title: "اجرا", budgetPlan: 1000, userId: U.id });
  PM2 = await eps.savePms(db, { projectId: P, contractId: C.id, code: "PM02", title: "دوم", userId: U.id });
  V1 = await eps.saveVersion(db, { projectId: P, pmsId: PM.id, code: "PM01-R1", title: "خرداد", userId: U.id });
  V2 = await eps.saveVersion(db, { projectId: P, pmsId: PM.id, code: "PM01-R2", title: "تیر", userId: U.id });
  VX = await eps.saveVersion(db, { projectId: P, pmsId: PM2.id, code: "PM02-R1", title: "دیگر", userId: U.id });
  await eps.setMaster(db, { projectId: P, id: V1.id, userId: U.id });
});

test("the WBS is the PMS's: built with no version at all, read the same through each of its versions", async () => {
  await inP(async () => {
    N = await eps.saveNode(db, { projectId: P, pmsId: PM.id, name: "سیویل", wf: 100, volumeActual: 200, unit: "m3", planStart: "2026-01-01", planEnd: "2026-01-31" });
    A = await eps.saveActivity(db, { projectId: P, nodeId: N.id, name: "خاکبرداری", wf: 60, volumeActual: 100, planStart: "2026-01-01", planEnd: "2026-01-10",
      actType: "Task Dependent", activityNo: "A1000", wfRate: 0.0000003701 });
    B = await eps.saveActivity(db, { projectId: P, nodeId: N.id, name: "تسطیح", wf: 40 });
    N2 = await eps.saveNode(db, { projectId: P, pmsId: PM2.id, name: "دیگر", wf: 100 });
    X = await eps.saveActivity(db, { projectId: P, nodeId: N2.id, name: "بیگانه", wf: 100 });
    equal([A.act_type, A.activity_no, Number(A.wf_rate)], ["Task Dependent", "A1000", 0.0000003701], "type, ID and W.F rate as typed");
    const byPms = flat(await act.activityView(db, { projectId: P, pmsId: PM.id })).map((a) => a.id).sort();
    equal(flat(await act.activityView(db, { projectId: P, versionId: V1.id })).map((a) => a.id).sort(), byPms);
    equal(flat(await act.activityView(db, { projectId: P, versionId: V2.id })).map((a) => a.id).sort(), byPms);
    equal(await eps.suggestNodeCode(db, { projectId: P, versionId: V2.id }), "PM01.C.02", "a code suggested through a version is the PMS tree's");
    await throws(() => eps.savePmsBudget(db, { projectId: P, id: PM.id, budgetPlan: -1 }), "منفی");
  });
});

test("adding to a version: defaults from the activity, the same figures for many, an activity already there named not doubled, one of another PMS refused", async () => {
  await inP(async () => {
    const r = await plan.addToPlan(db, { projectId: P, versionId: V1.id, activityIds: [A.id], userId: U.id });
    equal(r, { added: 1, skipped: [] });
    let rows = (await plan.planRows(db, { projectId: P, versionId: V1.id })).rows;
    equal(rows.map((x) => [x.code, x.start_on, x.end_on, x.days, x.done_before, x.volume_plan, x.total]),
      [[A.code, "2026-01-01", "2026-01-10", 10, 0, 100, 100]], "the activity's dates; nothing done before; the whole 100 planned");
    const again = await plan.addToPlan(db, { projectId: P, versionId: V1.id, activityIds: [A.id, B.id], startOn: "2026-02-01", days: 5, userId: U.id });
    equal([again.added, again.skipped], [1, [A.code]]);
    rows = (await plan.planRows(db, { projectId: P, versionId: V1.id })).rows;
    equal(rows.find((x) => x.activity_id === B.id).end_on, "2026-02-05");
    await throws(() => plan.addToPlan(db, { projectId: P, versionId: V1.id, activityIds: [X.id], userId: U.id }), "WBS این PMS");
    await throws(() => db.query("INSERT INTO activity_plan (project_id, version_id, activity_id) VALUES ($1,$2,$3)", [P, V1.id, X.id]), "activity_plan",
      "the database holds it too");
    await throws(() => plan.addToPlan(db, { projectId: P, versionId: V2.id, activityIds: [A.id], startOn: "2026-03-10", endOn: "2026-03-01", userId: U.id }), "پیش از شروع");
    equal((await plan.planRows(db, { projectId: P, versionId: V2.id })).rows.length, 0, "a refused set writes nothing");
  });
});

test("read under a version, an activity it plans takes the plan's dates and quantity; one it does not keeps its own; another version reads its own", async () => {
  await inP(async () => {
    await plan.addToPlan(db, { projectId: P, versionId: V2.id, activityIds: [A.id], startOn: "2026-04-01", days: 20, volumePlan: 70, doneBefore: 30, userId: U.id });
    const v1 = await one(V1.id, A.id), v2 = await one(V2.id, A.id), bare = await one(null, A.id).catch(() => null);
    equal([v1.plan_start, v1.plan_end, v1.volumePlan], ["2026-01-01", "2026-01-10", 100]);
    equal([v2.plan_start, v2.plan_end, v2.planDays, v2.volumePlan, v2.plan.done_before, v2.volumeActual], ["2026-04-01", "2026-04-20", 20, 70, 30, 100],
      "the version's plan; the actual volume (progress is measured on it) stays the activity's");
    const b2 = await one(V2.id, B.id);
    equal([b2.plan, b2.plan_start], [null, "2026-01-01"], "not in this version: the activity's own (here its node's)");
    equal(bare, null);
    equal(flat(await act.activityView(db, { projectId: P, pmsId: PM.id })).find((a) => a.id === A.id).plan_start, "2026-01-01", "the bare tree: the activity's own");
  });
});

test("history returns only the selected activity across versions of the same PMS", async () => {
  await inP(async () => {
    const h = await plan.activityPlanningHistory(db, { projectId: P, versionId: V2.id, activityId: A.id });
    equal(h.activity.id, A.id);
    equal(h.rows.map((x) => x.versionCode), ["PM01-R1", "PM01-R2"]);
    equal(h.rows.map((x) => x.previousVersionCode), [null, "PM01-R1"]);
    equal(h.rows[0].planChanges, null, "first planned version has no comparison");
    equal(h.rows[1].planChanges, { startDays: 90, finishDays: 100, volume: -30, doneBefore: 30 },
      "selected version compares only version plans, not present-day execution totals");
    equal(h.rows.map((x) => x.current), [false, true]);
    equal(h.rows.map((x) => x.plannedVolume), [100, 70]);
    equal(h.rows.map((x) => x.doneBefore), [0, 30]);
    equal(h.rows.map((x) => x.actualVolume), [100, 100]);
    equal(h.rows.map((x) => x.doneThisPeriod), [0, -30]);
    equal(h.rows.map((x) => x.periodProgressPct), [0, -42.86]);
    equal((await plan.activityPlanningHistory(db, { projectId: P, versionId: V1.id, activityId: B.id })).rows.length, 1);
    await throws(() => plan.activityPlanningHistory(db, { projectId: P, versionId: V1.id, activityId: X.id }), "not found");
  });
});

test("editing a row where it stands: days set the finish from the start, a field emptied goes back to the activity's, the rest kept", async () => {
  await inP(async () => {
    const row = (await plan.planRows(db, { projectId: P, versionId: V2.id })).rows[0];
    await plan.savePlanRow(db, { projectId: P, id: row.id, days: 3, userId: U.id });
    let r = (await plan.planRows(db, { projectId: P, versionId: V2.id })).rows[0];
    equal([r.start_on, r.end_on, r.volume_plan, r.done_before], ["2026-04-01", "2026-04-03", 70, 30]);
    await plan.savePlanRow(db, { projectId: P, id: row.id, volumePlan: "", description: "اکشن پلن ۱۰ روزه", userId: U.id });
    r = (await plan.planRows(db, { projectId: P, versionId: V2.id })).rows[0];
    equal([r.volume_plan, r.description], [70, "اکشن پلن ۱۰ روزه"], "planned emptied: whole 100 − 30 done before");
    await throws(() => plan.savePlanRow(db, { projectId: P, id: row.id, endOn: "2026-03-01", userId: U.id }), "پیش از شروع");
  });
});

test("copying a version's plan into another of the same PMS: missing rows added, existing kept unless replaced; another PMS refused", async () => {
  await inP(async () => {
    equal(await plan.copyPlan(db, { projectId: P, fromVersionId: V1.id, toVersionId: V2.id, userId: U.id }), { added: 1, replaced: 0, kept: 1 });
    equal((await one(V2.id, A.id)).plan_start, "2026-04-01", "kept");
    equal(await plan.copyPlan(db, { projectId: P, fromVersionId: V1.id, toVersionId: V2.id, replace: true, userId: U.id }), { added: 0, replaced: 2, kept: 0 });
    equal((await one(V2.id, A.id)).plan_start, "2026-01-01", "replaced by V1's");
    await throws(() => plan.copyPlan(db, { projectId: P, fromVersionId: V1.id, toVersionId: VX.id, userId: U.id }), "یک PMS");
    await throws(() => plan.copyPlan(db, { projectId: P, fromVersionId: V1.id, toVersionId: V1.id, userId: U.id }), "یکی است");
  });
});

test("a planning sheet into a version: rows rewritten or added by activity code; a code that repeats needs its WBS code; one bad line refuses the file", async () => {
  await inP(async () => {
    // a second activity A's code under another node of the same PMS
    const N3 = await eps.saveNode(db, { projectId: P, pmsId: PM.id, name: "دوم", wf: 0 });
    const twin = await eps.saveActivity(db, { projectId: P, nodeId: N3.id, code: A.code, name: "هم‌نام", wf: 0 });
    const file = (rows) => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([pl.PLAN_HEAD, ...rows]), "Planning"); return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }); };
    await throws(() => plan.importPlanSheet(db, { projectId: P, versionId: V2.id, content: file([["", A.code, "2026-05-01", 2]]), userId: U.id }), "WBS code");
    await throws(() => plan.importPlanSheet(db, { projectId: P, versionId: V2.id, content: file([[N.code, A.code, "2026-05-01", 2], ["", "NOPE", "", ""]]), userId: U.id }), "NOPE",
      "refused whole");
    equal((await one(V2.id, A.id)).plan_start, "2026-01-01", "nothing of the refused file was written");
    const r = await plan.importPlanSheet(db, { projectId: P, versionId: V2.id, content: file([[N.code, A.code, "2026-05-01", 2, "", 0, 33.3333333333], [N3.code, A.code, "2026-06-01", 1]]), userId: U.id });
    equal(r, { added: 1, updated: 1 });
    const a = await one(V2.id, A.id);
    equal([a.plan_start, a.plan_end, a.volumePlan], ["2026-05-01", "2026-05-02", 33.3333333333]);
    equal((await one(V2.id, twin.id)).plan_start, "2026-06-01");
  });
});


test("requirements of an activity in a version: the contract's kinds (the owner's five to start), one active at a time, the predecessor of the same PMS", async () => {
  await inP(async () => {
    const types = await plan.requirementTypes(db, { projectId: P, contractId: C.id });
    equal(types.map((t) => [t.name, t.hold_group]), [["Engineering", "engineering"], ["Material", "material"], ["Site", "site"], ["Contractor", "contractor"], ["Others", "others"]]);
    const T = Object.fromEntries(types.map((t) => [t.hold_group, t.id]));
    const vend = await plan.saveRequirementType(db, { projectId: P, contractId: C.id, name: "Vendor data", holdGroup: "engineering" });
    await throws(() => plan.saveRequirementType(db, { projectId: P, contractId: C.id, name: "Vendor data" }), "هست");
    await throws(() => plan.saveRequirement(db, { projectId: P, versionId: V1.id, activityId: X.id, name: "x", typeId: T.site, userId: U.id }), "در برنامهٔ این نسخه نیست");
    const r1 = await plan.saveRequirement(db, { projectId: P, versionId: V1.id, activityId: A.id, name: "IFC drawings", docNo: "DWG-1", typeId: vend.id, holdWeight: 20,
      targetDate: "2026-01-05", active: true, predActivityId: B.id, userId: U.id });
    const r2 = await plan.saveRequirement(db, { projectId: P, versionId: V1.id, activityId: A.id, name: "Pipe on site", typeId: T.material, holdWeight: 10, active: true, userId: U.id });
    await plan.saveRequirement(db, { projectId: P, versionId: V1.id, activityId: A.id, name: "Front released", typeId: T.site, holdWeight: 15, doneDate: "2026-01-02", userId: U.id });
    const { rows } = await db.query("SELECT id, active FROM activity_requirement WHERE activity_id = $1 ORDER BY seq", [A.id]);
    equal(rows.map((x) => [x.id === r1.id ? "r1" : x.id === r2.id ? "r2" : "r3", x.active]), [["r1", false], ["r2", true], ["r3", false]], "making one active makes the other inactive");
    await throws(() => db.query("UPDATE activity_requirement SET active = true WHERE id = $1", [r1.id]), "activity_requirement_one_active", "the database holds it too");
    await throws(() => plan.saveRequirement(db, { projectId: P, versionId: V1.id, activityId: A.id, name: "x", typeId: T.site, predActivityId: X.id, userId: U.id }), "همین PMS");
    await throws(() => plan.saveRequirement(db, { projectId: P, versionId: V1.id, activityId: A.id, name: "x", typeId: T.site, predActivityId: A.id, userId: U.id }), "خودش");
    await throws(() => plan.removeRequirementType(db, { projectId: P, id: vend.id }), "به کار رفته");
  });
});

test("comments and follow-up: numbered rows, an actor of the project, a known status", async () => {
  await inP(async () => {
    const c1 = await plan.saveComment(db, { projectId: P, versionId: V1.id, activityId: A.id, item: "تأخیر در تحویل لوله", actionBy: U.id, actionDate: "2026-01-04", department: "Procurement", userId: U.id });
    const c2 = await plan.saveComment(db, { projectId: P, versionId: V1.id, activityId: A.id, item: "پیگیری مجوز کار", status: "in_progress", userId: U.id });
    equal([c1.row_no, c2.row_no, c1.status], [1, 2, "open"]);
    const stranger = await projects.ensureUser(db, { subject: "kc|plan-nobody", displayName: "nobody" });
    await throws(() => plan.saveComment(db, { projectId: P, versionId: V1.id, activityId: A.id, item: "x", actionBy: stranger.id, userId: U.id }), "اعضای این پروژه");
    await throws(() => plan.saveComment(db, { projectId: P, versionId: V1.id, activityId: A.id, item: "x", status: "maybe", userId: U.id }), "وضعیت");
    await plan.saveComment(db, { projectId: P, versionId: V1.id, activityId: A.id, id: c2.id, item: "پیگیری مجوز کار", status: "done", doneDate: "2026-01-06", userId: U.id });
    const d = await plan.previewDetail(db, { projectId: P, versionId: V1.id, activityId: A.id, today: "2026-01-04" });
    equal(d.comments.map((c) => [c.row_no, c.status, c.action_by_name || null]), [[1, "open", "planner"], [2, "done", null]]);
  });
});

test("the preview's status row: holds of this version's unreleased requirements by column; a planning row they hang on is not removed", async () => {
  await inP(async () => {
    const d = await plan.previewDetail(db, { projectId: P, versionId: V1.id, activityId: A.id, today: "2026-01-05" });
    equal([d.status.holds.engineering, d.status.holds.material, d.status.holds.site, d.status.totalHold], [20, 10, 0, 30], "Vendor data counts as engineering; the released one holds nothing");
    equal([d.status.originalWeight, d.status.remainWeight, d.status.frontWeight], [100, 100, 70]);
    equal(d.requirements.map((q) => [q.name, q.type_name, q.pred_code || null]), [["IFC drawings", "Vendor data", B.code], ["Pipe on site", "Material", null], ["Front released", "Site", null]]);
    const row = (await plan.planRows(db, { projectId: P, versionId: V1.id })).rows.find((x) => x.activity_id === A.id);
    await throws(() => plan.removePlanRows(db, { projectId: P, ids: [row.id], userId: U.id }), "نیازمندی یا کامنت");
    await throws(() => db.query("DELETE FROM activity_plan WHERE id = $1", [row.id]), "activity_requirement", "the database holds it too");
  });
});

test("the activity-detail fields of image 1: kept when left out, a constraint finish before its start refused", async () => {
  await inP(async () => {
    await eps.saveActivity(db, { projectId: P, nodeId: N.id, id: A.id, name: A.name, wf: 60, statusText: "In progress", updateDate: "2026-01-04", suspended: true,
      addToInvoice: true, scaleUpPct: 12.5, constraintStart: "2026-01-02", constraintEnd: "2026-01-04" });
    await eps.saveActivity(db, { projectId: P, nodeId: N.id, id: A.id, name: A.name, wf: 60 });
    const { rows: [a] } = await db.query("SELECT status_text, suspended, add_to_invoice, scale_up_pct, constraint_start FROM wbs_activity WHERE id = $1", [A.id]);
    equal([a.status_text, a.suspended, a.add_to_invoice, Number(a.scale_up_pct), !!a.constraint_start], ["In progress", true, true, 12.5, true]);
    await throws(() => eps.saveActivity(db, { projectId: P, nodeId: N.id, id: A.id, name: A.name, wf: 60, constraintEnd: "2026-01-01" }), "پیش از شروع");
    const d = await act.activityDetail(db, { projectId: P, activityId: A.id, versionId: V1.id });
    equal([d.figures.constraintDays, d.figures.totalFloat, d.currency, d.activity.status_text], [3, null, "USD", "In progress"]);
  });
});

test("a version with planning rows is not deleted nor moved to another PMS; its rows go first", async () => {
  await inP(async () => {
    await throws(() => eps.removeEps(db, { projectId: P, kind: "version", id: V2.id }), "ردیف برنامه");
    await throws(() => eps.moveEps(db, { projectId: P, kind: "version", id: V2.id, pmsId: PM2.id }), "PMS دیگری نمی‌رود");
    const ids = (await plan.planRows(db, { projectId: P, versionId: V2.id })).rows.map((x) => x.id);
    equal(await plan.removePlanRows(db, { projectId: P, ids, userId: U.id }), { removed: ids.length });
    await eps.moveEps(db, { projectId: P, kind: "version", id: V2.id, pmsId: PM2.id });
    await eps.removeEps(db, { projectId: P, kind: "version", id: V2.id });
    equal((await one(V1.id, A.id)).plan.volume_plan, 100, "the other version's plan is untouched");
  });
});

test("a PMS deleted takes everything under it — versions, planning rows and their sub-forms, nodes at every depth, activities, relations, its own column values — and nothing of another PMS", async () => {
  await inP(async () => {
    const PM3 = await eps.savePms(db, { projectId: P, contractId: C.id, code: "PM03", title: "حذفی", userId: U.id });
    const V3 = await eps.saveVersion(db, { projectId: P, pmsId: PM3.id, code: "PM03-R1", title: "یک", userId: U.id });
    const top = await eps.saveNode(db, { projectId: P, pmsId: PM3.id, name: "بالا", wf: 100 });
    const mid = await eps.saveNode(db, { projectId: P, pmsId: PM3.id, parentId: top.id, name: "میانه", wf: 100 });
    const leaf = await eps.saveNode(db, { projectId: P, pmsId: PM3.id, parentId: mid.id, name: "برگ", wf: 100 });
    const a1 = await eps.saveActivity(db, { projectId: P, nodeId: leaf.id, name: "یک", wf: 50 });
    const a2 = await eps.saveActivity(db, { projectId: P, nodeId: leaf.id, name: "دو", wf: 50 });
    await db.query("INSERT INTO activity_relation (project_id, pred_id, succ_id) VALUES ($1,$2,$3)", [P, a1.id, a2.id]);
    await plan.addToPlan(db, { projectId: P, versionId: V3.id, activityIds: [a1.id, a2.id], userId: U.id });
    const ty = await plan.saveRequirementType(db, { projectId: P, contractId: C.id, name: `نقشه ${Date.now()}` });
    await plan.saveRequirement(db, { projectId: P, versionId: V3.id, activityId: a1.id, name: "IFC", typeId: ty.id, userId: U.id });
    await plan.saveComment(db, { projectId: P, versionId: V3.id, activityId: a2.id, item: "یادداشت", userId: U.id });
    const { rows: [f] } = await db.query("INSERT INTO custom_field (project_id, form_key, label, data_type) VALUES ($1,'eps-wbs','ستون','text') RETURNING id", [P]);
    await db.query("INSERT INTO custom_value (project_id, field_id, row_key, value) VALUES ($1,$2,$3,'x'),($1,$2,$4,'y')", [P, f.id, leaf.id, N.id]);
    const c = await eps.pmsContents(db, { projectId: P, id: PM3.id });
    equal([c.counts.versions, c.counts.plans, c.counts.nodes, c.counts.activities, c.counts.relations, c.blockers], [1, 2, 3, 2, 1, []]);
    const others = async () => (await db.query("SELECT (SELECT count(*) FROM wbs_node WHERE pms_id <> $1)::int + (SELECT count(*) FROM eps_version WHERE pms_id <> $1)::int AS n", [PM3.id])).rows[0].n;
    const before = await others();
    await throws(() => eps.removeEps(db, { projectId: P, kind: "pms", id: PM3.id, userId: U.id }), "حذف تمام زیرمجموعه‌ها", "only when asked to take what is under it");
    await eps.removeEps(db, { projectId: P, kind: "pms", id: PM3.id, all: true, userId: U.id });
    const left = (await db.query(
      `SELECT (SELECT count(*) FROM eps_pms WHERE id = $1)::int + (SELECT count(*) FROM eps_version WHERE pms_id = $1)::int
            + (SELECT count(*) FROM wbs_node WHERE pms_id = $1)::int + (SELECT count(*) FROM wbs_activity WHERE id = ANY($2::uuid[]))::int
            + (SELECT count(*) FROM activity_plan WHERE version_id = $3)::int + (SELECT count(*) FROM activity_requirement WHERE version_id = $3)::int
            + (SELECT count(*) FROM activity_comment WHERE version_id = $3)::int + (SELECT count(*) FROM activity_relation WHERE pred_id = $4)::int AS n`,
      [PM3.id, [a1.id, a2.id], V3.id, a1.id])).rows[0].n;
    equal(left, 0, "nothing of it is left");
    equal((await db.query("SELECT row_key FROM custom_value WHERE field_id = $1", [f.id])).rows.map((r) => r.row_key), [N.id], "its column values went; another PMS's stayed");
    equal(await others(), before, "the other PMSs untouched");
  });
});

test("a PMS a control account is measured on is not deleted", async () => {
  await inP(async () => {
    const PM4 = await eps.savePms(db, { projectId: P, contractId: C.id, code: "PM04", title: "کنترلی", userId: U.id });
    const n = await eps.saveNode(db, { projectId: P, pmsId: PM4.id, name: "گره", wf: 100 });
    await db.query("INSERT INTO control_account (project_id, code, title, wbs_node_id) VALUES ($1,'CA-PM04','x',$2)", [P, n.id]);
    equal((await eps.pmsContents(db, { projectId: P, id: PM4.id })).blockers.length, 1);
    await throws(() => eps.removeEps(db, { projectId: P, kind: "pms", id: PM4.id, all: true }), "CA-PM04", "not even with all under it");
    equal((await db.query("SELECT count(*)::int AS n FROM wbs_node WHERE pms_id = $1", [PM4.id])).rows[0].n, 1, "nothing removed");
  });
});

test("through the route: contract access decides; a version and a row of another contract are not reached", async () => {
  const route = await import("../../app/api/eps/planning/route.js");
  const req = (url, as, body) => new Request(`http://x${url}`, { method: body ? "POST" : "GET",
    headers: { authorization: `Bearer kc|${as}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const ok = await route.GET(req(`/api/eps/planning?projectId=${P}&versionId=${V1.id}`, "plan"));
  const body = await ok.json();
  equal([ok.status, body.rows.length, body.may.edit], [200, 2, true]);
  const stranger = await projects.ensureUser(db, { subject: "kc|plan-x", displayName: "x" });
  await projects.addMember(db, { projectId: P, userId: stranger.id, role: "engineer" });
  equal((await route.GET(req(`/api/eps/planning?projectId=${P}&versionId=${V1.id}`, "plan-x"))).status, 404, "not on the contract: not there");
  equal((await route.POST(req("/api/eps/planning", "plan-x", { projectId: P, kind: "plan-add", versionId: V1.id, activityIds: [B.id] }))).status, 404);
  equal((await route.POST(req("/api/eps/planning", "plan", { projectId: P, kind: "plan-copy", fromVersionId: V1.id, toVersionId: VX.id }))).status, 400,
    "a copy across PMSs of one contract reaches the repository, which refuses it");
});

test("a work calendar counts scheduled weekdays and explicit date exceptions", () => {
  const calendar = { weekdays: [1, 2, 3, 4, 5], exceptions: { "2026-07-03": false, "2026-07-04": true } };
  equal(workingDays("2026-07-01", "2026-07-05", calendar), 3);
  equal(workingFinish("2026-07-01", 3, calendar), "2026-07-04");
  equal(workingFinish("2026-07-05", 1, calendar), "2026-07-06");
  equal(workingDays("2026-02-30", "2026-03-10", calendar), null);
  equal(pl.spanShare("2026-07-01", "2026-07-05", "2026-07-03", calendar), 2 / 3);
  const row = { id: "a", plan_start: "2026-07-01", plan_end: "2026-07-05", calendar, volumePlan: 30, volumeActual: 30 };
  equal(ea.workFront(row).rows.map((x) => x.plan), [10, 10, 0, 10, 0]);
  equal(ea.periodColumns([{ id: "n", activities: [row] }], [], ["2026-07-03"]).get("a").CPP, 0);
});

test("contract calendars have one default and inherit to PMS and versions with independent activity overrides", async () => {
  const { saveCalendar, listCalendars, removeCalendar } = await import("../../lib/db/repos/contract-calendars.mjs");
  const { importPlan } = await import("../../lib/db/repos/eps-import.mjs");
  await inP(async () => {
    const ctx = { projectId: P, contractId: C.id };
    const week = await saveCalendar(db, { ...ctx, name: "Weekdays", weekdays: [1, 2, 3, 4, 5], exceptions: { "2026-07-03": false } });
    equal(week.is_default, true);
    const all = await saveCalendar(db, { ...ctx, name: "All days", weekdays: [0, 1, 2, 3, 4, 5, 6] });
    const pms = await eps.savePms(db, { ...ctx, code: "PCAL", title: "Calendar", userId: U.id });
    const rev = await eps.saveVersion(db, { projectId: P, pmsId: pms.id, code: "PCAL-R1", title: "Revision", userId: U.id });
    equal([pms.calendar_id, rev.calendar_id], [week.id, week.id]);
    await saveCalendar(db, { ...ctx, id: all.id, name: all.name, weekdays: all.weekdays, isDefault: true });
    equal((await listCalendars(db, ctx)).filter((c) => c.is_default).map((c) => c.id), [all.id]);
    const node = await eps.saveNode(db, { projectId: P, pmsId: pms.id, name: "Work", wf: 100, planStart: "2026-07-01", planEnd: "2026-07-05" });
    const a = await eps.saveActivity(db, { projectId: P, nodeId: node.id, name: "Activity", wf: 100, calendarId: all.id });
    equal(flat(await act.activityView(db, { projectId: P, pmsId: pms.id }))[0].planDays, 5);
    await plan.addToPlan(db, { projectId: P, versionId: rev.id, activityIds: [a.id], days: 3, userId: U.id });
    let row = (await plan.planRows(db, { projectId: P, versionId: rev.id })).rows[0];
    equal([row.end_on, row.days], ["2026-07-06", 3]);
    await plan.savePlanRow(db, { projectId: P, id: row.id, calendarId: all.id, days: 3, userId: U.id });
    row = (await plan.planRows(db, { projectId: P, versionId: rev.id })).rows[0];
    equal([row.end_on, row.calendar_id], ["2026-07-03", all.id]);
    equal((await one(rev.id, a.id)).effectiveCalendarId, all.id);

    const { upsertResource } = await import("../../lib/db/repos/resources.mjs");
    const resource = await upsertResource(db, { ...ctx, kind: "person", name: "Crew" });
    await act.saveRole(db, { projectId: P, activityId: a.id, resourceId: resource.id, perDay: 8, calendarId: week.id });
    const detail = await act.activityDetail(db, { projectId: P, activityId: a.id, versionId: rev.id });
    equal([detail.activity.planDays, detail.roles[0].planDays, detail.roles[0].totalTime], [3, 2, 16]);

    const uploadRev = await eps.saveVersion(db, { projectId: P, pmsId: pms.id, code: "PCAL-R2", title: "Upload", userId: U.id });
    equal(uploadRev.calendar_id, all.id);
    const sheet = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(sheet, XLSX.utils.aoa_to_sheet([
      ["WBS code", "Activity code", "Start", "Days"], [node.code, a.code, "2026-07-01", 3],
    ]), "Planning");
    await plan.importPlanSheet(db, { projectId: P, versionId: uploadRev.id, calendarId: week.id, userId: U.id,
      content: XLSX.write(sheet, { type: "buffer", bookType: "xlsx" }) });
    equal((await eps.planOf(db, P, { versionId: uploadRev.id })).calendar.id, week.id);
    equal((await plan.planRows(db, { projectId: P, versionId: uploadRev.id })).rows[0].end_on, "2026-07-06");

    const other = await ctr.upsertContract(db, { projectId: P, contractNo: "CAL-OTHER", title: "Other", kind: "main", counterparty: "Other", currency: "USD", userId: U.id });
    const foreign = await saveCalendar(db, { projectId: P, contractId: other.id, name: "Foreign", weekdays: [0] });
    await throws(() => plan.savePlanRow(db, { projectId: P, id: row.id, calendarId: foreign.id, userId: U.id }), "همین قرارداد");
    await throws(() => eps.saveActivity(db, { projectId: P, nodeId: node.id, id: a.id, name: a.name, wf: 100, calendarId: foreign.id }), "همین قرارداد");

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Type", "Parent code", "Code", "Name"], ["WBS", "", "W1", "Work"], ["Activity", "W1", "A1", "Weld"]]), "EPS");
    const uploaded = await importPlan(db, { ...ctx, mode: "new", pmsCode: "IMP-CAL", title: "Uploaded", kind: "sheet", sourceName: "eps.xlsx",
      content: XLSX.write(wb, { type: "buffer", bookType: "xlsx" }), calendarId: week.id, userId: U.id });
    equal(uploaded.pms.calendar_id, week.id);
    await throws(() => removeCalendar(db, { ...ctx, id: week.id }), "استفاده می‌شود");
    await throws(() => removeCalendar(db, { ...ctx, id: all.id }), "پیش‌فرض");
    const unused = await saveCalendar(db, { ...ctx, name: "Unused", weekdays: [0] });
    await removeCalendar(db, { ...ctx, id: unused.id });
    assert(!(await listCalendars(db, ctx)).some((calendar) => calendar.id === unused.id));

  });
});

test("shift hours respect split periods, holiday exceptions and exceptional shifts", async () => {
  const {workingHours,shiftMinutes}=await import("../../lib/eps/calendar.mjs");
  const shifts={1:[["08:00","12:00"],["13:00","17:00"]],2:[["08:00","12:00"]],"2026-11-29":[["20:00","24:00"]]};
  const calendar={weekdays:[1,2],shifts,exceptions:{"2026-11-24":false,"2026-11-29":true}};
  equal(workingHours("2026-11-23","2026-11-29",calendar),12);
  equal(workingHours("2026-11-23","2026-12-01",calendar),24);
  equal(shiftMinutes([["08:00","12:00"],["11:00","13:00"]]),null);
  equal(workingHours("2026-11-23","2026-11-24",{...calendar,shifts:{}}),null);
});

test("annual exceptions repeat across years, honor exact dates, and keep leap-day exceptions valid", async () => {
  const { isWorking, workingHours } = await import("../../lib/eps/calendar.mjs");
  const calendar = {
    weekdays: [1, 2, 3, 4, 5],
    annual_exceptions: { "12-31": false, "01-01": false, "02-29": false, "01-02": true },
    exceptions: { "2027-01-01": true },
    shifts: { 4: [["08:00", "16:00"]], 5: [["08:00", "16:00"]], 6: [["09:00", "12:00"]], "2027-01-01": [["08:00", "12:00"]] },
  };
  equal(workingDays("2026-12-31", "2027-01-02", calendar), 2);
  equal(workingHours("2026-12-31", "2027-01-02", calendar), 7);
  equal(workingFinish("2026-12-31", 2, calendar), "2027-01-02");
  equal(isWorking("2027-12-31", calendar), false);
  equal(isWorking("2028-01-01", calendar), false);
  equal(isWorking("2028-02-29", calendar), false);
  equal(workingDays("2027-02-28", "2027-03-01", calendar), 1);
  const mondays = { weekdays: [1], annual_exceptions: { "01-04": false, "01-11": false } };
  equal(workingFinish("2027-01-04", 1, mondays), "2027-01-18");
  equal(workingFinish("9999-12-31", 1, { weekdays: [5], annual_exceptions: { "12-31": false } }), null);
});

test("an inherited annual rule affects Planning and persists through a calendar rename", async () => {
  const { saveCalendar, listCalendars } = await import("../../lib/db/repos/contract-calendars.mjs");
  await inP(async () => {
    const ctx = { projectId: P, contractId: C.id };
    const input = { ...ctx, name: "Annual calendar", weekdays: [0, 1, 2, 3, 4, 5, 6] };
    await throws(() => saveCalendar(db, { ...input, annual_exceptions: { "02-30": false } }), "استثنای سالانه");
    const calendar = await saveCalendar(db, { ...input, annual_exceptions: { "01-01": false } });
    await saveCalendar(db, { ...input, id: calendar.id, name: "Annual calendar renamed" });
    equal((await listCalendars(db, ctx)).find((c) => c.id === calendar.id).annual_exceptions, { "01-01": false });
    const pms = await eps.savePms(db, { ...ctx, code: "ANNUAL", title: "Annual", userId: U.id, calendarId: calendar.id });
    const v = await eps.saveVersion(db, { projectId: P, pmsId: pms.id, code: "ANNUAL-V1", title: "Annual V1", userId: U.id, calendarId: calendar.id });
    const n = await eps.saveNode(db, { projectId: P, pmsId: pms.id, name: "Work", wf: 100 });
    const a = await eps.saveActivity(db, { projectId: P, nodeId: n.id, name: "Activity", wf: 100 });
    await plan.addToPlan(db, { projectId: P, versionId: v.id, activityIds: [a.id], days: 2, startOn: "2027-01-01", userId: U.id });
    const row = (await plan.planRows(db, { projectId: P, versionId: v.id })).rows[0];
    equal([row.end_on, row.days], ["2027-01-03", 2]);
    await saveCalendar(db, { ...input, id: calendar.id, annual_exceptions: {} });
    equal((await listCalendars(db, ctx)).find((c) => c.id === calendar.id).annual_exceptions, {});
  });
});

test("Phase 05: transactional PMS activity rebinding, version uniqueness guard, requirement/comment migration, and 9-field identifier audit", async () => {
  await inP(async () => {
    const pms = await eps.savePms(db, { projectId: P, contractId: C.id, code: "REBIND", title: "Rebind PMS", userId: U.id });
    const otherPms = await eps.savePms(db, { projectId: P, contractId: C.id, code: "OTHER", title: "Other PMS", userId: U.id });
    const v = await eps.saveVersion(db, { projectId: P, pmsId: pms.id, code: "REBIND-V1", title: "V1", userId: U.id });
    const n1 = await eps.saveNode(db, { projectId: P, pmsId: pms.id, code: "W1", name: "Piping", wf: 100 });
    const nOther = await eps.saveNode(db, { projectId: P, pmsId: otherPms.id, code: "W-OTH", name: "Other WBS", wf: 100 });
    const a1 = await eps.saveActivity(db, { projectId: P, nodeId: n1.id, code: "ACT-01", activityNo: "A-100", name: "First", wf: 40 });
    const a2 = await eps.saveActivity(db, { projectId: P, nodeId: n1.id, code: "ACT-02", activityNo: "A-200", name: "Second", wf: 30 });
    const a3 = await eps.saveActivity(db, { projectId: P, nodeId: n1.id, code: "ACT-03", activityNo: "A-300", name: "Third", wf: 30 });
    const aOther = await eps.saveActivity(db, { projectId: P, nodeId: nOther.id, code: "OTH-01", activityNo: "O-1", name: "Foreign", wf: 100 });

    await plan.addToPlan(db, { projectId: P, versionId: v.id, activityIds: [a1.id, a3.id], startOn: "2027-02-01", days: 5, volumePlan: 50, description: "Keep me", userId: U.id });
    const initialRows = (await plan.planRows(db, { projectId: P, versionId: v.id })).rows;
    const p1 = initialRows.find((r) => r.activity_id === a1.id);
    const reqTypes = await plan.requirementTypes(db, { projectId: P, contractId: C.id });
    await plan.saveRequirement(db, { projectId: P, versionId: v.id, activityId: a1.id, name: "Drawing IFC", typeId: reqTypes[0].id, userId: U.id });
    await plan.saveComment(db, { projectId: P, versionId: v.id, activityId: a1.id, item: "Must survive rebind", userId: U.id });

    // Refuses cross-PMS rebind
    await throws(() => plan.changePlanIdentifiers(db, { projectId: P, id: p1.id, targetActivityId: aOther.id, code: aOther.code, userId: U.id }), "PMS");
    // Refuses duplicate activity already planned in the same version
    await throws(() => plan.changePlanIdentifiers(db, { projectId: P, id: p1.id, targetActivityId: a3.id, code: a3.code, userId: U.id }), "قبلاً در برنامه");

    // Rebind p1 from a1 to a2: preserves schedule/volume/description & migrates requirement/comment
    const rebound = await plan.changePlanIdentifiers(db, {
      projectId: P, id: p1.id, targetActivityId: a2.id, code: a2.code, activityNo: a2.activity_no, userId: U.id,
    });
    equal(rebound.rebound, true);
    equal(rebound.id, a2.id);
    equal(rebound.code, "ACT-02");
    equal(rebound.activityNo, "A-200");

    const afterRows = (await plan.planRows(db, { projectId: P, versionId: v.id })).rows;
    const p1After = afterRows.find((r) => r.id === p1.id);
    equal(p1After.activity_id, a2.id);
    equal(p1After.volume_plan, 50);
    equal(p1After.description, "Keep me");

    // Requirements and comments migrated cleanly to a2
    const detailA2 = await plan.previewDetail(db, { projectId: P, versionId: v.id, activityId: a2.id });
    equal(detailA2.requirements.length, 1);
    equal(detailA2.requirements[0].name, "Drawing IFC");
    equal(detailA2.comments.length, 1);
    equal(detailA2.comments[0].item, "Must survive rebind");

    // Old master activity a1 remains untouched
    const { rows: [a1Db] } = await db.query("SELECT code, activity_no FROM wbs_activity WHERE id = $1", [a1.id]);
    equal([a1Db.code, a1Db.activity_no], ["ACT-01", "A-100"]);

    // Inline Activity ID edit on rebound row
    const inline = await plan.changePlanIdentifiers(db, {
      projectId: P, id: p1.id, code: "ACT-02", activityNo: "A-200-REV1", userId: U.id,
    });
    equal(inline.rebound, false);
    equal(inline.activityNo, "A-200-REV1");

    // Verify 9-field audit trail
    const audits = await plan.planIdentifierAudit(db, { projectId: P, planId: p1.id });
    equal(audits.length, 2);
    // Most recent first: inline edit
    equal(audits[0].contract_id, C.id);
    equal(audits[0].version_id, v.id);
    equal(audits[0].plan_id, p1.id);
    equal(audits[0].old_activity_code, "ACT-02");
    equal(audits[0].new_activity_code, "ACT-02");
    equal(audits[0].old_activity_no, "A-200");
    equal(audits[0].new_activity_no, "A-200-REV1");
    equal(audits[0].changed_by, U.id);
    assert(audits[0].changed_at, "changed_at recorded");
    // Earlier entry: rebind
    equal(audits[1].old_activity_code, "ACT-01");
    equal(audits[1].new_activity_code, "ACT-02");
    equal(audits[1].old_activity_no, "A-100");
    equal(audits[1].new_activity_no, "A-200");
  });
});

await run();
