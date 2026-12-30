/**
 * Deterministic Petrochemical Piping Geometric & IFC Pre-Release Engine (PR-3.1).
 *
 * Pure functions — zero LLM, zero DB, 100% deterministic.
 * Implements:
 *   - ASME B31.3 §328.5.2 Socket Weld withdrawal gap (1.5 mm / 1/16 in)
 *   - IPS-C-PI-240 minimum weld spacing / pup-piece length:
 *       general: max(4t, 50 mm); Duplex / P91 / Nickel alloys: max(5t, 100 mm)
 *       branch-to-girth weld clearance: >= 100 mm
 *       longitudinal seam rotation on welded pipe: >= 100 mm or >= 30 deg
 *   - 3D Rolling Offset exact math:
 *       True Offset = sqrt(Roll^2 + Set^2)
 *       Travel      = sqrt(Roll^2 + Set^2 + Run^2)
 *     + Field Fit Weld (FFW) Field Trim Allowance (+50..+100 mm) with ASME B16.9/B16.5 Take-Out & root gap
 *   - Multi-sheet CONTINUATION boundary de-duplication (no double-count / no dropped boundary welds)
 *   - 4-Way IFC Pre-Release Gate (P&ID, Line List, Piping Class IPS-E-PI-221, Stress/GA)
 */

export const DEFAULT_IPS_NACE_STANDARDS = Object.freeze({
  profile_code: "IPS_NACE",
  hydro_hold_min: 60,
  pneumatic_hold_min: 60,
  austenitic_chloride_max_ppm: 50,
  normal_rt_pct: 10,
  category_m_rt_pct: 100,
  min_weld_spacing_t_factor: 4,
  min_weld_spacing_mm: 50,
  alloy_weld_spacing_t_factor: 5,
  alloy_weld_spacing_mm: 100,
  branch_to_girth_min_mm: 100,
  longitudinal_seam_min_mm: 100,
  longitudinal_seam_min_deg: 30,
  socket_weld_gap_mm: 1.5,
  field_trim_allowance_mm: 75,
  sour_max_hrc: 22,
  sour_max_hv10: 248,
  sour_max_hbw: 200,
  sour_strict_hbw: false,
  sour_max_ni_pct: 1.0,
  ferrite_min_pct: 3.0,
  ferrite_max_pct: 10.0,
});

export const ASME_BASE_STANDARDS = Object.freeze({
  ...DEFAULT_IPS_NACE_STANDARDS,
  profile_code: "ASME_BASE",
  hydro_hold_min: 10,
  pneumatic_hold_min: 10,
  normal_rt_pct: 5,
  category_m_rt_pct: 20,
});

const HIGH_ALLOY_GROUPS = new Set(["DUPLEX", "SUPER_DUPLEX", "P91", "P92", "NICKEL", "INCONEL", "MONEL", "HASTELLOY", "9CR"]);

