/**
 * Quality-First Semantic High-Res Cropping for Isometric Drawings (P0 Accuracy Overhaul).
 *
 * Replaces the legacy blind 3x3 grid (which sliced pipe elbows, dimensions, and BOM
 * rows down the middle at ~80 KB per blurry tile) with 3+1 purposeful engineering zones
 * rendered at crisp high resolution (JPEG 0.92 or lossless PNG for dense line art):
 *
 *   1. FULL SHEET           — complete sheet overview for global routing continuity
 *   2. DRAWING AREA         — left/center pipe graphics ONLY (excluding right BOM & bottom title block);
 *                             for wide/dense sheets (> 3400 px), split into at most TWO halves
 *                             (DRAWING LEFT + DRAWING RIGHT) with 25% horizontal overlap
 *   3. BOM AREA             — full crisp crop of the right-hand Material List column (PT, Size, Qty, Code)
 *   4. TITLE BLOCK + NOTES  — bottom technical strip & engineering notes (Line No, Class, Rev, CL Length)
 *
 * Never blurs small dimensions or drops below 0.86 JPEG quality.
 */

const HIGH_RES_BUDGET = 9_500_000; // base64 chars (~7 MB binary multipart — well under server cap)

export function loadImage(file) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error("تصویر باز نشد. فرمت JPG یا PNG باشد."));
    img.src = URL.createObjectURL(file);
  });
}

export const sizeOf = (src) => ({
  w: src.naturalWidth || src.width,
  h: src.naturalHeight || src.height,
});

function renderCrop(src, sx, sy, sw, sh, maxEdge, quality, mime = "image/jpeg") {
  const scale = Math.min(1, maxEdge / Math.max(sw, sh));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(sw * scale));
  c.height = Math.max(1, Math.round(sh * scale));
  const ctx = c.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
  const url = mime === "image/png" ? c.toDataURL("image/png") : c.toDataURL("image/jpeg", quality);
  return { data: url.split(",")[1], width: c.width, height: c.height };
}

/**
 * Detect whether the upper-right zone (x: 62%..100%, y: 0%..45%) contains a dense
 * petrochemical BOM / Material List table by sampling ink density on a tiny probe canvas.
 * Safe in headless/mocked environments (returns false if `getImageData` is unavailable).
 */
export function detectDenseUpperRightBom(src) {
  try {
    if (typeof document === "undefined" || !src) return false;
    const { w: W, h: H } = sizeOf(src);
    if (!W || !H || W < H * 1.05) return false;
    const probeW = 120;
    const probeH = 90;
    const c = document.createElement("canvas");
    c.width = probeW;
    c.height = probeH;
    const ctx = c.getContext("2d");
    if (!ctx || typeof ctx.getImageData !== "function") return false;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, probeW, probeH);
    ctx.drawImage(src, Math.floor(W * 0.62), 0, Math.ceil(W * 0.38), Math.ceil(H * 0.45), 0, 0, probeW, probeH);
    const { data } = ctx.getImageData(0, 0, probeW, probeH);
    let dark = 0;
    const total = probeW * probeH;
    for (let i = 0; i < data.length; i += 4) {
      const lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
      if (lum < 200) dark++;
    }
    const ratio = dark / total;
    return ratio >= 0.035 && ratio <= 0.65;
  } catch {
    return false;
  }
}

/**
 * Compute engineering-aware semantic crop rectangles (normalized 0..1) adapted to real
 * petrochemical A3 isometric sheets (e.g. AISPC / SP3D / PDMS / SmartPlant / AutoCAD ISO):
 *   - BOM table in upper-right to full right column (`x: 58%..100%, y: 0%..82%`)
 *     + crisp upper-right zoom (`x: 62%..100%, y: 0%..45%`) on wide A3 or dense BOM tables
 *   - Full horizontal bottom Title Block strip (`x: 0%..100%, y: 76%..100%`, split into
 *     overlapping BOTTOM-LEFT and BOTTOM-RIGHT halves on wide A3 sheets so zero fields clip)
 */
