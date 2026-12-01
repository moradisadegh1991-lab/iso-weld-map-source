/**
 * Agent 9 (Phase D): HSE & SIMOPS Safety Watchdog (`hse-simops-watchdog`)
 *
 * Detects Simultaneous Operations (SIMOPS) conflicts across active Permits-to-Work (PTW)
 * in the same area (e.g., Radiography overlapping with other permits, Hot Work + Confined Space),
 * flags expired active permits, and warns on expiring HSE competence certificates.
 */

function isoDay(d = new Date()) {
  return (d instanceof Date ? d : new Date(d)).toISOString().slice(0, 10);
}

function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return isoDay(d);
}

function toIsoDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function overlaps(a, b) {
  const aStart = new Date(a.valid_from).getTime();
  const aEnd = new Date(a.valid_to).getTime();
  const bStart = new Date(b.valid_from).getTime();
  const bEnd = new Date(b.valid_to).getTime();
  return aStart < bEnd && bStart < aEnd;
}

function isSimopsConflict(a, b) {
  if (String(a.area || "").trim().toLowerCase() !== String(b.area || "").trim().toLowerCase()) return false;
  if (!overlaps(a, b)) return false;
  const types = new Set([a.type, b.type]);
  // Radiography conflicts with any other active work in the same area
  if (types.has("radiography")) return true;
  // Hot work + Confined Space or Lifting + Work at Height in same area
  if (types.has("hot") && types.has("confined_space")) return true;
  if (types.has("lifting") && types.has("work_at_height")) return true;
  return false;
}

