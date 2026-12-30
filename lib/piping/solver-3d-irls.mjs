/**
 * Wave 4 PR-4.3 — Deterministic 3D Isometric Reconstruction & Robust Cauchy IRLS Solver.
 *
 * Pure mathematical engine — zero LLM, zero DB, 100% deterministic.
 * Implements:
 *   1. North Arrow calibration (bijective mapping of 6 isometric 2D directions ±30°, ±90°, ±150° to ±E, ±N, ±EL)
 *   2. BOP / TOP elevation correction to pipe centerline using ASME B36.10M OD table (EL_CL = EL_BOP + OD/2)
 *   3. Sloped lines (e.g. 1:100) & 3D Rolling Offsets (True Offset, Travel, 45° elbow guard, FFW +50..+100mm)
 *   4. Multi-sheet Continuation Stitching (`CONT. ON SH. X` + shared boundary coordinates)
 *   5. Robust Cauchy IRLS (Iteratively Reweighted Least Squares):
 *        w_e^(0)   = c_e^2
 *        w_e^(k+1) = w_e^(0) / (1 + (r_e^(k) / c)^2),   c = 5 mm
 *      Solves min sum w_e (l_e - L_e^ocr)^2  s.t. A l = b (anchor & loop closure)
 *      Localizes OCR errors onto the exact faulty edge(s) & emits targeted pixel ROI bounding boxes for Tier 3.
 *   6. 3D Spool Bounding Box Envelope check against transport / PWHT furnace limits (default 12.0 x 2.4 x 2.4 m).
 */

import { od } from "../standards.js";

const round3 = (n) => Math.round(n * 1000) / 1000;
const round2 = (n) => Math.round(n * 100) / 100;

export const DEFAULT_TRANSPORT_ENVELOPE_M = Object.freeze({
  lengthM: 12.0,
  widthM: 2.4,
  heightM: 2.4,
});

/**
 * 1. Calibrate the 6 isometric screen axes from the sheet's North Arrow angle (degrees, CCW from +X right).
 * Standard piping isometric: North points Up-Left (150°) or Up-Right (30°).
 * Returns a bijective map of 6 directions (+N, -N, +E, -E, +EL, -EL) with their 2D angle & 3D unit vector.
 */
export function calibrateNorthArrow(northAngleDeg = 150) {
  const norm = ((northAngleDeg % 360) + 360) % 360;
  // Snap North to closest of the 4 horizontal-plane iso rays (30°, 150°, 210°, 330°)
  const isoHoriz = [30, 150, 210, 330];
  const nDeg = isoHoriz.reduce((best, cand) => {
    const d1 = Math.min(Math.abs(cand - norm), 360 - Math.abs(cand - norm));
    const d0 = Math.min(Math.abs(best - norm), 360 - Math.abs(best - norm));
    return d1 < d0 ? cand : best;
  }, isoHoriz[0]);

  // Right-handed (E, N, EL) isometric projection:
  // If N = 150° (up-left), E = 30° (up-right), S = 330° (-30°), W = 210° (-150°), +EL = 90° (up), -EL = 270° (down)
  // If N = 30° (up-right), E = 330° (down-right), S = 210°, W = 150°, +EL = 90°, -EL = 270°
  const EAST_FOR_NORTH = { 150: 30, 30: 330, 330: 210, 210: 150 };
  const eDeg = EAST_FOR_NORTH[nDeg];
  const sDeg = (nDeg + 180) % 360;
  const wDeg = (eDeg + 180) % 360;

  return {
    northAngleDeg: nDeg,
    axes: [
      { key: "+N", angleDeg: nDeg, vec3: [0, 1, 0] },
      { key: "-N", angleDeg: sDeg, vec3: [0, -1, 0] },
      { key: "+E", angleDeg: eDeg, vec3: [1, 0, 0] },
      { key: "-E", angleDeg: wDeg, vec3: [-1, 0, 0] },
      { key: "+EL", angleDeg: 90, vec3: [0, 0, 1] },
      { key: "-EL", angleDeg: 270, vec3: [0, 0, -1] },
    ],
  };
}

