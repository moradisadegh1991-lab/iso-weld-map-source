#!/usr/bin/env node
/**
 * Wave 4 PR-4.3 — 3D Isometric Reconstruction & Robust Cauchy IRLS Mathematical Judge.
 *
 * Mandatory Numerical Test:
 *   4-segment line including 1:100 slope + 3D rolling offset, with OCR error 2000 -> 200 mm
 *   injected on Segment 1. Proves Cauchy IRLS locks the ENTIRE 1800.0 mm residual onto Segment 1
 *   and drives Segments 2, 3, and 4 to 0.0 mm (emitting exact ROI bbox for Tier 3 escalation).
 */
import { test, run, assert, equal } from "./harness.mjs";
import {
  calibrateNorthArrow,
  classifyIsoDirection,
  bopTopToCenterline,
  parseSlopeRatio,
  solveRollingOffset3D,
  stitchContinuationSheets,
  solveIrls3D,
  checkSpoolTransportEnvelope,
} from "../../lib/piping/solver-3d-irls.mjs";

test("PR-4.3: North Arrow calibration maps 6 isometric 2D rays bijectively to ±E, ±N, ±EL", () => {
  const cal = calibrateNorthArrow(150); // standard up-left North
  equal(cal.northAngleDeg, 150);
  equal(classifyIsoDirection(-Math.cos(Math.PI / 6), Math.sin(Math.PI / 6), cal).axisKey, "+N");
  equal(classifyIsoDirection(Math.cos(Math.PI / 6), Math.sin(Math.PI / 6), cal).axisKey, "+E");
  equal(classifyIsoDirection(0, 1, cal).axisKey, "+EL");
  equal(classifyIsoDirection(0, -1, cal).axisKey, "-EL");
  equal(classifyIsoDirection(Math.cos(Math.PI / 6), -Math.sin(Math.PI / 6), cal).axisKey, "-N");
  equal(classifyIsoDirection(-Math.cos(Math.PI / 6), -Math.sin(Math.PI / 6), cal).axisKey, "-E");
  // Non-orthogonal sloped/rolling angle is flagged
  equal(classifyIsoDirection(1, 0, cal).matched, false);
});

test("PR-4.3: ASME B36.10M BOP/TOP to Centerline elevation correction & 1:100 slope + 45° Rolling Offset double-guard", () => {
  // 6" pipe OD = 168.3 mm -> OD/2 = 84.15 mm
  const bop = bopTopToCenterline(3000, "BOP", 6);
  equal(bop.centerlineElMm, 3084.15);
  const top = bopTopToCenterline(3000, "TOP", 6);
  equal(top.centerlineElMm, 2915.85);

  equal(parseSlopeRatio("1:100", "DOWN"), -0.01);
  equal(parseSlopeRatio("2%", "UP"), 0.02);

  // 45° Rolling Offset: Roll=600, Set=800 -> TrueOffset=1000, Run=1000 -> Travel=1414.214 mm
  const roOk = solveRollingOffset3D({ rollMm: 600, setMm: 800, runMm: 1000, elbowDeg: 45, isFieldFitWeld: true, fieldTrimMm: 75 });
  equal(roOk.trueOffsetMm, 1000);
  assert(Math.abs(roOk.travelMm - 1414.214) < 0.01);
  equal(roOk.elbow45GuardOk, true, "45° double-guard passes when Run == TrueOffset");
  equal(roOk.fieldTrimMm, 75);
  assert(Math.abs(roOk.fabTravelMm - 1489.214) < 0.01);

  const roBad = solveRollingOffset3D({ rollMm: 600, setMm: 800, runMm: 500, elbowDeg: 45 });
  equal(roBad.elbow45GuardOk, false, "45° double-guard rejects inconsistent Run != TrueOffset");
});

test("PR-4.3: Multi-sheet Continuation Stitching merges shared boundary nodes cleanly", () => {
  const stitched = stitchContinuationSheets([
    {
      sheetNo: "1/2",
      nodes: [
        { id: "N0", fixed: true, E: 0, N: 0, EL: 3000 },
        { id: "N1", E: 2000, N: 0, EL: 3000, continuationRef: "CONT. ON SH. 2" },
      ],
      edges: [{ id: "E1", from: "N0", to: "N1", axis: "+E", ocrLengthMm: 2000 }],
    },
    {
      sheetNo: "2/2",
      nodes: [
        { id: "S2_A", E: 2000, N: 0, EL: 3000, continuationRef: "CONT. ON SH. 2" },
        { id: "S2_B", fixed: true, E: 4500, N: 0, EL: 3000 },
      ],
      edges: [{ id: "E2", from: "S2_A", to: "S2_B", axis: "+E", ocrLengthMm: 2500 }],
    },
  ]);
  equal(stitched.nodes.length, 3, "boundary node deduplicated across sheets");
  equal(stitched.stitches.length, 1);
  equal(stitched.edges[1].from, "N1", "sheet 2 edge seamlessly stitched onto N1");
});

