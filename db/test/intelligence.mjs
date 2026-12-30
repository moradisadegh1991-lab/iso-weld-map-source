#!/usr/bin/env node
/**
 * PR-1.3 tests: Deterministic CPM Engine (Forward/Backward Pass & Total Float),
 * Unified Dependency DAG, Blast Radius -> RFSU (Float Erosion vs Critical Breach),
 * non-destructive What-If, and Smart Material Reservation Swap.
 */
import { createClient } from "../../lib/db/client.mjs";
import { migrate } from "../../lib/db/migrate.mjs";
import { withProject } from "../../lib/db/scope.mjs";
import { solveCpm } from "../../lib/intelligence/cpm.mjs";
import { recomputeProjectDag } from "../../lib/intelligence/dag-builder.mjs";
import { computeBlastRadius, runBlastRadius } from "../../lib/intelligence/blast-radius.mjs";
import { findMaterialSwapCandidates, executeMaterialSwap } from "../../lib/intelligence/material-swap.mjs";
import { computeSilentDelays } from "../../lib/intelligence/silent-delays.mjs";
import * as projects from "../../lib/db/repos/projects.mjs";
import * as contracts from "../../lib/db/repos/contracts.mjs";
import * as eps from "../../lib/db/repos/eps.mjs";
import * as spine from "../../lib/db/repos/spine.mjs";
import * as wh from "../../lib/db/repos/warehouse.mjs";
import * as rsv from "../../lib/db/repos/reserve.mjs";
import * as proc from "../../lib/db/repos/procurement.mjs";
import { test, run, assert, equal, scratchDir } from "./harness.mjs";

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("int-e2e-db-");
process.env.STORAGE_ROOT = await scratchDir("int-e2e-store-");

test("CPM pure engine computes exact ES/EF/LS/LF, Total Float, Free Float, and Critical Path", () => {
  // Critical chain: A (10d) -> B (15d) -> D (5d) = 30d (Float = 0)
  // Parallel non-critical branch: A (10d) -> C (5d) -> D (5d) => C has Total Float = 10d, Free Float = 10d
  const cpm = solveCpm(
    [
      { id: "A", durationDays: 10 },
      { id: "B", durationDays: 15 },
      { id: "C", durationDays: 5 },
      { id: "D", durationDays: 5 },
    ],
    [
      { from: "A", to: "B", type: "FS", lag: 0 },
      { from: "A", to: "C", type: "FS", lag: 0 },
      { from: "B", to: "D", type: "FS", lag: 0 },
      { from: "C", to: "D", type: "FS", lag: 0 },
    ],
    { projectStart: "2026-01-01" },
  );
  equal(cpm.projectDurationDays, 30);
  equal(cpm.criticalIds.sort(), ["A", "B", "D"]);
  equal(cpm.results.get("C").totalFloatDays, 10);
  equal(cpm.results.get("C").freeFloatDays, 10);
  equal(cpm.results.get("C").isCritical, false);
  equal(cpm.results.get("B").totalFloatDays, 0);
  equal(cpm.results.get("D").efDate, "2026-01-31");
});

test("Blast Radius distinguishes Float Erosion from Critical Path Breach to RFSU", () => {
  const nodes = [
    { id: "po", node_type: "po_line", entity_id: "e1", label: "PO-101 Valve", subsystem_id: "s1", total_float_days: 15 },
    { id: "sp", node_type: "spool", entity_id: "e2", label: "SP-01", subsystem_id: "s1", total_float_days: 15 },
    { id: "rfsu", node_type: "rfsu", entity_id: "s1", label: "RFSU 10-SS-01", subsystem_id: "s1", total_float_days: 15 },
  ];
  const edges = [
    { from_node: "po", to_node: "sp" },
    { from_node: "sp", to_node: "rfsu" },
  ];
  const erosion = computeBlastRadius({ nodes, edges, triggerNodeId: "po", delayDays: 8 });
  equal(erosion.impactKind, "float_erosion");
  equal(erosion.rfsuSlipDays, 0);

  const breach = computeBlastRadius({ nodes, edges, triggerNodeId: "po", delayDays: 22 });
  equal(breach.impactKind, "critical_breach");
  equal(breach.rfsuSlipDays, 7, "22d delay on 15d float slips RFSU by exactly 7 days");
});

const db = await createClient();
await migrate(db);

const owner = await projects.ensureUser(db, { subject: "int|owner", displayName: "Controls Director" });
const pid = (await projects.createProject(db, { code: "INT1", name: "Intelligence Plant", ownerUserId: owner.id })).id;