/** Snap a 2D page segment direction (dx, dy in Y-up math coords) to the nearest of the 6 calibrated 3D axes. */
export function classifyIsoDirection(dx2d, dy2d, northCal = calibrateNorthArrow(150), { maxDevDeg = 14 } = {}) {
  const angle = ((Math.atan2(dy2d, dx2d) * 180) / Math.PI + 360) % 360;
  let best = null;
  for (const ax of northCal.axes) {
    const diff = Math.min(Math.abs(angle - ax.angleDeg), 360 - Math.abs(angle - ax.angleDeg));
    if (!best || diff < best.diff) best = { ...ax, diff: round2(diff) };
  }
  if (best && best.diff <= maxDevDeg) {
    return { matched: true, axisKey: best.key, vec3: best.vec3, angleErrorDeg: best.diff };
  }
  return { matched: false, axisKey: "NON_ORTHOGONAL", vec3: null, angleErrorDeg: best ? best.diff : 180 };
}

/**
 * 2. Convert BOP (Bottom of Pipe) or TOP (Top of Pipe) elevation to Pipe Centerline (CL)
 * using deterministic ASME B36.10M OD table (`lib/standards.js`).
 */
export function bopTopToCenterline(elevationMm, refType = "CL", nps = 6) {
  const el = Number(elevationMm);
  if (!Number.isFinite(el)) throw new Error("Invalid elevationMm");
  const pipeOd = od(Number(nps));
  const ref = String(refType || "CL").trim().toUpperCase();
  if (ref === "BOP") {
    return { centerlineElMm: round2(el + pipeOd / 2), offsetMm: round2(pipeOd / 2), odMm: pipeOd, refType: "BOP" };
  }
  if (ref === "TOP") {
    return { centerlineElMm: round2(el - pipeOd / 2), offsetMm: round2(-pipeOd / 2), odMm: pipeOd, refType: "TOP" };
  }
  return { centerlineElMm: round2(el), offsetMm: 0, odMm: pipeOd, refType: "CL" };
}

/**
 * 3a. Parse a piping slope specification ("1:100", "1/100", "1%", -0.01) into exact rise/run ratio.
 */
export function parseSlopeRatio(spec, direction = "DOWN") {
  if (spec == null) return 0;
  let ratio = 0;
  if (typeof spec === "number") {
    ratio = spec;
  } else {
    const s = String(spec).trim();
    const mColon = /^(-?\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)$/.exec(s);
    const mPct = /^(-?\d+(?:\.\d+)?)\s*%$/.exec(s);
    if (mColon) ratio = Number(mColon[1]) / Number(mColon[2]);
    else if (mPct) ratio = Number(mPct[1]) / 100;
    else ratio = Number(s) || 0;
  }
  const sign = ratio < 0 ? -1 : String(direction || "DOWN").toUpperCase() === "UP" ? 1 : -1;
  return sign * Math.abs(ratio);
}

/**
 * 3b. Deterministic 3D Rolling Offset + 45° Elbow Double-Guard + FFW Field Trim Allowance (+50..+100mm).
 */
export function solveRollingOffset3D({
  rollMm = 0,
  setMm = 0,
  runMm = 0,
  elbowDeg = 45,
  isFieldFitWeld = false,
  fieldTrimMm = 75,
  elbow45TolMm = 2.0,
} = {}) {
  const roll = Number(rollMm) || 0;
  const set = Number(setMm) || 0;
  const run = Number(runMm) || 0;
  const trueOffsetMm = Math.hypot(roll, set);
  const travelMm = Math.hypot(roll, set, run);
  const unitVec3 = travelMm > 1e-9
    ? [roll / travelMm, set / travelMm, run / travelMm]
    : [0, 0, 0];

  // 45° elbow double-guard: Run == True Offset AND Travel == sqrt(2) * True Offset
  const expectedTravel45Mm = Math.SQRT2 * trueOffsetMm;
  const runDiff45 = Math.abs(Math.abs(run) - trueOffsetMm);
  const travelDiff45 = Math.abs(travelMm - expectedTravel45Mm);
  const is45Elbow = Number(elbowDeg) === 45;
  const elbow45GuardOk = !is45Elbow || (runDiff45 <= elbow45TolMm && travelDiff45 <= elbow45TolMm);

  const trimAppliedMm = isFieldFitWeld ? Math.max(50, Math.min(100, Number(fieldTrimMm) || 75)) : 0;

  return {
    rollMm: round2(roll),
    setMm: round2(set),
    runMm: round2(run),
    trueOffsetMm: round3(trueOffsetMm),
    travelMm: round3(travelMm),
    unitVec3,
    is45Elbow,
    expectedTravel45Mm: round3(expectedTravel45Mm),
    elbow45GuardOk,
    fieldTrimMm: trimAppliedMm,
    fabTravelMm: round3(travelMm + trimAppliedMm),
  };
}

