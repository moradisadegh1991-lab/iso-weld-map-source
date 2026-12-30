/**
 * Tier 2 — Deterministic Geometric Computer Vision for Scanned Raster Isometrics (PR-4.2).
 *
 * Pure JS (MIT/Apache-2.0 ecosystem, zero AGPL, zero fixed pixel-to-mm assumption).
 * Implements:
 *   1. White-margin auto-cropping & automatic sheet zoning (Title Block, BOM Table, Central Graphics)
 *   2. 3x3 Median Filter denoising for noisy scans
 *   3. Gradient-based LSD (Line Segment Detector) replacing HoughLinesP
 *   4. Thickness-based morphology + text masking + Zhang-Suen 1-pixel centerline skeletonization
 *   5. Dimension Touchpoint Resolution (Type 1 direct w/ witness lines vs Type 2 leader callout)
 *      with cosine-squared directional alignment scoring (eliminates the Junction-Proximity Trap)
 *   6. Perspective Deskew (4-point homography) for ±30° rotated isometric text
 *   7. Weld balloon inner cropping (preserves single digits & decimal points like "3.5")
 *   8. Structured BOM table cell extraction (row/col, NPS, MESC code, qty/length + bbox)
 */

const round3 = (n) => Math.round(n * 1000) / 1000;
const round2 = (n) => Math.round(n * 100) / 100;

/** 1. Crop surrounding white borders from a grayscale image (Uint8Array length w*h). */
export function cropWhiteMargins(gray, width, height, { whiteThreshold = 245, pad = 2 } = {}) {
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (gray[row + x] < whiteThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    return { gray: new Uint8Array(gray), width, height, offset: { x: 0, y: 0 } };
  }
  const x0 = Math.max(0, minX - pad);
  const y0 = Math.max(0, minY - pad);
  const x1 = Math.min(width - 1, maxX + pad);
  const y1 = Math.min(height - 1, maxY + pad);
  const nw = x1 - x0 + 1;
  const nh = y1 - y0 + 1;
  const out = new Uint8Array(nw * nh);
  for (let y = 0; y < nh; y++) {
    const srcStart = (y0 + y) * width + x0;
    out.set(gray.subarray(srcStart, srcStart + nw), y * nw);
  }
  return { gray: out, width: nw, height: nh, offset: { x: x0, y: y0 } };
}

/**
 * 2. Automatic Sheet Zoning (ISO standard layout):
 *    - Title Block: bottom-right
 *    - BOM / MTO Table: right column above title block
 *    - Central Graphics: remaining main drawing canvas
 * Refines the vertical split line using vertical ink projection in x ∈ [0.65w..0.85w]
 * and title-block top line using horizontal ink projection in y ∈ [0.72h..0.90h].
 */
export function detectSheetZones(gray, width, height, { inkThreshold = 180 } = {}) {
  let bestSplitX = Math.round(width * 0.74);
  let maxVertInk = -1;
  const xStart = Math.max(1, Math.floor(width * 0.65));
  const xEnd = Math.min(width - 2, Math.floor(width * 0.85));
  for (let x = xStart; x <= xEnd; x++) {
    let count = 0;
    for (let y = 0; y < height; y++) {
      if (gray[y * width + x] < inkThreshold) count++;
    }
    if (count > maxVertInk) {
      maxVertInk = count;
      bestSplitX = x;
    }
  }
  // Only adopt detected vertical separator if it has strong continuous rule ink (>40% of height)
  const splitX = maxVertInk >= height * 0.4 ? bestSplitX : Math.round(width * 0.74);

  let bestTitleY = Math.round(height * 0.80);
  let maxHorizInk = -1;
  const yStart = Math.max(1, Math.floor(height * 0.70));
  const yEnd = Math.min(height - 2, Math.floor(height * 0.90));
  const rightSpan = Math.max(1, width - splitX);
  for (let y = yStart; y <= yEnd; y++) {
    let count = 0;
    const row = y * width;
    for (let x = splitX; x < width; x++) {
      if (gray[row + x] < inkThreshold) count++;
    }
    if (count > maxHorizInk) {
      maxHorizInk = count;
      bestTitleY = y;
    }
  }
  const titleTopY = maxHorizInk >= rightSpan * 0.45 ? bestTitleY : Math.round(height * 0.80);

  return {
    graphics: { x: 0, y: 0, width: splitX, height },
    bomTable: { x: splitX, y: 0, width: width - splitX, height: titleTopY },
    titleBlock: { x: splitX, y: titleTopY, width: width - splitX, height: height - titleTopY },
    splitX,
    titleTopY,
  };
}