test("Unified DAG persists computed Total Float back to wbs_activity and runs What-If non-destructively", async () => {
  await withProject(db, pid, async () => {
    const c = await contracts.upsertContract(db, { projectId: pid, contractNo: "C-INT-1", title: "EPC", kind: "main", counterparty: "E", currency: "IRR" });
    const pms = await eps.savePms(db, { projectId: pid, contractId: c.id, code: "PM1", title: "Master", budgetPlan: 100, budgetActual: 0, userId: owner.id });
    const node = await eps.saveNode(db, { projectId: pid, pmsId: pms.id, parentId: null, code: "01", name: "Piping", wf: 100, userId: owner.id });
    const a1 = await eps.saveActivity(db, { projectId: pid, nodeId: node.id, code: "A1", name: "Fab", wf: 40, actType: "Task Dependent", userId: owner.id });
    const a2 = await eps.saveActivity(db, { projectId: pid, nodeId: node.id, code: "A2", name: "Erect", wf: 40, actType: "Task Dependent", userId: owner.id });
    const a3 = await eps.saveActivity(db, { projectId: pid, nodeId: node.id, code: "A3", name: "Paint Prep", wf: 20, actType: "Task Dependent", userId: owner.id });
    await db.query(`UPDATE wbs_activity SET plan_start = '2026-05-01', plan_end = '2026-05-11' WHERE id = $1`, [a1.id]);
    await db.query(`UPDATE wbs_activity SET plan_start = '2026-05-11', plan_end = '2026-05-26' WHERE id = $1`, [a2.id]);
    await db.query(`UPDATE wbs_activity SET plan_start = '2026-05-11', plan_end = '2026-05-16' WHERE id = $1`, [a3.id]);
    await db.query(
      `INSERT INTO activity_relation (project_id, pred_id, succ_id, rel_type, lag) VALUES ($1,$2,$3,'FS',0), ($1,$2,$4,'FS',0)`,
      [pid, a1.id, a2.id, a3.id],
    );
    const sub = await spine.upsertSubsystem(db, { projectId: pid, code: "10-SS-01", systemCode: "10", name: "Hydrocracker Feed", handoverSeq: 1 });

    const dag = await recomputeProjectDag(db, { projectId: pid, contractId: c.id });
    assert(dag.nodeCount >= 6, "activities + subsystem MC/RFC/RFSU synced into DAG");

    // Verify computed Total Float written back to wbs_activity (hours = days * 8)
    const { rows: acts } = await db.query(`SELECT code, total_float_hr_cnt FROM wbs_activity WHERE project_id = $1 ORDER BY code`, [pid]);
    const byCode = Object.fromEntries(acts.map((x) => [x.code, Number(x.total_float_hr_cnt)]));
    equal(byCode.A1, 0, "A1 is critical -> 0 float");
    equal(byCode.A2, 0, "A2 is critical -> 0 float");
    equal(byCode.A3, 80, "A3 has 10 days (80 hrs) total float");

    // Run non-destructive What-If on A1 -> zero rows written to blast_radius_run
    const { rows: [a1Node] } = await db.query(`SELECT id FROM dep_node WHERE project_id = $1 AND entity_id = $2`, [pid, a1.id]);
    const wif = await runBlastRadius(db, { projectId: pid, triggerNodeId: a1Node.id, delayDays: 10, isWhatIf: true, userId: owner.id });
    equal(wif.impactKind, "critical_breach");
    equal(wif.rfsuSlipDays, 10);
    const { rows: [{ n }] } = await db.query(`SELECT count(*)::int AS n FROM blast_radius_run WHERE project_id = $1`, [pid]);
    equal(n, 0, "What-If writes nothing to blast_radius_run");
  });
});

