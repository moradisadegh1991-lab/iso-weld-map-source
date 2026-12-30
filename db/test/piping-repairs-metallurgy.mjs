#!/usr/bin/env node
/**
 * PR-3.2 Verification: Dual-Welder Execution (Root vs Fill/Cap) & Pass-Attributed
 * B31.3 §341.3.4 Progressive Sampling, R1/R2/C1 Repair Governance with Clock Overlap
 * & Penalty Closure Lock, Automatic Post-PWHT Reopen Trigger, Metallurgy Gates
 * (PWHT Note 4, NACE MR0175 Hardness/Ni%, API RP 578 PMI, IPS-C-PI-240 / ISO 17781 Ferrite),
 * Consumable Max-2 Re-Bake, and Offcut Heat-Number Transfer (IPS-C-PI-240 §7.1.4).
 */
import { test, run, assert, equal, throws, scratchDir } from "./harness.mjs";
import { compliance } from "../../lib/ndt/compliance.mjs";
import {
  clockSectorsOverlap,
  decideNextRepairSuffix,
  evaluatePwht,
  evaluateHardness,
  evaluateFerrite,
} from "../../lib/piping/metallurgy-and-repairs.mjs";

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("pr32-db-");
process.env.STORAGE_ROOT = await scratchDir("pr32-store-");

const { getDb } = await import("../../lib/server/db.mjs");
const { withProject } = await import("../../lib/db/scope.mjs");
const projects = await import("../../lib/db/repos/projects.mjs");
const execRepo = await import("../../lib/db/repos/execution.mjs");
const metRepo = await import("../../lib/db/repos/piping-metallurgy.mjs");

const db = await getDb();
const u = await projects.ensureUser(db, { subject: "pr32-qc", displayName: "Welding Inspector" });
const proj = await projects.createProject(db, { code: "PR32-WELD", name: "PR-3.2 Welding & Metallurgy", ownerUserId: u.id });

test("deterministic pass-attributed B31.3 §341.3.4 progressive penalties & clock overlap wrap-around", () => {
  equal(clockSectorsOverlap(3, 5, 4, 6), true);
  equal(clockSectorsOverlap(11, 1, 11.5, 2), true, "handles 12 o'clock wrap-around");
  equal(clockSectorsOverlap(2, 4, 6, 8), false);

  // Dual welder joint: Root = W-ROOT, Fill/Cap = W-FILL; fill_cap defect only penalizes W-FILL!
  const welds = [
    { uid: "J1", lineId: "L1", welded: true, welderId: "W-ROOT", rootWelderId: "W-ROOT", fillCapWelderId: "W-FILL", requirement: "RT 10% random" },
    { uid: "J2", lineId: "L1", welded: true, welderId: "W-ROOT", rootWelderId: "W-ROOT", fillCapWelderId: "W-ROOT", requirement: "RT 10% random" },
    { uid: "J3", lineId: "L1", welded: true, welderId: "W-FILL", rootWelderId: "W-FILL", fillCapWelderId: "W-FILL", requirement: "RT 10% random" },
  ];
  const selections = [{ lineId: "L1", method: "RT", selectedUids: ["J1"], createdAt: "2026-10-01" }];
  const records = [{ uid: "J1", method: "RT", result: "reject", repairCycle: 0, defectPass: "fill_cap" }];
  const map = compliance({ welds, selections, records });
  equal(map.get("J2").status, "accepted_by_sample", "Root welder lot NOT penalized for Fill/Cap defect");
  equal(map.get("J3").status, "progressive", "Fill/Cap welder lot enters §341.3.4 progressive draw");
});

