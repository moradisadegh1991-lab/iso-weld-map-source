/**
 * Tier 1 — Direct CAD Vector PDF Extractor (`PDF.js` Apache 2.0, zero rasterization, zero AGPL).
 *
 * Intercepts `page.getOperatorList()` directly from `pdfjs-dist`:
 *   - Decodes `OPS.constructPath` (both pdfjs v6 packed Float32Array DrawOPS and v4 legacy arrays)
 *   - Maintains full graphics state stack (`save`, `restore`, `transform` CTM, lineWidth, dash, stroke/fill color)
 *   - Converts PDF user-space points to exact millimetres (`25.4 / 72`)
 *   - Drops white background fill rectangles (`fillIsWhite`)
 *   - Classifies strokes by width & dash pattern (pipe centerlines vs dimension/leader lines vs dashed vs borders)
 *   - Fits circles (algebraic Kåsa least-squares) on closed polygons & Bézier loops for weld balloons
 *   - Solves AutoCAD `.SHX` exploded vector fonts:
 *       1) Reads `PDFSHX` annotation comments directly without OCR
 *       2) If absent, clusters short co-height `.SHX` stroke segments into tight ROI bounding boxes
 *          for targeted local OCR, preserving 100% of vector pipe centerlines & circles.
 */

export const PT_TO_MM = 25.4 / 72;

const round3 = (n) => Math.round(n * 1000) / 1000;

/** Multiply two 2D affine matrices [a, b, c, d, e, f] (PDF CTM convention). */
export function multiplyCtm(m1, m2) {
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

export function applyCtm(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function ctmScale(m) {
  const sx = Math.hypot(m[0], m[1]);
  const sy = Math.hypot(m[2], m[3]);
  return (sx + sy) / 2 || 1;
}

/** Detect pure/near-white fill colors across hex, RGB (0..1 or 0..255), Gray, and CMYK. */
export function isWhiteColor(color) {
  if (!color) return false;
  if (typeof color === "string") {
    const s = color.trim().toLowerCase();
    if (s === "#fff" || s === "#ffffff") return true;
    const m = /^#([0-9a-f]{6})$/.exec(s);
    if (m) {
      const r = parseInt(m[1].slice(0, 2), 16);
      const g = parseInt(m[1].slice(2, 4), 16);
      const b = parseInt(m[1].slice(4, 6), 16);
      return r >= 250 && g >= 250 && b >= 250;
    }
    return false;
  }
  if (Array.isArray(color)) {
    if (color.length === 1) {
      const g = Number(color[0]);
      return g >= 0.98 || g >= 250;
    }
    if (color.length === 3) {
      const [r, g, b] = color.map(Number);
      if (r <= 1 && g <= 1 && b <= 1) return r >= 0.98 && g >= 0.98 && b >= 0.98;
      return r >= 250 && g >= 250 && b >= 250;
    }
    if (color.length === 4) {
      const [c, m, y, k] = color.map(Number);
      return c <= 0.02 && m <= 0.02 && y <= 0.02 && k <= 0.02;
    }
  }
  return false;
}

/** Sample a cubic Bézier curve into polyline points (for circle fitting & bounds). */
function sampleCubic(p0, p1, p2, p3, steps = 6) {
  const pts = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const x = mt * mt * mt * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t * t * t * p3[0];
    const y = mt * mt * mt * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t * t * t * p3[1];
    pts.push([x, y]);
  }
  return pts;
}

/**
 * Algebraic Kåsa Least-Squares Circle Fit on 2D points [[x,y], ...].
 * Returns `{ cxMm, cyMm, radiusMm, rmsErrMm, errRatio, pointCount }` or null if collinear/degenerate.
 */
export function fitCircle(points) {
  if (!Array.isArray(points) || points.length < 6) return null;
  // Deduplicate consecutive identical points (e.g. closing vertex == first vertex)
  const pts = [];
  for (const p of points) {
    const prev = pts[pts.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-4) pts.push(p);
  }
  if (pts.length > 2 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-3) {
    pts.pop();
  }
  const n = pts.length;
  if (n < 6) return null;

  // Center coordinates for numerical stability
  let mx = 0, my = 0;
  for (const [x, y] of pts) { mx += x; my += y; }
  mx /= n; my /= n;

  let suu = 0, suv = 0, svv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const [x, y] of pts) {
    const u = x - mx;
    const v = y - my;
    suu += u * u;
    suv += u * v;
    svv += v * v;
    suuu += u * u * u;
    svvv += v * v * v;
    suvv += u * v * v;
    svuu += v * u * u;
  }

  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-9) return null;

  const rhs1 = 0.5 * (suuu + suvv);
  const rhs2 = 0.5 * (svvv + svuu);
  const uc = (rhs1 * svv - rhs2 * suv) / det;
  const vc = (suu * rhs2 - suv * rhs1) / det;
  const cx = mx + uc;
  const cy = my + vc;
  const r2 = uc * uc + vc * vc + (suu + svv) / n;
  if (!(r2 > 0)) return null;
  const radius = Math.sqrt(r2);

  // Check angular coverage so a short arc isn't mistaken for a full circle
  const angles = pts.map(([x, y]) => Math.atan2(y - cy, x - cx)).sort((a, b) => a - b);
  let maxGap = (angles[0] + 2 * Math.PI) - angles[angles.length - 1];
  for (let i = 1; i < angles.length; i++) maxGap = Math.max(maxGap, angles[i] - angles[i - 1]);
  if (maxGap > Math.PI * 0.75) return null;

  let errSq = 0;
  for (const [x, y] of pts) {
    const d = Math.hypot(x - cx, y - cy) - radius;
    errSq += d * d;
  }
  const rmsErr = Math.sqrt(errSq / n);
  const errRatio = radius > 1e-6 ? rmsErr / radius : 1;

  return {
    cxMm: round3(cx),
    cyMm: round3(cy),
    radiusMm: round3(radius),
    rmsErrMm: round3(rmsErr),
    errRatio: round3(errRatio),
    pointCount: n,
  };
}