const num = (v, fallback = null) => {
  if (v === null || v === undefined || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const round2 = (x) => Math.round(x * 100) / 100;

export function normalizeStandards(row = null) {
  const base = row?.profile_code === "ASME_BASE" ? ASME_BASE_STANDARDS : DEFAULT_IPS_NACE_STANDARDS;
  if (!row) return { ...base };
  const out = { ...base };
  for (const k of Object.keys(base)) {
    if (row[k] !== undefined && row[k] !== null) {
      out[k] = typeof base[k] === "boolean" ? Boolean(row[k]) : typeof base[k] === "number" ? Number(row[k]) : row[k];
    }
  }
  return out;
}

/**
 * ASME B31.3 §328.5.2 — Socket Weld axial withdrawal gap (~1.5 mm / 1/16 in before welding).
 */
export function checkSocketWeldGap({ weldNo, weldKind, gapMm, standards = null }) {
  const std = normalizeStandards(standards);
  const kind = String(weldKind || "").toUpperCase();
  if (kind !== "SW" && kind !== "SOCKET") {
    return { applicable: false, ok: true, clause: "ASME B31.3 §328.5.2" };
  }
  const target = std.socket_weld_gap_mm; // 1.5 mm default
  const g = num(gapMm);
  if (g === null) {
    return {
      applicable: true,
      ok: false,
      severity: "warn",
      code: "SW_GAP_UNVERIFIED",
      clause: "ASME B31.3 §328.5.2",
      targetMm: target,
      actualMm: null,
      message: `جوش ساکت ${weldNo || "—"}: گپ عقب‌نشینی ${target} mm (1/16 in) قبل از جوشکاری ثبت/تایید نشده است.`,
    };
  }
  const minOk = Math.max(1.0, round2(target - 0.5));
  const maxOk = round2(target + 1.5);
  const ok = g >= minOk && g <= maxOk;
  return {
    applicable: true,
    ok,
    severity: ok ? "ok" : "fail",
    code: ok ? "SW_GAP_OK" : "SW_GAP_OUT_OF_RANGE",
    clause: "ASME B31.3 §328.5.2",
    targetMm: target,
    actualMm: g,
    message: ok
      ? `گپ ساکت ${weldNo || "—"} = ${g} mm (مطابق §328.5.2)`
      : `گپ ساکت ${weldNo || "—"} برابر ${g} mm خارج از بازه مجاز [${minOk}..${maxOk} mm] (هدف ${target} mm، §328.5.2).`,
  };
}

/**
 * IPS-C-PI-240 — Minimum spacing between adjacent circumferential welds / pup piece length.
 * General: max(4t, 50 mm); Duplex / P91 / Nickel alloys: max(5t, 100 mm).
 */
export function minWeldSpacingMm({ wallThicknessMm = 0, materialGroup = "CS", standards = null } = {}) {
  const std = normalizeStandards(standards);
  const t = Math.max(0, num(wallThicknessMm, 0));
  const mat = String(materialGroup || "CS").toUpperCase().replace(/[\s-]+/g, "_");
  const isHighAlloy = HIGH_ALLOY_GROUPS.has(mat) || /DUPLEX|P91|P92|NICKEL|INCONEL|625|825/.test(mat);
  const factor = isHighAlloy ? std.alloy_weld_spacing_t_factor : std.min_weld_spacing_t_factor;
  const floorMm = isHighAlloy ? std.alloy_weld_spacing_mm : std.min_weld_spacing_mm;
  return {
    minMm: round2(Math.max(factor * t, floorMm)),
    factor,
    floorMm,
    isHighAlloy,
    clause: "IPS-C-PI-240",
  };
}

/**
 * Check adjacent welds spacing, pup piece length, branch-to-girth clearance, and longitudinal seam rotation.
 */
export function checkPipingSpacingAndSeams({
  segments = [],
  branchClearances = [],
  seamRotations = [],
  wallThicknessMm = 0,
  materialGroup = "CS",
  standards = null,
}) {
  const std = normalizeStandards(standards);
  const spacingReq = minWeldSpacingMm({ wallThicknessMm, materialGroup, standards: std });
  const issues = [];

  for (const seg of segments || []) {
    const lenMm = num(seg.lengthMm);
    if (lenMm === null) continue;
    const segT = num(seg.wallThicknessMm, wallThicknessMm);
    const req = minWeldSpacingMm({ wallThicknessMm: segT, materialGroup: seg.materialGroup || materialGroup, standards: std });
    if (lenMm < req.minMm) {
      issues.push({
        code: "MIN_WELD_SPACING",
        severity: "fail",
        clause: "IPS-C-PI-240",
        ref: seg.id || seg.label || "pup",
        actualMm: round2(lenMm),
        requiredMm: req.minMm,
        message: `فاصله سرجوش / طول Pup Piece (${seg.id || "—"}) برابر ${round2(lenMm)} mm کمتر از حداقل مجاز ${req.minMm} mm (max(${req.factor}t, ${req.floorMm}mm)) است.`,
      });
    }
  }

  for (const br of branchClearances || []) {
    const dist = num(br.distanceMm);
    if (dist !== null && dist < std.branch_to_girth_min_mm) {
      issues.push({
        code: "BRANCH_TO_GIRTH_CLEARANCE",
        severity: "fail",
        clause: "IPS-C-PI-240",
        ref: br.branchId || br.weldNo || "branch",
        actualMm: round2(dist),
        requiredMm: std.branch_to_girth_min_mm,
        message: `فاصله انشعاب تا جوش محیطی (${br.branchId || br.weldNo || "—"}) برابر ${round2(dist)} mm کمتر از حداقل ${std.branch_to_girth_min_mm} mm است.`,
      });
    }
  }

  for (const sm of seamRotations || []) {
    const arcMm = num(sm.offsetMm);
    const deg = num(sm.rotationDeg);
    const okByMm = arcMm !== null && arcMm >= std.longitudinal_seam_min_mm;
    const okByDeg = deg !== null && deg >= std.longitudinal_seam_min_deg;
    if (!okByMm && !okByDeg) {
      issues.push({
        code: "LONGITUDINAL_SEAM_ROTATION",
        severity: "fail",
        clause: "IPS-C-PI-240",
        ref: sm.weldNo || sm.spoolNo || "seam",
        actualMm: arcMm,
        actualDeg: deg,
        requiredMm: std.longitudinal_seam_min_mm,
        requiredDeg: std.longitudinal_seam_min_deg,
        message: `چرخش درز طولی لوله درزدار (${sm.weldNo || sm.spoolNo || "—"}) ناکافی است (حداقل ${std.longitudinal_seam_min_mm} mm یا ${std.longitudinal_seam_min_deg}° لازم است).`,
      });
    }
  }

  return {
    ok: issues.length === 0,
    minSpacingMm: spacingReq.minMm,
    branchMinMm: std.branch_to_girth_min_mm,
    seamMinMm: std.longitudinal_seam_min_mm,
    seamMinDeg: std.longitudinal_seam_min_deg,
    issues,
  };
}

/**
 * 3D Rolling Offset & Cut Length with ASME B16.9/B16.5 Take-Out, root gap, and FFW Field Trim Allowance.
 */
export function computeRollingOffset({
  rollMm = 0,
  setMm = 0,
  runMm = 0,
  takeOutStartMm = 0,
  takeOutEndMm = 0,
  rootGapMm = 0,
  isFieldFitWeld = false,
  fieldFitEnds = 1,
  trimAllowanceMm = null,
  standards = null,
}) {
  const std = normalizeStandards(standards);
  const roll = num(rollMm, 0);
  const set = num(setMm, 0);
  const run = num(runMm, 0);
  const trueOffsetMm = round2(Math.hypot(roll, set));
  const travelMm = round2(Math.hypot(roll, set, run));
  const angleDeg = travelMm > 0 ? round2((Math.asin(Math.min(1, trueOffsetMm / travelMm)) * 180) / Math.PI) : 0;

  const toA = Math.max(0, num(takeOutStartMm, 0));
  const toB = Math.max(0, num(takeOutEndMm, 0));
  const gap = Math.max(0, num(rootGapMm, 0));
  const trimPerEnd = isFieldFitWeld ? Math.max(50, Math.min(150, num(trimAllowanceMm, std.field_trim_allowance_mm))) : 0;
  const totalTrimMm = round2(trimPerEnd * (isFieldFitWeld ? Math.max(1, num(fieldFitEnds, 1)) : 0));
  const netCutMm = round2(Math.max(0, travelMm - toA - toB - gap));
  const fabCutMm = round2(netCutMm + totalTrimMm);

  return {
    rollMm: round2(roll),
    setMm: round2(set),
    runMm: round2(run),
    trueOffsetMm,
    travelMm,
    angleDeg,
    takeOutTotalMm: round2(toA + toB),
    rootGapMm: round2(gap),
    fieldTrimAllowanceMm: totalTrimMm,
    netCutMm,
    fabCutMm,
  };
}

/**
 * Multi-sheet CONTINUATION boundary de-duplication.
 * Prevents double-counting or dropping boundary welds between consecutive sheets of the same line.
 *
 * @param {Array<{ sheetNo: string, welds: Array<object> }>} sheets
 */
export function deduplicateContinuationSheets(sheets = [], { coordTolMm = 2 } = {}) {
  const merged = [];
  const duplicates = [];
  const byContKey = new Map();

  const sameCoord = (a, b) =>
    a.posE != null && b.posE != null &&
    Math.abs(a.posE - b.posE) <= coordTolMm &&
    Math.abs(a.posN - b.posN) <= coordTolMm &&
    Math.abs(a.posEl - b.posEl) <= coordTolMm;

  for (const sheet of sheets || []) {
    const sheetNo = String(sheet.sheetNo || "1");
    for (const w of sheet.welds || []) {
      const contRef = w.continuationRef ? String(w.continuationRef).trim().toUpperCase() : null;
      let match = null;
      if (contRef && byContKey.has(contRef)) {
        match = byContKey.get(contRef);
      } else if (w.uci) {
        match = merged.find((m) => m.uci && m.uci === w.uci) || null;
      }
      if (!match && w.posE != null) {
        match = merged.find((m) => m.sheetNo !== sheetNo && sameCoord(m, w)) || null;
      }

      if (match) {
        duplicates.push({
          keptWeldUid: match.weldUid,
          keptSheet: match.sheetNo,
          droppedSheet: sheetNo,
          droppedWeldNo: w.weldNo,
          reason: contRef ? `CONTINUATION:${contRef}` : w.uci ? `UCI:${w.uci}` : "COINCIDENT_3D_BOUNDARY",
        });
        match.continuedOnSheets = [...new Set([...(match.continuedOnSheets || [match.sheetNo]), sheetNo])];
      } else {
        const entry = { ...w, sheetNo, continuedOnSheets: [sheetNo] };
        merged.push(entry);
        if (contRef) byContKey.set(contRef, entry);
      }
    }
  }

  return {
    welds: merged,
    duplicatesRemoved: duplicates,
    sheetCount: (sheets || []).length,
  };
}

/**
 * Deterministic 4-Way IFC Pre-Release Checklist Gate.
 */
export function evaluateIfcChecklist(row = null) {
  const checks = [
    { key: "pid", ok: Boolean(row?.pid_checked), label: "تطبیق با P&ID", ref: row?.pid_ref || null },
    { key: "line_list", ok: Boolean(row?.line_list_checked), label: "تطبیق با Line List", ref: row?.line_list_ref || null },
    { key: "piping_class", ok: Boolean(row?.piping_class_checked), label: "تطبیق با کلاس پایپینگ (IPS-E-PI-221)", ref: row?.piping_class_ref || null },
    { key: "stress_ga", ok: Boolean(row?.stress_ga_checked), label: "تطبیق با Stress / GA و ساپورت‌ها", ref: row?.stress_ga_ref || null },
  ];
  const missing = checks.filter((c) => !c.ok);
  return {
    ready: missing.length === 0,
    releasedForShop: Boolean(row?.released_for_shop),
    checks,
    missing,
  };
}

/**
 * Run all deterministic geometric checks on a parsed PCF dataset against project standards.
 */
export function runPcfGeometryChecks(parsed, { standards = null, wallThicknessMm = 0, materialGroup = "CS" } = {}) {
  const std = normalizeStandards(standards);
  const findings = [];

  // 1. Socket Weld gap verification (B31.3 §328.5.2)
  for (const w of parsed.welds || []) {
    const sw = checkSocketWeldGap({ weldNo: w.weldNo, weldKind: w.weldKind, gapMm: w.socketGapMm, standards: std });
    if (sw.applicable && !sw.ok) findings.push(sw);
  }

  // 2. Minimum pipe pup-piece length & weld spacing (IPS-C-PI-240)
  const pipeSegments = (parsed.components || [])
    .filter((c) => c.type === "PIPE" && c.lengthMm > 0)
    .map((c, idx) => ({
      id: c.spoolNo ? `${c.spoolNo}#P${idx + 1}` : `P${idx + 1}`,
      lengthMm: c.lengthMm,
      wallThicknessMm,
      materialGroup,
    }));
  const spacing = checkPipingSpacingAndSeams({
    segments: pipeSegments,
    wallThicknessMm,
    materialGroup,
    standards: std,
  });
  findings.push(...spacing.issues);

  // 3. Rolling offsets detected on 3D pipe runs (dx, dy, dz all non-zero)
  const rollingOffsets = [];
  for (const c of parsed.components || []) {
    if (c.type !== "PIPE" || c.endPoints.length < 2) continue;
    const [a, b] = c.endPoints;
    const dx = Math.abs(b.e - a.e);
    const dy = Math.abs(b.n - a.n);
    const dz = Math.abs(b.el - a.el);
    const nonzeroAxes = [dx, dy, dz].filter((v) => v > 1).length;
    if (nonzeroAxes === 3) {
      const ro = computeRollingOffset({
        rollMm: dx,
        setMm: dy,
        runMm: dz,
        isFieldFitWeld: Boolean(c.isFieldFit),
        trimAllowanceMm: c.fieldTrimMm || std.field_trim_allowance_mm,
        standards: std,
      });
      rollingOffsets.push({ spoolNo: c.spoolNo || null, ...ro });
    }
  }

  return {
    ok: findings.every((f) => f.severity !== "fail"),
    warningCount: findings.filter((f) => f.severity === "warn").length,
    failCount: findings.filter((f) => f.severity === "fail").length,
    minWeldSpacingMm: spacing.minSpacingMm,
    findings,
    rollingOffsets,
  };
}
