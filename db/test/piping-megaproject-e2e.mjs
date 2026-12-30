#!/usr/bin/env node
/**
 * Wave 3 Comprehensive Megaproject Petrochemical Piping End-to-End Test:
 *
 * Full unbroken engineering chain on a single petrochemical subsystem:
 *   1. Parametric Project Standards Profile (`IPS + NACE`, 60m hold, 30 ppm SS chloride)
 *   2. Native PCF Rev 0 -> Rev 1 Import (preserving UCI / Weld Joint ID & Spool No + 4-Way IFC Shop Release Gate)
 *   3. Dual-Welder Execution (Root + Fill/Cap) + PWHT + RT Reject on Fill/Cap ->
 *      R1/R2 Repair Governance + Post-PWHT Auto-Reopen Trigger + B31.3 §341.3.4 Penalty Lock +
 *      NACE MR0175 Hardness + API RP 578 PMI + IPS-C-PI-240 Ferrite + Consumable Re-Bake + Offcut Heat Transfer
 *   4. ASME PCC-1 Flange Register (auto-seeded from PCF, calibrated tool gate, 30/60/100%+CW, QR lifecycle + new permanent gasket)
 *   5. IPS-C-PI-350 Test Pack (60m hold, <30 ppm chloride, 1.5x–4x gauge) + Blind List + Reinstatement Hard Gate +
 *      ASME B31.3 §345.2.3(c) Golden Weld (dual pre-approval, 17-step Travel Sheet, 100% MT/PT+RT/UT) + Steam Blowing & N2
 *   6. Non-Metallic GRE/GRP (ISO 14692-4) & HDPE (ASTM F2620 / F3124) QC on same subsystem
 *   7. Mechanical Completion (MC) Sign + Client Accept -> Final QC Dossier Compilation & Ed25519 Seal!
 */
import { test, run, assert, equal, scratchDir } from "./harness.mjs";

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("mega-e2e-db-");
process.env.STORAGE_ROOT = await scratchDir("mega-e2e-store-");

const { getDb } = await import("../../lib/server/db.mjs");
const { withProject } = await import("../../lib/db/scope.mjs");
const projects = await import("../../lib/db/repos/projects.mjs");
const spine = await import("../../lib/db/repos/spine.mjs");
const { upsertPipingStandards, upsertIfcChecklist, releaseDocumentForShop } = await import("../../lib/db/repos/piping-standards.mjs");
const { importPcfIsometric } = await import("../../lib/db/repos/native-engineering.mjs");
const execRepo = await import("../../lib/db/repos/execution.mjs");
const metRepo = await import("../../lib/db/repos/piping-metallurgy.mjs");
const flanges = await import("../../lib/db/repos/flanges.mjs");
const compRepo = await import("../../lib/db/repos/completions.mjs");
const gwRepo = await import("../../lib/db/repos/testpack-golden.mjs");
const nmRepo = await import("../../lib/db/repos/nonmetallic.mjs");
const { compileSubsystemDossier } = await import("../../lib/dossier/compiler.mjs");

const db = await getDb();
const uEng = await projects.ensureUser(db, { subject: "mega-chief", displayName: "Chief Piping Inspector" });
const uClient = await projects.ensureUser(db, { subject: "mega-client", displayName: "Client Lead Designer" });
const proj = await projects.createProject(db, { code: "PETRO-MEGA-1", name: "Olefins Petrochemical Complex", ownerUserId: uEng.id });