/** Check whether a closed 4-vertex polyline is an axis-aligned rectangle. */
function isAxisAlignedRect(pts) {
  const clean = [];
  for (const p of pts) {
    const prev = clean[clean.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-3) clean.push(p);
  }
  if (clean.length === 5 && Math.hypot(clean[0][0] - clean[4][0], clean[0][1] - clean[4][1]) < 1e-2) clean.pop();
  if (clean.length !== 4) return false;
  for (let i = 0; i < 4; i++) {
    const a = clean[i], b = clean[(i + 1) % 4];
    const dx = Math.abs(b[0] - a[0]);
    const dy = Math.abs(b[1] - a[1]);
    if (dx > 0.05 && dy > 0.05) return false;
  }
  return true;
}

/**
 * Decode a `constructPath` operator into an array of subpaths: `[{ points: [[x,y],...], closed, hasCurves }]`
 * Handles both pdfjs-dist v6 (`[paintOp, [Float32Array], minMax]`) and v4 (`[ops, coords]`).
 */
function decodeConstructPath(args, OPS) {
  if (!Array.isArray(args) || args.length < 2) return { paintOp: null, subpaths: [] };

  const subpaths = [];
  let cur = null;
  const finish = (closed = false) => {
    if (cur && cur.points.length >= 2) {
      cur.closed = cur.closed || closed;
      subpaths.push(cur);
    }
    cur = null;
  };

  // pdfjs v6 format: args[0] is numeric paintOp, args[1] is [Float32Array]
  if (typeof args[0] === "number" && Array.isArray(args[1])) {
    const paintOp = args[0];
    const buf = args[1][0];
    if (!buf || !buf.length) return { paintOp, subpaths };
    let i = 0;
    while (i < buf.length) {
      const cmd = buf[i++];
      if (cmd === 0) { // moveTo
        finish(false);
        cur = { points: [[buf[i], buf[i + 1]]], closed: false, hasCurves: false };
        i += 2;
      } else if (cmd === 1) { // lineTo
        if (!cur) cur = { points: [[buf[i], buf[i + 1]]], closed: false, hasCurves: false };
        else cur.points.push([buf[i], buf[i + 1]]);
        i += 2;
      } else if (cmd === 2) { // cubic curveTo
        if (cur && cur.points.length) {
          cur.hasCurves = true;
          const p0 = cur.points[cur.points.length - 1];
          cur.points.push(...sampleCubic(p0, [buf[i], buf[i + 1]], [buf[i + 2], buf[i + 3]], [buf[i + 4], buf[i + 5]], 6));
        }
        i += 6;
      } else if (cmd === 3) { // quadraticCurveTo
        if (cur && cur.points.length) {
          cur.hasCurves = true;
          const p0 = cur.points[cur.points.length - 1];
          const q1 = [buf[i], buf[i + 1]], q2 = [buf[i + 2], buf[i + 3]];
          const c1 = [p0[0] + (2 / 3) * (q1[0] - p0[0]), p0[1] + (2 / 3) * (q1[1] - p0[1])];
          const c2 = [q2[0] + (2 / 3) * (q1[0] - q2[0]), q2[1] + (2 / 3) * (q1[1] - q2[1])];
          cur.points.push(...sampleCubic(p0, c1, c2, q2, 6));
        }
        i += 4;
      } else if (cmd === 4) { // closePath
        if (cur && cur.points.length >= 2) {
          cur.points.push([...cur.points[0]]);
          finish(true);
        }
      } else {
        break;
      }
    }
    finish(false);
    return { paintOp, subpaths };
  }

  // Legacy pdfjs v4 format: args[0] = ops[], args[1] = coords[]
  const ops = args[0] || [];
  const coords = args[1] || [];
  let c = 0;
  for (const op of ops) {
    if (op === OPS.moveTo) {
      finish(false);
      cur = { points: [[coords[c], coords[c + 1]]], closed: false, hasCurves: false };
      c += 2;
    } else if (op === OPS.lineTo) {
      if (cur) cur.points.push([coords[c], coords[c + 1]]);
      c += 2;
    } else if (op === OPS.curveTo) {
      if (cur && cur.points.length) {
        cur.hasCurves = true;
        const p0 = cur.points[cur.points.length - 1];
        cur.points.push(...sampleCubic(p0, [coords[c], coords[c + 1]], [coords[c + 2], coords[c + 3]], [coords[c + 4], coords[c + 5]], 6));
      }
      c += 6;
    } else if (op === OPS.rectangle) {
      finish(false);
      const [x, y, w, h] = [coords[c], coords[c + 1], coords[c + 2], coords[c + 3]];
      c += 4;
      subpaths.push({
        points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]],
        closed: true,
        hasCurves: false,
      });
    } else if (op === OPS.closePath) {
      if (cur && cur.points.length >= 2) {
        cur.points.push([...cur.points[0]]);
        finish(true);
      }
    }
  }
  finish(false);
  return { paintOp: OPS.stroke, subpaths };
}

