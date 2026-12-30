#!/usr/bin/env node
/**
 * Wave 4 PR-4.1 — Tier 0 (PCF/IDF SKEY + FABRICATION-ITEM + -55 records)
 * and Tier 1 (PDF.js Vector-First CTM + fillIsWhite + Circle Fitting + PDFSHX / .SHX clustering).
 */
import { test, run, assert, equal } from "./harness.mjs";
import { parsePcf, decodeSkey, IDF_WELD_CODES } from "../../lib/piping/pcf-parser.mjs";
import {
  extractVectorPdf,
  fitCircle,
  clusterShxStrokes,
  isWhiteColor,
  multiplyCtm,
  PT_TO_MM,
} from "../../lib/piping/pdf-vector-extractor.mjs";

/** Build a valid minimal PDF-1.4 document with custom content stream and optional annotations. */
function makeSyntheticPdf({ stream, annotations = [], widthPt = 600, heightPt = 400 }) {
  const objects = [];
  const annRefs = [];
  // 1: Catalog, 2: Pages, 3: Page, 4: Contents, 5+: Annotations
  objects.push("1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj");
  objects.push("2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj");
  const annStart = 5;
  for (let i = 0; i < annotations.length; i++) annRefs.push(`${annStart + i} 0 R`);
  const annEntry = annRefs.length ? ` /Annots [${annRefs.join(" ")}]` : "";
  objects.push(`3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 ${widthPt} ${heightPt}] /Contents 4 0 R${annEntry} >> endobj`);
  objects.push(`4 0 obj << /Length ${Buffer.byteLength(stream, "utf8")} >> stream\n${stream}\nendstream endobj`);
  for (let i = 0; i < annotations.length; i++) {
    const a = annotations[i];
    const [x0, y0, x1, y1] = a.rect;
    objects.push(`${annStart + i} 0 obj << /Type /Annot /Subtype /${a.subtype || "Text"} /Rect [${x0} ${y0} ${x1} ${y1}] /T (${a.title || "AutoCAD SHX Text"}) /Subj (PDFSHX) /Contents (${a.contents}) >> endobj`);
  }
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const o of objects) { offsets.push(pdf.length); pdf += o + "\n"; }
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) pdf += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf, "utf8");
}

/** Generate PDF path commands for an N-sided polygon approximating a circle in PDF points. */
function circlePolyPdf(cxPt, cyPt, rPt, sides = 16) {
  const cmds = [];
  for (let i = 0; i < sides; i++) {
    const a = (2 * Math.PI * i) / sides;
    const x = (cxPt + rPt * Math.cos(a)).toFixed(2);
    const y = (cyPt + rPt * Math.sin(a)).toFixed(2);
    cmds.push(i === 0 ? `${x} ${y} m` : `${x} ${y} l`);
  }
  cmds.push("h S");
  return cmds.join(" ");
}

test("PR-4.1 Tier 0: 4-letter SKEY decoder handles standard ISOGEN fittings, flanges, valves and -55 codes", () => {
  equal(decodeSkey("ELBW").componentFamily, "ELBOW");
  equal(decodeSkey("ELBW").endType, "BW");
  equal(decodeSkey("TEBW").componentFamily, "TEE");
  equal(decodeSkey("REBW").componentFamily, "REDUCER-ECCENTRIC");
  equal(decodeSkey("FLWN").endType, "BW");
  equal(decodeSkey("FLWN").bolted, true);
  equal(decodeSkey("VBFL").componentFamily, "VALVE-BALL");
  equal(decodeSkey("VBFL").bolted, true);
  equal(decodeSkey("VBFL").welded, false);
  equal(decodeSkey("VBBW").welded, true);
  equal(IDF_WELD_CODES.WS.shopField, "Shop");
  equal(IDF_WELD_CODES.WF.shopField, "Field");
  equal(IDF_WELD_CODES.WO.isFieldFit, true);
});

