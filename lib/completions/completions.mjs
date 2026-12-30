/**
 * Completions: piping test packages and mechanical completion (MC).
 *
 * TEST PRESSURE — ASME B31.3 (paragraph numbers from the 2020 edition;
 * check them against the edition the contract names):
 *
 *   hydrostatic  §345.4.2   PT = 1.5 · P · Rr,  Rr = ST / S ≤ 6.5
 *                ST, S = allowable stress at test and at design temperature.
 *                Rr is ENGINEERING INPUT per package — the platform holds
 *                no stress tables and does not assume Rr = 1, which is only
 *                true when the design temperature is low enough that the two
 *                allowables are equal. No Rr, no test pressure.
 *   pneumatic    §345.5.4   PT = 1.1 · P
 *   hold         §345.2.2(a) at least 10 minutes at test pressure.
 *
 *   P is the design pressure from each line's piping class. A package whose
 *   lines differ in design pressure is flagged: one test pressure cannot
 *   be right for all of them without an engineer saying so, and the
 *   package tests at the highest the lines require.
 *
 * READY TO TEST (the pre-test walkdown the data can answer) — every weld on
 * the package's lines made and examined, PWHT done where required, every
 * permanent support installed. A line with no welds in the register is not
 * "nothing to do"; it is unknown and holds the package.
 *
 * A TEST passes when the recorded pressure reaches PT, the hold reaches 10
 * minutes, the gauge's calibration certificate is named and no leak was
 * found. A pass is then ACCEPTED by someone other than the recorder; only
 * an accepted pass completes the package.
 *
 * MECHANICAL COMPLETION of a subsystem — nothing the certificate certifies
 * may be open: every tag with a precedence chain ready, every line in a
 * package whose test is accepted, every cable and instrument tested, no
 * open punch A, no open NCR. The platform prepares; a person signs, and a
 * second person (the client) accepts.
 */

export const B31_3 = { rrMax: 6.5, hydroFactor: 1.5, pneuFactor: 1.1, holdMin: 10 };
export const MEDIA = { hydrostatic: "هیدرواستاتیک", pneumatic: "پنوماتیک" };

/**
 * Minimum test pressure for a package.
 * @returns {{barg: number|null, reason?: string, basis?: string}}
 */
export function testPressure({ medium, designPressures, stressRatio }) {
  if (!MEDIA[medium]) return { barg: null, reason: "نوع تست تعیین نشده" };
  const ps = (designPressures || []).map(num);
  if (!ps.length) return { barg: null, reason: "پکیج خطی ندارد" };
  if (ps.some((p) => p === null)) return { barg: null, reason: "فشار طراحی کلاس لوله برای بعضی خطوط ثبت نشده" };
  if (ps.some((p) => p <= 0)) return { barg: null, reason: "فشار طراحی صفر یا منفی — تست فشار داخلی معنا ندارد" };
  const P = Math.max(...ps);
  if (medium === "pneumatic") {
    return { barg: r3(B31_3.pneuFactor * P), basis: `B31.3 §345.5.4: 1.1 × ${P}` };
  }
  const Rr = num(stressRatio);
  if (Rr === null) return { barg: null, reason: "نسبت تنش مجاز ST/S (Rr) برای این پکیج اعلام نشده" };
  if (!(Rr > 0 && Rr <= B31_3.rrMax)) return { barg: null, reason: `Rr باید بزرگ‌تر از صفر و حداکثر ${B31_3.rrMax} باشد` };
  return { barg: r3(B31_3.hydroFactor * P * Rr), basis: `B31.3 §345.4.2: 1.5 × ${P} × ${Rr}` };
}

/** Lines of a package whose design pressures differ — one test pressure needs an engineer's word. */
export const mixedPressures = (designPressures) =>
  new Set((designPressures || []).map(num).filter((p) => p !== null)).size > 1;

/**
 * What holds a package from its test, line by line.
 * @param {Array<{lineNo, welds, welded, examined, pwhtRequired, pwhtDone, supports, supportsInstalled}>} lines
 */