/**
 * Cluster short thin `.SHX` CAD stroke segments into tight bounding boxes for targeted local OCR.
 * Preserves long pipe centerlines and fitted circles untouched.
 */
export function clusterShxStrokes(shortSegments, { gapMm = 4.5, pageWidthMm = 420, pageHeightMm = 297 } = {}) {
  if (!Array.isArray(shortSegments) || !shortSegments.length) return [];

  const boxes = shortSegments.map((s) => ({
    minX: Math.min(s.x1, s.x2),
    minY: Math.min(s.y1, s.y2),
    maxX: Math.max(s.x1, s.x2),
    maxY: Math.max(s.y1, s.y2),
    len: s.lengthMm,
  }));

  const visited = new Uint8Array(boxes.length);
  const clusters = [];

  for (let i = 0; i < boxes.length; i++) {
    if (visited[i]) continue;
    visited[i] = 1;
    const queue = [i];
    const members = [];
    while (queue.length) {
      const idx = queue.pop();
      const b = boxes[idx];
      members.push(b);
      for (let j = 0; j < boxes.length; j++) {
        if (visited[j]) continue;
        const o = boxes[j];
        // Horizontal gap slightly wider than vertical gap so characters in a label cluster together
        const dx = Math.max(0, Math.max(b.minX - o.maxX, o.minX - b.maxX));
        const dy = Math.max(0, Math.max(b.minY - o.maxY, o.minY - b.maxY));
        if (dx <= gapMm && dy <= gapMm * 0.75) {
          visited[j] = 1;
          queue.push(j);
        }
      }
    }
    if (members.length < 3) continue; // need >= 3 short strokes to form SHX text glyphs
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const m of members) {
      if (m.minX < minX) minX = m.minX;
      if (m.minY < minY) minY = m.minY;
      if (m.maxX > maxX) maxX = m.maxX;
      if (m.maxY > maxY) maxY = m.maxY;
    }
    const w = maxX - minX;
    const h = maxY - minY;
    if (h > 25 || w > 180) continue; // skip large hatch areas or graphics
    const pad = 1.2;
    const bx0 = Math.max(0, round3(minX - pad));
    const by0 = Math.max(0, round3(minY - pad));
    const bx1 = Math.min(pageWidthMm, round3(maxX + pad));
    const by1 = Math.min(pageHeightMm, round3(maxY + pad));
    clusters.push({
      bboxMm: [bx0, by0, bx1, by1],
      bboxNorm: [
        round3(bx0 / (pageWidthMm || 1)),
        round3(by0 / (pageHeightMm || 1)),
        round3(bx1 / (pageWidthMm || 1)),
        round3(by1 / (pageHeightMm || 1)),
      ],
      segmentCount: members.length,
      estHeightMm: round3(h),
      needsLocalOcr: true,
    });
  }

  return clusters.sort((a, b) => a.bboxMm[1] - b.bboxMm[1] || a.bboxMm[0] - b.bboxMm[0]);
}