/** 3. 3x3 Median Filter for salt-and-pepper noise removal on scanned blueprints. */
export function medianFilter3x3(gray, width, height) {
  const out = new Uint8Array(gray.length);
  out.set(gray);
  const win = new Uint8Array(9);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      let k = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const row = (y + dy) * width;
        for (let dx = -1; dx <= 1; dx++) {
          win[k++] = gray[row + x + dx];
        }
      }
      // Partial insertion sort for 9 elements -> median at index 4
      for (let i = 1; i < 9; i++) {
        const v = win[i];
        let j = i - 1;
        while (j >= 0 && win[j] > v) { win[j + 1] = win[j]; j--; }
        win[j + 1] = v;
      }
      out[y * width + x] = win[4];
    }
  }
  return out;
}

/**
 * 4. Gradient-based LSD (Line Segment Detector) replacing HoughLinesP.
 * Groups pixels with consistent level-line angle (|Δθ| <= angleTolDeg) into support regions,
 * fits principal axis via 2D inertia tensor, and returns sub-pixel segments with density & width.
 */
export function detectLineSegmentsLsd(gray, width, height, {
  gradThreshold = 25,
  angleTolDeg = 22.5,
  minLengthPx = 10,
  minDensity = 0.25,
} = {}) {
  const n = width * height;
  const mag = new Float32Array(n);
  const ang = new Float32Array(n); // level-line angle (perpendicular to gradient)
  const used = new Uint8Array(n);
  const tolRad = (angleTolDeg * Math.PI) / 180;

  // 2x2 finite difference gradient (standard LSD kernel)
  const candidates = [];
  for (let y = 0; y < height - 1; y++) {
    const r0 = y * width;
    const r1 = (y + 1) * width;
    for (let x = 0; x < width - 1; x++) {
      const a = gray[r0 + x], b = gray[r0 + x + 1];
      const c = gray[r1 + x], d = gray[r1 + x + 1];
      const gx = ((b + d) - (a + c)) * 0.5;
      const gy = ((c + d) - (a + b)) * 0.5;
      const m = Math.hypot(gx, gy);
      const idx = r0 + x;
      mag[idx] = m;
      if (m >= gradThreshold) {
        // Level-line angle = atan2(gx, -gy)
        ang[idx] = Math.atan2(gx, -gy);
        candidates.push(idx);
      } else {
        used[idx] = 1;
      }
    }
  }

  // Sort high-gradient seeds first (standard LSD pseudo-ordering)
  candidates.sort((i, j) => mag[j] - mag[i]);

  const angleDiff = (a, b) => {
    let d = Math.abs(a - b);
    if (d > Math.PI) d = 2 * Math.PI - d;
    if (d > Math.PI / 2) d = Math.PI - d; // undirected line orientation
    return d;
  };

  const segments = [];
  for (const seed of candidates) {
    if (used[seed]) continue;
    used[seed] = 1;
    const queue = [seed];
    const pts = [];
    let sx = Math.cos(2 * ang[seed]);
    let sy = Math.sin(2 * ang[seed]);
    let regAngle = ang[seed];

    while (queue.length) {
      const cur = queue.pop();
      const cx = cur % width;
      const cy = (cur - cx) / width;
      pts.push([cx + 0.5, cy + 0.5, mag[cur]]);

      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= height - 1) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= width - 1) continue;
          const nIdx = ny * width + nx;
          if (used[nIdx]) continue;
          if (angleDiff(ang[nIdx], regAngle) <= tolRad) {
            used[nIdx] = 1;
            queue.push(nIdx);
            sx += Math.cos(2 * ang[nIdx]);
            sy += Math.sin(2 * ang[nIdx]);
            regAngle = 0.5 * Math.atan2(sy, sx);
          }
        }
      }
    }

    if (pts.length < minLengthPx) continue;

    // Weighted centroid & principal axis (inertia tensor)
    let sumW = 0, mx = 0, my = 0;
    for (const [x, y, w] of pts) { sumW += w; mx += x * w; my += y * w; }
    mx /= sumW; my /= sumW;

    let mxx = 0, myy = 0, mxy = 0;
    for (const [x, y, w] of pts) {
      const dx = x - mx, dy = y - my;
      mxx += w * dx * dx;
      myy += w * dy * dy;
      mxy += w * dx * dy;
    }
    const theta = 0.5 * Math.atan2(2 * mxy, mxx - myy);
    const ux = Math.cos(theta), uy = Math.sin(theta);
    const vx = -uy, vy = ux;

    let minL = Infinity, maxL = -Infinity, minW = Infinity, maxW = -Infinity;
    for (const [x, y] of pts) {
      const dx = x - mx, dy = y - my;
      const projL = dx * ux + dy * uy;
      const projW = dx * vx + dy * vy;
      if (projL < minL) minL = projL;
      if (projL > maxL) maxL = projL;
      if (projW < minW) minW = projW;
      if (projW > maxW) maxW = projW;
    }

    const length = maxL - minL;
    const rectW = Math.max(1, maxW - minW);
    if (length < minLengthPx) continue;
    const density = pts.length / (length * rectW);
    if (density < minDensity) continue;

    const x1 = mx + minL * ux;
    const y1 = my + minL * uy;
    const x2 = mx + maxL * ux;
    const y2 = my + maxL * uy;
    segments.push({
      x1: round2(x1),
      y1: round2(y1),
      x2: round2(x2),
      y2: round2(y2),
      lengthPx: round2(length),
      widthPx: round2(rectW),
      angleDeg: round2((Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI),
      density: round3(density),
      supportCount: pts.length,
    });
  }

  return segments.sort((a, b) => b.lengthPx - a.lengthPx);
}