test("deterministic PWHT Note 4, NACE MR0175 Hardness/Ni%, and Ferrite (IPS-C-PI-240 / ISO 17781)", () => {
  const exDeny = evaluatePwht({ pNumber: "P-1", wallThicknessMm: 10, sourService: true, requestExemption: true });
  equal(exDeny.ok, false, "Note 4 forbids PWHT exemption on Sour service");
  const exOk = evaluatePwht({ pNumber: "P-1", wallThicknessMm: 10, sourService: false, requestExemption: true });
  equal(exOk.ok, true);
  equal(exOk.status, "exempt");

  const hFail = evaluateHardness({ value: 23.5, scale: "HRC", sourService: true });
  equal(hFail.verdict, "fail");
  const niFail = evaluateHardness({ value: 20, scale: "HRC", sourService: true, electrodeNiPct: 1.5 });
  equal(niFail.verdict, "fail", "rejects >1% Ni electrode on Sour service");
  const hPass = evaluateHardness({ value: 21.5, scale: "HRC", sourService: true, electrodeNiPct: 0.8 });
  equal(hPass.verdict, "pass");

  equal(evaluateFerrite({ ferritePct: 6.5, materialGroup: "AUSTENITIC_SS" }).verdict, "pass");
  equal(evaluateFerrite({ ferritePct: 12.5, materialGroup: "AUSTENITIC_SS" }).verdict, "fail");
  equal(evaluateFerrite({ ferritePct: 48, materialGroup: "DUPLEX" }).verdict, "pass");
  equal(evaluateFerrite({ ferritePct: 22, materialGroup: "DUPLEX" }).verdict, "fail");
});

