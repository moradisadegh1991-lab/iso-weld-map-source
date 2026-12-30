#!/usr/bin/env node
/**
 * PR-3.3 Verification: ASME PCC-1 Flange Integrity Management Register
 * connected to Field QR multi-stage lifecycle, tool calibration expiry gate,
 * star-pattern 30/60/100%+CW sequence, rotating nozzle dial indicator,
 * Slip-on/Orifice IPS-C-PI-240 §7.6, and Append-Only torque records.
 */
import { test, run, assert, equal, throws, scratchDir } from "./harness.mjs";
import { evaluateFlangeAlignment, evaluateFlangeTightening } from "../../lib/piping/flange-pcc1.mjs";

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("pr33-db-");
process.env.STORAGE_ROOT = await scratchDir("pr33-store-");

const { getDb } = await import("../../lib/server/db.mjs");
const { withProject } = await import("../../lib/db/scope.mjs");
const projects = await import("../../lib/db/repos/projects.mjs");
const flanges = await import("../../lib/db/repos/flanges.mjs");
const fieldRepo = await import("../../lib/db/repos/field.mjs");
const { newOp } = await import("../../lib/field/ops.mjs");

const db = await getDb();
const u = await projects.ensureUser(db, { subject: "pr33-flange", displayName: "Flange QC Engineer" });
const proj = await projects.createProject(db, { code: "PR33-FLG", name: "PR-3.3 ASME PCC-1", ownerUserId: u.id });

test("deterministic ASME PCC-1 alignment, rotating nozzle, Slip-on/Orifice, and expired tool gates", () => {
  const badAl = evaluateFlangeAlignment({
    lateralMm: 2.0, parallelismMm: 1.1, rotationalMm: 3.5, gapMm: 12,
    gasketThicknessMm: 4.5, serrationsOk: false, flangeType: "ORIFICE",
    isRotatingNozzle: true, dialIndicatorMm: 0.12, slipOnOrificeVerified: false,
  });
  equal(badAl.ok, false);
  equal(badAl.reasons.length, 7);

  const okAl = evaluateFlangeAlignment({
    lateralMm: 1.0, parallelismMm: 0.5, rotationalMm: 2.0, gapMm: 6.0,
    gasketThicknessMm: 4.5, serrationsOk: true, flangeType: "ORIFICE",
    isRotatingNozzle: true, dialIndicatorMm: 0.03, slipOnOrificeVerified: true,
  });
  equal(okAl.ok, true);

  const expTool = evaluateFlangeTightening({
    method: "torque_wrench",
    tool: { tool_serial: "TW-01", cert_no: "CAL-1", expires_on: "2026-09-01", status: "active" },
    performedOn: "2026-10-15", kFactor: 0.18, lubricant: "Moly", targetTorqueNm: 350,
    pass30Done: true, pass60Done: true, pass100Done: true, clockwisePassDone: true,
  });
  equal(expTool.ok, false);
  assert(expTool.reasons[0].includes("منقضی"));
});

