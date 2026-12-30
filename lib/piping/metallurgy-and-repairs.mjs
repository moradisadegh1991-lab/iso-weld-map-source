/**
 * Deterministic Weld Repair Governance (R1/R2/C1), Dual-Welder Pass Attribution,
 * Metallurgy Gates (PWHT B31.3 Table 331.1.1/331.1.3 Note 4, NACE MR0175 Hardness
 * & <=1% Ni, API RP 578 PMI, IPS-C-PI-240 §7.4.2 / ISO 17781 Ferrite), and
 * Consumable Re-Bake Control (PR-3.2).
 *
 * Pure deterministic engineering rules — zero LLM, zero DB.
 */
import { normalizeStandards } from "./geometry-checks.mjs";

const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * Determine which welder is responsible for a defect based on the pass
 * (root vs fill/cap) for ASME B31.3 §341.3.4 progressive penalties & reject rate.
 */
export function responsibleWelderForPass({ welderId = null, rootWelderId = null, fillCapWelderId = null, defectPass = "root" }) {
  if (defectPass === "fill_cap") return fillCapWelderId || welderId || rootWelderId || null;
  if (defectPass === "root") return rootWelderId || welderId || fillCapWelderId || null;
  return rootWelderId || fillCapWelderId || welderId || null;
}

/**
 * Convert a 12-hour clock range [fromHr, toHr] into one or two linear intervals on [0, 12]
 * so wrap-around arcs (e.g. 11:00 to 01:30) are handled cleanly.
 */
function clockIntervals(fromHr, toHr) {
  const a = ((Number(fromHr) % 12) + 12) % 12;
  const b = ((Number(toHr) % 12) + 12) % 12;
  if (Math.abs(a - b) < 1e-9) return [[0, 12]]; // full circumference
  return a < b ? [[a, b]] : [[a, 12], [0, b]];
}

/** True when two clock sectors around a pipe circumference overlap. */
export function clockSectorsOverlap(aFrom, aTo, bFrom, bTo) {
  const ia = clockIntervals(aFrom, aTo);
  const ib = clockIntervals(bFrom, bTo);
  for (const [a1, a2] of ia) {
    for (const [b1, b2] of ib) {
      if (Math.max(a1, b1) < Math.min(a2, b2) + 1e-6) return true;
    }
  }
  return false;
}

/**
 * Deterministic R1 / R2 / C1 repair suffix governance:
 * - Never permits creating a new Joint ID for a repair.
 * - Counts prior non-cutout repairs overlapping [clockFrom, clockTo].
 * - Max 2 repairs in an overlapping clock sector; a 3rd overlapping defect
 *   FORCES a full Cut-Out (`C1`, or `C2` if a previous cutout occurred).
 */
export function decideNextRepairSuffix({ existingRepairs = [], clockFromHr, clockToHr, forceCutout = false }) {
  const f = num(clockFromHr), t = num(clockToHr);
  if (f === null || t === null || f < 0 || f > 12 || t < 0 || t > 12) {
    return { ok: false, reason: "موقعیت ساعتی عیب (۰ تا ۱۲) الزامی و باید معتبر باشد." };
  }

  // Only repairs after the most recent cutout count toward the current joint's 2-repair cap
  const sorted = [...existingRepairs].sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
  let lastCutoutIdx = -1;
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i].repair_kind === "cutout") lastCutoutIdx = i;
  }
  const activeRepairs = sorted.slice(lastCutoutIdx + 1);
  const cutoutsSoFar = sorted.filter((r) => r.repair_kind === "cutout").length;
  const overlapping = activeRepairs.filter((r) =>
    r.repair_kind === "repair" && clockSectorsOverlap(r.clock_from_hr, r.clock_to_hr, f, t),
  );

  const mustCutout = forceCutout || overlapping.length >= 2 || activeRepairs.filter((r) => r.repair_kind === "repair").length >= 2;
  if (mustCutout) {
    const suffix = cutoutsSoFar === 0 ? "C1" : "C2";
    return {
      ok: true,
      repairSuffix: suffix,
      repairKind: "cutout",
      forcedCutout: !forceCutout,
      overlappingCount: overlapping.length,
      reason: overlapping.length >= 2
        ? `حداکثر ۲ بار تعمیر در موضع ساعتی هم‌پوشان (${f}–${t}) تکمیل شده؛ برش کامل (${suffix}) و Fit-Up جدید الزامی است.`
        : `برش کامل (${suffix}) ثبت می‌شود و نیازمند تایید Fit-Up جدید است.`,
    };
  }

  const nextNum = activeRepairs.filter((r) => r.repair_kind === "repair").length + 1;
  return {
    ok: true,
    repairSuffix: `R${nextNum}`,
    repairKind: "repair",
    forcedCutout: false,
    overlappingCount: overlapping.length,
    reason: `تعمیر ${`R${nextNum}`} متصل به شناسه سرجوش اصلی مجاز است.`,
  };
}