export async function runHseSimopsWatchdog(db, { projectId, today = isoDay(), certLookaheadDays = 14 }) {
  const proposals = [];
  const nowMs = Date.now();
  const certHorizon = addDays(today, certLookaheadDays);

  // 1. Active PTW permits -> SIMOPS conflicts + expired-but-still-active permits
  const { rows: activePermits } = await db.query(
    `SELECT id, permit_no, type, area, description, valid_from, valid_to, issued_by, requested_by
       FROM hse_permit
      WHERE project_id = $1 AND status = 'active'
      ORDER BY area ASC, valid_from ASC
      LIMIT 100`,
    [projectId],
  );

  const conflicts = [];
  for (let i = 0; i < activePermits.length; i += 1) {
    for (let j = i + 1; j < activePermits.length; j += 1) {
      if (isSimopsConflict(activePermits[i], activePermits[j])) {
        conflicts.push([activePermits[i], activePermits[j]]);
      }
    }
  }

  for (const [p1, p2] of conflicts.slice(0, 10)) {
    const recipients = [...new Set([p1.issued_by, p2.issued_by, p1.requested_by, p2.requested_by].filter(Boolean))];
    proposals.push({
      module: "hse",
      fingerprint: `hse-simops:${[p1.id, p2.id].sort().join(":")}`,
      severity: "critical",
      title: `تداخل ایمنی SIMOPS در ناحیه «${p1.area}» بین مجوز ${p1.permit_no} (${p1.type}) و ${p2.permit_no} (${p2.type})`,
      summary: `دو مجوز کار فعال «${p1.permit_no}» (${p1.type}) و «${p2.permit_no}» (${p2.type}) در یک محدوده («${p1.area}») دارای هم‌پوشانی زمانی پرخطر هستند.`,
      rationale: "در پروژه‌های نفت و گاز هم‌زمانی فعالیت‌های ناسازگار (مانند رادیوگرافی با سایر فعالیت‌ها یا کار گرم با فضای بسته) باید فوراً تعلیق یا کنترل SIMOPS اعمال شود.",
      evidence: [
        { kind: "simops_conflict", area: p1.area, permit1: p1.permit_no, type1: p1.type, permit2: p2.permit_no, type2: p2.type },
      ],
      actionType: recipients.length ? "send_notification" : "advisory_only",
      actionPayload: recipients.length
        ? {
          recipients,
          title: `هشدار بحرانی SIMOPS در ناحیه ${p1.area}`,
          body: `تداخل زمانی بین مجوز فعال ${p1.permit_no} (${p1.type}) و ${p2.permit_no} (${p2.type}) در ناحیه ${p1.area} شناسایی شد. لطفاً فوراً وضعیت ایمنی و توقف یکی از مجوزها را بررسی کنید.`,
          replyDue: today,
        }
        : { targetPage: "/hse", area: p1.area },
    });
  }

  const expiredActive = activePermits.filter((p) => new Date(p.valid_to).getTime() < nowMs);
  if (expiredActive.length > 0) {
    proposals.push({
      module: "hse",
      fingerprint: `hse-ptw-expired:${expiredActive.length}`,
      severity: "high",
      title: `${expiredActive.length} مجوز کار (PTW) منقضی‌شده هنوز در وضعیت فعال (Active) باقی مانده است`,
      summary: `مجوزهای کار ${expiredActive.slice(0, 5).map((p) => `${p.permit_no} (${p.area})`).join("، ")} از بازه اعتبار زمانی عبور کرده‌اند اما هنوز بسته (Closed) نشده‌اند.`,
      rationale: "بستن رسمی مجوز کار پس از اتمام شیفت و تحویل ایمن محل کار الزامی است.",
      evidence: expiredActive.slice(0, 6).map((p) => ({
        kind: "expired_active_ptw",
        permitId: p.id,
        permitNo: p.permit_no,
        type: p.type,
        area: p.area,
        validTo: p.valid_to,
      })),
      actionType: "advisory_only",
      actionPayload: { targetPage: "/hse", count: expiredActive.length },
    });
  }

  // 2. Expiring or expired HSE competence certificates within lookahead
  const { rows: expiringCerts } = await db.query(
    `SELECT c.id, c.kind, c.cert_no, c.expires_on, p.full_name AS person_name
       FROM hse_competence c
       JOIN hse_person p ON p.id = c.person_id AND p.project_id = c.project_id
      WHERE c.project_id = $1
        AND c.revoked_on IS NULL
        AND c.no_expiry = false
        AND c.expires_on IS NOT NULL
        AND c.expires_on <= $2::date
      ORDER BY c.expires_on ASC
      LIMIT 25`,
    [projectId, certHorizon],
  );

  if (expiringCerts.length > 0) {
    proposals.push({
      module: "hse",
      fingerprint: `hse-cert-expiring:${expiringCerts.length}`,
      severity: expiringCerts.some((c) => toIsoDate(c.expires_on) < today) ? "high" : "medium",
      title: `${expiringCerts.length} گواهینامه صلاحیت ایمنی (HSE) منقضی شده یا در آستانه انقضا است`,
      summary: `گواهینامه‌های نیازمند تمدید تا ${certHorizon}: ${expiringCerts.slice(0, 5).map((c) => `${c.person_name} (${c.kind})`).join("، ")}.`,
      rationale: "جلوگیری از حضور نفرات با گواهینامه منقضی در کارهای پرخطر (کار در ارتفاع، فضای بسته، رادیوگرافی و جرثقیل) الزامی است.",
      evidence: expiringCerts.slice(0, 8).map((c) => ({
        kind: "expiring_hse_cert",
        certId: c.id,
        personName: c.person_name,
        certKind: c.kind,
        certNo: c.cert_no,
        expiresOn: toIsoDate(c.expires_on),
      })),
      actionType: "advisory_only",
      actionPayload: { targetPage: "/hse", count: expiringCerts.length },
    });
  }

  const healthScore = Math.max(
    15,
    100 - conflicts.length * 30 - Math.min(30, expiredActive.length * 10) - Math.min(20, expiringCerts.length * 4),
  );

  return {
    findingsCount: proposals.length,
    proposals,
    metrics: {
      activePermits: activePermits.length,
      simopsConflicts: conflicts.length,
      expiredActivePermits: expiredActive.length,
      expiringCertificates: expiringCerts.length,
      healthScore,
    },
    summary: `پایش ایمنی HSE و SIMOPS انجام شد: ${conflicts.length} تداخل بحرانی SIMOPS، ${expiredActive.length} مجوز کار منقضیِ باز و ${expiringCerts.length} گواهینامه در آستانه انقضا شناسایی شد (امتیاز سلامت ایمنی: ${healthScore}/100).`,
  };
}