/**
 * 5. Thickness-based morphology + Text Masking + Zhang-Suen 1-pixel Centerline Skeletonization.
 * Returns binary skeleton buffer, skeleton pixel count, endpoints, and junction nodes.
 */
export function extractPipeCenterlineSkeleton(gray, width, height, {
  inkThreshold = 160,
  textBoxes = [],
  minStrokeRadius = 1,
} = {}) {
  const bin = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) {
    bin[i] = gray[i] < inkThreshold ? 1 : 0;
  }

  // Mask out text boxes so OCR labels never corrupt pipe centerline skeleton
  for (const box of textBoxes || []) {
    const x0 = Math.max(0, Math.floor(box.x ?? box[0] ?? 0));
    const y0 = Math.max(0, Math.floor(box.y ?? box[1] ?? 0));
    const x1 = Math.min(width - 1, Math.ceil((box.width != null ? x0 + box.width : box[2]) ?? 0));
    const y1 = Math.min(height - 1, Math.ceil((box.height != null ? y0 + box.height : box[3]) ?? 0));
    for (let y = y0; y <= y1; y++) {
      const row = y * width;
      for (let x = x0; x <= x1; x++) bin[row + x] = 0;
    }
  }

  // Thickness-based morphological opening (erosion -> dilation) to drop thin 1px dimension lines
  let work = bin;
  if (minStrokeRadius >= 1) {
    const eroded = new Uint8Array(width * height);
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const idx = y * width + x;
        if (bin[idx] && bin[idx - 1] && bin[idx + 1] && bin[idx - width] && bin[idx + width]) {
          eroded[idx] = 1;
        }
      }
    }
    const dilated = new Uint8Array(width * height);
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const idx = y * width + x;
        if (eroded[idx] || eroded[idx - 1] || eroded[idx + 1] || eroded[idx - width] || eroded[idx + width]) {
          dilated[idx] = 1;
        }
      }
    }
    work = dilated;
  }

  // Zhang-Suen iterative thinning to exact 1-pixel centerline skeleton
  const skel = new Uint8Array(work);
  const toClear = [];
  let changed = true;
  let iter = 0;
  while (changed && iter < 60) {
    changed = false;
    iter++;
    for (let pass = 0; pass < 2; pass++) {
      toClear.length = 0;
      for (let y = 1; y < height - 1; y++) {
        const r = y * width;
        for (let x = 1; x < width - 1; x++) {
          const i = r + x;
          if (!skel[i]) continue;
          const p2 = skel[i - width];
          const p3 = skel[i - width + 1];
          const p4 = skel[i + 1];
          const p5 = skel[i + width + 1];
          const p6 = skel[i + width];
          const p7 = skel[i + width - 1];
          const p8 = skel[i - 1];
          const p9 = skel[i - width - 1];
          const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (B < 2 || B > 6) continue;
          const A = (p2 === 0 && p3 === 1 ? 1 : 0) + (p3 === 0 && p4 === 1 ? 1 : 0)
            + (p4 === 0 && p5 === 1 ? 1 : 0) + (p5 === 0 && p6 === 1 ? 1 : 0)
            + (p6 === 0 && p7 === 1 ? 1 : 0) + (p7 === 0 && p8 === 1 ? 1 : 0)
            + (p8 === 0 && p9 === 1 ? 1 : 0) + (p9 === 0 && p2 === 1 ? 1 : 0);
          if (A !== 1) continue;
          if (pass === 0) {
            if (p2 * p4 * p6 === 0 && p4 * p6 * p8 === 0) toClear.push(i);
          } else {
            if (p2 * p4 * p8 === 0 && p2 * p6 * p8 === 0) toClear.push(i);
          }
        }
      }
      if (toClear.length) {
        changed = true;
        for (const i of toClear) skel[i] = 0;
      }
    }
  }

  // Classify skeleton pixels into endpoints (deg=1) and junctions (deg>=3)
  let pixelCount = 0;
  const endpoints = [];
  const junctions = [];
  for (let y = 1; y < height - 1; y++) {
    const r = y * width;
    for (let x = 1; x < width - 1; x++) {
      const i = r + x;
      if (!skel[i]) continue;
      pixelCount++;
      const deg = skel[i - width] + skel[i - width + 1] + skel[i + 1] + skel[i + width + 1]
        + skel[i + width] + skel[i + width - 1] + skel[i - 1] + skel[i - width - 1];
      if (deg === 1) endpoints.push({ x, y });
      else if (deg >= 3) junctions.push({ x, y });
    }
  }

  return { skeleton: skel, width, height, iterations: iter, pixelCount, endpoints, junctions };
}

