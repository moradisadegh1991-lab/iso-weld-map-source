/**
 * Deterministic Set-of-Mark (SoM) Grounding & Targeted ROI Cropper (`lib/piping/som-grounding.mjs`).
 *
 * Bridges Tier 1 (PDF.js CAD vector paths, circles, PDFSHX/.SHX clusters) + Tier 2
 * (RapidOCR ONNX / LSD centerline junctions) into clean, numbered Set-of-Mark anchor
 * tags (`J1`, `J2`, ...) stamped onto the `DRAWING AREA` crop BEFORE Stage 2 Vision AI.
 *
 * Also crops high-res ROI boxes (`[ymin, xmin, ymax, xmax]` in 0..1000) for Stage 3
 * targeted Auto-Repair when mathematical checks pinpoint a specific mismatch.
 */
import { spawn } from "node:child_process";
import path from "node:path";

const round3 = (n) => Math.round(n * 1000) / 1000;

/**
 * Synthesize deduplicated Set-of-Mark junction/fitting anchors (`J1..Jn`) in normalized
 * full-sheet `(xNorm, yNorm)` coordinates strictly within the drawing graphics region
 * (`x: 0.02..0.72, y: 0.03..0.80`) from Tier 1 vector paths/circles and optional Tier 2 hints.
 */
export function buildSomAnchors({ vector = null, ocrItems = [], pageWidth = 1000, pageHeight = 700, maxAnchors = 28 } = {}) {
  const candidates = [];

  // 1. High-priority: Tier 1 vector pipe segment vertices & junctions (degree >= 2 or sharp bends)
  if (vector?.pipeSegments?.length && vector?.pageWidthMm > 0 && vector?.pageHeightMm > 0) {
    const wMm = vector.pageWidthMm;
    const hMm = vector.pageHeightMm;
    const grid = new Map();
    const cellMm = 3.5;

    const addPt = (xMm, yMm, segIdx) => {
      const xNorm = xMm / wMm;
      const yNorm = 1 - (yMm / hMm); // PDF bottom-left -> image top-left
      if (xNorm < 0.03 || xNorm > 0.70 || yNorm < 0.04 || yNorm > 0.78) return;
      const gx = Math.round(xMm / cellMm);
      const gy = Math.round(yMm / cellMm);
      const key = `${gx}:${gy}`;
      let bucket = grid.get(key);
      if (!bucket) {
        bucket = { sumX: 0, sumY: 0, count: 0, segs: new Set() };
        grid.set(key, bucket);
      }
      bucket.sumX += xNorm;
      bucket.sumY += yNorm;
      bucket.count++;
      bucket.segs.add(segIdx);
    };

    vector.pipeSegments.slice(0, 600).forEach((s, idx) => {
      addPt(s.x1Mm ?? s.x1 ?? 0, s.y1Mm ?? s.y1 ?? 0, idx);
      addPt(s.x2Mm ?? s.x2 ?? 0, s.y2Mm ?? s.y2 ?? 0, idx);
    });

    for (const b of grid.values()) {
      if (b.segs.size >= 2) {
        candidates.push({
          xNorm: round3(b.sumX / b.count),
          yNorm: round3(b.sumY / b.count),
          kindHint: b.segs.size >= 3 ? "tee_or_branch" : "junction_or_elbow",
          score: b.segs.size * 10,
          source: "tier1_vector",
        });
      }
    }

    // Also include fitted vector circles (weld balloons / instrument tags / flanges)
    for (const c of (vector.circles || []).slice(0, 40)) {
      const xNorm = (c.cxMm || 0) / wMm;
      const yNorm = 1 - ((c.cyMm || 0) / hMm);
      if (xNorm >= 0.03 && xNorm <= 0.70 && yNorm >= 0.04 && yNorm <= 0.78) {
        candidates.push({
          xNorm: round3(xNorm),
          yNorm: round3(yNorm),
          kindHint: "circle_marker",
          score: 12,
          source: "tier1_circle",
        });
      }
    }
  }

  // 2. Supplement with Tier 2 OCR coordinate/continuation callouts (E / N / EL / CONT.)
  if (Array.isArray(ocrItems) && ocrItems.length && pageWidth > 0 && pageHeight > 0) {
    for (const it of ocrItems) {
      const txt = String(it?.text || "").trim();
      if (!/^(?:E|N|EL)[\s.+-]*\d{3,}|CONT\.|FLG|TEE|ELB|VALVE|W-?\d+/i.test(txt)) continue;
      if (!Array.isArray(it.bbox) || it.bbox.length < 4) continue;
      const cx = ((Number(it.bbox[0]) + Number(it.bbox[2])) / 2) / pageWidth;
      const cy = ((Number(it.bbox[1]) + Number(it.bbox[3])) / 2) / pageHeight;
      if (cx >= 0.03 && cx <= 0.70 && cy >= 0.04 && cy <= 0.78) {
        candidates.push({
          xNorm: round3(cx),
          yNorm: round3(cy),
          kindHint: /CONT/i.test(txt) ? "tie-in" : "callout",
          textHint: txt.slice(0, 32),
          score: 8,
          source: "tier2_ocr",
        });
      }
    }
  }

  // Non-maximum suppression: keep anchors at least 0.045 normalized distance apart
  candidates.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const cand of candidates) {
    if (kept.length >= maxAnchors) break;
    if (kept.some((k) => Math.hypot(k.xNorm - cand.xNorm, k.yNorm - cand.yNorm) < 0.045)) continue;
    kept.push(cand);
  }

  // Order deterministically top-left -> bottom-right and assign stable J1..Jn IDs
  kept.sort((a, b) => Math.round(a.yNorm * 20) - Math.round(b.yNorm * 20) || a.xNorm - b.xNorm);
  return kept.map((a, idx) => ({
    anchorId: `J${idx + 1}`,
    xNorm: a.xNorm,
    yNorm: a.yNorm,
    kindHint: a.kindHint,
    textHint: a.textHint || null,
    source: a.source,
    badge: "HIGH",
  }));
}

