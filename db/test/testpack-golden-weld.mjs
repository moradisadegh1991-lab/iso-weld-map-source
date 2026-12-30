#!/usr/bin/env node
/**
 * PR-3.4 Verification: IPS-C-PI-350 Hydro/Pneumatic Test Gates (60m hold,
 * <50/30 ppm chloride for SS, 1.5x–4x gauge range & expiry, 100kPa soap/step/vent >0°C),
 * Blind/Spade List + Reinstatement Hard Gate blocking MC, ASME B31.3 §345.2.3(c)
 * Golden Weld Protocol (dual pre-approval, 3D/1000mm geometry, 17-step Travel Sheet,
 * 100% MT/PT+RT/UT), and Steam Blowing (DF > 1.4) + N2 Preservation (<= -40°C, >= 5mm).
 */
import { test, run, assert, equal, throws, scratchDir } from "./harness.mjs";
import { judgeTest } from "../../lib/completions/completions.mjs";
import {
  maxInternalMisalignmentMm,
  evaluateGoldenWeldGeometry,
  evaluateSteamBlowing,
  evaluateN2Preservation,
} from "../../lib/piping/golden-weld.mjs";

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("pr34-db-");
process.env.STORAGE_ROOT = await scratchDir("pr34-store-");

const { getDb } = await import("../../lib/server/db.mjs");
const { withProject } = await import("../../lib/db/scope.mjs");
const projects = await import("../../lib/db/repos/projects.mjs");
const spine = await import("../../lib/db/repos/spine.mjs");
const compRepo = await import("../../lib/db/repos/completions.mjs");
const gwRepo = await import("../../lib/db/repos/testpack-golden.mjs");

const db = await getDb();
const uChief = await projects.ensureUser(db, { subject: "pr34-chief", displayName: "Chief Inspector" });
const uDesign = await projects.ensureUser(db, { subject: "pr34-design", displayName: "Lead Designer" });
const proj = await projects.createProject(db, { code: "PR34-IPS350", name: "PR-3.4 TestPack & Golden Weld", ownerUserId: uChief.id });

test("deterministic IPS-C-PI-350 hydro/pneumatic gates, Golden Weld misalignment, Steam Blowing & N2", () => {
  // IPS hydrotest: fails 30m hold (<60m), chloride 65ppm (>=50), gauge 100 barg (>4*15=60), expired gauge
  const hydroBad = judgeTest({
    requiredBarg: 15, achievedBarg: 15.2, holdMin: 30, gaugeCert: "CAL-1", leaks: false,
    medium: "hydrostatic", testedOn: "2026-10-15", austeniticSs: true, chloridePpm: 65,
    gaugeRangeMaxBarg: 100, gaugeCalExpiresOn: "2026-09-01", ipsMode: true,
  });
  equal(hydroBad.pass, false);
  equal(hydroBad.reasons.length, 4);

  const hydroOk = judgeTest({
    requiredBarg: 15, achievedBarg: 15.2, holdMin: 60, gaugeCert: "CAL-2", leaks: false,
    medium: "hydrostatic", testedOn: "2026-10-15", austeniticSs: true, chloridePpm: 25,
    gaugeRangeMaxBarg: 40, gaugeCalExpiresOn: "2027-01-01", ipsMode: true,
  });
  equal(hydroOk.pass, true);

  // Pneumatic mandatory checks: 100 kPa soap, 100 kPa steps, 60m hold, vent temp > 0°C
  const pneuBad = judgeTest({
    requiredBarg: 11, achievedBarg: 11, holdMin: 60, gaugeCert: "CAL-3", leaks: false,
    medium: "pneumatic", testedOn: "2026-10-15", gaugeRangeMaxBarg: 25, gaugeCalExpiresOn: "2027-01-01",
    pneuSoap100kpaOk: false, pneuStep100kpaOk: false, pneuVentMetalTempC: -2, ipsMode: true,
  });
  equal(pneuBad.pass, false);
  equal(pneuBad.reasons.length, 3);

  // Golden weld Hi-Lo formula: t<=6.35 -> 1.59, t=12 -> 3.0, t=25 -> 4.76
  equal(maxInternalMisalignmentMm(5), 1.59);
  equal(maxInternalMisalignmentMm(12), 3);
  equal(maxInternalMisalignmentMm(25), 4.76);

  equal(evaluateGoldenWeldGeometry({ straightToStraight: false }).ok, false);
  equal(evaluateGoldenWeldGeometry({ straightToStraight: true, pipeOdMm: 400, distanceToNextGoldenMm: 1100 }).ok, false, "3D = 1200mm > 1100mm");
  equal(evaluateGoldenWeldGeometry({ straightToStraight: true, pipeOdMm: 400, wallThicknessMm: 12, distanceToNextGoldenMm: 1300, internalMisalignmentMm: 2.5 }).ok, true);

  equal(evaluateSteamBlowing({ disturbanceFactor: 1.35, targetPlateAccepted: true, targetPlateReportNo: "SB-1" }).ok, false);
  equal(evaluateSteamBlowing({ disturbanceFactor: 1.55, targetPlateAccepted: true, targetPlateReportNo: "SB-1" }).ok, true);

  equal(evaluateN2Preservation({ dewPointC: -35, blindMaterial: "Plastic", blindThicknessMm: 3, plasticCapsAbsent: false }).ok, false);
  equal(evaluateN2Preservation({ dewPointC: -45, blindMaterial: "Carbon Steel", blindThicknessMm: 6, plasticCapsAbsent: true }).ok, true);
});

