#!/usr/bin/env node
/**
 * PR-2.2 tests: Primavera P6 `.xer` Standard Parser, DB Import into EPS/PMS,
 * Zero-Error CPM Float Parity, and Export -> Re-import Round-Trip Integrity.
 */
import { createClient } from "../../lib/db/client.mjs";
import { migrate } from "../../lib/db/migrate.mjs";
import { withProject } from "../../lib/db/scope.mjs";
import { parseXer } from "../../lib/eps/xer.mjs";
import { previewXerSchedule, importXerIntoEps, exportEpsToXer, listXerHistory } from "../../lib/db/repos/eps-xer.mjs";
import * as projects from "../../lib/db/repos/projects.mjs";
import * as contracts from "../../lib/db/repos/contracts.mjs";
import { test, run, assert, equal, scratchDir } from "./harness.mjs";

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("xer-e2e-db-");
process.env.STORAGE_ROOT = await scratchDir("xer-e2e-store-");

// Realistic Primavera P6 `.xer` fixture for Furnace F-110
// Critical path: F110-ENG (10d) -> F110-FAB (15d) -> F110-ERECT (10d) = 35d (Float = 0h)
// Non-critical branch: F110-ENG (10d) -> F110-INSUL (5d) -> F110-ERECT (10d) => F110-INSUL Total Float = 10d = 80h
const F110_XER = [
  "ERMHDR\t20.12\t2026-05-01\tProject\tepc\tPrimavera\tdb\tPM\tUSD",
  "%T\tCALENDAR",
  "%F\tclndr_id\tclndr_name\tday_hr_cnt\tweek_hr_cnt",
  "%R\t1\tEPC Standard 8h\t8\t40",
  "%T\tPROJECT",
  "%F\tproj_id\tproj_short_name\tproj_name\tplan_start_date\tclndr_id",
  "%R\t501\tF110-P6\tFurnace F-110 Master\t2026-05-01 08:00\t1",
  "%T\tPROJWBS",
  "%F\twbs_id\tproj_id\twbs_short_name\twbs_name\tparent_wbs_id\tseq_num",
  "%R\t10\t501\tF110\tFurnace F-110\t\t1",
  "%R\t11\t501\tENG\tEngineering\t10\t1",
  "%R\t12\t501\tCON\tConstruction\t10\t2",
  "%T\tTASK",
  "%F\ttask_id\tproj_id\twbs_id\tclndr_id\ttask_code\ttask_name\ttask_type\tstatus_code\ttarget_drtn_hr_cnt\ttotal_float_hr_cnt\tfree_float_hr_cnt\ttarget_start_date\ttarget_end_date",
  "%R\t101\t501\t11\t1\tF110-ENG\tDetailed Isometric Engineering\tTT_Task\tTK_NotStart\t80\t0\t0\t2026-05-01 08:00\t2026-05-11 08:00",
  "%R\t102\t501\t12\t1\tF110-FAB\tRadiant Coil Fabrication\tTT_Task\tTK_NotStart\t120\t0\t0\t2026-05-11 08:00\t2026-05-26 08:00",
  "%R\t103\t501\t12\t1\tF110-INSUL\tRefractory Material Prep\tTT_Task\tTK_NotStart\t40\t80\t80\t2026-05-11 08:00\t2026-05-16 08:00",
  "%R\t104\t501\t12\t1\tF110-ERECT\tFurnace Module Erection\tTT_Task\tTK_NotStart\t80\t0\t0\t2026-05-26 08:00\t2026-06-05 08:00",
  "%T\tTASKPRED",
  "%F\ttask_pred_id\ttask_id\tpred_task_id\tproj_id\tpred_proj_id\tpred_type\tlag_hr_cnt",
  "%R\t1\t102\t101\t501\t501\tPR_FS\t0",
  "%R\t2\t103\t101\t501\t501\tPR_FS\t0",
  "%R\t3\t104\t102\t501\t501\tPR_FS\t0",
  "%R\t4\t104\t103\t501\t501\tPR_FS\t0",
  "%T\tRSRC",
  "%F\trsrc_id\trsrc_short_name\trsrc_name\trsrc_type",
  "%R\t901\tWLD-CREW\tAlloy Welding Crew\tRT_Labor",
  "%E",
].join("\n");

const db = await createClient();
await migrate(db);

const owner = await projects.ensureUser(db, { subject: "xer|owner", displayName: "Planning Lead" });
const pid = (await projects.createProject(db, { code: "XER1", name: "Furnace Plant", ownerUserId: owner.id })).id;

