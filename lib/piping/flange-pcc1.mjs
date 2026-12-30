/**
 * Deterministic ASME PCC-1 Flange Integrity Management Engine (PR-3.3).
 *
 * Pure deterministic engineering rules — zero LLM, zero DB:
 *   - Free-state alignment tolerances (PCC-1 Appendix E):
 *       Lateral <= 1.5 mm, Parallelism <= 0.8 mm, Rotational <= 3.0 mm,
 *       Gap <= 2 × gasket thickness, Serrations scratch-free
 *   - Tightening method (torque_wrench / hydraulic_tensioner / ultrasonic) with
 *     hard tool calibration expiry gate, friction K-factor / lubricant,
 *     star-pattern sequence (30% -> 60% -> 100%) + continuous clockwise pass
 *   - Multi-stage QR lifecycle:
 *       registered -> face_inspected -> gasket_installed -> torqued -> reinstated
 *     (post-test reinstatement requires NEW permanent gasket)
 *   - Rotating equipment nozzle alignment (Dial Indicator <= 0.05 mm)
 *   - Slip-on / Orifice flange verification (IPS-C-PI-240 §7.6)
 */

export const PCC1_LIMITS = Object.freeze({
  lateralMaxMm: 1.5,
  parallelismMaxMm: 0.8,
  rotationalMaxMm: 3.0,
  gapGasketFactor: 2.0,
  rotatingNozzleDialMaxMm: 0.05,
  kFactorMin: 0.08,
  kFactorMax: 0.35,
});

export const FLANGE_STAGES = Object.freeze([
  "registered",
  "face_inspected",
  "gasket_installed",
  "torqued",
  "reinstated",
]);

export const TIGHTENING_METHODS = Object.freeze([
  "torque_wrench",
  "hydraulic_tensioner",
  "ultrasonic",
]);