/**
 * Hard closure gate for a repair record:
 * Must remain OPEN until re-NDT passes AND all B31.3 §341.3.4 penalty welds pass,
 * plus Fit-Up verification for C1 cutouts and re-PWHT if repaired post-PWHT.
 */
export function evaluateRepairClosure({
  repairKind = "repair",
  reNdtAccepted = false,
  penaltyWeldsRequired = 0,
  penaltyWeldsAccepted = 0,
  newFitupVerified = false,
  triggeredPostPwht = false,
  pwhtStatus = "not_required",
}) {
  const blockers = [];
  if (!reNdtAccepted) blockers.push("آزمون NDT مجدد سرجوش تعمیرشده هنوز پذیرفته نشده است.");
  if (Number(penaltyWeldsAccepted) < Number(penaltyWeldsRequired)) {
    blockers.push(`از ${penaltyWeldsRequired} سرجوش جریمه (§341.3.4) تنها ${penaltyWeldsAccepted} مورد پذیرفته شده است.`);
  }
  if (repairKind === "cutout" && !newFitupVerified) {
    blockers.push("برای برش کامل (C1/C2) تایید Fit-Up جدید پیش از بستن الزامی است.");
  }
  if (triggeredPostPwht && pwhtStatus !== "passed") {
    blockers.push("به‌دلیل تعمیر پس از PWHT، تکرار و قبولی PWHT پیش از بستن تعمیر الزامی است.");
  }
  return { canClose: blockers.length === 0, blockers };
}

/**
 * ASME B31.3 Table 331.1.1 PWHT temperature ranges (°C) & Table 331.1.3 Note 4 exemption check.
 */
export const B313_PWHT_BANDS = {
  "P-1":  { minC: 593, maxC: 650, maxExemptThicknessMm: 19.0 },
  "P-3":  { minC: 593, maxC: 718, maxExemptThicknessMm: 16.0 },
  "P-4":  { minC: 704, maxC: 746, maxExemptThicknessMm: 13.0 },
  "P-5A": { minC: 704, maxC: 760, maxExemptThicknessMm: 13.0 },
  "P-5B": { minC: 730, maxC: 775, maxExemptThicknessMm: 0 }, // P91/P92 never exempt
};

export function evaluatePwht({
  pNumber = "P-1",
  wallThicknessMm = null,
  pwhtTempC = null,
  pwhtSoakMin = null,
  sourService = false,
  stressCorrosionService = false,
  chartUri = null,
  requestExemption = false,
}) {
  const key = String(pNumber || "P-1").toUpperCase().replace(/^P(\d)/, "P-$1");
  const band = B313_PWHT_BANDS[key] || B313_PWHT_BANDS["P-1"];
  const t = num(wallThicknessMm);

  if (requestExemption) {
    // Table 331.1.3 Note 4: exemptions DO NOT apply when service/spec mandates PWHT (e.g., sour / H2S / amine / caustic SCC)
    if (sourService || stressCorrosionService) {
      return {
        ok: false,
        status: "pending",
        clause: "ASME B31.3 Table 331.1.3 Note 4",
        reasons: ["معافیت PWHT در سرویس ترش (Sour / NACE) یا مستعد ترک خوردگی تنشی مجاز نیست (Note 4)."],
      };
    }
    if (t === null || t > band.maxExemptThicknessMm) {
      return {
        ok: false,
        status: "pending",
        clause: "ASME B31.3 Table 331.1.3",
        reasons: [`ضخامت ${t ?? "نامشخص"} mm بالاتر از سقف معافیت ${band.maxExemptThicknessMm} mm برای ${key} است.`],
      };
    }
    return {
      ok: true,
      status: "exempt",
      clause: "ASME B31.3 Table 331.1.3",
      reasons: [],
    };
  }

  const reasons = [];
  const temp = num(pwhtTempC);
  const soak = num(pwhtSoakMin);
  if (temp === null || temp < band.minC || temp > band.maxC) {
    reasons.push(`دمای PWHT (${temp ?? "—"}°C) خارج از بازه جدول 331.1.1 برای ${key} [${band.minC}..${band.maxC}°C] است.`);
  }
  const minSoak = Math.max(60, t ? Math.round((t / 25.4) * 60) : 60);
  if (soak === null || soak < minSoak) {
    reasons.push(`زمان نگهداری PWHT (${soak ?? "—"} دقیقه) کمتر از حداقل ${minSoak} دقیقه است.`);
  }
  if (!String(chartUri || "").trim()) {
    reasons.push("پیوست چارت حرارتی (PWHT Chart) برای قبولی الزامی است.");
  }
  return {
    ok: reasons.length === 0,
    status: reasons.length === 0 ? "passed" : "pending",
    clause: "ASME B31.3 Table 331.1.1",
    expectedBandC: [band.minC, band.maxC],
    minSoakMin: minSoak,
    reasons,
  };
}