test("Smart Material Reservation Swap matches high-float donor spool and atomically transfers stock to critical spool", async () => {
  await withProject(db, pid, async () => {
    const subDonor = await spine.upsertSubsystem(db, { projectId: pid, code: "90-SS-DONOR", systemCode: "90", name: "Utility Non-Critical", handoverSeq: 9 });
    const subCrit = await spine.upsertSubsystem(db, { projectId: pid, code: "10-SS-CRIT", systemCode: "10", name: "Main Reactor", handoverSeq: 1 });
    await recomputeProjectDag(db, { projectId: pid });
    await db.query(`UPDATE dep_node SET total_float_days = 45, is_critical = false WHERE project_id = $1 AND entity_id = $2`, [pid, subDonor.id]);
    await db.query(`UPDATE dep_node SET total_float_days = 0, is_critical = true WHERE project_id = $1 AND entity_id = $2`, [pid, subCrit.id]);

    const { rows: [lDonor] } = await db.query(`INSERT INTO line (project_id, line_no, piping_class, subsystem_id) VALUES ($1,'90-L-1','A1',$2) RETURNING id`, [pid, subDonor.id]);
    const { rows: [lCrit] } = await db.query(`INSERT INTO line (project_id, line_no, piping_class, subsystem_id) VALUES ($1,'10-L-1','A1',$2) RETURNING id`, [pid, subCrit.id]);
    const { rows: [doc] } = await db.query(`INSERT INTO document (project_id, doc_no, revision, file_sha256, storage_uri) VALUES ($1,'ISO-SW','0',repeat('e',64),'local://sw') RETURNING id`, [pid]);
    const { rows: [er] } = await db.query(`INSERT INTO extraction_run (project_id, document_id, status, model_name, payload, approved_by, approved_at, approved_sha256) VALUES ($1,$2,'approved','m','{}',$3,now(),repeat('f',64)) RETURNING id`, [pid, doc.id, owner.id]);
    const { rows: [spDonor] } = await db.query(`INSERT INTO spool (project_id, extraction_run_id, line_id, spool_no) VALUES ($1,$2,$3,'SP-DONOR') RETURNING id`, [pid, er.id, lDonor.id]);
    const { rows: [spCrit] } = await db.query(`INSERT INTO spool (project_id, extraction_run_id, line_id, spool_no) VALUES ($1,$2,$3,'SP-CRIT') RETURNING id`, [pid, er.id, lCrit.id]);

    const item = await wh.upsertItem(db, { projectId: pid, code: "PIPE-4-CS", description: "4 inch CS Pipe", category: "pipe", uom: "m" });
    const lot = await wh.receiveLot(db, { projectId: pid, itemId: item.id, receiptNo: "MRR-SW-1", qtyReceived: 100, receivedOn: "2026-05-01", heatNo: "H-100", mtcRef: "MTC-100", userId: owner.id });
    await wh.inspectLot(db, { projectId: pid, lotId: lot.id, qtyAccepted: 100, inspectedOn: "2026-05-02" });
    await wh.reviewMtc(db, { projectId: pid, lotId: lot.id, mtcRef: "MTC-100", heatNo: "H-100", mtcStatus: "accepted" });
    const donorRes = await rsv.reserve(db, { projectId: pid, itemId: item.id, lotId: lot.id, qty: 60, spoolId: spDonor.id, userId: owner.id });

    // Discover candidate automatically
    const { candidates } = await findMaterialSwapCandidates(db, { projectId: pid, itemId: item.id, neededQty: 40, targetSpoolId: spCrit.id, minDonorFloatDays: 20 });
    equal(candidates.length, 1);
    equal(candidates[0].donorSpoolNo, "SP-DONOR");
    equal(candidates[0].recommendedTransferQty, 40);
    equal(candidates[0].coversFullNeed, true);

    // Execute atomic swap: 40 -> spCrit, 20 stays reserved on spDonor!
    const swapped = await executeMaterialSwap(db, { projectId: pid, donorReservationId: donorRes.id, targetSpoolId: spCrit.id, qty: 40, userId: owner.id });
    equal(swapped.ok, true);
    equal(Number(swapped.targetReservation.qty), 40);
    equal(Number(swapped.remainderReservation.qty), 20);
    assert(swapped.auditEventId, "Smart Material Swap writes an immutable workflow_event audit row");

    const { rows: auditRows } = await db.query(
      `SELECT id, section, entity_type, action, comment FROM workflow_event WHERE id = $1`,
      [swapped.auditEventId],
    );
    equal(auditRows.length, 1);
    equal(auditRows[0].section, "procurement");
    equal(auditRows[0].entity_type, "material_reservation");
  });
});