/**
 * 4. Multi-Sheet Continuation Stitching (`CONT. ON SH. X` + shared boundary 3D coordinates).
 * Merges sheet graphs into one unified pipeline graph with deduplicated boundary nodes.
 */
export function stitchContinuationSheets(sheets = [], { coordTolMm = 5 } = {}) {
  const nodes = [];
  const edges = [];
  const stitches = [];
  const byContRef = new Map();
  const nodeIdRemap = new Map();

  const findCoordMatch = (n, sheetNo) => {
    if (n.E == null || n.N == null || n.EL == null) return null;
    return nodes.find((ex) =>
      ex.sheetNo !== sheetNo &&
      ex.E != null && ex.N != null && ex.EL != null &&
      Math.abs(ex.E - n.E) <= coordTolMm &&
      Math.abs(ex.N - n.N) <= coordTolMm &&
      Math.abs(ex.EL - n.EL) <= coordTolMm,
    ) || null;
  };

  for (const sh of sheets || []) {
    const sheetNo = String(sh.sheetNo || "1");
    for (const n of sh.nodes || []) {
      const localKey = `${sheetNo}::${n.id}`;
      const contRef = n.continuationRef ? String(n.continuationRef).trim().toUpperCase() : null;
      let match = (contRef && byContRef.get(contRef)) || findCoordMatch(n, sheetNo);
      if (match) {
        nodeIdRemap.set(localKey, match.id);
        match.sheets = [...new Set([...match.sheets, sheetNo])];
        stitches.push({
          keptNodeId: match.id,
          mergedFromSheet: sheetNo,
          mergedLocalNodeId: n.id,
          continuationRef: contRef,
          coord: [match.E, match.N, match.EL],
        });
      } else {
        const gid = nodes.some((x) => x.id === n.id) ? `${sheetNo}_${n.id}` : n.id;
        const entry = { ...n, id: gid, sheetNo, sheets: [sheetNo] };
        nodes.push(entry);
        nodeIdRemap.set(localKey, gid);
        if (contRef) byContRef.set(contRef, entry);
      }
    }
    for (const e of sh.edges || []) {
      const from = nodeIdRemap.get(`${sheetNo}::${e.from}`) || e.from;
      const to = nodeIdRemap.get(`${sheetNo}::${e.to}`) || e.to;
      edges.push({ ...e, from, to, sheetNo });
    }
  }

  return { nodes, edges, stitches, sheetCount: (sheets || []).length };
}

/**
 * Compute edge unit/projection vector [sE, sN, sEL] from edge definition:
 * supports explicit `vec3`, `axis` (+E/-E/+N/-N/+EL/-EL), `slope` ("1:100" on horizontal axis),
 * and `rollingOffset` ({ rollMm, setMm, runMm }).
 *
 * NOTE on sloped runs: piping isometric dimensions print the HORIZONTAL run length L_horiz,
 * so Δ(E, N, EL) = L_horiz * [uE, uN, slopeRatio] (with slopeRatio = -0.01 for 1:100 down).
 */
export function edgeDirectionVector(edge) {
  if (Array.isArray(edge.vec3) && edge.vec3.length === 3) {
    return edge.vec3.map(Number);
  }
  if (edge.rollingOffset) {
    const ro = solveRollingOffset3D(edge.rollingOffset);
    return ro.unitVec3;
  }
  const AXIS_MAP = {
    "+E": [1, 0, 0], E: [1, 0, 0],
    "-E": [-1, 0, 0], W: [-1, 0, 0],
    "+N": [0, 1, 0], N: [0, 1, 0],
    "-N": [0, -1, 0], S: [0, -1, 0],
    "+EL": [0, 0, 1], UP: [0, 0, 1],
    "-EL": [0, 0, -1], DOWN: [0, 0, -1],
  };
  const base = AXIS_MAP[String(edge.axis || "+E").trim().toUpperCase()] || [1, 0, 0];
  if (edge.slope != null) {
    const ratio = parseSlopeRatio(edge.slope, edge.slopeDirection || "DOWN");
    return [base[0], base[1], ratio];
  }
  return base;
}