/**
 * NACE MR0175 / ISO 15156 Production Hardness & <=1% Ni Electrode Gate for Sour Service.
 */
export function evaluateHardness({ value, scale = "HRC", sourService = false, electrodeNiPct = null, standards = null }) {
  const std = normalizeStandards(standards);
  const v = num(value);
  const sc = String(scale || "HRC").toUpperCase();
  const reasons = [];

  if (v === null || v <= 0) {
    reasons.push("مقدار سختی‌سنجی معتبر نیست.");
  } else if (sourService) {
    if (sc === "HRC" && v > std.sour_max_hrc) {
      reasons.push(`سختی ${v} HRC بیش از سقف سرویس ترش (${std.sour_max_hrc} HRC — NACE MR0175) است.`);
    } else if (sc === "HV10" && v > std.sour_max_hv10) {
      reasons.push(`سختی ${v} HV10 بیش از سقف سرویس ترش (${std.sour_max_hv10} HV10 — NACE MR0175) است.`);
    } else if (sc === "HBW") {
      const cap = std.sour_strict_hbw ? std.sour_max_hbw : Math.max(std.sour_max_hbw, 237);
      if (v > cap) reasons.push(`سختی ${v} HBW بیش از سقف سرویس ترش (${cap} HBW) است.`);
    }
  }

  const ni = num(electrodeNiPct);
  if (sourService && ni !== null && ni > std.sour_max_ni_pct) {
    reasons.push(`درصد نیکل الکترود (${ni}%) بیش از حد مجاز سرویس ترش (${std.sour_max_ni_pct}% Ni — NACE MR0175) است.`);
  }

  return {
    ok: reasons.length === 0,
    verdict: reasons.length === 0 ? "pass" : "fail",
    clause: "NACE MR0175 / ISO 15156",
    reasons,
  };
}

/**
 * API RP 578 Positive Material Identification (PMI: XRF / OES).
 */
export function evaluatePmi({ method, result, reportNo = null }) {
  const m = String(method || "").toUpperCase();
  const r = String(result || "").toLowerCase();
  const reasons = [];
  if (!["XRF", "OES"].includes(m)) reasons.push("روش PMI باید XRF یا OES باشد (API RP 578).");
  if (!["pass", "fail"].includes(r)) reasons.push("نتیجه PMI باید pass یا fail باشد.");
  if (r === "pass" && !String(reportNo || "").trim()) reasons.push("شماره گزارش PMI برای قبولی الزامی است.");
  if (r === "fail") reasons.push("تطابق آلیاژ PMI مردود است — جداسازی/NCR الزامی است.");
  return { ok: reasons.length === 0 && r === "pass", verdict: reasons.length === 0 && r === "pass" ? "pass" : "fail", clause: "API RP 578", reasons };
}

/**
 * Ferrite Number / Percentage Gate:
 * - Austenitic SS: IPS-C-PI-240 §7.4.2 (3%–10% Ferrite)
 * - Duplex / Super Duplex: ISO 17781 (30%–70% Ferrite)
 */
export function evaluateFerrite({ ferritePct = null, ferriteFn = null, materialGroup = "AUSTENITIC_SS", standards = null }) {
  const std = normalizeStandards(standards);
  const mat = String(materialGroup || "AUSTENITIC_SS").toUpperCase();
  const isDuplex = /DUPLEX/.test(mat);
  const val = num(ferritePct ?? ferriteFn);
  const reasons = [];
  const standard = isDuplex ? "ISO_17781" : "IPS_C_PI_240";
  const min = isDuplex ? 30 : std.ferrite_min_pct;
  const max = isDuplex ? 70 : std.ferrite_max_pct;

  if (val === null) {
    reasons.push("مقدار فریت ثبت نشده است.");
  } else if (val < min || val > max) {
    reasons.push(`عدد/درصد فریت (${val}) خارج از بازه مجاز [${min}..${max}] (${isDuplex ? "ISO 17781 دوپلکس" : "IPS-C-PI-240 §7.4.2 آستنیتی"}) است.`);
  }
  return { ok: reasons.length === 0, verdict: reasons.length === 0 ? "pass" : "fail", standard, range: [min, max], reasons };
}

/**
 * Electrode Re-Bake Governance: max 2 re-bakes allowed; 3rd attempt forces quarantine/scrap.
 */
export function evaluateConsumableRebake({ currentRebakeCount = 0, bakeTempC = null }) {
  const count = Number(currentRebakeCount || 0);
  const temp = num(bakeTempC);
  const reasons = [];
  if (count >= 2) reasons.push("سقف مجاز ۲ بار Re-bake الکترود تکمیل شده است — بچ باید قرنطینه/اسکرپ شود.");
  if (temp === null || temp < 100 || temp > 450) reasons.push("دمای آون پخت الکترود باید در بازه معتبر ۱۰۰ تا ۴۵۰ درجه سانتی‌گراد باشد.");
  return { ok: reasons.length === 0, nextCount: count + 1, reasons };
}