export function packBlockers(lines) {
  const out = [];
  if (!lines.length) return [{ line: null, what: "پکیج خطی ندارد" }];
  for (const l of lines) {
    if (!l.welds) { out.push({ line: l.lineNo, what: "جوشی از این خط در رجیستر نیست — نامعلوم" }); continue; }
    if (l.welded < l.welds) out.push({ line: l.lineNo, what: `${l.welds - l.welded} جوش انجام نشده` });
    if (l.examined < l.welds) out.push({ line: l.lineNo, what: `${l.welds - l.examined} جوش بدون NDT پذیرفته‌شده` });
    if (l.pwhtDone < l.pwhtRequired) out.push({ line: l.lineNo, what: `${l.pwhtRequired - l.pwhtDone} جوش منتظر PWHT` });
    if (l.supportsInstalled < l.supports) out.push({ line: l.lineNo, what: `${l.supports - l.supportsInstalled} ساپورت نصب نشده` });
  }
  return out;
}

/**
 * The verdict on a recorded test.
 * @returns {{pass: boolean, reasons: string[]}}
 */
export function judgeTest({
  requiredBarg,
  achievedBarg,
  holdMin,
  gaugeCert,
  leaks,
  // PR-3.4 optional IPS-C-PI-350 parametric checks (backward-compatible when omitted)
  medium = "hydrostatic",
  testedOn = null,
  austeniticSs = false,
  chloridePpm = null,
  gaugeRangeMaxBarg = null,
  gaugeCalExpiresOn = null,
  pneuSoap100kpaOk = null,
  pneuStep100kpaOk = null,
  pneuVentMetalTempC = null,
  standards = null,
  ipsMode = false,
}) {
  const reasons = [];
  const req = num(requiredBarg), got = num(achievedBarg), hold = num(holdMin);
  const enforceIps = Boolean(
    ipsMode || standards || austeniticSs || chloridePpm != null || gaugeRangeMaxBarg != null ||
    gaugeCalExpiresOn != null || pneuSoap100kpaOk != null || pneuStep100kpaOk != null || pneuVentMetalTempC != null,
  );
  const minHold = enforceIps
    ? Number(medium === "pneumatic" ? (standards?.pneumatic_hold_min ?? 60) : (standards?.hydro_hold_min ?? 60))
    : B31_3.holdMin;

  if (req === null) reasons.push("فشار تست لازم معلوم نیست");
  if (got === null) reasons.push("فشار اعمال‌شده ثبت نشده");
  else if (req !== null && got < req) reasons.push(`فشار ${got} barg کمتر از حداقل ${req} barg است`);
  if (hold === null || hold < minHold) {
    reasons.push(`نگه‌داشت کمتر از ${minHold} دقیقه (${enforceIps ? "IPS-C-PI-350" : "B31.3 §345.2.2"})`);
  }
  if (!String(gaugeCert || "").trim()) reasons.push("گواهی کالیبراسیون گیج ثبت نشده");
  if (leaks !== false) reasons.push(leaks === true ? "نشتی مشاهده شد" : "نتیجهٔ بازرسی نشتی ثبت نشده");

  if (enforceIps) {
    // Gauge calibration expiry gate
    const onDay = testedOn ? String(testedOn).slice(0, 10) : null;
    const expDay = gaugeCalExpiresOn ? String(gaugeCalExpiresOn).slice(0, 10) : null;
    if (expDay && onDay && onDay > expDay) {
      reasons.push(`گواهی کالیبراسیون گیج فشار در تاریخ ${expDay} منقضی شده است (IPS-C-PI-350)`);
    }
    // Gauge dial range gate: 1.5x .. 4.0x test pressure
    const gMax = num(gaugeRangeMaxBarg);
    if (gMax !== null && req !== null && req > 0) {
      const ratio = gMax / req;
      if (ratio < 1.5 || ratio > 4.0) {
        reasons.push(`رنج گیج فشار (${gMax} barg) خارج از بازه 1.5× تا 4× فشار تست [${r3(1.5 * req)}..${r3(4 * req)} barg] است (IPS-C-PI-350)`);
      }
    }
    // Austenitic SS test water chloride gate (< 50 ppm default, configurable to 30 ppm)
    if (medium === "hydrostatic" && austeniticSs) {
      const maxCl = Number(standards?.austenitic_chloride_max_ppm ?? 50);
      const cl = num(chloridePpm);
      if (cl === null) reasons.push(`مقدار کلراید آب تست برای استنلس‌استیل آستنیتی ثبت نشده (سقف < ${maxCl} ppm)`);
      else if (cl >= maxCl) reasons.push(`کلراید آب تست (${cl} ppm) بیش از سقف مجاز < ${maxCl} ppm برای استنلس‌استیل آستنیتی است (IPS-C-PI-350)`);
    }
    // Pneumatic test mandatory safety steps (100 kPa soap test, 100 kPa increments, vent metal temp > 0°C)
    if (medium === "pneumatic") {
      if (pneuSoap100kpaOk !== true) reasons.push("تست صابون اولیه در فشار 100 kPa به مدت ۱۰ دقیقه تایید نشده است (IPS-C-PI-350)");
      if (pneuStep100kpaOk !== true) reasons.push("افزایش گام‌به‌گام 100 kPa فشار تست پنوماتیک تایید نشده است (IPS-C-PI-350)");
      const vt = num(pneuVentMetalTempC);
      if (vt === null || vt <= 0) reasons.push(`دمای فلز حین ونت تست پنوماتیک (${vt ?? "—"}°C) باید بالای 0°C باشد (IPS-C-PI-350)`);
    }
  }
  return { pass: reasons.length === 0, reasons };
}