test("PR-4.3 MANDATORY NUMERICAL TEST: 4-segment line (1:100 slope + 3D rolling offset) with 2000->200mm OCR error locks 1800.0mm strictly onto Segment 1", () => {
  // True geometry:
  //   Start anchor N0: (0, 0, 3000)
  //   Seg 1 (+E):      true = 2000 mm -> OCR MISREADS as 200 mm (error = -1800 mm), confidence 0.72
  //   Seg 2 (+E, 1:100 DOWN slope): true horiz = 3000 mm (dE=3000, dEL=-30 mm), OCR = 3000 mm, conf 0.96
  //   Seg 3 (3D Rolling Offset Roll=600 E, Set=800 N, Run=1000 EL): true travel = 1414.21356 mm, OCR = 1414.214 mm, conf 0.95
  //   Seg 4 (+E):      true = 1500 mm, OCR = 1500 mm, conf 0.97
  //   End anchor N4:   (2000 + 3000 + 600 + 1500 = 7100, 800, 3000 - 30 + 1000 = 3970)
  const graph = {
    nodes: [
      { id: "N0", fixed: true, E: 0, N: 0, EL: 3000 },
      { id: "N1" },
      { id: "N2" },
      { id: "N3" },
      { id: "N4", fixed: true, E: 7100, N: 800, EL: 3970 },
    ],
    edges: [
      { id: "SEG-1", from: "N0", to: "N1", axis: "+E", ocrLengthMm: 200, confidence: 0.72, roiBox: [120, 340, 210, 375] },
      { id: "SEG-2", from: "N1", to: "N2", axis: "+E", slope: "1:100", slopeDirection: "DOWN", ocrLengthMm: 3000, confidence: 0.96, roiBox: [260, 310, 355, 345] },
      { id: "SEG-3", from: "N2", to: "N3", rollingOffset: { rollMm: 600, setMm: 800, runMm: 1000 }, ocrLengthMm: 1414.214, confidence: 0.95, roiBox: [410, 240, 505, 280] },
      { id: "SEG-4", from: "N3", to: "N4", axis: "+E", ocrLengthMm: 1500, confidence: 0.97, roiBox: [540, 190, 630, 225] },
    ],
  };

  const res = solveIrls3D(graph, { cauchyScaleMm: 5.0, residualThresholdMm: 5.0 });
  assert(res.converged, "IRLS converged with exact closure");
  assert(res.maxClosureErrorMm < 0.01, `exact closure error (${res.maxClosureErrorMm} mm)`);

  const [e1, e2, e3, e4] = res.edges;
  // Prove L2 smeared error onto clean SEG-4, whereas Cauchy IRLS isolates 1800.0 mm strictly onto SEG-1!
  assert(Math.abs(e4.l2ResidualMm) > 400, `L2 smeared ${e4.l2ResidualMm}mm onto clean SEG-4`);
  assert(Math.abs(e1.residualMm - 1800.0) < 0.05, `SEG-1 residual must be 1800.0 mm, got ${e1.residualMm}`);
  assert(Math.abs(e2.residualMm) < 0.05, `SEG-2 residual must be 0.0 mm, got ${e2.residualMm}`);
  assert(Math.abs(e3.residualMm) < 0.05, `SEG-3 residual must be 0.0 mm, got ${e3.residualMm}`);
  assert(Math.abs(e4.residualMm) < 0.05, `SEG-4 residual must be 0.0 mm, got ${e4.residualMm}`);

  assert(Math.abs(e1.solvedLengthMm - 2000) < 0.02, `reconstructed SEG-1 length ≈ 2000 mm (got ${e1.solvedLengthMm})`);
  equal(res.outlierEdges.length, 1, "exactly 1 faulty edge localized");
  equal(res.outlierEdges[0].id, "SEG-1");
  equal(res.tier3Rois.length, 1, "only 1 targeted ROI emitted for Tier 3 escalation");
  equal(res.tier3Rois[0].roiBox, [120, 340, 210, 375]);
});

test("PR-4.3: 3D Spool Transport / PWHT Furnace Bounding Box Envelope (12.0 x 2.4 x 2.4 m)", () => {
  const check = checkSpoolTransportEnvelope([
    {
      spoolNo: "SP-OK",
      points: [{ E: 0, N: 0, EL: 0 }, { E: 9500, N: 1800, EL: 1200 }],
    },
    {
      spoolNo: "SP-OVERSIZE",
      points: [{ E: 0, N: 0, EL: 0 }, { E: 13200, N: 2900, EL: 1000 }],
    },
  ]);
  equal(check.ok, false);
  equal(check.oversizedCount, 1);
  equal(check.spools[0].ok, true);
  equal(check.spools[1].ok, false);
  equal(check.spools[1].violations.length, 2, "flags both length > 12.0m and width > 2.4m");
  equal(check.spools[1].recommendation, "ADD_FIELD_CLOSURE_OR_FFW_SPLIT");
});

await run();
