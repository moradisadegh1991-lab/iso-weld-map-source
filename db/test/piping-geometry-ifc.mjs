#!/usr/bin/env node
/**
 * PR-3.1 Verification: PCF/IDF Repeatability, Deterministic Geometry Checks
 * (ASME B31.3 §328.5.2, IPS-C-PI-240, 3D Rolling Offset + FFW Trim,
 * Multi-Sheet CONTINUATION), Parametric Project Piping Standards (IPS+NACE),
 * and 4-Way IFC Pre-Release Gate.
 */
import { test, run, assert, equal, throws, scratchDir } from "./harness.mjs";
import {
  checkSocketWeldGap,
  minWeldSpacingMm,
  checkPipingSpacingAndSeams,
  computeRollingOffset,
  deduplicateContinuationSheets,
} from "../../lib/piping/geometry-checks.mjs";
import { parsePcf } from "../../lib/piping/pcf-parser.mjs";

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("pr31-db-");
process.env.STORAGE_ROOT = await scratchDir("pr31-store-");

const { getDb } = await import("../../lib/server/db.mjs");
const { withProject } = await import("../../lib/db/scope.mjs");
const projects = await import("../../lib/db/repos/projects.mjs");
const { importPcfIsometric, previewPcfWithRevisionDiff } = await import("../../lib/db/repos/native-engineering.mjs");
const {
  getPipingStandards,
  upsertPipingStandards,
  listIfcChecklists,
  upsertIfcChecklist,
  releaseDocumentForShop,
} = await import("../../lib/db/repos/piping-standards.mjs");

const db = await getDb();
const u = await projects.ensureUser(db, { subject: "pr31-eng", displayName: "Piping Lead" });
const proj = await projects.createProject(db, { code: "PR31-ISO", name: "PR-3.1 Piping Geometry", ownerUserId: u.id });

test("deterministic geometry rules: SW gap 1.5mm, IPS-C-PI-240 spacing/seams, 3D Rolling Offset + FFW, CONTINUATION dedup", () => {
  const swBad = checkSocketWeldGap({ weldNo: "W1", weldKind: "SW", gapMm: 0.4 });
  equal(swBad.ok, false);
  equal(swBad.code, "SW_GAP_OUT_OF_RANGE");
  const swGood = checkSocketWeldGap({ weldNo: "W2", weldKind: "SW", gapMm: 1.5 });
  equal(swGood.ok, true);

  equal(minWeldSpacingMm({ wallThicknessMm: 10, materialGroup: "CS" }).minMm, 50);
  equal(minWeldSpacingMm({ wallThicknessMm: 15, materialGroup: "CS" }).minMm, 60);
  equal(minWeldSpacingMm({ wallThicknessMm: 10, materialGroup: "DUPLEX" }).minMm, 100);
  equal(minWeldSpacingMm({ wallThicknessMm: 25, materialGroup: "P91" }).minMm, 125);

  const sp = checkPipingSpacingAndSeams({
    segments: [{ id: "PUP-1", lengthMm: 75, wallThicknessMm: 12, materialGroup: "DUPLEX" }],
    branchClearances: [{ branchId: "BR-1", distanceMm: 80 }],
    seamRotations: [{ weldNo: "W5", offsetMm: 50, rotationDeg: 20 }],
  });
  equal(sp.ok, false);
  equal(sp.issues.length, 3);

  const ro = computeRollingOffset({
    rollMm: 600, setMm: 800, runMm: 1000,
    takeOutStartMm: 152, takeOutEndMm: 152, rootGapMm: 3,
    isFieldFitWeld: true, trimAllowanceMm: 75,
  });
  equal(ro.trueOffsetMm, 1000);
  equal(ro.travelMm, 1414.21);
  equal(ro.netCutMm, 1107.21);
  equal(ro.fabCutMm, 1182.21);

  const dedup = deduplicateContinuationSheets([
    { sheetNo: "1/2", welds: [{ weldUid: "L1|SP1|W1", weldNo: "W1", continuationRef: "CONT-A", posE: 1000, posN: 0, posEl: 0 }] },
    { sheetNo: "2/2", welds: [{ weldUid: "L1|SP2|W1", weldNo: "W1", continuationRef: "CONT-A", posE: 1000, posN: 0, posEl: 0 }, { weldUid: "L1|SP2|W2", weldNo: "W2", posE: 3000, posN: 0, posEl: 0 }] },
  ]);
  equal(dedup.welds.length, 2);
  equal(dedup.duplicatesRemoved.length, 1);
  equal(dedup.welds[0].continuedOnSheets, ["1/2", "2/2"]);
});

test("parametric project_piping_standards defaults to IPS+NACE and persists custom overrides", async () => {
  await withProject(db, proj.id, async () => {
    const def = await getPipingStandards(db, { projectId: proj.id });
    equal(def.standards.profile_code, "IPS_NACE");
    equal(def.standards.hydro_hold_min, 60);
    equal(def.standards.normal_rt_pct, 10);
    equal(def.standards.austenitic_chloride_max_ppm, 50);

    const saved = await upsertPipingStandards(db, {
      projectId: proj.id,
      patch: { profile_code: "CUSTOM", austenitic_chloride_max_ppm: 30, sour_strict_hbw: true },
      userId: u.id,
    });
    equal(saved.standards.austenitic_chloride_max_ppm, 30);
    equal(saved.standards.sour_strict_hbw, true);
  });
});