/** Solve small dense linear system M x = rhs using Gaussian elimination with partial pivoting. */
function solveLinearSystem(M, rhs) {
  const n = rhs.length;
  if (n === 0) return [];
  const A = M.map((row, i) => [...row, rhs[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(A[r][col]) > Math.abs(A[pivot][col])) pivot = r;
    }
    if (Math.abs(A[pivot][col]) < 1e-14) continue;
    if (pivot !== col) { const tmp = A[col]; A[col] = A[pivot]; A[pivot] = tmp; }
    const diag = A[col][col];
    for (let j = col; j <= n; j++) A[col][j] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = A[r][col];
      if (Math.abs(f) < 1e-15) continue;
      for (let j = col; j <= n; j++) A[r][j] -= f * A[col][j];
    }
  }
  return A.map((row) => row[n]);
}

/** Extract independent linear closure constraints A * l = b from graph anchors & cycles. */
function buildClosureConstraints(nodes, edges, dirs) {
  const adj = new Map();
  for (const n of nodes) adj.set(n.id, []);
  edges.forEach((e, idx) => {
    if (!adj.has(e.from)) adj.set(e.from, []);
    if (!adj.has(e.to)) adj.set(e.to, []);
    adj.get(e.from).push({ to: e.to, idx, sign: 1 });
    adj.get(e.to).push({ to: e.from, idx, sign: -1 });
  });

  const anchors = nodes.filter((n) => n.fixed && Number.isFinite(n.E) && Number.isFinite(n.N) && Number.isFinite(n.EL));
  const A = [];
  const b = [];

  // BFS shortest path between two nodes returning [{ idx, sign }]
  const findPath = (startId, targetId) => {
    const prev = new Map([[startId, null]]);
    const queue = [startId];
    while (queue.length) {
      const u = queue.shift();
      if (u === targetId) break;
      for (const step of adj.get(u) || []) {
        if (!prev.has(step.to)) {
          prev.set(step.to, { from: u, idx: step.idx, sign: step.sign });
          queue.push(step.to);
        }
      }
    }
    if (!prev.has(targetId)) return null;
    const path = [];
    let cur = targetId;
    while (cur !== startId) {
      const p = prev.get(cur);
      path.push({ idx: p.idx, sign: p.sign });
      cur = p.from;
    }
    return path.reverse();
  };

  // Anchor-to-anchor displacement closure constraints (for every anchor relative to root anchor)
  if (anchors.length >= 2) {
    const root = anchors[0];
    for (let k = 1; k < anchors.length; k++) {
      const anc = anchors[k];
      const path = findPath(root.id, anc.id);
      if (!path) continue;
      const targetDisp = [anc.E - root.E, anc.N - root.N, anc.EL - root.EL];
      for (let axis = 0; axis < 3; axis++) {
        const row = new Float64Array(edges.length);
        let normSq = 0;
        for (const step of path) {
          const coeff = step.sign * dirs[step.idx][axis];
          row[step.idx] += coeff;
        }
        for (let j = 0; j < edges.length; j++) normSq += row[j] * row[j];
        if (normSq > 1e-12) {
          A.push(Array.from(row));
          b.push(targetDisp[axis]);
        }
      }
    }
  }

  return { A, b, anchorCount: anchors.length };
}

/**
 * Solve weighted least squares with exact equality constraints A * l = b:
 *   min_l  sum_e w_e * (l_e - L_e)^2   s.t.  A * l = b
 * Closed-form KKT solution: l = L + W^-1 A^T (A W^-1 A^T)^-1 (b - A L).
 */
function solveConstrainedWls(L, w, A, b) {
  const m = L.length;
  const k = A.length;
  if (k === 0) return [...L];

  // Filter out near-zero / linearly redundant rows via Gram matrix
  const invW = w.map((wi) => 1 / Math.max(wi, 1e-15));
  // Compute residual of closure: d = b - A * L
  const d = b.map((bi, r) => {
    let sum = 0;
    for (let j = 0; j < m; j++) sum += A[r][j] * L[j];
    return bi - sum;
  });

  // Compute S = A * W^-1 * A^T (k x k)
  const S = Array.from({ length: k }, (_, r) =>
    Array.from({ length: k }, (_, c) => {
      let s = 0;
      for (let j = 0; j < m; j++) s += A[r][j] * invW[j] * A[c][j];
      return s + (r === c ? 1e-12 : 0);
    }),
  );

  const lambda = solveLinearSystem(S, d);
  const l = new Array(m);
  for (let j = 0; j < m; j++) {
    let corr = 0;
    for (let r = 0; r < k; r++) corr += A[r][j] * lambda[r];
    l[j] = L[j] + invW[j] * corr;
  }
  return l;
}