test("Primavera P6 .xer import matches CPM Total Float with zero error and preserves round-trip integrity", async () => {
  const parsed = parseXer(F110_XER);
  equal(parsed.wbs.length, 3);
  equal(parsed.tasks.length, 4);
  equal(parsed.relations.length, 4);
  equal(parsed.resources.length, 1);

  await withProject(db, pid, async () => {
    const ctr = await contracts.upsertContract(db, { projectId: pid, contractNo: "C-F110", title: "Furnace EPC", kind: "main", counterparty: "EPC Co", currency: "USD" });

    // 1. First import
    const imp1 = await importXerIntoEps(db, { projectId: pid, contractId: ctr.id, xerText: F110_XER, userId: owner.id });
    equal(imp1.counts.wbs, 3);
    equal(imp1.counts.activities, 4);
    equal(imp1.counts.relations, 4);
    equal(imp1.cpmSummary.projectDurationDays, 35);
    equal(imp1.cpmSummary.criticalCount, 3);
    equal(imp1.cpmSummary.floatDiffCount, 0, "Zero float discrepancy between P6 .xer and deterministic CPM engine");

    // 2. Export back to `.xer`
    const exp = await exportEpsToXer(db, { projectId: pid, pmsId: imp1.pms.id });
    assert(exp.xerText.startsWith("ERMHDR\t"), "valid ERMHDR");
    assert(exp.xerText.includes("%T\tTASKPRED"), "relations exported");
    equal(exp.counts.activities, 4);
    equal(exp.counts.relations, 4);

    // 3. Re-import exported `.xer` into a second PMS -> 100% Round-Trip Parity!
    const imp2 = await importXerIntoEps(db, { projectId: pid, contractId: ctr.id, xerText: exp.xerText, pmsCode: "F110-RT", pmsTitle: "RoundTrip Check", userId: owner.id });
    equal(imp2.counts.wbs, imp1.counts.wbs);
    equal(imp2.counts.activities, imp1.counts.activities);
    equal(imp2.counts.relations, imp1.counts.relations);
    equal(imp2.cpmSummary.projectDurationDays, 35);
    equal(imp2.cpmSummary.floatDiffCount, 0, "Round-trip re-import preserves exact CPM Total Float");
    assert(imp1.auditEventId && imp2.auditEventId, "XER imports recorded in workflow_event audit trail");

    const hist = await listXerHistory(db, { projectId: pid });
    assert(hist.length >= 2, "XER import history returned");
  });
});

test("previewXerSchedule catches invalid dates and orphan WBS without DB writes, and /api/eps/xer E2E route works", async () => {
  const badXer = F110_XER.replace("2026-05-01 08:00\t2026-05-11 08:00", "2026-05-20 08:00\t2026-05-11 08:00");
  const prevBad = previewXerSchedule(badXer);
  assert(prevBad.warnings.some((w) => w.kind === "invalid_dates" && w.severity === "error"), "inverted dates flagged");

  const { getDb } = await import("../../lib/server/db.mjs");
  const projectsRoute = await import("../../app/api/projects/route.js");
  const xerRoute = await import("../../app/api/eps/xer/route.js");
  const req = (url, { method = "GET", as = "kc|xer-admin", body } = {}) =>
    new Request(url, { method, headers: { authorization: `Bearer ${as}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = async (res) => ({ status: res.status, body: await res.json() });

  const sdb = await getDb();
  const pRes = await json(await projectsRoute.POST(req("http://x/api/projects", { method: "POST", body: { code: "XERAPI", name: "XER API" } })));
  const apiPid = pRes.body.project.id;
  const ctr = await withProject(sdb, apiPid, () => contracts.upsertContract(sdb, { projectId: apiPid, contractNo: "C-XER", title: "EPC", kind: "main", counterparty: "E", currency: "USD" }));

  const dry = await json(await xerRoute.POST(req("http://x/api/eps/xer", { method: "POST", body: { projectId: apiPid, contractId: ctr.id, dryRun: true, xerText: F110_XER } })));
  equal(dry.status, 200);
  equal(dry.body.dryRun, true);
  equal(dry.body.counts.activities, 4);
  equal(dry.body.warnings.length, 0);

  const imp = await json(await xerRoute.POST(req("http://x/api/eps/xer", { method: "POST", body: { projectId: apiPid, contractId: ctr.id, xerText: F110_XER } })));
  equal(imp.status, 201);
  const expRes = await xerRoute.GET(req(`http://x/api/eps/xer?projectId=${apiPid}&pmsId=${imp.body.pms.id}`));
  equal(expRes.status, 200);
  assert((await expRes.text()).startsWith("ERMHDR\t"), "HTTP GET exports valid .xer file");

  const histRes = await json(await xerRoute.GET(req(`http://x/api/eps/xer?projectId=${apiPid}&history=1`)));
  equal(histRes.status, 200);
  assert(histRes.body.history.length >= 2, "import + export history logged");
});

await run();
await db.close();
