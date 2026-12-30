#!/usr/bin/env node
/**
 * Wave 4 PR-4.2 — Tier 2 Raster Geometric Vision (LSD + Skeleton + Touchpoint + Perspective Deskew)
 * and RapidOCR ONNX CPU (Apache 2.0) + Structured BOM Extraction.
 */
import { test, run, assert, equal } from "./harness.mjs";
import {
  cropWhiteMargins,
  detectSheetZones,
  medianFilter3x3,
  detectLineSegmentsLsd,
  extractPipeCenterlineSkeleton,
  resolveDimensionTouchpoints,
  perspectiveDeskewPatch,
  cropBalloonInner,
  extractBomTable,
  cosineSquared,
} from "../../lib/piping/raster-geometry.mjs";
import { probeRapidOcr, runRapidOcr, normalizeOcrDecimal } from "../../lib/piping/rapidocr-client.mjs";

function makeCanvas(w, h, fill = 255) {
  const g = new Uint8Array(w * h);
  g.fill(fill);
  return g;
}

function drawLine(g, w, h, x0, y0, x1, y1, thickness = 1, val = 10) {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2));
  const r = Math.floor(thickness / 2);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const cx = Math.round(x0 + (x1 - x0) * t);
    const cy = Math.round(y0 + (y1 - y0) * t);
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const px = cx + dx, py = cy + dy;
        if (px >= 0 && px < w && py >= 0 && py < h) g[py * w + px] = val;
      }
    }
  }
}

test("PR-4.2 Tier 2: white-margin cropping, sheet zoning (Title Block / BOM / Graphics) and 3x3 median denoising", () => {
  const w = 120, h = 80;
  const g = makeCanvas(w, h, 255);
  // Draw sheet frame inside margins [10..109, 10..69]
  drawLine(g, w, h, 10, 10, 109, 10, 1, 0);
  drawLine(g, w, h, 10, 69, 109, 69, 1, 0);
  drawLine(g, w, h, 10, 10, 10, 69, 1, 0);
  drawLine(g, w, h, 109, 10, 109, 69, 1, 0);
  // Vertical BOM separator at x=85 (inside cropped width 100 -> x=75)
  drawLine(g, w, h, 85, 10, 85, 69, 1, 0);
  // Horizontal title block separator at y=58 (inside cropped height 60 -> y=48)
  drawLine(g, w, h, 85, 58, 109, 58, 1, 0);

  const cropped = cropWhiteMargins(g, w, h, { pad: 0 });
  equal([cropped.width, cropped.height], [100, 60], "cropped exact white margins");
  const zones = detectSheetZones(cropped.gray, cropped.width, cropped.height);
  equal(zones.splitX, 75, "detected BOM/graphics vertical separator");
  equal(zones.titleTopY, 48, "detected title block horizontal separator");
  assert(zones.bomTable.x === 75 && zones.titleBlock.y === 48);

  // Inject salt-and-pepper noise pixel in middle of white background & verify 3x3 median removes it
  const noisy = makeCanvas(20, 20, 255);
  noisy[10 * 20 + 10] = 0;
  const clean = medianFilter3x3(noisy, 20, 20);
  equal(clean[10 * 20 + 10], 255, "median filter eliminates isolated impulse noise");
});

test("PR-4.2 Tier 2: LSD line detection + thickness morphology + text masking + Zhang-Suen 1px skeleton", () => {
  const w = 100, h = 80;
  const g = makeCanvas(w, h, 255);
  // Thick 5px pipe L-bend: (15, 40) -> (75, 40) -> (75, 15)
  drawLine(g, w, h, 15, 40, 75, 40, 5, 0);
  drawLine(g, w, h, 75, 40, 75, 15, 5, 0);
  // Thin 1px dimension line above pipe (should be removed by thickness morphology)
  drawLine(g, w, h, 15, 25, 60, 25, 1, 0);
  // Text blob sitting near pipe (to be masked out)
  drawLine(g, w, h, 35, 55, 50, 55, 5, 0);

  const segs = detectLineSegmentsLsd(g, w, h, { minLengthPx: 12 });
  assert(segs.length >= 2, `LSD detected pipe edges (${segs.length})`);
  assert(segs.some((s) => Math.abs(s.angleDeg) < 5 || Math.abs(Math.abs(s.angleDeg) - 180) < 5), "horizontal pipe run found");
  assert(segs.some((s) => Math.abs(Math.abs(s.angleDeg) - 90) < 5), "vertical pipe run found");

  const skel = extractPipeCenterlineSkeleton(g, w, h, {
    textBoxes: [{ x: 32, y: 50, width: 22, height: 12 }],
    minStrokeRadius: 1,
  });
  assert(skel.pixelCount >= 60 && skel.pixelCount <= 110, `1-pixel centerline skeleton count (${skel.pixelCount})`);
  assert(skel.endpoints.length >= 2, "skeleton preserves L-bend endpoints");
  // Masked text area must have zero skeleton pixels
  let maskedHits = 0;
  for (let y = 50; y <= 62; y++) for (let x = 32; x <= 54; x++) if (skel.skeleton[y * w + x]) maskedHits++;
  equal(maskedHits, 0, "masked text region contributes zero skeleton spurs");
});

