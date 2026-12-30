/**
 * Deterministic Golden / Closure Weld Protocol (ASME B31.3 §345.2.3(c)),
 * Blind/Spade Reinstatement Hard Gate, Steam Blowing Target Plate (DF > 1.4),
 * and N2 Preservation (dew point <= -40°C, >= 5mm metallic blind) (PR-3.4).
 *
 * Pure deterministic engineering rules — zero LLM, zero DB.
 */

const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** 17-step ASME B31.3 §345.2.3(c) / IPS Golden Weld Travel Sheet. */
export const GOLDEN_WELD_TRAVEL_STEPS = Object.freeze([
  { step: 1,  code: "PRE_APPROVAL_DUAL",     title: "امضای دوگانه پیشینی Chief Inspector + Designer با توجیه فنی" },
  { step: 2,  code: "MATERIAL_MTC_PMI",      title: "تطابق MTC، شماره ذوب و PMI دو سر لوله" },
  { step: 3,  code: "STRAIGHT_GEOMETRY",     title: "تایید لوله مستقیم به مستقیم و فاصله ≥ 3D / 1000mm" },
  { step: 4,  code: "BEVEL_PT_MT",           title: "بازرسی پخ‌زنی و 100% MT/PT لبه‌ها پیش از Fit-Up" },
  { step: 5,  code: "FITUP_MISALIGNMENT",    title: "کنترل Fit-Up و عدم هم‌محوری داخلی (Hi-Lo)" },
  { step: 6,  code: "PREHEAT_WPS",           title: "تایید WPS، صلاحیت جوشکار و دمای پیش‌گرم" },
  { step: 7,  code: "ROOT_PURGE_BACKING",    title: "تایید گاز پشت‌بند (Back Purge < 50 ppm O2) در صورت الزام" },
  { step: 8,  code: "ROOT_PASS_WELD",        title: "اجرای پاس ریشه با نظارت مستمر (Hold Point)" },
  { step: 9,  code: "ROOT_VISUAL_NDT",       title: "آزمون 100% MT/PT پاس ریشه (الزامی §345.2.3(c))" },
  { step: 10, code: "HOT_FILL_PASSES",       title: "اجرای پاس‌های پرکن با کنترل دمای بین‌پاسی و حرارت ورودی" },
  { step: 11, code: "CAP_VISUAL_PROFILE",    title: "اجرای پاس رویه و بازرسی چشمی پروفیل جوش" },
  { step: 12, code: "PWHT_HARDNESS",         title: "انجام PWHT و سختی‌سنجی (در صورت الزام سرویس)" },
  { step: 13, code: "FINAL_MT_PT",           title: "آزمون 100% MT/PT نهایی سطح جوش" },
  { step: 14, code: "FINAL_RT_UT",           title: "آزمون 100% RT یا UT حجمی نهایی" },
  { step: 15, code: "FINAL_PMI_FERRITE",     title: "کنترل PMI و فریت نهایی (در اقلام آلیاژی/آستنیتی)" },
  { step: 16, code: "TPI_WITNESS_SIGN",      title: "تایید بازرس شخص ثالث (TPI) و کارفرما" },
  { step: 17, code: "DOSSIER_ARCHIVE",       title: "ضمیمه‌شدن Travel Sheet به کتابچه نهایی کیفیت" },
]);

/**
 * Maximum internal misalignment (Hi-Lo) for Golden/Closure Welds:
 *   t <= 1/4" (6.35 mm)  -> 1/16" (1.59 mm)
 *   t <= 3/4" (19.05 mm) -> t / 4
 *   t >  3/4" (19.05 mm) -> 3/16" (4.76 mm)
 */
export function maxInternalMisalignmentMm(wallThicknessMm) {
  const t = num(wallThicknessMm);
  if (t === null || t <= 0) return 1.59;
  if (t <= 6.35) return 1.59;
  if (t <= 19.05) return Math.round((t / 4) * 100) / 100;
  return 4.76;
}

/**
 * Geometric & spacing checks for Golden/Closure Weld (ASME B31.3 §345.2.3(c)).
 */
export function evaluateGoldenWeldGeometry({
  straightToStraight = false,
  pipeOdMm = null,
  wallThicknessMm = null,
  distanceToNextGoldenMm = null,
  internalMisalignmentMm = null,
}) {
  const reasons = [];
  if (!straightToStraight) {
    reasons.push("جوش طلایی (Golden Weld) فقط روی اتصال لوله مستقیم به لوله مستقیم مجاز است.");
  }
  const od = num(pipeOdMm);
  const dist = num(distanceToNextGoldenMm);
  const minSpacing = Math.max(1000, od ? Math.round(3 * od * 10) / 10 : 1000);
  if (dist !== null && dist < minSpacing) {
    reasons.push(`فاصله تا جوش طلایی مجاور (${dist} mm) کمتر از حداقل مجاز ${minSpacing} mm (max(3D, 1000mm)) است.`);
  }
  const maxHiLo = maxInternalMisalignmentMm(wallThicknessMm);
  const hiLo = num(internalMisalignmentMm);
  if (hiLo !== null && hiLo > maxHiLo) {
    reasons.push(`عدم هم‌محوری داخلی (${hiLo} mm) بیش از تلورانس مجاز ${maxHiLo} mm برای ضخامت ${wallThicknessMm ?? "—"} mm است.`);
  }
  return { ok: reasons.length === 0, minSpacingMm: minSpacing, maxMisalignmentMm: maxHiLo, reasons };
}

/**
 * Final acceptance gate for a Golden / Closure Weld record.
 */
