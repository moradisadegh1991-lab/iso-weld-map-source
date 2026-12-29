/**
 * Pre-EPC & EPC Service Tendering Repository (PR-2.1).
 *
 * Manages Licensor, FEED Designer, Detail Engineering, TPI, and EPC Contractor
 * ITB tenders, multi-currency exchange rate tables, deterministic TBE/CBE
 * evaluation, and Award -> Automatic Contract creation.
 */
import { evaluateTenderBids } from "../../tendering/scoring.mjs";
import { upsertContract } from "./contracts.mjs";
import { publishOutboxEvent } from "../../jobs/outbox.mjs";

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_INPUT" });
const notFound = (w) => Object.assign(new Error(`${w} not found`), { status: 404 });

export async function upsertExchangeRate(db, { projectId, baseCurrency, quoteCurrency, rate, effectiveOn = null, source = null, userId = null }) {
  const b = String(baseCurrency || "").trim().toUpperCase();
  const q = String(quoteCurrency || "").trim().toUpperCase();
  const r = Number(rate);
  if (!b || !q || b === q || !Number.isFinite(r) || r <= 0) {
    throw bad("ارز پایه، ارز مقصد و نرخ تبدیل مثبت الزامی است.");
  }
  const eff = effectiveOn || new Date().toISOString().slice(0, 10);
  const { rows: [row] } = await db.query(
    `INSERT INTO exchange_rate_table (project_id, base_currency, quote_currency, rate, effective_on, source, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (project_id, base_currency, quote_currency, effective_on) DO UPDATE
       SET rate = EXCLUDED.rate, source = EXCLUDED.source
     RETURNING *`,
    [projectId, b, q, r, eff, source || null, userId],
  );
  return row;
}

export async function listExchangeRates(db, { projectId }) {
  const { rows } = await db.query(
    `SELECT * FROM exchange_rate_table WHERE project_id = $1 ORDER BY effective_on DESC, base_currency, quote_currency`,
    [projectId],
  );
  return rows;
}

export async function createServiceTender(db, {
  projectId,
  tenderNo,
  title,
  tenderKind = "epc_contractor",
  baseCurrency = "EUR",
  techWeightPct = 60,
  commWeightPct = 40,
  minTechScore = 70,
  budgetEstimate = null,
  issueDate = null,
  closingDate = null,
  status = "issued",
  userId = null,
}) {
  if (!String(tenderNo || "").trim() || !String(title || "").trim()) {
    throw bad("شماره و عنوان مناقصه الزامی است.");
  }
  if (Math.abs(Number(techWeightPct) + Number(commWeightPct) - 100) > 0.01) {
    throw bad("جمع وزن فنی و مالی مناقصه باید دقیقاً ۱۰۰ باشد.");
  }
  const { rows: [t] } = await db.query(
    `INSERT INTO service_tender
       (project_id, tender_no, title, tender_kind, base_currency, tech_weight_pct, comm_weight_pct,
        min_tech_score, budget_estimate, issue_date, closing_date, status, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (project_id, tender_no) DO UPDATE
       SET title = EXCLUDED.title, tender_kind = EXCLUDED.tender_kind, base_currency = EXCLUDED.base_currency,
           tech_weight_pct = EXCLUDED.tech_weight_pct, comm_weight_pct = EXCLUDED.comm_weight_pct,
           min_tech_score = EXCLUDED.min_tech_score, budget_estimate = EXCLUDED.budget_estimate,
           issue_date = EXCLUDED.issue_date, closing_date = EXCLUDED.closing_date
     RETURNING *`,
    [projectId, String(tenderNo).trim().toUpperCase(), title.trim(), tenderKind,
     String(baseCurrency).trim().toUpperCase(), Number(techWeightPct), Number(commWeightPct),
     Number(minTechScore), budgetEstimate != null ? Number(budgetEstimate) : null,
     issueDate || null, closingDate || null, status, userId],
  );
  return t;
}

export async function addTenderCriterion(db, { projectId, tenderId, code, title, weightPct, maxScore = 100 }) {
  if (!tenderId || !String(code || "").trim() || !String(title || "").trim()) {
    throw bad("کد و عنوان معیار فنی الزامی است.");
  }
  const { rows: [r] } = await db.query(
    `INSERT INTO tender_criterion (project_id, tender_id, code, title, weight_pct, max_score)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (tender_id, code) DO UPDATE
       SET title = EXCLUDED.title, weight_pct = EXCLUDED.weight_pct, max_score = EXCLUDED.max_score
     RETURNING *`,
    [projectId, tenderId, String(code).trim().toUpperCase(), title.trim(), Number(weightPct), Number(maxScore)],
  );
  return r;
}

export async function submitServiceBid(db, {
  projectId,
  tenderId,
  bidderName,
  companyId = null,
  vendorId = null,
  pqId = null,
  techScores = {},
  commercialCurrency = "EUR",
  commercialAmount,
  submittedOn = null,
  notes = null,
}) {
  if (!tenderId || !String(bidderName || "").trim()) throw bad("شناسه مناقصه و نام پیشنهاددهنده الزامی است.");
  if (!(Number(commercialAmount) > 0)) throw bad("مبلغ مالی پیشنهاد باید مثبت باشد.");
  const { rows: [r] } = await db.query(
    `INSERT INTO service_bid
       (project_id, tender_id, bidder_name, company_id, vendor_id, pq_id, tech_scores,
        commercial_currency, commercial_amount, submitted_on, notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,COALESCE($10::date, CURRENT_DATE),$11)
     RETURNING *`,
    [projectId, tenderId, bidderName.trim(), companyId || null, vendorId || null, pqId || null,
     JSON.stringify(techScores || {}), String(commercialCurrency).trim().toUpperCase(),
     Number(commercialAmount), submittedOn || null, notes || null],
  );
  return r;
}