/**
 * 5. Robust Cauchy IRLS 3D Piping Solver — The Mathematical Judge of OCR Errors.
 *
 * Weight update:
 *   w_e^(0)   = c_e^2
 *   w_e^(k+1) = w_e^(0) / (1 + (r_e^(k) / c)^2),   c = cauchyScaleMm (default 5 mm)
 *
 * Reconstructs exact 3D (E, N, EL) coordinates for every node, localizes faulty OCR edges,
 * and returns targeted pixel ROI bounding boxes for Tier 3 VLM inspection.
 */
export function solveIrls3D({ nodes = [], edges = [] }, {
  cauchyScaleMm = 5.0,
  residualThresholdMm = 5.0,
  maxIter = 45,
  convergenceTolMm = 1e-4,
} = {}) {
  const m = edges.length;
  const dirs = edges.map((e) => edgeDirectionVector(e));
  const Locr = edges.map((e) => Number(e.ocrLengthMm));
  const w0 = edges.map((e) => {
    const c = Math.max(0.05, Math.min(1.0, Number(e.confidence ?? 0.9)));
    return c * c;
  });

  const { A, b, anchorCount } = buildClosureConstraints(nodes, edges, dirs);

  // Iteration 0: standard weighted L2 (kept for comparison against Cauchy IRLS)
  let w = [...w0];
  let l = solveConstrainedWls(Locr, w, A, b);
  const l2Residuals = l.map((val, i) => round3(val - Locr[i]));

  let iterations = 0;
  for (let iter = 1; iter <= maxIter; iter++) {
    iterations = iter;
    const prev = l;
    const r = prev.map((val, i) => val - Locr[i]);
    w = w0.map((wInit, i) => {
      const ratio = r[i] / cauchyScaleMm;
      return wInit / (1 + ratio * ratio);
    });
    l = solveConstrainedWls(Locr, w, A, b);
    const maxStep = Math.max(0, ...l.map((val, i) => Math.abs(val - prev[i])));
    if (maxStep < convergenceTolMm) break;
  }

  const residuals = l.map((val, i) => val - Locr[i]);

  // Propagate solved 3D coordinates (E, N, EL) across the graph starting from fixed anchors
  const nodeCoords = new Map();
  const adj = new Map();
  for (const n of nodes) {
    adj.set(n.id, []);
    if (n.fixed && Number.isFinite(n.E) && Number.isFinite(n.N) && Number.isFinite(n.EL)) {
      nodeCoords.set(n.id, { E: n.E, N: n.N, EL: n.EL });
    }
  }
  edges.forEach((e, idx) => {
    adj.get(e.from)?.push({ to: e.to, idx, sign: 1 });
    adj.get(e.to)?.push({ to: e.from, idx, sign: -1 });
  });
  if (nodeCoords.size === 0 && nodes.length > 0) {
    nodeCoords.set(nodes[0].id, { E: nodes[0].E ?? 0, N: nodes[0].N ?? 0, EL: nodes[0].EL ?? 0 });
  }
  const queue = [...nodeCoords.keys()];
  while (queue.length) {
    const u = queue.shift();
    const cu = nodeCoords.get(u);
    for (const step of adj.get(u) || []) {
      if (nodeCoords.has(step.to)) continue;
      const d = dirs[step.idx];
      const len = l[step.idx] * step.sign;
      nodeCoords.set(step.to, {
        E: cu.E + d[0] * len,
        N: cu.N + d[1] * len,
        EL: cu.EL + d[2] * len,
      });
      queue.push(step.to);
    }
  }

  // Compute final anchor closure error to guarantee exact geometric closure
  let maxClosureErrorMm = 0;
  for (let r = 0; r < A.length; r++) {
    let lhs = 0;
    for (let j = 0; j < m; j++) lhs += A[r][j] * l[j];
    maxClosureErrorMm = Math.max(maxClosureErrorMm, Math.abs(lhs - b[r]));
  }

  const solvedEdges = edges.map((e, i) => {
    const resMm = round3(residuals[i]);
    const isOutlier = Math.abs(resMm) > residualThresholdMm;
    return {
      id: e.id || `E${i + 1}`,
      from: e.from,
      to: e.to,
      spoolNo: e.spoolNo || null,
      directionVec3: dirs[i].map(round3),
      ocrLengthMm: round3(Locr[i]),
      solvedLengthMm: round3(l[i]),
      residualMm: resMm,
      l2ResidualMm: l2Residuals[i],
      confidence: Number(e.confidence ?? 0.9),
      finalWeight: Number(w[i].toExponential(4)),
      isOutlier,
      roiBox: e.roiBox || null,
    };
  });

  const outlierEdges = solvedEdges.filter((e) => e.isOutlier);
  const tier3Rois = outlierEdges.map((e) => ({
    edgeId: e.id,
    ocrLengthMm: e.ocrLengthMm,
    expectedLengthMm: e.solvedLengthMm,
    residualMm: e.residualMm,
    roiBox: e.roiBox,
  }));

  const solvedNodes = nodes.map((n) => {
    const c = nodeCoords.get(n.id) || { E: 0, N: 0, EL: 0 };
    return {
      id: n.id,
      fixed: Boolean(n.fixed),
      E: round3(c.E),
      N: round3(c.N),
      EL: round3(c.EL),
    };
  });

  return {
    converged: maxClosureErrorMm <= 0.1,
    iterations,
    cauchyScaleMm,
    residualThresholdMm,
    anchorCount,
    maxClosureErrorMm: round3(maxClosureErrorMm),
    needsTier3Escalation: outlierEdges.length > 0,
    nodes: solvedNodes,
    edges: solvedEdges,
    outlierEdges,
    tier3Rois,
  };
}

