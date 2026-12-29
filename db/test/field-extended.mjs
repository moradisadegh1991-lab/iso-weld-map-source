#!/usr/bin/env node
/**
 * PR-3.2 tests: Extended Offline Field Operations (weld_assign, ndt_shot, ptw_gas_test),
 * idempotency on replay, and deterministic rejection + resubmission with a new opId.
 */
import { createClient } from "../../lib/db/client.mjs";
import { migrate } from "../../lib/db/migrate.mjs";
import { withProject } from "../../lib/db/scope.mjs";
import { newOp } from "../../lib/field/ops.mjs";
import { applyOps as syncOps } from "../../lib/db/repos/field.mjs";
import * as projects from "../../lib/db/repos/projects.mjs";
import * as exec from "../../lib/db/repos/execution.mjs";
import * as hse from "../../lib/db/repos/hse.mjs";
import { test, run, equal } from "./harness.mjs";

const db = await createClient();
await migrate(db);

const admin = await projects.ensureUser(db, { subject: "fld32|admin", displayName: "Site Admin" });
const pid = (await projects.createProject(db, { code: "FLD32", name: "Offline Field Unit", ownerUserId: admin.id })).id;
const membership = { userId: admin.id, role: "admin", areas: [] };

test("Offline weld_assign, ndt_shot, and ptw_gas_test sync idempotently and surface rejections for resubmission", async () => {
  let welderId, permitId;
  await withProject(db, pid, async () => {
    const { rows: [line] } = await db.query(`INSERT INTO line (project_id, line_no, piping_class) VALUES ($1,'10-L-FL','A1') RETURNING id`, [pid]);
    const { rows: [doc] } = await db.query(`INSERT INTO document (project_id, doc_no, revision, file_sha256, storage_uri) VALUES ($1,'ISO-F1','0',repeat('c',64),'local://f1') RETURNING id`, [pid]);
    const { rows: [er] } = await db.query(`INSERT INTO extraction_run (project_id, document_id, line_id, status, model_name, payload, approved_by, approved_at, approved_sha256) VALUES ($1,$2,$3,'approved','m','{}',$4,now(),repeat('d',64)) RETURNING id`, [pid, doc.id, line.id, admin.id]);
    const { rows: [sp] } = await db.query(`INSERT INTO spool (project_id, extraction_run_id, line_id, spool_no) VALUES ($1,$2,$3,'SP-F1') RETURNING id`, [pid, er.id, line.id]);
    await db.query(`INSERT INTO weld (project_id, extraction_run_id, document_id, line_id, spool_id, weld_uid, weld_no, weld_kind, shop_field, nps) VALUES ($1,$2,$3,$4,$5,'WUID-F1','W1','BW','Field',4)`, [pid, er.id, doc.id, line.id, sp.id]);

    const w = await exec.upsertWelder(db, { projectId: pid, stampNo: "W-101", name: "Reza Welder" });
    welderId = w.id;
    await exec.addQualification(db, {
      projectId: pid, welderId, process: "GTAW", positions: ["F", "H", "V", "OH"],
      qualifiedOn: "2026-01-01", npsMin: 2, npsMax: 12, thicknessMinMm: 2, thicknessMaxMm: 20,
    });

    const ptw = await hse.requestPermit(db, {
      projectId: pid, permitNo: "PTW-F1", type: "hot", area: "Unit 10", description: "Field welding",
      requesterName: "Reza", validFrom: "2026-05-01T08:00:00Z", validTo: "2026-05-01T16:00:00Z", userId: admin.id,
    });
    permitId = ptw.id;
  });

  // 1. Rejection scenario: NDT shot BEFORE weld is assigned -> rejected cleanly with clear reason
  const badNdtOp = newOp("ndt_shot", { weldUid: "WUID-F1", method: "RT", result: "accept", inspectedOn: "2026-05-02" }, { projectId: pid });
  const rBad = await syncOps(db, { projectId: pid, userId: admin.id, membership, ops: [badNdtOp], today: "2026-05-10" });
  equal(rBad[0].status, "rejected");

  // 2. Capture full valid offline batch (weld_assign -> ndt_shot -> ptw_gas_test)
  const t1 = new Date("2026-05-01T09:00:00Z");
  const t2 = new Date("2026-05-02T10:00:00Z");
  const t3 = new Date("2026-05-01T08:15:00Z");
  const opWeld = newOp("weld_assign", { weldUid: "WUID-F1", welderId, process: "GTAW", position: "H", nps: 4, wallThicknessMm: 6, weldedOn: "2026-05-01" }, { projectId: pid, now: t1 });
  const opNdt = newOp("ndt_shot", { weldUid: "WUID-F1", method: "RT", result: "accept", reportNo: "RT-01", inspectedOn: "2026-05-02" }, { projectId: pid, now: t2 });
  const opGas = newOp("ptw_gas_test", { permitId, testedAt: "2026-05-01T08:15:00Z", o2Pct: 20.9, lelPct: 0, h2sPpm: 0, coPpm: 0, testerName: "HSE Officer" }, { projectId: pid, now: t3 });

  const rGood = await syncOps(db, { projectId: pid, userId: admin.id, membership, ops: [opWeld, opNdt, opGas], today: "2026-05-10" });
  equal(rGood.every((x) => x.status === "applied"), true);

  // 3. Replay exact same opIds -> idempotent duplicate answers!
  const rReplay = await syncOps(db, { projectId: pid, userId: admin.id, membership, ops: [opWeld, opNdt, opGas], today: "2026-05-10" });
  equal(rReplay.every((x) => x.status === "applied" && x.duplicate === true), true);
});

await run();
await db.close();