function runSomPython(buf, args) {
  return new Promise((resolve) => {
    try {
      const script = path.join(process.cwd(), "tools/som-overlay.py");
      const child = spawn("python3", ["-I", script, ...args], { stdio: ["pipe", "pipe", "pipe"] });
      const chunks = [];
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          try { child.kill("SIGTERM"); } catch { /* ignore */ }
          resolve(null);
        }
      }, 10_000);
      child.stdout.on("data", (c) => chunks.push(c));
      child.on("error", () => { if (!done) { done = true; clearTimeout(timer); resolve(null); } });
      child.on("close", (code) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(code === 0 && chunks.length ? Buffer.concat(chunks) : null);
      });
      child.stdin.end(buf);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Overlay Set-of-Mark (`J1..Jn`) tags onto `DRAWING AREA` crops (remapping full-sheet
 * normalized anchor coordinates into each crop's local `cropRect`).
 */
export async function overlaySomOnDrawingImages(images = [], anchors = []) {
  if (!Array.isArray(images) || !images.length || !Array.isArray(anchors) || !anchors.length) {
    return { images, overlaidCount: 0 };
  }
  const out = [];
  let overlaidCount = 0;
  for (const im of images) {
    const isDrawing = /DRAWING/i.test(im?.label || "");
    if (!isDrawing || !im?.data) {
      out.push(im);
      continue;
    }
    const rect = im.cropRect || (
      /LEFT/i.test(im.label || "") ? { x: 0, y: 0, w: 0.46, h: 0.82 }
        : /RIGHT/i.test(im.label || "") ? { x: 0.28, y: 0, w: 0.44, h: 0.82 }
          : { x: 0, y: 0, w: 0.72, h: 0.82 }
    );
    const localAnchors = anchors
      .map((a) => ({
        anchorId: a.anchorId,
        xNorm: (a.xNorm - rect.x) / rect.w,
        yNorm: (a.yNorm - rect.y) / rect.h,
      }))
      .filter((a) => a.xNorm >= 0.01 && a.xNorm <= 0.99 && a.yNorm >= 0.01 && a.yNorm <= 0.99);

    if (!localAnchors.length) {
      out.push(im);
      continue;
    }

    const fmt = (im.mediaType || "").includes("png") ? "PNG" : "JPEG";
    const stamped = await runSomPython(Buffer.from(im.data, "base64"), [
      "--mode", "som",
      "--anchors", JSON.stringify(localAnchors),
      "--format", fmt,
    ]);
    if (stamped && stamped.length > 0) {
      overlaidCount++;
      out.push({
        ...im,
        label: `${im.label} [SoM ${localAnchors.length}]`,
        data: stamped.toString("base64"),
      });
    } else {
      out.push(im);
    }
  }
  return { images: out, overlaidCount };
}

/**
 * Crop a zoomed high-res ROI from FULL SHEET around a normalized `[ymin, xmin, ymax, xmax]` (0..1000)
 * evidenceBox for Stage 3 targeted Auto-Repair.
 */
export async function cropEvidenceRoi(fullSheetImage, evidenceBox, label = "REPAIR ROI") {
  if (!fullSheetImage?.data || !Array.isArray(evidenceBox) || evidenceBox.length !== 4) return null;
  const fmt = (fullSheetImage.mediaType || "").includes("png") ? "PNG" : "JPEG";
  const cropped = await runSomPython(Buffer.from(fullSheetImage.data, "base64"), [
    "--mode", "roi",
    "--box", JSON.stringify(evidenceBox),
    "--format", fmt,
  ]);
  if (!cropped || cropped.length === 0) return null;
  return {
    label,
    mediaType: fullSheetImage.mediaType || "image/jpeg",
    data: cropped.toString("base64"),
  };
}