/** Distance from point (px, py) to segment (x1, y1)-(x2, y2) and projection parameter t ∈ [0, 1]. */
function pointToSeg(px, py, s) {
  const dx = s.x2 - s.x1, dy = s.y2 - s.y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return { dist: Math.hypot(px - s.x1, py - s.y1), t: 0, rawT: 0 };
  const rawT = ((px - s.x1) * dx + (py - s.y1) * dy) / lenSq;
  const t = Math.max(0, Math.min(1, rawT));
  const projX = s.x1 + t * dx;
  const projY = s.y1 + t * dy;
  return { dist: Math.hypot(px - projX, py - projY), t, rawT };
}

/** Squared cosine similarity between two 2D vectors (1 when parallel, 0 when perpendicular). */
export function cosineSquared(ax, ay, bx, by) {
  const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
  if (la < 1e-9 || lb < 1e-9) return 0;
  const cos = (ax * bx + ay * by) / (la * lb);
  return round3(cos * cos);
}

/**
 * 6. Touchpoint Resolution — Type 1 (Direct w/ Witness Lines) vs Type 2 (Leader/Callout).
 * Never assumes a fixed pixel-to-mm scale.
 * Solves the Junction-Proximity Trap by scoring:
 *   - Witness-line touchpoint hits on pipe segment endpoints (Type 1)
 *   - Directional alignment via cos^2(theta) between dimension line/text and pipe axis
 *   - Leader-line endpoint touchpoint onto pipe body (Type 2)
 */
