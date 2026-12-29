/**
 * Deterministic 7-Gate AWP Constraint Engine (PR-1.2).
 *
 * Pure functions only — zero database calls, zero LLM calls.
 * Evaluates all 7 CII AWP readiness gates for an Installation Work Package (IWP)
 * and computes the 3-Week Constraint-Free Backlog KPI per discipline.
 */

export const AWP_GATES = [
  { gateNo: 1, code: "engineering", title: "مهندسی (IFC و TQ)", short: "G1 مهندسی" },
  { gateNo: 2, code: "material", title: "متریال ۱۰۰٪ رزرو و آزاد", short: "G2 متریال" },
  { gateNo: 3, code: "precedence", title: "پیش‌نیازهای فیزیکی", short: "G3 پیش‌نیاز" },
  { gateNo: 4, code: "quality", title: "کیفیت (ITP و صلاحیت WQT)", short: "G4 کیفیت" },
  { gateNo: 5, code: "hse", title: "ایمنی (e-PTW / JSA / SIMOPS)", short: "G5 ایمنی" },
  { gateNo: 6, code: "crew", title: "منابع و سرپرست اکیپ", short: "G6 اکیپ" },
  { gateNo: 7, code: "contract", title: "قرارداد و صلاحیت پیمانکار", short: "G7 قرارداد" },
];

export const TARGET_BACKLOG_WEEKS = 3;

/**
 * Evaluate all 7 AWP gates from deterministic domain facts.
 * `manualConstraints`: rows from `iwp_constraint` (open blockers or approved waivers).
 */
export function evaluateIwpGates({
  discipline = "piping",
  foremanUserId = null,
  // Gate 1: Engineering
  nonIfcDocs = [],
  openBlockingTqs = [],
  // Gate 2: Material
  materialShortages = [],
  quarantinedLots = [],
  // Gate 3: Physical precedence
  unmetPredecessors = [],
  // Gate 4: QA/QC
  hasApprovedItp = true,
  needsQualifiedWelder = false,
  activeQualifiedWelders = 0,
  openBlockingNcrs = [],
  // Gate 5: HSE / SIMOPS / Equipment
  simopsConflicts = [],
  expiredEquipmentChecks = [],
  requiresPermit = false,
  hasActivePermit = true,
  // Gate 6: Crew
  crewCount = null,
  // Gate 7: Contract
  contractStatus = "signed",
  contractorPqExpired = false,
  // Manual constraints / waivers per gate
  manualConstraints = [],
} = {}) {
  const manualByGate = new Map();
  for (const c of manualConstraints) {
    const list = manualByGate.get(Number(c.gate_no)) || [];
    list.push(c);
    manualByGate.set(Number(c.gate_no), list);
  }

  const autoBlockers = {
    1: [
      ...nonIfcDocs.map((d) => `مدرک ${d} در وضعیت IFC نیست`),
      ...openBlockingTqs.map((tq) => `پرسش فنی باز ${tq}`),
    ],
    2: [
      ...materialShortages.map((s) => `کسری متریال: ${s}`),
      ...quarantinedLots.map((l) => `لات قرنطینه/MTC آزادنشده: ${l}`),
    ],
    3: unmetPredecessors.map((p) => `پیش‌نیاز تکمیل‌نشده: ${p}`),
    4: [
      ...(!hasApprovedItp ? [`ITP تأییدشده برای رشته ${discipline} ثبت نشده است`] : []),
      ...(needsQualifiedWelder && activeQualifiedWelders < 1 ? ["جوشکار دارای صلاحیت فعال ASME IX در دسترس نیست"] : []),
      ...openBlockingNcrs.map((n) => `NCR باز مرتبط: ${n}`),
    ],
    5: [
      ...simopsConflicts.map((s) => `تداخل SIMOPS: ${s}`),
      ...expiredEquipmentChecks.map((e) => `بازرسی منقضی تجهیز/داربست: ${e}`),
      ...(requiresPermit && !hasActivePermit ? ["مجوز کار معتبر (e-PTW) صادر نشده است"] : []),
    ],
    6: [
      ...(!foremanUserId ? ["سرپرست اجرا (Foreman) به IWP تخصیص داده نشده است"] : []),
      ...(crewCount !== null && crewCount <= 0 ? ["هیچ نیروی اکیپ برای این بسته ثبت نشده است"] : []),
    ],
    7: [
      ...(contractStatus && !["signed", "active"].includes(contractStatus) ? [`وضعیت قرارداد امضا/فعال نیست (${contractStatus})`] : []),
      ...(contractorPqExpired ? ["گواهی صلاحیت (PQ) پیمانکار منقضی شده است"] : []),
    ],
  };

  const gates = AWP_GATES.map((g) => {
    const manual = manualByGate.get(g.gateNo) || [];
    const openManual = manual.filter((m) => m.status === "open").map((m) => m.description || m.constraint_code);
    const waived = manual.filter((m) => m.status === "waived");
    const blockers = [...autoBlockers[g.gateNo], ...openManual];
    let status = "pass";
    if (blockers.length > 0) {
      status = waived.length > 0 && openManual.length === 0 ? "waived" : "fail";
    }
    return {
      ...g,
      status,
      blockers,
      waivedCount: waived.length,
    };
  });

  const failedGates = gates.filter((g) => g.status === "fail");
  return {
    ready: failedGates.length === 0,
    passedCount: gates.filter((g) => g.status === "pass" || g.status === "waived").length,
    failedCount: failedGates.length,
    gates,
  };
}

/**
 * Compute Constraint-Free Backlog KPI (in weeks) globally and by discipline.
 * Industry AWP target: >= 3.0 weeks of 7-Gate ready IWPs ahead of crews.
 */
export function computeBacklogKpi(iwps = [], { weeklyCapacityHours = 400 } = {}) {
  const cap = Math.max(40, Number(weeklyCapacityHours) || 400);
  const byDisc = new Map();
  let totalReadyHours = 0;
  let readyCount = 0;
  let blockedCount = 0;

  for (const w of iwps) {
    if (w.status === "completed" || w.status === "closed") continue;
    const disc = w.discipline || "piping";
    const entry = byDisc.get(disc) || { discipline: disc, readyCount: 0, blockedCount: 0, readyHours: 0, totalHours: 0 };
    const hrs = Number(w.planned_hours || 0);
    entry.totalHours += hrs;
    const isReady = w.status === "ready" || w.status === "issued" || w.gates_snapshot?.ready === true;
    if (isReady) {
      entry.readyCount += 1;
      entry.readyHours += hrs;
      totalReadyHours += hrs;
      readyCount += 1;
    } else {
      entry.blockedCount += 1;
      blockedCount += 1;
    }
    byDisc.set(disc, entry);
  }

  const disciplines = [...byDisc.values()].map((d) => {
    const weeks = Math.round((d.readyHours / cap) * 10) / 10;
    return {
      ...d,
      backlogWeeks: weeks,
      healthy: weeks >= TARGET_BACKLOG_WEEKS,
      alert: weeks < 2 ? "critical" : weeks < TARGET_BACKLOG_WEEKS ? "warn" : "ok",
    };
  });

  const overallWeeks = Math.round((totalReadyHours / cap) * 10) / 10;
  return {
    targetWeeks: TARGET_BACKLOG_WEEKS,
    weeklyCapacityHours: cap,
    readyCount,
    blockedCount,
    totalReadyHours,
    backlogWeeks: overallWeeks,
    alert: overallWeeks < 2 ? "critical" : overallWeeks < TARGET_BACKLOG_WEEKS ? "warn" : "ok",
    disciplines,
  };
}