test("PR-4.1 Tier 0: PCF parser splits FABRICATION-ITEM vs ERECTION-ITEM and parses -55 WS/WF/WO with UCI", () => {
  const pcf = `
PIPELINE-REFERENCE 8"-P-2040-A1A
  PIPING-SPEC A1A
  REVISION 2
PIPE
  END-POINT 0 0 4000 8
  END-POINT 2400 0 4000 8
  SPOOL-IDENTIFIER SP-01
  FABRICATION-ITEM
  ITEM-CODE PIPE-8-S40
  UNIQUE-COMPONENT-IDENTIFIER UCI-PIPE-01
ELBOW
  END-POINT 2400 0 4000 8
  END-POINT 2705 305 4000 8
  SKEY ELBW
  SPOOL-IDENTIFIER SP-01
  FABRICATION-ITEM
FLANGE
  END-POINT 2705 305 4000 8
  END-POINT 2805 305 4000 8
  SKEY FLWN
  SPOOL-IDENTIFIER SP-01
  FABRICATION-ITEM
VALVE
  END-POINT 2805 305 4000 8
  END-POINT 3205 305 4000 8
  SKEY VBFL
  ERECTION-ITEM
  ITEM-CODE BALL-8-150
-55 2400 0 4000 8 WS SP-01 W1 UCI:W-001
-55 2705 305 4000 8 WF SP-02 W2 UCI:W-002
-55 3205 305 4000 8 WO SP-02 W3 UCI:W-003
`;
  const r = parsePcf(pcf);
  equal(r.fabricationSummary.fabricationCount, 3, "pipe + elbow + flange are FABRICATION-ITEM");
  equal(r.fabricationSummary.erectionCount, 1, "ball valve VBFL is ERECTION-ITEM");
  equal(r.fabricationSummary.idfRecord55Count, 3, "all three -55 records parsed");
  equal(r.welds.length, 3);
  equal(r.welds[0].shopField, "Shop");
  equal(r.welds[0].weldUid, '8"-P-2040-A1A|UCI:W-001');
  equal(r.welds[1].shopField, "Field");
  equal(r.welds[1].weldKind, "FW");
  equal(r.welds[2].weldKind, "FFW");
  equal(r.welds[2].fieldTrimMm, 75, "WO Field Fit Weld carries default 75mm trim allowance");
});

test("PR-4.1 Tier 1: pure helpers (CTM, white fill detection, Kasa circle fit, SHX stroke clustering)", () => {
  const m = multiplyCtm([2, 0, 0, 2, 10, 20], [1, 0, 0, 1, 5, 5]);
  equal(m, [2, 0, 0, 2, 20, 30]);
  assert(isWhiteColor("#ffffff") && isWhiteColor([1, 1, 1]) && isWhiteColor([0, 0, 0, 0]));
  assert(!isWhiteColor("#000000") && !isWhiteColor([0, 0, 0]));

  // Exact circle at (100, 80) radius 5mm sampled at 16 points
  const pts = Array.from({ length: 16 }, (_, i) => {
    const a = (2 * Math.PI * i) / 16;
    return [100 + 5 * Math.cos(a), 80 + 5 * Math.sin(a)];
  });
  const fit = fitCircle(pts);
  assert(fit && Math.abs(fit.cxMm - 100) < 0.01 && Math.abs(fit.cyMm - 80) < 0.01 && Math.abs(fit.radiusMm - 5) < 0.01, "exact Kasa circle fit");
  assert(fit.errRatio < 0.001, "zero fitting error on ideal circle");

  // Cluster short SHX text strokes near (50, 50)
  const shxStrokes = [
    { x1: 50, y1: 50, x2: 50, y2: 53, lengthMm: 3 },
    { x1: 50, y1: 53, x2: 52, y2: 53, lengthMm: 2 },
    { x1: 53, y1: 50, x2: 53, y2: 53, lengthMm: 3 },
    { x1: 53, y1: 50, x2: 55, y2: 53, lengthMm: 3.6 },
  ];
  const clusters = clusterShxStrokes(shxStrokes, { gapMm: 4.5, pageWidthMm: 420, pageHeightMm: 297 });
  equal(clusters.length, 1, "clustered 4 SHX strokes into 1 ROI");
  assert(clusters[0].needsLocalOcr === true);
});