test("DB E2E: dual welders, R1/R2 -> forced C1 on 3rd overlapping sector, post-PWHT auto-reopen, penalty lock, max-2 rebake & offcut", async () => {
  await withProject(db, proj.id, async () => {
    const wRoot = await execRepo.upsertWelder(db, { projectId: proj.id, stampNo: "WR-01", name: "Root Welder" });
    const wFill = await execRepo.upsertWelder(db, { projectId: proj.id, stampNo: "WF-02", name: "Fill/Cap Welder" });
    for (const w of [wRoot, wFill]) {
      await execRepo.addQualification(db, {
        projectId: proj.id, welderId: w.id, process: "GTAW", positions: ["6G"],
        couponOdMm: 168.3, couponThicknessMm: 11, depositedThicknessMm: 11,
        qualifiedOn: "2026-01-01", expiresOn: "2028-01-01",
      });
    }

    const uid = "10-PG-2001|SP-01|W1";
    const { execution } = await execRepo.assignWeld(db, {
      projectId: proj.id, weldUid: uid, welderId: wRoot.id,
      rootWelderId: wRoot.id, fillCapWelderId: wFill.id,
      weldedAt: "2026-10-10", process: "GTAW", position: "V", nps: 6, wallThicknessMm: 10,
      sourService: true, electrodeNiPct: 0.7, userId: u.id,
    });
    equal(execution.root_welder_id, wRoot.id);
    equal(execution.fill_cap_welder_id, wFill.id);

    // Pass PWHT first
    const pwht = await metRepo.recordMetallurgyGate(db, {
      projectId: proj.id, weldUid: uid, gateType: "pwht",
      payload: { pNumber: "P-1", wallThicknessMm: 10, pwhtTempC: 620, pwhtSoakMin: 60, chartUri: "s3://pwht/ch-1.pdf", reportNo: "PWHT-01" },
      userId: u.id,
    });
    equal(pwht.execution.pwht_status, "passed");

    // Reject NDT on fill_cap pass -> verify repairRates attributes to wFill, NOT wRoot
    await execRepo.recordNdt(db, {
      projectId: proj.id, weldUid: uid, method: "RT", result: "reject",
      defectType: "slag", defectPass: "fill_cap", clockFromHr: 3, clockToHr: 5,
      inspectedAt: "2026-10-11", userId: u.id,
    });
    const rates = await execRepo.repairRates(db, { projectId: proj.id });
    const fillRate = rates.find((r) => r.welderId === wFill.id);
    equal(fillRate.rejected, 1, "fill_cap reject attributed to fill/cap welder");

    // R1 repair AFTER PWHT -> trigger MUST auto-reopen PWHT to rework_required!
    const r1 = await metRepo.registerWeldRepair(db, {
      projectId: proj.id, weldUid: uid, defectPass: "fill_cap", repairWelderId: wFill.id,
      clockFromHr: 3, clockToHr: 5, penaltyWeldsRequired: 2, userId: u.id,
    });
    equal(r1.repair.repair_suffix, "R1");
    equal(r1.repair.triggered_post_pwht, true, "DB trigger detected post-PWHT repair");
    equal(r1.pwhtAfter.pwht_status, "rework_required", "DB trigger reopened PWHT");

    // Repair closure lock: blocked until re-NDT, 2/2 penalties, AND re-PWHT pass
    await throws(() => metRepo.closeWeldRepair(db, {
      projectId: proj.id, repairId: r1.repair.id, reNdtAccepted: true, penaltyWeldsAccepted: 1, userId: u.id,
    }), "بسته نمی‌شود");

    // Re-pass PWHT and close R1 with 2/2 penalties
    await metRepo.recordMetallurgyGate(db, {
      projectId: proj.id, weldUid: uid, gateType: "pwht",
      payload: { pNumber: "P-1", wallThicknessMm: 10, pwhtTempC: 625, pwhtSoakMin: 65, chartUri: "s3://pwht/ch-2.pdf", reportNo: "PWHT-02" },
      userId: u.id,
    });
    const closedR1 = await metRepo.closeWeldRepair(db, {
      projectId: proj.id, repairId: r1.repair.id, reNdtAccepted: true, penaltyWeldsAccepted: 2, userId: u.id,
    });
    equal(closedR1.status, "closed");

    // R2 overlapping [4..6], then 3rd overlapping [3.5..5.5] MUST force C1 Cut-Out!
    const r2 = await metRepo.registerWeldRepair(db, {
      projectId: proj.id, weldUid: uid, defectPass: "fill_cap", clockFromHr: 4, clockToHr: 6, userId: u.id,
    });
    equal(r2.repair.repair_suffix, "R2");
    const c1 = await metRepo.registerWeldRepair(db, {
      projectId: proj.id, weldUid: uid, defectPass: "fill_cap", clockFromHr: 3.5, clockToHr: 5.5, userId: u.id,
    });
    equal(c1.repair.repair_suffix, "C1");
    equal(c1.repair.repair_kind, "cutout");
    equal(c1.decision.forcedCutout, true);

    // Metallurgy: Hardness (NACE), PMI (API RP 578), Ferrite (IPS-C-PI-240)
    const hard = await metRepo.recordMetallurgyGate(db, {
      projectId: proj.id, weldUid: uid, gateType: "hardness",
      payload: { value: 21.0, scale: "HRC", sourService: true, electrodeNiPct: 0.7 }, userId: u.id,
    });
    equal(hard.verdict.verdict, "pass");
    const pmi = await metRepo.recordMetallurgyGate(db, {
      projectId: proj.id, weldUid: uid, gateType: "pmi",
      payload: { method: "XRF", result: "pass", alloyGrade: "A312-TP316L", reportNo: "PMI-101" }, userId: u.id,
    });
    equal(pmi.verdict.verdict, "pass");
    const fer = await metRepo.recordMetallurgyGate(db, {
      projectId: proj.id, weldUid: uid, gateType: "ferrite",
      payload: { ferritePct: 7.2, materialGroup: "AUSTENITIC_SS" }, userId: u.id,
    });
    equal(fer.verdict.verdict, "pass");

    // Consumable max-2 re-bake enforcement
    const batch = await metRepo.upsertConsumableBatch(db, {
      projectId: proj.id, batchNo: "B-E7018-01", classification: "E7018-1", heatNo: "CH-99", niPct: 0.5, bakeTempC: 350, userId: u.id,
    });
    const rb1 = await metRepo.rebakeConsumableBatch(db, { projectId: proj.id, batchId: batch.id, bakeTempC: 350, userId: u.id });
    equal(rb1.rebake_count, 1);
    const rb2 = await metRepo.rebakeConsumableBatch(db, { projectId: proj.id, batchId: batch.id, bakeTempC: 350, userId: u.id });
    equal(rb2.rebake_count, 2);
    await throws(() => metRepo.rebakeConsumableBatch(db, { projectId: proj.id, batchId: batch.id, bakeTempC: 350, userId: u.id }), "Re-bake");

    // Offcut Heat Number transfer (IPS-C-PI-240 §7.1.4)
    const off = await metRepo.registerOffcut(db, {
      projectId: proj.id, offcutTag: "OFF-6IN-01", heatNo: "HT-88421", pipingSpec: "A1B", nps: 6, lengthMm: 1450, userId: u.id,
    });
    equal(off.heat_no, "HT-88421");
    const { rows: [viewRow] } = await db.query(
      `SELECT * FROM reporting.v_weld_repair_and_metallurgy WHERE project_id = $1 AND weld_uid = $2`,
      [proj.id, uid],
    );
    equal(viewRow.repair_count, 3);
    equal(viewRow.pmi_result, "pass");
  });
});

await run();