export function resolveDimensionTouchpoints(dimensions = [], pipeSegments = [], thinLines = []) {
  const results = [];

  for (const dim of dimensions) {
    const cx = dim.cx ?? ((dim.x1 + dim.x2) / 2);
    const cy = dim.cy ?? ((dim.y1 + dim.y2) / 2);
    const dimAngleRad = ((dim.angleDeg ?? 0) * Math.PI) / 180;
    const dux = Math.cos(dimAngleRad), duy = Math.sin(dimAngleRad);

    // Check if an angled leader line connects this dimension label to a pipe (Type 2)
    let leaderMatch = null;
    const leaderLines = dim.leaderLine ? [dim.leaderLine] : (thinLines || []).filter((l) => {
      const d1 = Math.hypot(l.x1 - cx, l.y1 - cy);
      const d2 = Math.hypot(l.x2 - cx, l.y2 - cy);
      const lCos2 = cosineSquared(l.x2 - l.x1, l.y2 - l.y1, dux, duy);
      // Leader starts near text and points AWAY (not parallel and not a pure perpendicular witness tick)
      return Math.min(d1, d2) <= (dim.leaderSearchPx || 35) && lCos2 < 0.85 && lCos2 > 0.05;
    });

    if (leaderLines.length) {
      for (const ldr of leaderLines) {
        // The tip is the endpoint farther from the text center
        const d1 = Math.hypot(ldr.x1 - cx, ldr.y1 - cy);
        const d2 = Math.hypot(ldr.x2 - cx, ldr.y2 - cy);
        const tipX = d1 > d2 ? ldr.x1 : ldr.x2;
        const tipY = d1 > d2 ? ldr.y1 : ldr.y2;
        for (const p of pipeSegments) {
          const hit = pointToSeg(tipX, tipY, p);
          if (hit.dist <= 12 && (!leaderMatch || hit.dist < leaderMatch.tipDist)) {
            leaderMatch = { pipeId: p.id, tipDist: round2(hit.dist), t: round3(hit.t) };
          }
        }
      }
    }

    // Evaluate Type 1 direct dimension alignment against every pipe segment
    let bestType1 = null;
    for (const p of pipeSegments) {
      const pdx = p.x2 - p.x1, pdy = p.y2 - p.y1;
      const cos2 = cosineSquared(dux, duy, pdx, pdy);
      const proj = pointToSeg(cx, cy, p);

      // Count witness lines touching this pipe's endpoints AND reaching near the dimension text band
      let witnessHits = 0;
      const witnesses = dim.witnessLines || (thinLines || []).filter((l) => {
        const perpCos2 = cosineSquared(l.x2 - l.x1, l.y2 - l.y1, pdx, pdy);
        return perpCos2 <= 0.15; // roughly perpendicular to pipe
      });
      for (const w of witnesses) {
        const nearP1 = Math.min(Math.hypot(w.x1 - p.x1, w.y1 - p.y1), Math.hypot(w.x2 - p.x1, w.y2 - p.y1)) <= 14;
        const nearP2 = Math.min(Math.hypot(w.x1 - p.x2, w.y1 - p.y2), Math.hypot(w.x2 - p.x2, w.y2 - p.y2)) <= 14;
        // Also ensure dimension text lies within the span bounded by the pipe & witness lines (not far outside)
        const between = proj.rawT >= -0.05 && proj.rawT <= 1.05;
        if ((nearP1 || nearP2) && between) witnessHits++;
      }

      // Composite score: cos^2 dominates over raw distance so a closer perpendicular junction NEVER wins!
      const proxScore = 1 / (1 + proj.dist / 80);
      const witnessBonus = Math.min(2, witnessHits) * 0.45;
      // Penalize endpoints (junction proximity trap) unless witness lines explicitly confirm
      const centerBonus = (1 - Math.abs(proj.t - 0.5) * 1.2) * 0.15;
      const score = cos2 * 1.6 + witnessBonus + proxScore * 0.35 + Math.max(0, centerBonus);

      if (!bestType1 || score > bestType1.score) {
        bestType1 = {
          pipeId: p.id,
          score: round3(score),
          cos2,
          witnessHits,
          distPx: round2(proj.dist),
        };
      }
    }

    if (leaderMatch && (!bestType1 || bestType1.witnessHits === 0)) {
      results.push({
        dimId: dim.id || null,
        valueMm: dim.valueMm ?? null,
        rawText: dim.rawText || String(dim.valueMm ?? ""),
        dimensionType: "TYPE_2_LEADER",
        pipeId: leaderMatch.pipeId,
        confidence: round3(Math.max(0.7, 1 - leaderMatch.tipDist / 20)),
        cos2: null,
        witnessHits: 0,
        leaderTipDistPx: leaderMatch.tipDist,
      });
    } else if (bestType1) {
      results.push({
        dimId: dim.id || null,
        valueMm: dim.valueMm ?? null,
        rawText: dim.rawText || String(dim.valueMm ?? ""),
        dimensionType: "TYPE_1_DIRECT",
        pipeId: bestType1.pipeId,
        confidence: round3(Math.min(0.99, bestType1.cos2 * 0.6 + (bestType1.witnessHits > 0 ? 0.35 : 0.15))),
        cos2: bestType1.cos2,
        witnessHits: bestType1.witnessHits,
        distPx: bestType1.distPx,
      });
    }
  }

  return results;
}