test("PR-4.2 Tier 2: Touchpoint Resolution solves Junction-Proximity Trap (Type 1 vs Type 2, no fixed scale)", () => {
  // Horizontal pipe A: (100,200) -> (400,200). Vertical pipe B: (100,200) -> (100,50).
  // Dimension D1 ("1500") is at (118, 170) -> physically closer to pipe B (dist=18px) than pipe A (dist=30px)!
  // Classic Junction-Proximity Trap! Yet D1 is horizontal (cos^2=1 with A, cos^2=0 with B) + witness lines hit A's endpoints!
  const pipes = [
    { id: "PIPE-A", x1: 100, y1: 200, x2: 400, y2: 200 },
    { id: "PIPE-B", x1: 100, y1: 200, x2: 100, y2: 50 },
    { id: "PUP-C", x1: 400, y1: 200, x2: 425, y2: 200 },
  ];
  const thinLines = [
    // Witness lines for PIPE-A
    { x1: 100, y1: 200, x2: 100, y2: 165 },
    { x1: 400, y1: 200, x2: 400, y2: 165 },
    // Angled leader line from callout (460, 150) pointing straight onto PUP-C at (412, 200)
    { x1: 460, y1: 150, x2: 412, y2: 200 },
  ];
  const dims = [
    { id: "D1", cx: 118, cy: 170, angleDeg: 0, valueMm: 1500, rawText: "1500" },
    { id: "D2", cx: 462, cy: 148, angleDeg: 0, valueMm: 250, rawText: "250" },
  ];

  equal(cosineSquared(1, 0, 1, 0), 1);
  equal(cosineSquared(1, 0, 0, 1), 0);

  const resolved = resolveDimensionTouchpoints(dims, pipes, thinLines);
  equal(resolved.length, 2);
  equal(resolved[0].pipeId, "PIPE-A", "cos^2 + witness lines beat closer perpendicular junction PIPE-B");
  equal(resolved[0].dimensionType, "TYPE_1_DIRECT");
  equal(resolved[0].witnessHits, 2);
  equal(resolved[1].pipeId, "PUP-C", "angled leader resolves Type 2 callout onto short pup piece");
  equal(resolved[1].dimensionType, "TYPE_2_LEADER");
});