/**
 * Extract exact CAD vector geometry, fitted weld circles, native text, PDFSHX annotations,
 * and exploded `.SHX` text ROI clusters directly from a PDF buffer using `PDF.js` (Apache 2.0).
 */
export async function extractVectorPdf(pdfBytes, {
  pageNumber = 1,
  circleMaxErrRatio = 0.08,
  minBalloonRadiusMm = 1.5,
  maxBalloonRadiusMm = 18.0,
  shxMaxStrokeLenMm = 7.5,
  shxClusterGapMm = 4.5,
} = {}) {
  // Always pass an owned Uint8Array copy so pdfjs worker transfer never detaches the caller's Buffer.
  const bytes = pdfBytes instanceof Uint8Array
    ? new Uint8Array(pdfBytes.buffer, pdfBytes.byteOffset, pdfBytes.byteLength).slice()
    : new Uint8Array(pdfBytes);
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const OPS = pdfjs.OPS;

  const loadingTask = pdfjs.getDocument({
    data: bytes,
    useSystemFonts: true,
    disableFontFace: true,
    isEvalSupported: false,
    verbosity: 0,
  });
  const doc = await loadingTask.promise;

  try {
    const pageCount = doc.numPages;
    const clampedPage = Math.max(1, Math.min(pageCount, Math.floor(Number(pageNumber) || 1)));
    const page = await doc.getPage(clampedPage);
    const vp = page.getViewport({ scale: 1 });
    const pageWidthMm = round3(vp.width * PT_TO_MM);
    const pageHeightMm = round3(vp.height * PT_TO_MM);

    // 1. Read AutoCAD PDFSHX annotation layer first (zero OCR!)
    const annotations = await page.getAnnotations().catch(() => []);
    const pdfShxTexts = [];
    for (const ann of annotations || []) {
      const content = String(ann?.contentsObj?.str ?? ann?.contents ?? "").trim();
      const title = String(ann?.titleObj?.str ?? ann?.title ?? "").trim();
      const subj = String(ann?.subject ?? "").trim();
      const isShx = /PDFSHX|AutoCAD\s+SHX/i.test(`${title} ${subj} ${ann?.subtype || ""}`)
        || (ann?.subtype === "Text" || ann?.subtype === "FreeText") && content.length > 0;
      if (!isShx || !content) continue;
      const rect = Array.isArray(ann.rect) && ann.rect.length === 4 ? ann.rect : [0, 0, 0, 0];
      const x0 = round3(rect[0] * PT_TO_MM);
      const y0 = round3(rect[1] * PT_TO_MM);
      const x1 = round3(rect[2] * PT_TO_MM);
      const y1 = round3(rect[3] * PT_TO_MM);
      pdfShxTexts.push({
        text: content,
        xMm: round3((x0 + x1) / 2),
        yMm: round3((y0 + y1) / 2),
        bboxMm: [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)],
        source: /PDFSHX|AutoCAD\s+SHX/i.test(`${title} ${subj}`) ? "PDFSHX" : "PDF_ANNOTATION",
      });
    }

    // 2. Read native embedded PDF text (applying CTM * PT_TO_MM)
    const textContent = await page.getTextContent().catch(() => ({ items: [] }));
    const nativeTexts = [];
    for (const item of textContent?.items || []) {
      const str = String(item?.str || "").trim();
      if (!str) continue;
      const tr = Array.isArray(item.transform) && item.transform.length === 6 ? item.transform : [1, 0, 0, 1, 0, 0];
      nativeTexts.push({
        text: str,
        xMm: round3(tr[4] * PT_TO_MM),
        yMm: round3(tr[5] * PT_TO_MM),
        fontSizeMm: round3(Math.hypot(tr[0], tr[1]) * PT_TO_MM),
        angleDeg: round3((Math.atan2(tr[1], tr[0]) * 180) / Math.PI),
        source: "PDF_NATIVE_TEXT",
      });
    }

    // 3. Walk Operator List with full CTM & Graphics State stack
    const opList = await page.getOperatorList();
    const stateStack = [];
    let state = {
      ctm: [1, 0, 0, 1, 0, 0],
      lineWidthPt: 1,
      dash: [],
      fillColor: "#000000",
      strokeColor: "#000000",
    };

    const rawPaths = [];
    let whiteRectsDropped = 0;

    const FILL_OPS = new Set([OPS.fill, OPS.eoFill]);
    const STROKE_OPS = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === OPS.save) {
        stateStack.push({ ...state, ctm: [...state.ctm], dash: [...state.dash] });
      } else if (fn === OPS.restore) {
        if (stateStack.length) state = stateStack.pop();
      } else if (fn === OPS.transform && Array.isArray(args) && args.length === 6) {
        state.ctm = multiplyCtm(state.ctm, args);
      } else if (fn === OPS.setLineWidth && args?.length) {
        state.lineWidthPt = Math.max(0.05, Number(args[0]) || 1);
      } else if (fn === OPS.setDash && Array.isArray(args)) {
        state.dash = Array.isArray(args[0]) ? args[0].filter((n) => Number(n) > 0) : [];
      } else if (fn === OPS.setFillRGBColor || fn === OPS.setFillGray || fn === OPS.setFillCMYKColor) {
        state.fillColor = args?.length === 1 ? args[0] : args;
      } else if (fn === OPS.setStrokeRGBColor || fn === OPS.setStrokeGray || fn === OPS.setStrokeCMYKColor) {
        state.strokeColor = args?.length === 1 ? args[0] : args;
      } else if (fn === OPS.constructPath) {
        const { paintOp, subpaths } = decodeConstructPath(args, OPS);
        const isFillOnly = FILL_OPS.has(paintOp);
        const isStroked = STROKE_OPS.has(paintOp) || paintOp == null;
        const fillIsWhite = isWhiteColor(state.fillColor);
        const lineWidthMm = round3(state.lineWidthPt * ctmScale(state.ctm) * PT_TO_MM);
        const isDashed = state.dash.length > 0;

        for (const sp of subpaths) {
          const mmPts = sp.points.map(([x, y]) => {
            const [tx, ty] = applyCtm(state.ctm, x, y);
            return [round3(tx * PT_TO_MM), round3(ty * PT_TO_MM)];
          });

          // Automatically drop white background fill rectangles
          if (isFillOnly && fillIsWhite && sp.closed && isAxisAlignedRect(mmPts)) {
            whiteRectsDropped++;
            continue;
          }
          // Skip other pure-white strokes
          if (!isFillOnly && isWhiteColor(state.strokeColor) && !sp.closed) continue;

          if (isStroked || !fillIsWhite) {
            rawPaths.push({
              pointsMm: mmPts,
              closed: sp.closed,
              hasCurves: sp.hasCurves,
              lineWidthMm,
              isDashed,
              paintOp,
            });
          }
        }
      }
    }

    // 4. Separate circles (weld balloons) vs segments & classify line thickness
    const circles = [];
    const allSegments = [];
    const widths = [];

    for (const p of rawPaths) {
      // Test closed polygons/curves (>= 8 vertices) for circularity (weld balloons)
      if (p.closed && p.pointsMm.length >= 8 && !isAxisAlignedRect(p.pointsMm)) {
        const fit = fitCircle(p.pointsMm);
        if (fit && fit.errRatio <= circleMaxErrRatio && fit.radiusMm >= minBalloonRadiusMm && fit.radiusMm <= maxBalloonRadiusMm) {
          circles.push({
            ...fit,
            lineWidthMm: p.lineWidthMm,
            isDashed: p.isDashed,
            isWeldBalloon: !p.isDashed && fit.radiusMm >= 2.0 && fit.radiusMm <= 12.0,
          });
          continue;
        }
      }

      for (let k = 0; k < p.pointsMm.length - 1; k++) {
        const [x1, y1] = p.pointsMm[k];
        const [x2, y2] = p.pointsMm[k + 1];
        const len = Math.hypot(x2 - x1, y2 - y1);
        if (len < 0.05) continue;
        widths.push(p.lineWidthMm);
        allSegments.push({
          x1, y1, x2, y2,
          lengthMm: round3(len),
          angleDeg: round3((Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI),
          lineWidthMm: p.lineWidthMm,
          isDashed: p.isDashed,
        });
      }
    }

    // Adaptive stroke-width threshold separating thick pipe centerlines from thin dim/SHX lines
    const sortedW = [...widths].sort((a, b) => a - b);
    const medianW = sortedW.length ? sortedW[Math.floor(sortedW.length / 2)] : 0.25;
    const pipeWidthThresholdMm = Math.min(0.65, Math.max(0.45, round3(medianW * 1.45)));

    const pipeSegments = [];
    const dimensionLines = [];
    const dashedLines = [];
    const tableAndBorderLines = [];
    const shxCandidateStrokes = [];

    for (const s of allSegments) {
      const dx = Math.abs(s.x2 - s.x1);
      const dy = Math.abs(s.y2 - s.y1);
      const isAxisAligned = dx < 0.15 || dy < 0.15;
      const nearMargin =
        s.x1 < pageWidthMm * 0.04 || s.x2 < pageWidthMm * 0.04 ||
        s.x1 > pageWidthMm * 0.96 || s.x2 > pageWidthMm * 0.96 ||
        s.y1 < pageHeightMm * 0.04 || s.y2 < pageHeightMm * 0.04 ||
        s.y1 > pageHeightMm * 0.96 || s.y2 > pageHeightMm * 0.96;

      if (s.isDashed) {
        dashedLines.push(s);
      } else if (isAxisAligned && nearMargin) {
        tableAndBorderLines.push(s);
      } else if (s.lineWidthMm >= pipeWidthThresholdMm && s.lengthMm >= 4.0) {
        pipeSegments.push(s);
      } else if (isAxisAligned && s.lengthMm > Math.min(pageWidthMm, pageHeightMm) * 0.55) {
        tableAndBorderLines.push(s);
      } else if (s.lengthMm <= shxMaxStrokeLenMm && s.lineWidthMm < pipeWidthThresholdMm) {
        shxCandidateStrokes.push(s);
      } else {
        dimensionLines.push(s);
      }
    }

    // 5. Exploded .SHX fallback clustering ONLY if neither PDFSHX nor native text covers the sheet
    const hasEmbeddedText = pdfShxTexts.length > 0 || nativeTexts.length > 0;
    const shxTextClusters = hasEmbeddedText
      ? []
      : clusterShxStrokes(shxCandidateStrokes, { gapMm: shxClusterGapMm, pageWidthMm, pageHeightMm });

    const hasVectorGeometry = pipeSegments.length > 0 || circles.length > 0 || allSegments.length >= 4;
    let tierDecision = "FALLBACK_TIER_2_RASTER";
    if (hasVectorGeometry && hasEmbeddedText) tierDecision = "TIER_1_VECTOR_COMPLETE";
    else if (hasVectorGeometry && shxTextClusters.length > 0) tierDecision = "TIER_1_VECTOR_SHX_OCR_ROI";
    else if (hasVectorGeometry) tierDecision = "TIER_1_VECTOR_GEOMETRY_ONLY";

    return {
      engine: "pdfjs-vector-first (Apache-2.0)",
      pageNumber: clampedPage,
      pageCount,
      pageSizeMm: { width: pageWidthMm, height: pageHeightMm },
      ptToMm: PT_TO_MM,
      tierDecision,
      stats: {
        whiteRectsDropped,
        pipeSegmentCount: pipeSegments.length,
        dimensionLineCount: dimensionLines.length,
        dashedLineCount: dashedLines.length,
        tableBorderLineCount: tableAndBorderLines.length,
        circleCount: circles.length,
        weldBalloonCount: circles.filter((c) => c.isWeldBalloon).length,
        pdfShxTextCount: pdfShxTexts.length,
        nativeTextCount: nativeTexts.length,
        shxClusterCount: shxTextClusters.length,
        pipeWidthThresholdMm,
      },
      pipeSegments,
      dimensionLines,
      dashedLines,
      tableAndBorderLines,
      circles,
      pdfShxTexts,
      nativeTexts,
      shxTextClusters,
    };
  } finally {
    await loadingTask.destroy?.();
  }
}