test("PCF Rev1 -> Rev2 Repeatability preserves weld_uid & spool_no on untouched joints while flagging geometry checks", async () => {
  const pcfRev1 = [
    "PIPELINE-REFERENCE 10-PG-1001-A1B",
    "    PIPING-SPEC A1B",
    "    REVISION 0",
    "PIPE",
    "    END-POINT 0 0 0 6",
    "    END-POINT 2000 0 0 6",
    "    SPOOL-IDENTIFIER SP-01",
    "WELD",
    "    END-POINT 2000 0 0 6",
    "    SPOOL-IDENTIFIER SP-01",
    "    WELD-IDENTIFIER W1",
    "    UNIQUE-COMPONENT-IDENTIFIER UCI-JOINT-100",
    "    SKEY WB",
    "WELD",
    "    END-POINT 3000 0 0 2",
    "    SPOOL-IDENTIFIER SP-02",
    "    WELD-IDENTIFIER W2",
    "    UNIQUE-COMPONENT-IDENTIFIER UCI-JOINT-200",
    "    SKEY WS",
    "    SOCKET-GAP 0.5",
  ].join("\n");

  const parsed1 = parsePcf(pcfRev1);
  equal(parsed1.welds.length, 2);
  equal(parsed1.welds[0].uci, "UCI-JOINT-100");
  equal(parsed1.welds[1].weldKind, "SW");
  equal(parsed1.welds[1].socketGapMm, 0.5);

  await withProject(db, proj.id, async () => {
    const r1 = await importPcfIsometric(db, { projectId: proj.id, pcfText: pcfRev1, docNo: "ISO-1001", revision: "0", userId: u.id });
    assert(r1.geometryChecks.findings.some((f) => f.code === "SW_GAP_OUT_OF_RANGE"), "flags bad SW gap");
    const uid1 = r1.welds.find((w) => w.uci === "UCI-JOINT-100").weld_uid;

    // Rev 1 renumbers W1 -> W99 in the CAD export, keeps UCI-JOINT-100 untouched, and adds W3
    const pcfRev2 = pcfRev1
      .replace("REVISION 0", "REVISION 1")
      .replace("WELD-IDENTIFIER W1", "WELD-IDENTIFIER W99")
      .replace("SOCKET-GAP 0.5", "SOCKET-GAP 1.5")
      + "\nWELD\n    END-POINT 4500 0 0 6\n    SPOOL-IDENTIFIER SP-02\n    WELD-IDENTIFIER W3\n    UNIQUE-COMPONENT-IDENTIFIER UCI-JOINT-300\n    FIELD-FIT-WELD 75\n";

    const prev = await previewPcfWithRevisionDiff(db, { projectId: proj.id, pcfText: pcfRev2, docNo: "ISO-1001", revision: "1" });
    equal(prev.diff.preservedWelds.length, 2);
    equal(prev.diff.addedWelds, ["W3"]);
    equal(prev.diff.reworkAlarms.length, 0);

    const r2 = await importPcfIsometric(db, { projectId: proj.id, pcfText: pcfRev2, docNo: "ISO-1001", revision: "1", userId: u.id });
    const uid1After = r2.welds.find((w) => w.uci === "UCI-JOINT-100").weld_uid;
    equal(uid1After, uid1, "untouched joint keeps exact prior weld_uid across revision");
    const w3 = r2.welds.find((w) => w.uci === "UCI-JOINT-300");
    equal(Number(w3.field_trim_mm), 75);

    // 4-Way IFC Pre-Release Gate blocks shop release until all 4 checks are verified
    await upsertIfcChecklist(db, {
      projectId: proj.id, documentId: r2.document.id,
      pidChecked: true, pidRef: "PID-01",
      lineListChecked: true, lineListRef: "LL-01",
      pipingClassChecked: true, pipingClassRef: "A1B",
      stressGaChecked: false,
      userId: u.id,
    });
    await throws(() => releaseDocumentForShop(db, { projectId: proj.id, documentId: r2.document.id, userId: u.id }), "مسدود");

    await upsertIfcChecklist(db, {
      projectId: proj.id, documentId: r2.document.id,
      pidChecked: true, pidRef: "PID-01",
      lineListChecked: true, lineListRef: "LL-01",
      pipingClassChecked: true, pipingClassRef: "A1B",
      stressGaChecked: true, stressGaRef: "GA-01",
      userId: u.id,
    });
    const rel = await releaseDocumentForShop(db, { projectId: proj.id, documentId: r2.document.id, userId: u.id });
    equal(rel.released_for_shop, true);

    const list = await listIfcChecklists(db, { projectId: proj.id });
    assert(list.some((x) => x.document_id === r2.document.id && x.released_for_shop === true));

    const { rows: [viewRow] } = await db.query(
      `SELECT * FROM reporting.v_document_ifc_readiness WHERE project_id = $1 AND document_id = $2`,
      [proj.id, r2.document.id],
    );
    equal(viewRow.released_for_shop, true);
    equal(viewRow.all_four_checked, true);
  });
});

await run();