test("PR-4.2 Tier 2: ±30° perspective deskew aligns rotated bar horizontally & balloon crop preserves decimal dot", () => {
  // Draw a 30-degree slanted dark bar centered at (50, 50)
  const w = 100, h = 100;
  const g = makeCanvas(w, h, 255);
  const rad = (30 * Math.PI) / 180;
  const ux = Math.cos(rad), uy = Math.sin(rad);
  const vx = -uy, vy = ux;
  drawLine(g, w, h, 50 - 20 * ux, 50 - 20 * uy, 50 + 20 * ux, 50 + 20 * uy, 3, 0);

  const hw = 24, hh = 8;
  const quad = [
    [50 - hw * ux - hh * vx, 50 - hw * uy - hh * vy],
    [50 + hw * ux - hh * vx, 50 + hw * uy - hh * vy],
    [50 + hw * ux + hh * vx, 50 + hw * uy + hh * vy],
    [50 - hw * ux + hh * vx, 50 - hw * uy + hh * vy],
  ];
  const deskewed = perspectiveDeskewPatch(g, w, h, quad, { outW: 48, outH: 16 });
  // After deskew, center row (y=7..8) should be dark while top/bottom rows (y=0, y=15) remain white
  const midInk = deskewed.gray[8 * 48 + 24];
  const topInk = deskewed.gray[0 * 48 + 24];
  assert(midInk < 80 && topInk > 220, `deskewed 30° stroke is horizontal (mid=${midInk}, top=${topInk})`);

  // Balloon circle at (50,50) r=18 with dark border ring and interior decimal dot at (50, 54)
  const bgImg = makeCanvas(100, 100, 255);
  for (let a = 0; a < 360; a++) {
    const x = Math.round(50 + 18 * Math.cos((a * Math.PI) / 180));
    const y = Math.round(50 + 18 * Math.sin((a * Math.PI) / 180));
    bgImg[y * 100 + x] = 0;
  }
  bgImg[54 * 100 + 50] = 0; // decimal dot inside balloon
  const crop = cropBalloonInner(bgImg, 100, 100, { cx: 50, cy: 50, radius: 18 });
  // Border ring at radius 18 is removed, interior decimal dot at (50,54) is preserved!
  const dotX = 50 - crop.bbox[0];
  const dotY = 54 - crop.bbox[1];
  equal(crop.gray[dotY * crop.width + dotX], 0, "interior decimal dot preserved after balloon border strip");
  equal(crop.gray[0], 255, "outer corner masked white");
});

test("PR-4.2 Tier 2: RapidOCR client (Apache 2.0) decimal normalization, fallback metadata & structured BOM extraction", async () => {
  equal(normalizeOcrDecimal("3.5").numeric, 3.5);
  equal(normalizeOcrDecimal("3.5").hasDecimal, true);
  equal(normalizeOcrDecimal("3,5 M").numeric, 3.5, "repairs comma-decimal confusion without dropping dot");
  assert(normalizeOcrDecimal("3.5").numeric !== 35);

  const probe = await probeRapidOcr();
  equal(probe.license, "Apache-2.0");

  const ocrRes = await runRapidOcr({
    fallbackItems: [
      { text: "PT", bbox: [760, 10, 780, 24], confidence: 0.99 },
      { text: "DESCRIPTION", bbox: [790, 10, 900, 24], confidence: 0.99 },
      { text: "SIZE", bbox: [920, 10, 950, 24], confidence: 0.99 },
      { text: "CODE", bbox: [960, 10, 1015, 24], confidence: 0.99 },
      { text: "QTY", bbox: [1030, 10, 1065, 24], confidence: 0.99 },
      { text: "1", bbox: [760, 40, 780, 56], confidence: 0.98 },
      { text: "PIPE S40 API 5L-B", bbox: [790, 40, 910, 56], confidence: 0.96 },
      { text: '6"', bbox: [920, 40, 945, 56], confidence: 0.97 },
      { text: "74.01.10.120", bbox: [955, 40, 1020, 56], confidence: 0.95 },
      { text: "3.5 M", bbox: [1030, 40, 1070, 56], confidence: 0.97 },
      { text: "2", bbox: [760, 70, 780, 86], confidence: 0.98 },
      { text: "ELBOW 90 LR A234-WPB", bbox: [790, 70, 910, 86], confidence: 0.95 },
      { text: '6"', bbox: [920, 70, 945, 86], confidence: 0.98 },
      { text: "74.20.15.006", bbox: [955, 70, 1020, 86], confidence: 0.94 },
      { text: "2 EA", bbox: [1030, 70, 1065, 86], confidence: 0.99 },
    ],
  });
  assert(ocrRes.metadata.ocrEngine && ocrRes.metadata.license === "Apache-2.0", "transparent engine metadata reported");

  const bom = extractBomTable(ocrRes.items, { x: 740, y: 0, width: 350, height: 300 });
  equal(bom.length, 2, "extracted 2 structured BOM rows excluding header");
  equal([bom[0].pt, bom[0].sizeNps, bom[0].mescCode, bom[0].qty, bom[0].uom], [1, '6"', "74.01.10.120", 3.5, "M"]);
  equal([bom[1].pt, bom[1].sizeNps, bom[1].mescCode, bom[1].qty, bom[1].uom], [2, '6"', "74.20.15.006", 2, "EA"]);
});

await run();
