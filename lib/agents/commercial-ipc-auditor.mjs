/**
 * Agent 8 (Phase D): Commercial, Claims & Billing Verification Auditor (`commercial-ipc-auditor`)
 *
 * Monitors contract financial ceiling burn-rate (cumulative statements vs contract value),
 * contract end-date proximity/expiry, and submitted payment statements awaiting verification/approval.
 */

function isoDay(d = new Date()) {
  return (d instanceof Date ? d : new Date(d)).toISOString().slice(0, 10);
}

function toIsoDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function daysBetween(a, b) {
  if (!a || !b) return 0;
  return Math.round((new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime()) / 86400000);
}

export async function runCommercialIpcAuditor(db, { projectId, contractId = null, today = isoDay(), burnWarningPct = 85, expiryLookaheadDays = 30 }) {
  const proposals = [];

  const { rows: contracts } = await db.query(
    `SELECT c.id, c.contract_no, c.title, c.currency, c.value, c.end_on, c.status, c.created_by,
            COALESCE((
              SELECT max(ps.gross_cum)
                FROM pay_statement ps
               WHERE ps.contract_id = c.id AND ps.project_id = c.project_id
                 AND ps.status IN ('submitted', 'verified', 'approved', 'paid')
            ), 0)::numeric AS max_gross_cum
       FROM contract c
      WHERE c.project_id = $1
        AND c.status <> 'closed'
        AND ($2::uuid IS NULL OR c.id = $2)`,
    [projectId, contractId || null],
  );

  let ceilingAlerts = 0;
  let expiryAlerts = 0;

  for (const c of contracts) {
    const val = Number(c.value || 0);
    const cum = Number(c.max_gross_cum || 0);
    if (val > 0) {
      const burnPct = Math.round((cum / val) * 1000) / 10;
      if (burnPct >= burnWarningPct) {
        ceilingAlerts += 1;
        const severity = burnPct >= 100 ? "critical" : "high";
        proposals.push({
          module: "commercial",
          fingerprint: `comm-ceiling:${c.id}`,
          severity,
          title: `قرارداد «${c.contract_no}» به ${burnPct}% سقف مالی رسیده است`,
          summary: `جمع تجمعی صورت‌وضعیت‌های قرارداد «${c.title}» (${c.contract_no}) به ${cum.toLocaleString()} ${c.currency} از مبلغ کل ${val.toLocaleString()} ${c.currency} (${burnPct}%) رسیده است.`,
          rationale: "برای جلوگیری از توقف پرداخت‌ها و عبور غیرمجاز از سقف قرارداد، بررسی لایحه الحاقیه (Amendment) یا کنترل مقادیر BOQ ضروری است.",
          evidence: [
            { kind: "contract_ceiling", contractId: c.id, contractNo: c.contract_no, contractValue: val, cumulativeBilled: cum, currency: c.currency, burnPct },
          ],
          actionType: "advisory_only",
          actionPayload: { targetPage: "/contracts/statements", contractId: c.id, burnPct },
        });
      }
    }

    const endOn = toIsoDate(c.end_on);
    if (endOn) {
      const daysLeft = daysBetween(today, endOn);
      if (daysLeft <= expiryLookaheadDays) {
        expiryAlerts += 1;
        const expired = daysLeft < 0;
        const severity = expired ? "critical" : daysLeft <= 10 ? "high" : "medium";
        proposals.push({
          module: "commercial",
          fingerprint: `comm-expiry:${c.id}`,
          severity,
          title: expired
            ? `مدت قرارداد «${c.contract_no}» ${Math.abs(daysLeft)} روز پیش منقضی شده است`
            : `تنها ${daysLeft} روز تا پایان مدت قرارداد «${c.contract_no}» باقی مانده است`,
          summary: `تاریخ پایان قرارداد «${c.title}» (${c.contract_no}) برابر ${endOn} است و وضعیت قرارداد همچنان باز (${c.status}) می‌باشد.`,
          rationale: "ثبت به‌موقع الحاقیه تمدید مدت (Time Extension) یا تکمیل فرایند تحویل و اختتام قرارداد برای جلوگیری از ریسک حقوقی ضروری است.",
          evidence: [
            { kind: "contract_expiry", contractId: c.id, contractNo: c.contract_no, endOn, daysLeft, status: c.status },
          ],
          actionType: "advisory_only",
          actionPayload: { targetPage: "/contracts", contractId: c.id, daysLeft },
        });
      }
    }
  }

  // Pending statements awaiting verification or approval
  const { rows: pendingStmts } = await db.query(
    `SELECT ps.id, ps.contract_id, ps.seq, ps.period_to, ps.status, ps.gross_this, ps.net_this, ps.prepared_by,
            c.contract_no, c.currency
       FROM pay_statement ps
       JOIN contract c ON c.id = ps.contract_id AND c.project_id = ps.project_id
      WHERE ps.project_id = $1
        AND ($2::uuid IS NULL OR ps.contract_id = $2)
        AND ps.status IN ('submitted', 'verified')
      ORDER BY ps.period_to ASC
      LIMIT 20`,
    [projectId, contractId || null],
  );

  if (pendingStmts.length > 0) {
    proposals.push({
      module: "commercial",
      fingerprint: `comm-pending-ipc:${pendingStmts.length}`,
      severity: pendingStmts.length >= 3 ? "high" : "medium",
      title: `${pendingStmts.length} صورت‌وضعیت در انتظار رسیدگی و تأیید مالی است`,
      summary: `صورت‌وضعیت‌های ارسال‌شده منتظر تأیید: ${pendingStmts.slice(0, 5).map((s) => `${s.contract_no} #${s.seq} (${s.status})`).join("، ")}.`,
      rationale: "تسریع در رسیدگی صورت‌وضعیت‌ها از اختلال جریان نقدینگی پیمانکار و کندی پیشرفت سایت جلوگیری می‌کند.",
      evidence: pendingStmts.slice(0, 6).map((s) => ({
        kind: "pending_statement",
        statementId: s.id,
        contractNo: s.contract_no,
        seq: s.seq,
        periodTo: toIsoDate(s.period_to),
        status: s.status,
        grossThis: Number(s.gross_this || 0),
        netThis: Number(s.net_this || 0),
        currency: s.currency,
      })),
      actionType: "advisory_only",
      actionPayload: { targetPage: "/contracts/statements", pendingStatements: pendingStmts.length },
    });
  }

  const healthScore = Math.max(
    25,
    100 - ceilingAlerts * 20 - expiryAlerts * 15 - Math.min(25, pendingStmts.length * 8),
  );

  return {
    findingsCount: proposals.length,
    proposals,
    metrics: {
      contractsAudited: contracts.length,
      ceilingAlerts,
      expiryAlerts,
      pendingStatements: pendingStmts.length,
      healthScore,
    },
    summary: `ممیزی قراردادی و مالی انجام شد: ${ceilingAlerts} هشدار سقف مالی، ${expiryAlerts} هشدار پایان مدت قرارداد و ${pendingStmts.length} صورت‌وضعیت منتظر تأیید شناسایی شد (امتیاز سلامت: ${healthScore}/100).`,
  };
}