test("PR-4.1 Tier 1: PDF.js Vector-First drops white bg rect, transforms CTM to mm, fits balloon circles & reads PDFSHX", async () => {
  // White background rect (0..600 x 0..400), thick pipe centerline (2.4pt width), thin dim line (0.5pt),
  // dashed continuation line, and a 16-sided weld balloon circle of radius 14pt (~4.94mm) at (200, 150)pt
  const stream = [
    "q",
    "1 1 1 rg 0 0 600 400 re f", // white background rectangle -> must be dropped
    "0 0 0 RG 2.4 w 80 120 m 260 120 l S", // thick pipe run (180 pt = 63.5 mm)
    "0.5 w 80 140 m 260 140 l S", // thin dimension line
    "[4 2] 0 d 0.6 w 260 120 m 340 120 l S", // dashed continuation line
    "[] 0 d 0.7 w " + circlePolyPdf(200, 150, 14, 16), // weld balloon circle (r = 14pt = 4.939mm)
    "Q",
  ].join("\n");

  const pdfBytes = makeSyntheticPdf({
    stream,
    annotations: [
      { rect: [190, 142, 210, 158], contents: "W1", title: "AutoCAD SHX Text" },
      { rect: [150, 145, 195, 158], contents: "1500", title: "AutoCAD SHX Text" },
    ],
  });

  const res = await extractVectorPdf(pdfBytes, { pageNumber: 1 });
  equal(res.tierDecision, "TIER_1_VECTOR_COMPLETE", "vector + PDFSHX completes Tier 1 without OCR");
  equal(res.stats.whiteRectsDropped, 1, "white background rectangle dropped");
  assert(res.pipeSegments.length >= 1, "thick pipe centerline extracted");
  const expectedLenMm = 180 * PT_TO_MM;
  assert(Math.abs(res.pipeSegments[0].lengthMm - expectedLenMm) < 0.05, `exact mm length (${res.pipeSegments[0].lengthMm} vs ${expectedLenMm})`);
  equal(res.dashedLines.length, 1, "dashed line separated");
  equal(res.circles.length, 1, "weld balloon circle fitted");
  assert(res.circles[0].isWeldBalloon === true);
  assert(Math.abs(res.circles[0].radiusMm - 14 * PT_TO_MM) < 0.1, "exact balloon radius in mm");
  equal(res.pdfShxTexts.length, 2, "AutoCAD PDFSHX comments read without OCR");
  equal(res.shxTextClusters.length, 0, "no SHX OCR ROI needed when PDFSHX exists");
});

test("PR-4.1 Tier 1: exploded .SHX CAD PDF without PDFSHX clusters only text ROIs while keeping pipe & circles", async () => {
  // Thick pipe line + weld balloon + 4 short thin strokes forming an exploded SHX text label at (100..116, 200..210)pt
  const stream = [
    "q",
    "2.5 w 60 100 m 300 100 l S",
    "0.7 w " + circlePolyPdf(180, 130, 12, 16),
    "0.3 w 100 200 m 100 208 l S",
    "0.3 w 100 208 m 106 208 l S",
    "0.3 w 108 200 m 108 208 l S",
    "0.3 w 108 204 m 114 204 l S",
    "Q",
  ].join("\n");

  const pdfBytes = makeSyntheticPdf({ stream });
  const res = await extractVectorPdf(pdfBytes, { pageNumber: 1 });
  equal(res.tierDecision, "TIER_1_VECTOR_SHX_OCR_ROI");
  equal(res.pipeSegments.length, 1, "pipe vector preserved");
  equal(res.circles.length, 1, "weld circle preserved");
  equal(res.shxTextClusters.length, 1, "exploded SHX strokes grouped into single tight ROI for local OCR");
});

await run();