test("DB E2E: Blind List + Reinstatement MC hard gate, Dual-Signed Golden Weld 17-step Travel Sheet, Steam Blowing & N2", async () => {
  await withProject(db, proj.id, async () => {
    const sub = await spine.upsertSubsystem(db, { projectId: proj.id, code: "10-PG-01", name: "Sub 01" });
    const tp = await compRepo.upsertPackage(db, {
      projectId: proj.id, packNo: "TP-1001", subsystemId: sub.id,
      medium: "hydrostatic", stressRatio: 1.0, austeniticSs: true, userId: uChief.id,
    });

    // Install blind -> blocks both reinstatement closure AND MC!
    const b1 = await gwRepo.installBlind(db, {
      projectId: proj.id, packageId: tp.id, blindTag: "SPADE-01", kind: "spade", installedOn: "2026-10-10", userId: uChief.id,
    });
    await throws(() => gwRepo.upsertReinstatement(db, {
      projectId: proj.id, packageId: tp.id,
      permanentGasketsInstalled: true, spectacleBlindsFlowPos: true,
      springHangerGagsReleased: true, tempPlugsSealWeldedPt: true,
      alloyLinePresent: true, postReinstatementPmiDone: true, close: true, userId: uChief.id,
    }), "جمع‌آوری نشده");

    const mcWithBlind = await compRepo.subsystemMc(db, { projectId: proj.id, subsystemId: sub.id });
    assert(mcWithBlind.blockers.some((b) => b.kind === "blinds_open"), "open blind blocks MC");

    // Remove blind & close reinstatement
    await gwRepo.removeBlind(db, { projectId: proj.id, blindId: b1.id, removedOn: "2026-10-15", userId: uChief.id });
    const reinst = await gwRepo.upsertReinstatement(db, {
      projectId: proj.id, packageId: tp.id,
      permanentGasketsInstalled: true, spectacleBlindsFlowPos: true,
      springHangerGagsReleased: true, tempPlugsSealWeldedPt: true,
      alloyLinePresent: true, postReinstatementPmiDone: true, close: true, userId: uChief.id,
    });
    equal(reinst.reinstatement.closed, true);

    // Golden Weld (§345.2.3(c)): dual distinct pre-approval + 17 steps + 100% MT/PT root + RT/UT + MT/PT final
    const { goldenWeld } = await gwRepo.createGoldenWeld(db, {
      projectId: proj.id, weldUid: "10-PG-1001|SP-01|GW1", subsystemId: sub.id,
      justification: "Final tie-in to existing live refinery header",
      straightToStraight: true, pipeOdMm: 168.3, wallThicknessMm: 11,
      distanceToNextGoldenMm: 1400, internalMisalignmentMm: 1.5, userId: uChief.id,
    });
    await gwRepo.preApproveGoldenWeld(db, { projectId: proj.id, goldenId: goldenWeld.id, roleSlot: "chief_inspector", userId: uChief.id });
    await throws(() => gwRepo.preApproveGoldenWeld(db, { projectId: proj.id, goldenId: goldenWeld.id, roleSlot: "designer", userId: uChief.id }), "یک نفر");
    const pre = await gwRepo.preApproveGoldenWeld(db, { projectId: proj.id, goldenId: goldenWeld.id, roleSlot: "designer", userId: uDesign.id });
    equal(pre.status, "pre_approved");

    // Unaccepted golden weld blocks MC
    const mcWithGw = await compRepo.subsystemMc(db, { projectId: proj.id, subsystemId: sub.id });
    assert(mcWithGw.blockers.some((b) => b.kind === "golden_weld_open"), "unaccepted golden weld blocks MC");

    // Complete all 17 steps + 100% MT/PT root + RT/UT + MT/PT final -> accept
    const all17 = Array.from({ length: 17 }, (_, i) => i + 1);
    const acc = await gwRepo.updateGoldenWeldProgress(db, {
      projectId: proj.id, goldenId: goldenWeld.id, completedSteps: all17,
      rootMtPtPassed: true, rootMtPtReport: "PT-ROOT-01",
      finalRtUtPassed: true, finalRtUtReport: "RT-FIN-01",
      finalMtPtPassed: true, finalMtPtReport: "PT-FIN-01",
      accept: true, userId: uChief.id,
    });
    equal(acc.status, "accepted");
    equal(acc.travel_steps_completed, 17);

    // Steam Blowing Target Plate & N2 Preservation (append-only)
    const sb = await gwRepo.recordCleaningPreservation(db, {
      projectId: proj.id, subsystemId: sub.id, kind: "steam_blowing", inspectedOn: "2026-10-18",
      disturbanceFactor: 1.65, targetPlateAccepted: true, targetPlateReportNo: "TP-SB-01", userId: uChief.id,
    });
    equal(sb.verdict.verdict, "pass");
    const n2 = await gwRepo.recordCleaningPreservation(db, {
      projectId: proj.id, subsystemId: sub.id, kind: "n2_preservation", inspectedOn: "2026-10-19",
      dewPointC: -44, n2PressureBarg: 0.5, blindMaterial: "Carbon Steel", blindThicknessMm: 6, plasticCapsAbsent: true, userId: uChief.id,
    });
    equal(n2.verdict.verdict, "pass");
    await throws(() => db.query(`DELETE FROM line_cleaning_preservation WHERE id = $1`, [n2.record.id]));
  });
});

await run();