const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const day = (d) => (d == null ? null : d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

/**
 * Validate ASME PCC-1 free-state alignment, flange face serrations,
 * rotating nozzle dial indicator, and IPS-C-PI-240 §7.6 Slip-on/Orifice rules.
 */
export function evaluateFlangeAlignment({
  lateralMm,
  parallelismMm,
  rotationalMm,
  gapMm,
  gasketThicknessMm = 4.5,
  serrationsOk = false,
  flangeType = "WN",
  isRotatingNozzle = false,
  dialIndicatorMm = null,
  slipOnOrificeVerified = false,
}) {
  const reasons = [];
  const lat = num(lateralMm);
  const par = num(parallelismMm);
  const rot = num(rotationalMm);
  const gap = num(gapMm);
  const gThk = num(gasketThicknessMm) ?? 4.5;
  const maxGap = Math.round(gThk * PCC1_LIMITS.gapGasketFactor * 100) / 100;

  if (lat === null || lat > PCC1_LIMITS.lateralMaxMm) {
    reasons.push(`انحراف جانبی (Lateral=${lat ?? "—"} mm) بیش از حد مجاز ASME PCC-1 (${PCC1_LIMITS.lateralMaxMm} mm) است.`);
  }
  if (par === null || par > PCC1_LIMITS.parallelismMaxMm) {
    reasons.push(`عدم توازی (Parallelism=${par ?? "—"} mm) بیش از حد مجاز ASME PCC-1 (${PCC1_LIMITS.parallelismMaxMm} mm) است.`);
  }
  if (rot === null || rot > PCC1_LIMITS.rotationalMaxMm) {
    reasons.push(`انحراف چرخشی سوراخ پیچ‌ها (Rotational=${rot ?? "—"} mm) بیش از حد مجاز ASME PCC-1 (${PCC1_LIMITS.rotationalMaxMm} mm) است.`);
  }
  if (gap === null || gap > maxGap) {
    reasons.push(`فاصله بین فلنج‌ها (Gap=${gap ?? "—"} mm) بیش از ۲ برابر ضخامت گسکت (${maxGap} mm) است.`);
  }
  if (!serrationsOk) {
    reasons.push("بازرسی صافی سطح نشیمنگاه و نبود خراش شعاعی (Serrations) تایید نشده است.");
  }

  const ft = String(flangeType || "WN").toUpperCase();
  if (isRotatingNozzle || ft === "ROTATING_NOZZLE") {
    const dial = num(dialIndicatorMm);
    if (dial === null || dial > PCC1_LIMITS.rotatingNozzleDialMaxMm) {
      reasons.push(`هم‌محوری نازل تجهیز دوار (Dial Indicator=${dial ?? "—"} mm) بیش از سقف مجاز ${PCC1_LIMITS.rotatingNozzleDialMaxMm} mm است.`);
    }
  }
  if ((ft === "SO" || ft === "ORIFICE") && !slipOnOrificeVerified) {
    reasons.push(`الزامات فلنج ${ft} طبق IPS-C-PI-240 §7.6 (جوش داخلی/برش و هم‌محوری تپ اوریفیس) تایید نشده است.`);
  }

  return { ok: reasons.length === 0, verdict: reasons.length === 0 ? "pass" : "fail", clause: "ASME PCC-1 / IPS-C-PI-240 §7.6", reasons };
}

/**
 * Validate tool calibration expiry, K-factor/lubricant, star-pattern 30/60/100% + CW pass,
 * and post-test permanent gasket replacement on reinstatement.
 */
export function evaluateFlangeTightening({
  method,
  tool = null,
  performedOn,
  kFactor = null,
  lubricant = null,
  targetTorqueNm = null,
  pass30Done = false,
  pass60Done = false,
  pass100Done = false,
  clockwisePassDone = false,
  isReinstatement = false,
  newPermanentGasketUsed = false,
  newPermanentGasketBatch = null,
}) {
  const reasons = [];
  if (!TIGHTENING_METHODS.includes(method)) {
    reasons.push("روش بستن فلنج باید یکی از Torque Wrench، Hydraulic Tensioning یا Ultrasonic باشد.");
  }

  const onDay = day(performedOn);
  if (!onDay) reasons.push("تاریخ اجرای عملیات بستن فلنج الزامی است.");
  if (!tool) {
    reasons.push("ابزار کالیبره‌شده برای بستن فلنج انتخاب نشده است.");
  } else {
    const expDay = day(tool.expires_on);
    if (!tool.cert_no) reasons.push("ابزار فاقد شماره گواهی کالیبراسیون است.");
    if (tool.status === "retired" || tool.status === "expired" || (onDay && expDay && onDay > expDay)) {
      reasons.push(`گواهی کالیبراسیون ابزار ${tool.tool_serial} در تاریخ ${expDay} منقضی شده است (گیت سخت ASME PCC-1).`);
    }
    const tq = num(targetTorqueNm);
    if (method === "torque_wrench" && tq !== null) {
      if (tool.range_min_nm != null && tq < Number(tool.range_min_nm)) {
        reasons.push(`گشتاور هدف (${tq} N·m) کمتر از حداقل رنج ابزار (${tool.range_min_nm} N·m) است.`);
      }
      if (tool.range_max_nm != null && tq > Number(tool.range_max_nm)) {
        reasons.push(`گشتاور هدف (${tq} N·m) بیشتر از حداکثر رنج ابزار (${tool.range_max_nm} N·m) است.`);
      }
    }
  }

  const k = num(kFactor);
  if (method === "torque_wrench") {
    if (k === null || k < PCC1_LIMITS.kFactorMin || k > PCC1_LIMITS.kFactorMax) {
      reasons.push(`ضریب اصطکاک K (${k ?? "—"}) باید در بازه معتبر [${PCC1_LIMITS.kFactorMin}..${PCC1_LIMITS.kFactorMax}] ثبت شود.`);
    }
    if (!String(lubricant || "").trim()) {
      reasons.push("نوع روان‌کننده رزوه (Lubricant) برای محاسبه گشتاور الزامی است.");
    }
  }

  if (!pass30Done || !pass60Done || !pass100Done || !clockwisePassDone) {
    reasons.push("توالی ستاره‌ای اجباری ASME PCC-1 (30% → 60% → 100%) و دور پیوسته ساعتگرد کامل نشده است.");
  }

  if (isReinstatement && (!newPermanentGasketUsed || !String(newPermanentGasketBatch || "").trim())) {
    reasons.push("در مرحله بازبست پس از تست (Reinstatement)، نصب گسکت دائم نو با شماره بچ جدید الزامی است.");
  }

  return { ok: reasons.length === 0, verdict: reasons.length === 0 ? "pass" : "fail", clause: "ASME PCC-1", reasons };
}