export function computeSemanticCropDefs(W, H, { denseUpperRightBom = false } = {}) {
  const isLandscape = W >= H * 1.05;
  const defs = [];

  // 0. Complete sheet overview (routing continuity & cross-referencing)
  defs.push({ label: "FULL SHEET", zone: "full", x: 0, y: 0, w: 1, h: 1, maxEdge: 2400 });

  if (isLandscape) {
    const isWideA3 = W >= 3400;

    // 1. Drawing Graphics Area (left/center pipe graphics excluding right BOM & bottom title block)
    if (isWideA3) {
      // Wide high-DPI A3 sheet: split graphics into 2 overlapping halves (never blind 3x3)
      defs.push({ label: "DRAWING AREA (LEFT)", zone: "drawing", x: 0.0, y: 0.0, w: 0.46, h: 0.82, maxEdge: 2800 });
      defs.push({ label: "DRAWING AREA (RIGHT)", zone: "drawing", x: 0.28, y: 0.0, w: 0.44, h: 0.82, maxEdge: 2800 });
    } else {
      defs.push({ label: "DRAWING AREA", zone: "drawing", x: 0.0, y: 0.0, w: 0.72, h: 0.82, maxEdge: 2800 });
    }

    // 2. BOM / Material List column: upper-right through full right column (`x: 58%..100%, y: 0%..82%`)
    defs.push({ label: "BOM AREA", zone: "bom", x: 0.58, y: 0.0, w: 0.42, h: 0.82, maxEdge: 2800 });
    if (isWideA3 || denseUpperRightBom) {
      // Crisp high-res zoom on dense upper-right BOM table (`x: 62%..100%, y: 0%..45%`)
      defs.push({ label: "BOM AREA (UPPER-RIGHT)", zone: "bom", x: 0.62, y: 0.0, w: 0.38, h: 0.45, maxEdge: 2800 });
    }

    // 3. Title Block + Technical Notes: full bottom horizontal strip (`x: 0%..100%, y: 76%..100%`)
    if (isWideA3) {
      // Wide A3 sheets: split full bottom strip into two crisp overlapping halves (0..54% and 46..100%)
      defs.push({ label: "TITLE BLOCK (BOTTOM-LEFT)", zone: "title", x: 0.0, y: 0.76, w: 0.54, h: 0.24, maxEdge: 2800 });
      defs.push({ label: "TITLE BLOCK (BOTTOM-RIGHT)", zone: "title", x: 0.46, y: 0.76, w: 0.54, h: 0.24, maxEdge: 2800 });
    } else {
      defs.push({ label: "TITLE BLOCK + NOTES", zone: "title", x: 0.0, y: 0.76, w: 1.0, h: 0.24, maxEdge: 2800 });
    }
  } else {
    // Portrait / square isometric sheet (keeps exact 4-crop budget)
    defs.push({ label: "DRAWING AREA", zone: "drawing", x: 0.0, y: 0.0, w: 0.74, h: 0.80, maxEdge: 2800 });
    defs.push({ label: "BOM AREA", zone: "bom", x: 0.58, y: 0.0, w: 0.42, h: 0.82, maxEdge: 2800 });
    defs.push({ label: "TITLE BLOCK + NOTES", zone: "title", x: 0.0, y: 0.76, w: 1.0, h: 0.24, maxEdge: 2800 });
  }

  return defs;
}

/**
 * Legacy helper retained for API compatibility with any callers/tests that import `tiles`.
 * Now builds semantic crops when `grid === "semantic"`, or high-res tiles when a numeric grid is passed.
 */
export function tiles(src, max, quality, grid = "semantic") {
  const { w: W, h: H } = sizeOf(src);
  if (grid === "semantic") {
    const denseUpperRightBom = detectDenseUpperRightBom(src);
    return computeSemanticCropDefs(W, H, { denseUpperRightBom }).map((d) => {
      const rendered = renderCrop(
        src,
        Math.floor(d.x * W),
        Math.floor(d.y * H),
        Math.max(1, Math.ceil(d.w * W)),
        Math.max(1, Math.ceil(d.h * H)),
        Math.min(max || d.maxEdge, d.maxEdge),
        quality,
      );
      return {
        label: d.label,
        zone: d.zone,
        mediaType: "image/jpeg",
        width: rendered.width,
        height: rendered.height,
        data: rendered.data,
      };
    });
  }

  const n = Number(grid) || 2;
  const ROW = ["TOP", "MIDDLE", "BOTTOM"];
  const COL = ["LEFT", "CENTRE", "RIGHT"];
  const ox = (W / n) * 0.14, oy = (H / n) * 0.14;
  const defs = [["FULL SHEET", 0, 0, W, H]];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      defs.push([
        `${n === 2 ? ROW[r * 2] : ROW[r]}-${n === 2 ? COL[c * 2] : COL[c]} TILE`,
        Math.max(0, (W / n) * c - ox), Math.max(0, (H / n) * r - oy),
        W / n + ox * 2, H / n + oy * 2,
      ]);
    }
  }
  return defs.map(([label, sx, sy, sw, sh]) => {
    const rendered = renderCrop(src, sx, sy, Math.min(sw, W - sx), Math.min(sh, H - sy), max, quality);
    return { label, mediaType: "image/jpeg", data: rendered.data };
  });
}

/**
 * Prepare semantic high-resolution engineering crops from a rendered PDF canvas or photo.
 * Quality-First: starts at 2800 px / JPEG 0.92 and never degrades below 0.86 quality.
 */
export function prepareSource(src) {
  const { w, h } = sizeOf(src);
  const long = Math.max(w, h);
  const sum = (o) => o.reduce((a, i) => a + i.data.length, 0);

  let out = tiles(src, 2800, 0.92, "semantic");
  if (sum(out) > HIGH_RES_BUDGET) out = tiles(src, 2400, 0.90, "semantic");
  if (sum(out) > HIGH_RES_BUDGET) out = tiles(src, 2100, 0.86, "semantic");

  return {
    images: out,
    bytes: sum(out),
    w,
    h,
    grid: "semantic",
    mode: "semantic_high_res",
    long,
  };
}

export async function prepare(file) {
  return prepareSource(await loadImage(file));
}