/**
 * Mechanical completion readiness for one subsystem.
 * @param {object} s
 * @param {Array<{tagNo, ready, pct}>} s.tags        tags with a precedence chain
 * @param {Array<{lineNo, packNo, accepted}>} s.lines lines filed in the subsystem
 * @param {{items, tested}} s.cables
 * @param {{items, tested}} s.instruments
 * @param {number} s.punchA   open punch A
 * @param {string[]} [s.punchAItems] their numbers and descriptions, to name them
 * @param {number} s.ncrOpen  open NCRs
 */
export function mcReadiness({ tags = [], lines = [], cables = { items: 0, tested: 0 },
  instruments = { items: 0, tested: 0 }, punchA = 0, ncrOpen = 0, punchAItems = [] }) {
  const blockers = [];
  const notReady = tags.filter((t) => !t.ready);
  if (notReady.length) blockers.push({ kind: "tags", count: notReady.length, detail: notReady.map((t) => `${t.tagNo} (${t.pct}%)`) });
  const noPack = lines.filter((l) => !l.packNo);
  if (noPack.length) blockers.push({ kind: "no_pack", count: noPack.length, detail: noPack.map((l) => l.lineNo) });
  const untested = lines.filter((l) => l.packNo && !l.accepted);
  if (untested.length) blockers.push({ kind: "untested", count: untested.length, detail: untested.map((l) => `${l.lineNo} (${l.packNo})`) });
  if (cables.tested < cables.items) blockers.push({ kind: "cables", count: cables.items - cables.tested, detail: [] });
  if (instruments.tested < instruments.items) blockers.push({ kind: "instruments", count: instruments.items - instruments.tested, detail: [] });
  if (punchA > 0) blockers.push({ kind: "punch_a", count: punchA, detail: punchAItems });
  if (ncrOpen > 0) blockers.push({ kind: "ncr", count: ncrOpen, detail: [] });
  const scope = tags.length + lines.length + cables.items + instruments.items;
  // A subsystem with nothing filed under it is not complete; it is empty.
  if (!scope) blockers.push({ kind: "empty", count: 0, detail: [] });
  return { ready: blockers.length === 0, blockers, scope };
}

export const BLOCKER_FA = {
  tags: "تگ‌های آماده‌نشده", no_pack: "خط بدون پکیج تست", untested: "خط با تست پذیرفته‌نشده",
  cables: "کابل تست‌نشده", instruments: "ابزار آماده‌نشده", punch_a: "Punch A باز", ncr: "NCR باز",
  blinds_open: "کورکن موقت جمع‌آوری‌نشده",
  reinstatement_open: "بازبست پس از تست (Reinstatement) بسته نشده",
  golden_weld_open: "جوش طلایی (§345.2.3(c)) پذیرفته‌نشده",
  empty: "چیزی در این ساب‌سیستم ثبت نشده",
};

const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const r3 = (x) => Math.round(x * 1000) / 1000;