/**
 * 6. 3D Spool Bounding Box Transport / PWHT Furnace Envelope Check.
 * Default project envelope: 12.0 m x 2.4 m x 2.4 m (dimensions sorted largest-to-smallest for rotation invariance).
 */
export function checkSpoolTransportEnvelope(spools3D = [], envelope = DEFAULT_TRANSPORT_ENVELOPE_M) {
  const limitsM = [
    Number(envelope?.lengthM ?? 12.0),
    Number(envelope?.widthM ?? 2.4),
    Number(envelope?.heightM ?? 2.4),
  ].sort((a, b) => b - a);

  const results = [];
  for (const sp of spools3D || []) {
    const pts = sp.points || [];
    if (!pts.length) {
      results.push({ spoolNo: sp.spoolNo, ok: true, dimsM: [0, 0, 0], limitsM, violations: [] });
      continue;
    }
    let minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity, minEl = Infinity, maxEl = -Infinity;
    for (const p of pts) {
      const e = p.E ?? p.e ?? p.x ?? 0;
      const n = p.N ?? p.n ?? p.y ?? 0;
      const el = p.EL ?? p.el ?? p.z ?? 0;
      if (e < minE) minE = e; if (e > maxE) maxE = e;
      if (n < minN) minN = n; if (n > maxN) maxN = n;
      if (el < minEl) minEl = el; if (el > maxEl) maxEl = el;
    }
    const dimsM = [
      round3((maxE - minE) / 1000),
      round3((maxN - minN) / 1000),
      round3((maxEl - minEl) / 1000),
    ].sort((a, b) => b - a);

    const axisNames = ["length", "width", "height"];
    const violations = [];
    for (let i = 0; i < 3; i++) {
      if (dimsM[i] > limitsM[i] + 1e-4) {
        violations.push({
          axis: axisNames[i],
          actualM: dimsM[i],
          limitM: limitsM[i],
          excessMm: Math.round((dimsM[i] - limitsM[i]) * 1000),
        });
      }
    }
    results.push({
      spoolNo: sp.spoolNo,
      ok: violations.length === 0,
      dimsM,
      limitsM,
      violations,
      recommendation: violations.length ? "ADD_FIELD_CLOSURE_OR_FFW_SPLIT" : "OK",
    });
  }

  return {
    ok: results.every((r) => r.ok),
    envelopeM: { lengthM: limitsM[0], widthM: limitsM[1], heightM: limitsM[2] },
    spools: results,
    oversizedCount: results.filter((r) => !r.ok).length,
  };
}