test("Silent Delays telemetry detects Vendor Slip & Welder Repair Rate Drift deterministically", async () => {
  await withProject(db, pid, async () => {
    const v = await proc.upsertVendor(db, { projectId: pid, code: "V-SLIP", name: "Slow Valve Co" });
    const po = await proc.createPo(db, { projectId: pid, poNo: "PO-SLIP-1", vendorId: v.id, title: "Valves", placedOn: "2026-01-01", userId: owner.id });
    const item = await wh.upsertItem(db, { projectId: pid, code: "VLV-4-300", description: "4in Valve", category: "valve", uom: "EA" });
    const line = await proc.addPoLine(db, { projectId: pid, poId: po.id, itemId: item.id, qty: 5, promisedOn: "2026-03-01" });
    await proc.setForecast(db, { projectId: pid, poLineId: line.id, forecastOn: "2026-03-25", source: "expediting", userId: owner.id });

    const { rows: [welder] } = await db.query(`INSERT INTO welder (project_id, stamp_no, name) VALUES ($1,'W-DRIFT','Drift Welder') RETURNING id`, [pid]);
    const { rows: [ln] } = await db.query(`SELECT id FROM line WHERE project_id = $1 LIMIT 1`, [pid]);
    for (let i = 1; i <= 4; i++) {
      const uid = `W-DRIFT-${i}`;
      await db.query(`INSERT INTO weld_execution (project_id, line_id, weld_uid, welder_id, welded_at, process) VALUES ($1,$2,$3,$4,'2026-05-01','GTAW')`, [pid, ln.id, uid, welder.id]);
      await db.query(`INSERT INTO ndt_record (project_id, weld_uid, method, repair_cycle, result, inspected_at) VALUES ($1,$2,'RT',0,$3,'2026-05-02')`, [pid, uid, i === 1 ? "reject" : "accept"]);
    }

    const sd = await computeSilentDelays(db, { projectId: pid });
    equal(sd.vendorSlip.slippingLines, 1);
    equal(sd.vendorSlip.maxSlipDays, 24);
    equal(sd.vendorSlip.tone, "bad");
    equal(sd.welderRepairDrift.totalShots, 4);
    equal(sd.welderRepairDrift.totalRejected, 1);
    equal(sd.welderRepairDrift.overallRepairRatePct, 25);
    equal(sd.welderRepairDrift.tone, "bad");
  });
});

test("HTTP E2E /api/intelligence enforces RBAC on Smart Material Swap & Read-Only What-If", async () => {
  const { getDb } = await import("../../lib/server/db.mjs");
  const projectsRoute = await import("../../app/api/projects/route.js");
  const intRoute = await import("../../app/api/intelligence/route.js");

  const req = (url, { method = "GET", as = "kc|ctrl-admin", body } = {}) =>
    new Request(url, {
      method,
      headers: { authorization: `Bearer ${as}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const json = async (res) => ({ status: res.status, body: await res.json() });

  const sdb = await getDb();
  const pRes = await json(await projectsRoute.POST(req("http://x/api/projects", { method: "POST", body: { code: "INTAPI", name: "Int API" } })));
  equal(pRes.status, 201);
  const apiPid = pRes.body.project.id;

  const viewer = await projects.ensureUser(sdb, { subject: "kc|int-viewer" });
  const qcUser = await projects.ensureUser(sdb, { subject: "kc|int-qc" });
  await projects.addMember(sdb, { projectId: apiPid, userId: viewer.id, role: "viewer" });
  await projects.addMember(sdb, { projectId: apiPid, userId: qcUser.id, role: "qc" });

  // Admin recomputes DAG & fetches GET /api/intelligence
  const rec = await json(await intRoute.POST(req("http://x/api/intelligence", { method: "POST", body: { projectId: apiPid, kind: "recompute-dag" } })));
  equal(rec.status, 200);
  const getRes = await json(await intRoute.GET(req(`http://x/api/intelligence?projectId=${apiPid}`)));
  equal(getRes.status, 200);
  assert(Array.isArray(getRes.body.nodes) && Array.isArray(getRes.body.edges), "GET returns nodes and edges");
  assert(getRes.body.silentDelays?.vendorSlip && getRes.body.silentDelays?.approvalBottleneck && getRes.body.silentDelays?.welderRepairDrift, "GET returns all 3 silent delay engines");
  equal(getRes.body.permissions.canSwap, true);

  // Viewer sees canSwap=false and gets 403 on execute-material-swap & recompute-dag, but 200 on Read-Only what-if
  const getViewer = await json(await intRoute.GET(req(`http://x/api/intelligence?projectId=${apiPid}`, { as: "kc|int-viewer" })));
  equal(getViewer.body.permissions.canSwap, false);
  const swapDenyViewer = await json(await intRoute.POST(req("http://x/api/intelligence", { method: "POST", as: "kc|int-viewer", body: { projectId: apiPid, kind: "execute-material-swap" } })));
  equal(swapDenyViewer.status, 403);
  const swapDenyQc = await json(await intRoute.POST(req("http://x/api/intelligence", { method: "POST", as: "kc|int-qc", body: { projectId: apiPid, kind: "execute-material-swap" } })));
  equal(swapDenyQc.status, 403);
  const whatIfViewer = await json(await intRoute.POST(req("http://x/api/intelligence", { method: "POST", as: "kc|int-viewer", body: { projectId: apiPid, kind: "what-if", triggerNodeId: "00000000-0000-4000-8000-000000000000", delayDays: 5 } })));
  equal(whatIfViewer.status, 200);
  equal(whatIfViewer.body.result.isWhatIf, true);
});

await run();
await db.close();