test("DB + Field Offline QR E2E: multi-stage QR lifecycle, calibration gate, new permanent gasket & append-only torque records", async () => {
  await withProject(db, proj.id, async () => {
    const validTool = await flanges.upsertFlangeTool(db, {
      projectId: proj.id, toolSerial: "TW-300", toolKind: "torque_wrench",
      certNo: "CAL-2026-300", calibratedOn: "2026-01-01", expiresOn: "2027-01-01",
      rangeMinNm: 100, rangeMaxNm: 1000, userId: u.id,
    });
    const expiredTool = await flanges.upsertFlangeTool(db, {
      projectId: proj.id, toolSerial: "TW-OLD", toolKind: "torque_wrench",
      certNo: "CAL-2025-OLD", calibratedOn: "2025-01-01", expiresOn: "2026-01-01",
      rangeMinNm: 100, rangeMaxNm: 1000, userId: u.id,
    });

    const fj = await flanges.upsertFlangeJoint(db, {
      projectId: proj.id, flangeJointId: "FJ-1001-01", flangeClass: "300#", nps: 6,
      flangeType: "SO", gasketBatchNo: "GSK-TEMP-01", gasketThicknessMm: 4.5,
      boltBatchNo: "BLT-B7-01", isRotatingNozzle: true, userId: u.id,
    });
    equal(fj.stage, "registered");

    // Skipping straight to torqued is blocked
    await throws(() => flanges.recordFlangeStep(db, {
      projectId: proj.id, flangeId: fj.id, stageAfter: "torqued", performedOn: "2026-10-15",
      method: "torque_wrench", toolId: validTool.id, kFactor: 0.18, lubricant: "Moly", targetTorqueNm: 450,
      pass30Done: true, pass60Done: true, pass100Done: true, clockwisePassDone: true, userId: u.id,
    }), "ترتیب مراحل");

    // Stage 1: face_inspected via offline field QR op!
    const op = newOp("flange_step", {
      qrCode: fj.qr_code, stageAfter: "face_inspected", performedOn: "2026-10-15",
      lateralMm: 0.9, parallelismMm: 0.4, rotationalMm: 1.5, gapMm: 5.0, serrationsOk: true,
      dialIndicatorMm: 0.03, slipOnOrificeVerified: true,
    }, { projectId: proj.id });
    const [applied] = await fieldRepo.applyOps(db, { projectId: proj.id, userId: u.id, membership: { role: "engineer" }, ops: [op] });
    equal(applied.status, "applied");
    equal(applied.result.stage, "face_inspected");

    // Stage 2: gasket_installed
    const s2 = await flanges.recordFlangeStep(db, {
      projectId: proj.id, flangeId: fj.id, stageAfter: "gasket_installed", performedOn: "2026-10-15", userId: u.id,
    });
    equal(s2.flange.stage, "gasket_installed");

    // Stage 3: torqued refuses expired tool
    await throws(() => flanges.recordFlangeStep(db, {
      projectId: proj.id, flangeId: fj.id, stageAfter: "torqued", performedOn: "2026-10-15",
      method: "torque_wrench", toolId: expiredTool.id, kFactor: 0.18, lubricant: "Moly", targetTorqueNm: 450,
      pass30Done: true, pass60Done: true, pass100Done: true, clockwisePassDone: true, userId: u.id,
    }), "منقضی");

    // Stage 3: torqued succeeds with valid tool + star sequence 30/60/100%+CW
    const s3 = await flanges.recordFlangeStep(db, {
      projectId: proj.id, flangeId: fj.id, stageAfter: "torqued", performedOn: "2026-10-15",
      method: "torque_wrench", toolId: validTool.id, kFactor: 0.18, lubricant: "Moly", targetTorqueNm: 450,
      pass30Done: true, pass60Done: true, pass100Done: true, clockwisePassDone: true, userId: u.id,
    });
    equal(s3.flange.stage, "torqued");

    // Stage 4: reinstated requires NEW permanent gasket
    await throws(() => flanges.recordFlangeStep(db, {
      projectId: proj.id, flangeId: fj.id, stageAfter: "reinstated", performedOn: "2026-10-20",
      method: "torque_wrench", toolId: validTool.id, kFactor: 0.18, lubricant: "Moly", targetTorqueNm: 450,
      pass30Done: true, pass60Done: true, pass100Done: true, clockwisePassDone: true,
      newPermanentGasketUsed: false, userId: u.id,
    }), "گسکت دائم نو");

    const s4 = await flanges.recordFlangeStep(db, {
      projectId: proj.id, flangeId: fj.id, stageAfter: "reinstated", performedOn: "2026-10-20",
      method: "torque_wrench", toolId: validTool.id, kFactor: 0.18, lubricant: "Moly", targetTorqueNm: 450,
      pass30Done: true, pass60Done: true, pass100Done: true, clockwisePassDone: true,
      newPermanentGasketUsed: true, newPermanentGasketBatch: "GSK-PERM-99", userId: u.id,
    });
    equal(s4.flange.stage, "reinstated");
    equal(s4.flange.permanent_gasket_batch_no, "GSK-PERM-99");

    // Append-Only check on flange_torque_record
    await throws(() => db.query(`UPDATE flange_torque_record SET verdict = 'fail' WHERE id = $1`, [s4.record.id]));
    const list = await flanges.listFlangeJoints(db, { projectId: proj.id });
    equal(list.length, 1);
    equal(list[0].passed_steps, 4);
  });
});

await run();