export function evaluateGoldenWeldAcceptance(rec) {
  const reasons = [];
  if (!String(rec.justification || "").trim()) reasons.push("توجیه فنی کتبی جوش طلایی ثبت نشده است.");
  if (!rec.chief_inspector_signed_at || !rec.designer_signed_at) {
    reasons.push("امضای دوگانه پیشینی Chief Inspector و Designer تکمیل نشده است.");
  }
  if (rec.chief_inspector_id && rec.designer_id && rec.chief_inspector_id === rec.designer_id) {
    reasons.push("امضاکننده Chief Inspector و Designer نمی‌توانند یک نفر باشند.");
  }
  const geom = evaluateGoldenWeldGeometry({
    straightToStraight: Boolean(rec.straight_to_straight),
    pipeOdMm: rec.pipe_od_mm,
    wallThicknessMm: rec.wall_thickness_mm,
    distanceToNextGoldenMm: rec.distance_to_next_golden_mm,
    internalMisalignmentMm: rec.internal_misalignment_mm,
  });
  reasons.push(...geom.reasons);

  if (Number(rec.travel_steps_completed || 0) < 17) {
    reasons.push(`چک‌لیست ۱۷ مرحله‌ای Travel Sheet کامل نشده (${rec.travel_steps_completed || 0}/17).`);
  }
  if (!rec.root_mt_pt_passed) reasons.push("آزمون اجباری 100% MT/PT پاس ریشه تایید نشده است.");
  if (!rec.final_rt_ut_passed) reasons.push("آزمون اجباری 100% RT/UT نهایی تایید نشده است.");
  if (!rec.final_mt_pt_passed) reasons.push("آزمون اجباری 100% MT/PT نهایی تایید نشده است.");

  return { ok: reasons.length === 0, clause: "ASME B31.3 §345.2.3(c)", reasons };
}

/**
 * Reinstatement Hard Gate after pressure test (blocks MC if incomplete).
 */
export function evaluateReinstatement({
  openBlindsCount = 0,
  permanentGasketsInstalled = false,
  spectacleBlindsFlowPos = false,
  springHangerGagsReleased = false,
  tempPlugsSealWeldedPt = false,
  alloyLinePresent = false,
  postReinstatementPmiDone = false,
}) {
  const reasons = [];
  if (Number(openBlindsCount) > 0) {
    reasons.push(`${openBlindsCount} کورکن/اسپید موقت هنوز جمع‌آوری نشده است (Blind List).`);
  }
  if (!permanentGasketsInstalled) reasons.push("نصب گسکت دائم نو در نقاط بازبست تایید نشده است.");
  if (!spectacleBlindsFlowPos) reasons.push("قرارگیری عینک کورکن (Spectacle Blind) در وضعیت جریان تایید نشده است.");
  if (!springHangerGagsReleased) reasons.push("آزادسازی پین‌های قفل ساپورت فنری (Travel Stops / Gags) تایید نشده است.");
  if (!tempPlugsSealWeldedPt) reasons.push("جوش آب‌بندی و PT پلاگ‌های موقت ونت/درین تایید نشده است.");
  if (alloyLinePresent && !postReinstatementPmiDone) {
    reasons.push("آزمون PMI پس از بازبست روی اقلام آلیاژی هنوز انجام نشده است.");
  }
  return { ok: reasons.length === 0, reasons };
}

/**
 * Steam Blowing Target Plate acceptance (Disturbance Factor DF > 1.4).
 */
export function evaluateSteamBlowing({ disturbanceFactor, targetPlateAccepted = false, targetPlateReportNo = null }) {
  const reasons = [];
  const df = num(disturbanceFactor);
  if (df === null || df <= 1.4) {
    reasons.push(`ضریب آشفتگی بخارزنی (DF=${df ?? "—"}) باید بزرگ‌تر از 1.4 باشد.`);
  }
  if (!targetPlateAccepted) reasons.push("پذیرش Target Plate بخارزنی تایید نشده است.");
  if (!String(targetPlateReportNo || "").trim()) reasons.push("شماره گزارش Target Plate الزامی است.");
  return { ok: reasons.length === 0, verdict: reasons.length === 0 ? "pass" : "fail", reasons };
}

/**
 * Nitrogen (N2) Preservation acceptance (dew point <= -40°C, metallic blind >= 5 mm, NO plastic caps).
 */
export function evaluateN2Preservation({
  dewPointC,
  blindMaterial = "",
  blindThicknessMm,
  plasticCapsAbsent = false,
}) {
  const reasons = [];
  const dp = num(dewPointC);
  const thk = num(blindThicknessMm);
  if (dp === null || dp > -40) {
    reasons.push(`نقطه شبنم نیتروژن (${dp ?? "—"}°C) باید ≤ -40°C باشد.`);
  }
  if (!/(steel|metal|cs|ss|carbon|alloy|فلز|فولاد)/i.test(String(blindMaterial || ""))) {
    reasons.push("جنس کورکن حفاظت نیتروژن باید فلزی باشد.");
  }
  if (thk === null || thk < 5) {
    reasons.push(`ضخامت کورکن فلزی (${thk ?? "—"} mm) باید حداقل 5 mm باشد.`);
  }
  if (!plasticCapsAbsent) {
    reasons.push("استفاده از درپوش پلاستیکی برای حفاظت نیتروژن ممنوع است — عدم وجود درپوش پلاستیکی را تایید کنید.");
  }
  return { ok: reasons.length === 0, verdict: reasons.length === 0 ? "pass" : "fail", reasons };
}