/**
 * Run deterministic TBE + multi-currency CBE scoring and persist results.
 */
export async function evaluateServiceTender(db, { projectId, tenderId }) {
  const { rows: [tender] } = await db.query(`SELECT * FROM service_tender WHERE id = $1 AND project_id = $2`, [tenderId, projectId]);
  if (!tender) throw notFound("service tender");

  const [{ rows: criteria }, { rows: bids }, rates] = await Promise.all([
    db.query(`SELECT * FROM tender_criterion WHERE tender_id = $1 AND project_id = $2 ORDER BY code`, [tenderId, projectId]),
    db.query(`SELECT * FROM service_bid WHERE tender_id = $1 AND project_id = $2 ORDER BY created_at`, [tenderId, projectId]),
    listExchangeRates(db, { projectId }),
  ]);

  const evaluation = evaluateTenderBids({ tender, criteria, bids, rates });

  for (const res of evaluation.results) {
    await db.query(
      `UPDATE service_bid
          SET tech_total_score = $3, tech_passed = $4, normalized_amount = $5,
              comm_score = $6, combined_score = $7, rank_no = $8,
              status = CASE WHEN status = 'awarded' THEN 'awarded' ELSE $9 END
        WHERE id = $1 AND project_id = $2`,
      [res.bidId, projectId, res.techTotalScore, res.techPassed, res.normalizedAmount,
       res.commScore, res.combinedScore, res.rankNo, res.status],
    );
  }

  await db.query(
    `UPDATE service_tender SET status = CASE WHEN status = 'awarded' THEN 'awarded' ELSE 'cbe_open' END
      WHERE id = $1 AND project_id = $2`,
    [tenderId, projectId],
  );

  return evaluation;
}

/**
 * Award a service tender (LOA) to a technically qualified bid and
 * automatically create the live Contract record in `contract`.
 */
export async function awardServiceTender(db, { projectId, tenderId, bidId, contractNo = null, userId = null }) {
  const { rows: [tender] } = await db.query(`SELECT * FROM service_tender WHERE id = $1 AND project_id = $2`, [tenderId, projectId]);
  if (!tender) throw notFound("service tender");
  if (tender.status === "awarded") throw bad("این مناقصه پیش‌تر برنده و ابلاغ (LOA) شده است.");

  const { rows: [bid] } = await db.query(
    `SELECT * FROM service_bid WHERE id = $1 AND tender_id = $2 AND project_id = $3`,
    [bidId, tenderId, projectId],
  );
  if (!bid) throw notFound("service bid");
  if (bid.tech_passed === false || bid.status === "tech_disqualified") {
    throw Object.assign(new Error("ابلاغ برنده به پیشنهاد فاقد صلاحیت فنی (TBE ردشده) مجاز نیست."), { status: 422, code: "BID_TECH_DISQUALIFIED" });
  }

  // Create the Contract automatically (kind = 'main' for licensor/FEED/EPC)
  const kind = tender.tender_kind === "subcontract" ? "subcontract" : "main";
  const cNo = contractNo || `CTR-${tender.tender_no}`;
  const contract = await upsertContract(db, {
    projectId,
    contractNo: cNo,
    title: `${tender.title} (${bid.bidder_name})`,
    kind,
    counterparty: bid.bidder_name,
    contractorCompanyId: bid.company_id || undefined,
    currency: tender.base_currency,
    value: Number(bid.normalized_amount || bid.commercial_amount),
    scope: `ایجاد خودکار از ابلاغ برنده مناقصه ${tender.tender_no}`,
    userId,
  });

  await db.query(`UPDATE service_bid SET status = 'rejected' WHERE tender_id = $1 AND project_id = $2 AND id <> $3`, [tenderId, projectId, bidId]);
  const { rows: [winBid] } = await db.query(`UPDATE service_bid SET status = 'awarded' WHERE id = $1 AND project_id = $2 RETURNING *`, [bidId, projectId]);
  const { rows: [updatedTender] } = await db.query(
    `UPDATE service_tender SET status = 'awarded', awarded_bid_id = $3, awarded_contract_id = $4
      WHERE id = $1 AND project_id = $2 RETURNING *`,
    [tenderId, projectId, bidId, contract.id],
  );

  await publishOutboxEvent(db, {
    projectId,
    contractId: contract.id,
    eventType: "tender.awarded",
    entityType: "service_tender",
    entityId: tenderId,
    payload: { tenderNo: tender.tender_no, bidderName: bid.bidder_name, contractId: contract.id, contractNo: contract.contract_no },
    userId,
  });

  return { tender: updatedTender, winningBid: winBid, contract };
}

export async function listServiceTenders(db, { projectId }) {
  const [{ rows: tenders }, { rows: criteria }, { rows: bids }] = await Promise.all([
    db.query(`SELECT * FROM service_tender WHERE project_id = $1 ORDER BY created_at DESC`, [projectId]),
    db.query(`SELECT * FROM tender_criterion WHERE project_id = $1 ORDER BY code`, [projectId]),
    db.query(`SELECT * FROM service_bid WHERE project_id = $1 ORDER BY rank_no NULLS LAST, tech_total_score DESC NULLS LAST`, [projectId]),
  ]);

  return tenders.map((t) => ({
    ...t,
    criteria: criteria.filter((c) => c.tender_id === t.id),
    bids: bids.filter((b) => b.tender_id === t.id),
  }));
}
