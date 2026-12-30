/**
 * Deterministic Non-Metallic Piping QC Profiles (PR-3.5):
 *   1. GRE / GRP — ISO 14692 Part 4 (Bonder Qualification, ambient control,
 *      Barcol Hardness laminate cure verification, 4-hour 1.5×Pd Hydrotest)
 *   2. HDPE — ASTM F2620 / ISO 21307 (Fusion Operator ASTM F3190, mandatory
 *      ASTM F3124 temperature/pressure/time datalogger linked to Joint ID,
 *      double-bead & V-Notch visual rule, destructive Bend-back / Guided Side Bend / Decohesion)
 *
 * Built directly on top of `lib/forms/conditional-engine.mjs` (zero eval, zero LLM)
 * so the metallic ASME piping engine remains completely unpolluted.
 */
import { evaluateConditionalRules, evaluateFormula } from "../forms/conditional-engine.mjs";

const day = (d) => (d == null ? null : d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** Conditional-engine rule definitions for GRE/GRP (ISO 14692 Part 4). */
export const GRE_GRP_CONDITIONAL_RULES = Object.freeze({
  ambientOk: [
    { logicOp: "IF", sourceField: "ambientTempC", operator: "between", value1: 10, value2: 40, resultMode: "constant", resultExpr: "PASS" },
    { logicOp: "AND", sourceField: "relativeHumidityPct", operator: "<=", value1: 85, resultMode: "constant", resultExpr: "PASS" },
    { logicOp: "ELSE", resultMode: "constant", resultExpr: "FAIL" },
  ],
  barcolOk: [
    { logicOp: "IF", sourceField: "barcolMargin", operator: ">=", value1: 0, resultMode: "constant", resultExpr: "PASS" },
    { logicOp: "ELSE", resultMode: "constant", resultExpr: "FAIL" },
  ],
  hydro4hOk: [
    { logicOp: "IF", sourceField: "hydroHoldHours", operator: ">=", value1: 4, resultMode: "constant", resultExpr: "PASS" },
    { logicOp: "AND", sourceField: "hydroMarginBarg", operator: ">=", value1: 0, resultMode: "constant", resultExpr: "PASS" },
    { logicOp: "ELSE", resultMode: "constant", resultExpr: "FAIL" },
  ],
});

/** Conditional-engine rule definitions for HDPE (ASTM F2620 / ISO 21307). */
export const HDPE_CONDITIONAL_RULES = Object.freeze({
  beadVisualOk: [
    { logicOp: "IF", sourceField: "doubleBeadFlag", operator: "=", value1: 1, resultMode: "constant", resultExpr: "PASS" },
    { logicOp: "AND", sourceField: "vNotchFlag", operator: "=", value1: 1, resultMode: "constant", resultExpr: "PASS" },
    { logicOp: "ELSE", resultMode: "constant", resultExpr: "FAIL" },
  ],
  destructiveOk: [
    { logicOp: "IF", sourceField: "destructiveRequiredFlag", operator: "=", value1: 0, resultMode: "constant", resultExpr: "PASS" },
    { logicOp: "ELSE", sourceField: "destructivePassedFlag", operator: "=", value1: 1, resultMode: "constant", resultExpr: "PASS" },
    { logicOp: "ELSE", resultMode: "constant", resultExpr: "FAIL" },
  ],
});

/** Validate Bonder (ISO 14692-4) or Fusion Operator (ASTM F3190) qualification card. */
export function checkNonMetallicQualification({ materialFamily, qualification, inspectedOn }) {
  const reasons = [];
  const label = materialFamily === "GRE_GRP" ? "کارت صلاحیت Bonder (ISO 14692-4)" : "کارت صلاحیت اپراتور فیوژن (ASTM F3190)";
  if (!qualification) {
    reasons.push(`${label} ثبت یا انتخاب نشده است.`);
    return { ok: false, reasons };
  }
  if (qualification.material_family !== materialFamily) {
    reasons.push(`${label} با خانواده متریال اتصال (${materialFamily}) تطابق ندارد.`);
  }
  if (qualification.revoked_at) {
    reasons.push(`${label} (${qualification.card_no}) ابطال شده است.`);
  }
  const onDay = day(inspectedOn);
  const expDay = day(qualification.expires_on);
  if (onDay && expDay && onDay > expDay) {
    reasons.push(`${label} (${qualification.card_no}) در تاریخ ${expDay} منقضی شده است.`);
  }
  return { ok: reasons.length === 0, reasons };
}

/**
 * Evaluate a GRE/GRP or HDPE joint deterministically using `conditional-engine.mjs`.
 */
export function evaluateNonMetallicJoint({ materialFamily, qualification = null, inspectedOn, data = {} }) {
  const reasons = [];
  const qualCheck = checkNonMetallicQualification({ materialFamily, qualification, inspectedOn });
  reasons.push(...qualCheck.reasons);

  if (materialFamily === "GRE_GRP") {
    const ambT = num(data.ambientTempC);
    const rh = num(data.relativeHumidityPct);
    const barcol = num(data.barcolHardness);
    const barcolMin = num(data.barcolMinRequired) ?? 35;
    const pd = num(data.hydroDesignBarg);
    const achieved = num(data.hydroAchievedBarg);
    const holdH = num(data.hydroHoldHours);

    const requiredHydroBarg = pd !== null ? evaluateFormula("1.5 * {pd}", { pd }) : null;
    const ctx = {
      ambientTempC: ambT ?? -999,
      relativeHumidityPct: rh ?? 999,
      barcolMargin: barcol !== null ? evaluateFormula("{barcol} - {barcolMin}", { barcol, barcolMin }) : -1,
      hydroHoldHours: holdH ?? 0,
      hydroMarginBarg: (achieved !== null && requiredHydroBarg !== null)
        ? evaluateFormula("{achieved} - {req}", { achieved, req: requiredHydroBarg })
        : (pd === null ? 0 : -1),
    };

    if (evaluateConditionalRules(GRE_GRP_CONDITIONAL_RULES.ambientOk, ctx) !== "PASS") {
      reasons.push(`شرایط محیطی لمینیت GRE/GRP (دما=${ambT ?? "—"}°C، رطوبت=${rh ?? "—"}%) خارج از بازه مجاز ISO 14692-4 [10..40°C, ≤85% RH] است.`);
    }
    if (evaluateConditionalRules(GRE_GRP_CONDITIONAL_RULES.barcolOk, ctx) !== "PASS") {
      reasons.push(`سختی بارکول (Barcol=${barcol ?? "—"}) کمتر از حداقل تایید پخت لمینیت (${barcolMin}) است (ISO 14692-4).`);
    }
    if (pd !== null && evaluateConditionalRules(GRE_GRP_CONDITIONAL_RULES.hydro4hOk, ctx) !== "PASS") {
      reasons.push(`هیدروتست GRE/GRP (${achieved ?? "—"} barg به مدت ${holdH ?? "—"} ساعت) کمتر از الزام 4 ساعت در 1.5×Pd (${requiredHydroBarg} barg) است.`);
    }

    return {
      ok: reasons.length === 0,
      verdict: reasons.length === 0 ? "pass" : "fail",
      standard: "ISO 14692 Part 4",
      requiredHydroBarg,
      reasons,
    };
  }

  if (materialFamily === "HDPE") {
    const fusionKind = String(data.fusionKind || "butt_fusion");
    const dlUri = String(data.dataloggerUri || "").trim();
    if (!dlUri) {
      reasons.push("پیوست فایل دیتالاگر دما/فشار/زمان (ASTM F3124) متصل به Joint ID برای پیشگیری از Cold Joint الزامی است.");
    }

    const ctx = {
      doubleBeadFlag: data.doubleBeadOk ? 1 : 0,
      vNotchFlag: data.vNotchOk ? 1 : 0,
      destructiveRequiredFlag: data.destructiveTestRequired ? 1 : 0,
      destructivePassedFlag: (data.destructiveTestKind && data.destructiveTestKind !== "none" && data.destructiveTestResult === "pass") ? 1 : 0,
    };

    if (fusionKind === "butt_fusion" && evaluateConditionalRules(HDPE_CONDITIONAL_RULES.beadVisualOk, ctx) !== "PASS") {
      reasons.push("بازرسی چشمی بید دوگانه و قانون V-Notch (ASTM F2620 / ISO 21307) تایید نشده است.");
    }
    if (data.destructiveTestResult === "fail") {
      reasons.push(`تست مخرب نمونه‌ای (${data.destructiveTestKind || "destructive"}) مردود شده است.`);
    } else if (evaluateConditionalRules(HDPE_CONDITIONAL_RULES.destructiveOk, ctx) !== "PASS") {
      reasons.push("انجام و قبولی تست مخرب نمونه‌ای (Bend-back / Guided Side Bend / Decohesion) برای این اتصال الزامی است.");
    }

    return {
      ok: reasons.length === 0,
      verdict: reasons.length === 0 ? "pass" : "fail",
      standard: "ASTM F2620 / ISO 21307 / ASTM F3124",
      requiredHydroBarg: null,
      reasons,
    };
  }

  return { ok: false, verdict: "fail", standard: "UNKNOWN", requiredHydroBarg: null, reasons: [`خانواده متریال غیرفلزی ناشناخته است: ${materialFamily}`] };
}