test("full petrochemical megaproject piping lifecycle: PCF -> Dual Weld/Repair/Metallurgy -> PCC-1 -> IPS-350/Golden -> GRE/HDPE -> MC -> Final QC Dossier", async () => {
  await withProject(db, proj.id, async () => {
    // 1. Configure strict IPS + NACE standards profile (30 ppm SS chloride, 60 min hold)
    const { standards } = await upsertPipingStandards(db, {
      projectId: proj.id,
      patch: { profile_code: "IPS_NACE", hydro_hold_min: 60, austenitic_chloride_max_ppm: 30 },
      userId: uEng.id,
    });
    equal(standards.hydro_hold_min, 60);
    equal(standards.austenitic_chloride_max_ppm, 30);

    // Subsystem & Piping Class (design pressure 20 barg)
    const sub = await spine.upsertSubsystem(db, { projectId: proj.id, code: "10-OLEF-01", name: "Cracking Gas Header" });
    const { rows: [pc] } = await db.query(
      `INSERT INTO piping_class (project_id, code, material_spec, service_category, design_press_barg)
       VALUES ($1, 'SS316L-300', 'ASTM A312 TP316L', 'normal', 20) RETURNING *`,
      [proj.id],
    );

    // 2. PCF Rev 0 -> Rev 1 Repeatability + 4-Way IFC Shop Release Gate
    const pcfRev0 = [
      "PIPELINE-REFERENCE 10-CG-5001-SS316L-300",
      "    PIPING-SPEC SS316L-300",
      "    REVISION 0",
      "PIPE",
      "    END-POINT 0 0 0 6",
      "    END-POINT 3000 0 0 6",
      "    SPOOL-IDENTIFIER SP-5001-01",
      "FLANGE",
      "    END-POINT 3000 0 0 6",
      "    SPOOL-IDENTIFIER SP-5001-01",
      "    UNIQUE-COMPONENT-IDENTIFIER FLG-5001-A",
      "    SKEY FLWN",
      "WELD",
      "    END-POINT 3000 0 0 6",
      "    SPOOL-IDENTIFIER SP-5001-01",
      "    WELD-IDENTIFIER W1",
      "    UNIQUE-COMPONENT-IDENTIFIER UCI-5001-W1",
      "    SKEY WB",
    ].join("\n");

    const r0 = await importPcfIsometric(db, { projectId: proj.id, pcfText: pcfRev0, docNo: "ISO-5001", revision: "0", subsystemId: sub.id, userId: uEng.id });
    const origUid = r0.welds[0].weld_uid;
    await db.query(`UPDATE line SET piping_class_id = $1 WHERE id = $2`, [pc.id, r0.line.id]);

    // Rev 1 keeps UCI-5001-W1 untouched -> exact weld_uid preserved!
    const r1 = await importPcfIsometric(db, {
      projectId: proj.id, pcfText: pcfRev0.replace("REVISION 0", "REVISION 1"),
      docNo: "ISO-5001", revision: "1", subsystemId: sub.id, userId: uEng.id,
    });
    equal(r1.welds[0].weld_uid, origUid, "PCF Rev 1 preserves exact Weld Joint ID");

    await upsertIfcChecklist(db, {
      projectId: proj.id, documentId: r1.document.id,
      pidChecked: true, lineListChecked: true, pipingClassChecked: true, stressGaChecked: true,
      userId: uEng.id,
    });
    const ifcRel = await releaseDocumentForShop(db, { projectId: proj.id, documentId: r1.document.id, userId: uEng.id });
    equal(ifcRel.released_for_shop, true);

    // 3. Dual-Welder + PWHT + RT Reject -> R1 Repair + Auto-PWHT Reopen + Penalty Lock + Metallurgy + Consumable/Offcut
    const wRoot = await execRepo.upsertWelder(db, { projectId: proj.id, stampNo: "M-ROOT", name: "Root Specialist" });
    const wFill = await execRepo.upsertWelder(db, { projectId: proj.id, stampNo: "M-FILL", name: "Fill Specialist" });
    for (const w of [wRoot, wFill]) {
      await execRepo.addQualification(db, {
        projectId: proj.id, welderId: w.id, process: "GTAW", positions: ["6G"],
        couponOdMm: 168.3, couponThicknessMm: 12, depositedThicknessMm: 12,
        qualifiedOn: "2026-01-01", expiresOn: "2028-01-01",
      });
    }
    await execRepo.assignWeld(db, {
      projectId: proj.id, weldUid: origUid, welderId: wRoot.id,
      rootWelderId: wRoot.id, fillCapWelderId: wFill.id,
      weldedAt: "2026-10-01", process: "GTAW", position: "V", nps: 6, wallThicknessMm: 11,
      sourService: true, electrodeNiPct: 0.6, userId: uEng.id,
    });
    await db.query(`UPDATE weld_execution SET heat_no_a = 'HT-SS-5001', heat_no_b = 'HT-SS-5002' WHERE project_id = $1 AND weld_uid = $2`, [proj.id, origUid]);

    // Pass PWHT, then RT reject on fill_cap -> R1 reopens PWHT!
    await metRepo.recordMetallurgyGate(db, {
      projectId: proj.id, weldUid: origUid, gateType: "pwht",
      payload: { pNumber: "P-1", wallThicknessMm: 11, pwhtTempC: 620, pwhtSoakMin: 60, chartUri: "s3://pwht/5001-1.pdf", reportNo: "PWHT-5001-1" },
      userId: uEng.id,
    });
    await execRepo.recordNdt(db, {
      projectId: proj.id, weldUid: origUid, method: "RT", result: "reject",
      defectType: "porosity", defectPass: "fill_cap", clockFromHr: 4, clockToHr: 6, inspectedAt: "2026-10-02", userId: uEng.id,
    });
    const rep = await metRepo.registerWeldRepair(db, {
      projectId: proj.id, weldUid: origUid, defectPass: "fill_cap", repairWelderId: wFill.id,
      clockFromHr: 4, clockToHr: 6, penaltyWeldsRequired: 2, userId: uEng.id,
    });
    equal(rep.repair.repair_suffix, "R1");
    equal(rep.pwhtAfter.pwht_status, "rework_required");

    // Re-PWHT, Re-NDT accept, close R1 with 2/2 penalties, plus NACE Hardness, PMI, Ferrite, Offcut
    await metRepo.recordMetallurgyGate(db, {
      projectId: proj.id, weldUid: origUid, gateType: "pwht",
      payload: { pNumber: "P-1", wallThicknessMm: 11, pwhtTempC: 625, pwhtSoakMin: 65, chartUri: "s3://pwht/5001-2.pdf", reportNo: "PWHT-5001-2" },
      userId: uEng.id,
    });
    const reNdt = await execRepo.recordNdt(db, {
      projectId: proj.id, weldUid: origUid, method: "RT", result: "accept",
      reportNo: "RT-5001-R1", inspectedAt: "2026-10-04", userId: uEng.id,
    });
    const closedRep = await metRepo.closeWeldRepair(db, {
      projectId: proj.id, repairId: rep.repair.id, reNdtRecordId: reNdt.id, penaltyWeldsAccepted: 2, userId: uEng.id,
    });
    equal(closedRep.status, "closed");
    await metRepo.recordMetallurgyGate(db, { projectId: proj.id, weldUid: origUid, gateType: "hardness", payload: { value: 20.5, scale: "HRC", sourService: true, electrodeNiPct: 0.6 }, userId: uEng.id });
    await metRepo.recordMetallurgyGate(db, { projectId: proj.id, weldUid: origUid, gateType: "pmi", payload: { method: "XRF", result: "pass", alloyGrade: "TP316L", reportNo: "PMI-5001" }, userId: uEng.id });
    await metRepo.recordMetallurgyGate(db, { projectId: proj.id, weldUid: origUid, gateType: "ferrite", payload: { ferritePct: 6.0, materialGroup: "AUSTENITIC_SS" }, userId: uEng.id });
    await metRepo.registerOffcut(db, { projectId: proj.id, offcutTag: "OFF-5001-01", heatNo: "HT-SS-5001", nps: 6, lengthMm: 1800, userId: uEng.id });

    // 4. ASME PCC-1 Flange Register (auto-seeded from PCF FLG-5001-A -> full QR lifecycle -> reinstated)
    const flList = await flanges.listFlangeJoints(db, { projectId: proj.id });
    assert(flList.some((f) => f.flange_joint_id === "FLG-5001-A"), "PCF flange auto-seeded into PCC-1 register");
    const fl = flList.find((f) => f.flange_joint_id === "FLG-5001-A");
    const tool = await flanges.upsertFlangeTool(db, {
      projectId: proj.id, toolSerial: "TW-MEGA-01", toolKind: "torque_wrench",
      certNo: "CAL-MEGA-01", calibratedOn: "2026-01-01", expiresOn: "2027-12-31", rangeMinNm: 100, rangeMaxNm: 1000, userId: uEng.id,
    });
    await flanges.recordFlangeStep(db, { projectId: proj.id, flangeId: fl.flange_id, stageAfter: "face_inspected", performedOn: "2026-10-05", lateralMm: 0.7, parallelismMm: 0.3, rotationalMm: 1.0, gapMm: 4.0, serrationsOk: true, userId: uEng.id });
    await flanges.recordFlangeStep(db, { projectId: proj.id, flangeId: fl.flange_id, stageAfter: "gasket_installed", performedOn: "2026-10-05", newPermanentGasketBatch: "GSK-T1", userId: uEng.id });
    await flanges.recordFlangeStep(db, { projectId: proj.id, flangeId: fl.flange_id, stageAfter: "torqued", performedOn: "2026-10-05", method: "torque_wrench", toolId: tool.id, kFactor: 0.18, lubricant: "Moly", targetTorqueNm: 450, pass30Done: true, pass60Done: true, pass100Done: true, clockwisePassDone: true, userId: uEng.id });

    // 5. IPS-C-PI-350 Test Pack (1.5 × 20 × 1.0 = 30 barg, 60m hold, 22 ppm Cl < 30 ppm, gauge 0..60 barg) + Blinds + Golden Weld
    const tp = await compRepo.upsertPackage(db, {
      projectId: proj.id, packNo: "TP-5001", subsystemId: sub.id,
      medium: "hydrostatic", stressRatio: 1.0, austeniticSs: true, userId: uEng.id,
    });
    await compRepo.addLines(db, { projectId: proj.id, packageId: tp.id, lineIds: [r0.line.id] });
    const blind = await gwRepo.installBlind(db, { projectId: proj.id, packageId: tp.id, blindTag: "SPD-5001", installedOn: "2026-10-05", userId: uEng.id });
    const tr = await compRepo.recordTest(db, {
      projectId: proj.id, packageId: tp.id, testedOn: "2026-10-06", achievedBarg: 30.5, holdMin: 60,
      gaugeCert: "CAL-G-5001", leaks: false, chloridePpm: 22, gaugeRangeMinBarg: 0, gaugeRangeMaxBarg: 60,
      gaugeCalExpiresOn: "2027-06-01", ipsMode: true, userId: uEng.id,
    });
    equal(tr.verdict, "pass");
    await compRepo.acceptTest(db, { projectId: proj.id, recordId: tr.id, userId: uClient.id });

    // Remove blind, reinstate flange with NEW permanent gasket & close reinstatement
    await gwRepo.removeBlind(db, { projectId: proj.id, blindId: blind.id, removedOn: "2026-10-07", userId: uEng.id });
    await flanges.recordFlangeStep(db, { projectId: proj.id, flangeId: fl.flange_id, stageAfter: "reinstated", performedOn: "2026-10-07", method: "torque_wrench", toolId: tool.id, kFactor: 0.18, lubricant: "Moly", targetTorqueNm: 450, pass30Done: true, pass60Done: true, pass100Done: true, clockwisePassDone: true, newPermanentGasketUsed: true, newPermanentGasketBatch: "GSK-PERM-5001", userId: uEng.id });
    await gwRepo.upsertReinstatement(db, {
      projectId: proj.id, packageId: tp.id,
      permanentGasketsInstalled: true, spectacleBlindsFlowPos: true, springHangerGagsReleased: true,
      tempPlugsSealWeldedPt: true, alloyLinePresent: true, postReinstatementPmiDone: true, close: true, userId: uEng.id,
    });

    // Golden Weld §345.2.3(c) + Steam Blowing + N2 Preservation
    const { goldenWeld } = await gwRepo.createGoldenWeld(db, {
      projectId: proj.id, weldUid: "10-CG-5001|GW-TIE", lineId: r0.line.id, subsystemId: sub.id,
      justification: "Tie-in to operating olefin furnace outlet", straightToStraight: true,
      pipeOdMm: 168.3, wallThicknessMm: 11, distanceToNextGoldenMm: 1600, internalMisalignmentMm: 1.4, userId: uEng.id,
    });
    await gwRepo.preApproveGoldenWeld(db, { projectId: proj.id, goldenId: goldenWeld.id, roleSlot: "chief_inspector", userId: uEng.id });
    await gwRepo.preApproveGoldenWeld(db, { projectId: proj.id, goldenId: goldenWeld.id, roleSlot: "designer", userId: uClient.id });
    const gwAcc = await gwRepo.updateGoldenWeldProgress(db, {
      projectId: proj.id, goldenId: goldenWeld.id, completedSteps: Array.from({ length: 17 }, (_, i) => i + 1),
      rootMtPtPassed: true, rootMtPtReport: "PT-GW-R", finalRtUtPassed: true, finalRtUtReport: "RT-GW-F",
      finalMtPtPassed: true, finalMtPtReport: "PT-GW-F", accept: true, userId: uEng.id,
    });
    equal(gwAcc.status, "accepted");
    await gwRepo.recordCleaningPreservation(db, { projectId: proj.id, subsystemId: sub.id, kind: "steam_blowing", inspectedOn: "2026-10-08", disturbanceFactor: 1.7, targetPlateAccepted: true, targetPlateReportNo: "SB-5001", userId: uEng.id });
    await gwRepo.recordCleaningPreservation(db, { projectId: proj.id, subsystemId: sub.id, kind: "n2_preservation", inspectedOn: "2026-10-09", dewPointC: -46, n2PressureBarg: 0.4, blindMaterial: "Carbon Steel", blindThicknessMm: 6, plasticCapsAbsent: true, userId: uEng.id });

    // 6. Non-Metallic GRE & HDPE joints on same subsystem
    const bonder = await nmRepo.upsertQualification(db, { projectId: proj.id, materialFamily: "GRE_GRP", cardNo: "BND-5001", personName: "GRE Bonder", qualifiedOn: "2026-01-01", expiresOn: "2028-01-01", userId: uEng.id });
    const fusionOp = await nmRepo.upsertQualification(db, { projectId: proj.id, materialFamily: "HDPE", cardNo: "FUS-5001", personName: "HDPE Operator", qualifiedOn: "2026-01-01", expiresOn: "2028-01-01", userId: uEng.id });
    const gre = await nmRepo.recordNonMetallicJoint(db, {
      projectId: proj.id, materialFamily: "GRE_GRP", jointId: "GRE-5001-J1", subsystemId: sub.id, qualificationId: bonder.id,
      inspectedOn: "2026-10-09", data: { ambientTempC: 24, relativeHumidityPct: 45, barcolHardness: 42, barcolMinRequired: 35, hydroDesignBarg: 10, hydroAchievedBarg: 15.5, hydroHoldHours: 4 }, userId: uEng.id,
    });
    const hdpe = await nmRepo.recordNonMetallicJoint(db, {
      projectId: proj.id, materialFamily: "HDPE", jointId: "HDPE-5001-J1", subsystemId: sub.id, qualificationId: fusionOp.id,
      inspectedOn: "2026-10-09", data: { fusionKind: "butt_fusion", dataloggerUri: "s3://hdpe/dl-5001.csv", doubleBeadOk: true, vNotchOk: true, destructiveTestKind: "bend_back", destructiveTestResult: "pass" }, userId: uEng.id,
    });
    equal(gre.record.verdict, "pass");
    equal(hdpe.record.verdict, "pass");

    // 7. Sign MC -> Client Accept MC -> Compile & Ed25519 Seal Final QC Dossier!
    const mcSigned = await compRepo.signMc(db, { projectId: proj.id, subsystemId: sub.id, userId: uEng.id });
    assert(mcSigned.id, "MC certificate signed with zero open blockers");
    await compRepo.acceptMc(db, { projectId: proj.id, subsystemId: sub.id, userId: uClient.id });

    const dossier = await compileSubsystemDossier(db, { projectId: proj.id, subsystemId: sub.id, revision: "0", userId: uEng.id });
    equal(dossier.package.status, "sealed");
    assert(dossier.package.verification_code, "Ed25519 QR verification code generated");
    const weldSec = dossier.sections.find((s) => s.code === "02_WELD_NDT");
    assert(weldSec.count >= 4, "Dossier seals metallic welds, golden weld, GRE & HDPE joints");
  });
});

await run();
