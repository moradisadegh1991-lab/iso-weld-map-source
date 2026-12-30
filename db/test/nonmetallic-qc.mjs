#!/usr/bin/env node
/**
 * PR-3.5 Verification: Non-Metallic Piping QC Profiles (GRE/GRP ISO 14692-4
 * & HDPE ASTM F2620 / ISO 21307 / ASTM F3124) powered by `conditional-engine.mjs`,
 * linked to Line, Test Pack, Subsystem & Final QC Dossier.
 */
import { test, run, assert, equal, throws, scratchDir } from "./harness.mjs";
import { evaluateNonMetallicJoint } from "../../lib/piping/nonmetallic-qc.mjs";

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("pr35-db-");
process.env.STORAGE_ROOT = await scratchDir("pr35-store-");

const { getDb } = await import("../../lib/server/db.mjs");
const { withProject } = await import("../../lib/db/scope.mjs");
const projects = await import("../../lib/db/repos/projects.mjs");
const spine = await import("../../lib/db/repos/spine.mjs");
const nmRepo = await import("../../lib/db/repos/nonmetallic.mjs");
const { compileSubsystemDossier } = await import("../../lib/dossier/compiler.mjs");

const db = await getDb();
const u = await projects.ensureUser(db, { subject: "pr35-nm", displayName: "Non-Metallic QC" });
const proj = await projects.createProject(db, { code: "PR35-NM", name: "PR-3.5 GRE & HDPE QC", ownerUserId: u.id });

test("deterministic conditional-engine rules for GRE/GRP (ISO 14692-4) & HDPE (ASTM F2620 / F3124)", () => {
  const validGre = { material_family: "GRE_GRP", card_no: "BND-01", expires_on: "2028-01-01" };
  const greBad = evaluateNonMetallicJoint({
    materialFamily: "GRE_GRP", qualification: validGre, inspectedOn: "2026-10-15",
    data: { ambientTempC: 45, relativeHumidityPct: 90, barcolHardness: 28, barcolMinRequired: 35, hydroDesignBarg: 10, hydroAchievedBarg: 14, hydroHoldHours: 2 },
  });
  equal(greBad.ok, false);
  equal(greBad.reasons.length, 3);

  const greOk = evaluateNonMetallicJoint({
    materialFamily: "GRE_GRP", qualification: validGre, inspectedOn: "2026-10-15",
    data: { ambientTempC: 24, relativeHumidityPct: 45, barcolHardness: 41, barcolMinRequired: 35, hydroDesignBarg: 10, hydroAchievedBarg: 15.2, hydroHoldHours: 4 },
  });
  equal(greOk.ok, true);
  equal(greOk.requiredHydroBarg, 15);

  const validHdpe = { material_family: "HDPE", card_no: "FUS-01", expires_on: "2028-01-01" };
  const hdpeNoDl = evaluateNonMetallicJoint({
    materialFamily: "HDPE", qualification: validHdpe, inspectedOn: "2026-10-15",
    data: { fusionKind: "butt_fusion", dataloggerUri: "", doubleBeadOk: false, vNotchOk: false, destructiveTestRequired: true, destructiveTestKind: "none" },
  });
  equal(hdpeNoDl.ok, false);
  equal(hdpeNoDl.reasons.length, 3);

  const hdpeOk = evaluateNonMetallicJoint({
    materialFamily: "HDPE", qualification: validHdpe, inspectedOn: "2026-10-15",
    data: { fusionKind: "butt_fusion", dataloggerUri: "s3://hdpe/dl-j1.csv", doubleBeadOk: true, vNotchOk: true, destructiveTestRequired: true, destructiveTestKind: "guided_side_bend", destructiveTestResult: "pass" },
  });
  equal(hdpeOk.ok, true);
});

test("DB E2E: GRE Bonder & HDPE Fusion Operator qualification, Append-Only joint QC & Final QC Dossier sealing", async () => {
  await withProject(db, proj.id, async () => {
    const sub = await spine.upsertSubsystem(db, { projectId: proj.id, code: "25-CWR-01", name: "Cooling Water Non-Metallic" });
    const qGre = await nmRepo.upsertQualification(db, {
      projectId: proj.id, materialFamily: "GRE_GRP", cardNo: "ISO14692-B01", personName: "Ali Bonder",
      jointTypes: ["adhesive_taper"], qualifiedOn: "2026-01-01", expiresOn: "2027-12-31", userId: u.id,
    });
    const qHdpe = await nmRepo.upsertQualification(db, {
      projectId: proj.id, materialFamily: "HDPE", cardNo: "F3190-OP01", personName: "Reza Fusion",
      jointTypes: ["butt_fusion", "electrofusion"], qualifiedOn: "2026-01-01", expiresOn: "2027-12-31", userId: u.id,
    });

    const gRec = await nmRepo.recordNonMetallicJoint(db, {
      projectId: proj.id, materialFamily: "GRE_GRP", jointId: "GRE-J01", subsystemId: sub.id,
      qualificationId: qGre.id, inspectedOn: "2026-10-20",
      data: { ambientTempC: 25, relativeHumidityPct: 50, barcolHardness: 42, barcolMinRequired: 35, hydroDesignBarg: 10, hydroAchievedBarg: 15.5, hydroHoldHours: 4.5 },
      userId: u.id,
    });
    equal(gRec.record.verdict, "pass");

    // Attempt 1 HDPE fails (missing datalogger -> Cold Joint risk); Attempt 2 passes with ASTM F3124 datalogger + decohesion test
    const hFail = await nmRepo.recordNonMetallicJoint(db, {
      projectId: proj.id, materialFamily: "HDPE", jointId: "HDPE-J01", subsystemId: sub.id,
      qualificationId: qHdpe.id, inspectedOn: "2026-10-20",
      data: { fusionKind: "electrofusion", dataloggerUri: "" },
      userId: u.id,
    });
    equal(hFail.record.verdict, "fail");
    equal(hFail.record.attempt_no, 1);

    const hPass = await nmRepo.recordNonMetallicJoint(db, {
      projectId: proj.id, materialFamily: "HDPE", jointId: "HDPE-J01", subsystemId: sub.id,
      qualificationId: qHdpe.id, inspectedOn: "2026-10-21",
      data: { fusionKind: "electrofusion", dataloggerUri: "s3://hdpe/f3124-j01.log", destructiveTestKind: "decohesion", destructiveTestResult: "pass" },
      userId: u.id,
    });
    equal(hPass.record.verdict, "pass");
    equal(hPass.record.attempt_no, 2);

    // Append-Only check on nonmetallic_joint_qc
    await throws(() => db.query(`UPDATE nonmetallic_joint_qc SET verdict = 'fail' WHERE id = $1`, [hPass.record.id]));

    // Compiled Final QC Dossier seals the non-metallic QC records
    const compiled = await compileSubsystemDossier(db, { projectId: proj.id, subsystemId: sub.id, revision: "0", userId: u.id });
    const sec2 = compiled.sections.find((s) => s.code === "02_WELD_NDT");
    assert(sec2.count >= 3, "Final QC Dossier seals GRE/GRP and HDPE joint QC records");
  });
});

await run();