/**
 * 7. Perspective Deskew (4-point bilinear/affine inverse warp) for ±30° rotated isometric text.
 * Maps source quad [TL, TR, BR, BL] -> upright destination patch (outW x outH).
 */
export function perspectiveDeskewPatch(gray, width, height, quad, { outW = 64, outH = 24, bg = 255 } = {}) {
  if (!Array.isArray(quad) || quad.length !== 4) {
    throw new Error("perspectiveDeskewPatch requires 4 quad corners [TL, TR, BR, BL]");
  }
  const [tl, tr, br, bl] = quad;
  const out = new Uint8Array(outW * outH);
  for (let y = 0; y < outH; y++) {
    const v = outH > 1 ? y / (outH - 1) : 0;
    for (let x = 0; x < outW; x++) {
      const u = outW > 1 ? x / (outW - 1) : 0;
      // Bilinear mapping of unit square [u,v] -> quad
      const sx = (1 - u) * (1 - v) * tl[0] + u * (1 - v) * tr[0] + u * v * br[0] + (1 - u) * v * bl[0];
      const sy = (1 - u) * (1 - v) * tl[1] + u * (1 - v) * tr[1] + u * v * br[1] + (1 - u) * v * bl[1];
      const ix = Math.floor(sx), iy = Math.floor(sy);
      if (ix < 0 || iy < 0 || ix >= width - 1 || iy >= height - 1) {
        out[y * outW + x] = bg;
        continue;
      }
      const fx = sx - ix, fy = sy - iy;
      const p00 = gray[iy * width + ix];
      const p10 = gray[iy * width + ix + 1];
      const p01 = gray[(iy + 1) * width + ix];
      const p11 = gray[(iy + 1) * width + ix + 1];
      const val = (1 - fx) * (1 - fy) * p00 + fx * (1 - fy) * p10 + (1 - fx) * fy * p01 + fx * fy * p11;
      out[y * outW + x] = Math.max(0, Math.min(255, Math.round(val)));
    }
  }
  return { gray: out, width: outW, height: outH };
}

/**
 * 8. Weld Balloon Inner Crop — removes circle border ink while keeping 100% of interior glyphs
 * including single digits and decimal dots ("3.5" is never eroded into "35").
 */
export function cropBalloonInner(gray, width, height, { cx, cy, radius, innerScale = 0.78, bg = 255 }) {
  const rIn = Math.max(2, radius * innerScale);
  const x0 = Math.max(0, Math.floor(cx - rIn));
  const y0 = Math.max(0, Math.floor(cy - rIn));
  const x1 = Math.min(width - 1, Math.ceil(cx + rIn));
  const y1 = Math.min(height - 1, Math.ceil(cy + rIn));
  const outW = Math.max(1, x1 - x0 + 1);
  const outH = Math.max(1, y1 - y0 + 1);
  const out = new Uint8Array(outW * outH);
  const rInSq = rIn * rIn;

  for (let y = 0; y < outH; y++) {
    const sy = y0 + y;
    for (let x = 0; x < outW; x++) {
      const sx = x0 + x;
      const d2 = (sx - cx) * (sx - cx) + (sy - cy) * (sy - cy);
      out[y * outW + x] = d2 <= rInSq ? gray[sy * width + sx] : bg;
    }
  }
  return { gray: out, width: outW, height: outH, bbox: [x0, y0, x1, y1] };
}

/**
 * 9. Structured BOM Table Extractor from OCR cells inside the BOM zone.
 * Preserves decimal quantities (e.g. 3.5 m), extracts NPS size, MESC item code, and cell bbox.
 */
export function extractBomTable(ocrItems = [], bomZone = null, { rowTolPx = 12 } = {}) {
  const filtered = (ocrItems || []).filter((it) => {
    if (!it || !String(it.text || "").trim()) return false;
    if (!bomZone) return true;
    const [x0, y0, x1, y1] = it.bbox || [it.x ?? 0, it.y ?? 0, it.x ?? 0, it.y ?? 0];
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    return cx >= bomZone.x && cx <= bomZone.x + bomZone.width
      && cy >= bomZone.y && cy <= bomZone.y + bomZone.height;
  });

  // Group into horizontal table rows by Y centroid
  const sorted = [...filtered].sort((a, b) => {
    const ay = a.bbox ? (a.bbox[1] + a.bbox[3]) / 2 : (a.y ?? 0);
    const by = b.bbox ? (b.bbox[1] + b.bbox[3]) / 2 : (b.y ?? 0);
    return ay - by;
  });

  const rows = [];
  for (const it of sorted) {
    const cy = it.bbox ? (it.bbox[1] + it.bbox[3]) / 2 : (it.y ?? 0);
    const last = rows[rows.length - 1];
    if (last && Math.abs(last.cy - cy) <= rowTolPx) {
      last.cells.push(it);
      last.cy = (last.cy * (last.cells.length - 1) + cy) / last.cells.length;
    } else {
      rows.push({ cy, cells: [it] });
    }
  }

  const parsed = [];
  const MESC_RE = /\b(?:MESC[-:]?\d[\dA-Z.-]{4,}|\d{2}\.\d{2}\.\d{2}\.\d{3,4}|[A-Z]{2,4}-\d{3,6}(?:-[A-Z0-9]+)?)\b/i;
  const NPS_RE = /^(?:DN\s*\d+|(?:\d+(?:\.\d+)?|\d+\/\d+)\s*(?:"|IN|INCH)?(?:\s*[xX×]\s*(?:\d+(?:\.\d+)?|\d+\/\d+)\s*(?:"|IN)?)?)$/i;
  const QTY_RE = /^(\d+(?:\.\d+)?)\s*(M|EA|PCS|NOS|SET|KG)?$/i;

  for (const r of rows) {
    r.cells.sort((a, b) => (a.bbox?.[0] ?? a.x ?? 0) - (b.bbox?.[0] ?? b.x ?? 0));
    const texts = r.cells.map((c) => String(c.text).trim());
    // Skip header rows
    if (/^(?:PT|ITEM|NO\.?)\b/i.test(texts[0]) && texts.some((t) => /DESC|MAT|QTY|SIZE|CODE/i.test(t))) {
      continue;
    }
    const ptMatch = /^(\d{1,3})$/.exec(texts[0]);
    if (!ptMatch) continue;
    const pt = Number(ptMatch[1]);

    let sizeNps = null;
    let mescCode = null;
    let qty = null;
    let uom = null;
    const descParts = [];

    for (let i = 1; i < r.cells.length; i++) {
      const txt = texts[i];
      const isLast = i === r.cells.length - 1;
      const qtyM = QTY_RE.exec(txt);
      if (isLast && qtyM) {
        qty = Number(qtyM[1]);
        uom = (qtyM[2] || "EA").toUpperCase();
        continue;
      }
      if (!mescCode && MESC_RE.test(txt)) {
        mescCode = MESC_RE.exec(txt)[0];
        continue;
      }
      if (!sizeNps && NPS_RE.test(txt)) {
        sizeNps = txt.replace(/\s+/g, "");
        continue;
      }
      if (qty === null && qtyM && i >= r.cells.length - 2) {
        qty = Number(qtyM[1]);
        uom = (qtyM[2] || "EA").toUpperCase();
        continue;
      }
      descParts.push(txt);
    }

    const x0 = Math.min(...r.cells.map((c) => c.bbox?.[0] ?? c.x ?? 0));
    const y0 = Math.min(...r.cells.map((c) => c.bbox?.[1] ?? c.y ?? 0));
    const x1 = Math.max(...r.cells.map((c) => c.bbox?.[2] ?? c.x ?? 0));
    const y1 = Math.max(...r.cells.map((c) => c.bbox?.[3] ?? c.y ?? 0));
    const meanConf = r.cells.reduce((a, c) => a + (Number(c.confidence ?? c.c ?? 0.9)), 0) / r.cells.length;

    parsed.push({
      pt,
      description: descParts.join(" ").trim(),
      sizeNps,
      mescCode,
      qty,
      uom: uom || (descParts.join(" ").match(/\bPIPE\b/i) ? "M" : "EA"),
      bbox: [round2(x0), round2(y0), round2(x1), round2(y1)],
      confidence: round3(meanConf),
      cells: r.cells.map((c) => ({ text: String(c.text).trim(), bbox: c.bbox || null, confidence: c.confidence ?? c.c ?? null })),
    });
  }

  return parsed;
}
