/**
 * Deterministic Pre-EPC & EPC Tendering Scoring Engine (PR-2.1).
 *
 * Pure functions only — zero database calls, zero LLM calls.
 * Implements standard petrochemical weighted TBE/CBE evaluation:
 *   1. Technical Evaluation (TBE): weighted criteria score out of 100,
 *      enforcing minimum technical qualification threshold (`minTechScore`).
 *   2. Multi-Currency Normalization: converts each commercial bid into the
 *      tender's `baseCurrency` using the locked `exchange_rate_table`.
 *   3. Commercial Evaluation (CBE): lowest qualified normalized price = 100;
 *      other qualified bids = (lowest / bidNormalized) * 100.
 *   4. Combined Ranking: (TBE * techWeight + CBE * commWeight) / 100.
 */

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_INPUT" });

/**
 * Convert an amount from `fromCurrency` to `toCurrency` using project exchange rates.
 * Rate row semantics: 1 `base_currency` = `rate` `quote_currency`.
 */
export function convertCurrency({ amount, fromCurrency, toCurrency, rates = [] }) {
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) throw bad("مبلغ پیشنهادی باید عددی مثبت باشد.");
  const from = String(fromCurrency || "").trim().toUpperCase();
  const to = String(toCurrency || "").trim().toUpperCase();
  if (!from || !to) throw bad("ارز مبدأ و مقصد باید مشخص باشد.");
  if (from === to) return { amount: Math.round(amt * 100) / 100, rateUsed: 1 };

  // Prefer the most recent effective rate
  const sorted = [...rates].sort((a, b) => String(b.effective_on || "").localeCompare(String(a.effective_on || "")));

  // Direct: 1 from = r * to  -> amt * r
  const direct = sorted.find((r) => String(r.base_currency).toUpperCase() === from && String(r.quote_currency).toUpperCase() === to);
  if (direct && Number(direct.rate) > 0) {
    const rate = Number(direct.rate);
    return { amount: Math.round(amt * rate * 100) / 100, rateUsed: rate };
  }

  // Inverse: 1 to = r * from -> amt / r
  const inverse = sorted.find((r) => String(r.base_currency).toUpperCase() === to && String(r.quote_currency).toUpperCase() === from);
  if (inverse && Number(inverse.rate) > 0) {
    const rate = 1 / Number(inverse.rate);
    return { amount: Math.round(amt * rate * 100) / 100, rateUsed: Math.round(rate * 1e6) / 1e6 };
  }

  throw bad(`نرخ تبدیل ارز از ${from} به ${to} در جدول تسعیر پروژه ثبت نشده است.`);
}

/**
 * Evaluate and rank all bids for a service tender (TBE + multi-currency CBE).
 */
export function evaluateTenderBids({ tender, criteria = [], bids = [], rates = [] }) {
  const techWeight = Number(tender.tech_weight_pct ?? tender.techWeightPct ?? 60);
  const commWeight = Number(tender.comm_weight_pct ?? tender.commWeightPct ?? 40);
  const minTech = Number(tender.min_tech_score ?? tender.minTechScore ?? 70);
  const baseCurrency = String(tender.base_currency || tender.baseCurrency || "EUR").toUpperCase();

  if (Math.abs(techWeight + commWeight - 100) > 0.01) {
    throw bad(`جمع وزن فنی (${techWeight}) و مالی (${commWeight}) باید دقیقاً ۱۰۰ باشد.`);
  }

  const totalCritWeight = criteria.reduce((a, c) => a + Number(c.weight_pct || 0), 0);

  // Step 1: TBE scoring + currency normalization
  const evaluated = bids.map((bid) => {
    const scores = bid.tech_scores || bid.techScores || {};
    let techTotal = 0;

    if (criteria.length > 0 && totalCritWeight > 0) {
      let weightedSum = 0;
      for (const c of criteria) {
        const raw = Number(scores[c.code] ?? 0);
        const max = Number(c.max_score || 100);
        const pct = Math.max(0, Math.min(100, (raw / max) * 100));
        weightedSum += pct * (Number(c.weight_pct) / totalCritWeight);
      }
      techTotal = Math.round(weightedSum * 100) / 100;
    } else {
      techTotal = Math.round(Math.max(0, Math.min(100, Number(scores.overall ?? bid.tech_total_score ?? 0))) * 100) / 100;
    }

    const techPassed = techTotal >= minTech;
    const conv = convertCurrency({
      amount: bid.commercial_amount ?? bid.commercialAmount,
      fromCurrency: bid.commercial_currency ?? bid.commercialCurrency ?? baseCurrency,
      toCurrency: baseCurrency,
      rates,
    });

    return {
      bidId: bid.id,
      bidderName: bid.bidder_name ?? bid.bidderName,
      techTotalScore: techTotal,
      techPassed,
      normalizedAmount: conv.amount,
      rateUsed: conv.rateUsed,
      commScore: 0,
      combinedScore: 0,
      rankNo: null,
      status: techPassed ? "tech_qualified" : "tech_disqualified",
    };
  });

  // Step 2: CBE scoring strictly among technically qualified bidders
  const qualified = evaluated.filter((b) => b.techPassed);
  const lowestPrice = qualified.length > 0 ? Math.min(...qualified.map((b) => b.normalizedAmount)) : null;

  for (const b of qualified) {
    b.commScore = lowestPrice > 0 ? Math.round(((lowestPrice / b.normalizedAmount) * 100) * 100) / 100 : 0;
    b.combinedScore = Math.round((((b.techTotalScore * techWeight) + (b.commScore * commWeight)) / 100) * 100) / 100;
  }

  // Step 3: Deterministic ranking (highest combinedScore, tie-breaker lowest normalizedAmount)
  qualified.sort((a, b) => (b.combinedScore - a.combinedScore) || (a.normalizedAmount - b.normalizedAmount));
  qualified.forEach((b, idx) => { b.rankNo = idx + 1; });

  return {
    baseCurrency,
    lowestQualifiedAmount: lowestPrice,
    qualifiedCount: qualified.length,
    disqualifiedCount: evaluated.length - qualified.length,
    results: evaluated.sort((a, b) => (a.rankNo ?? 9999) - (b.rankNo ?? 9999) || (b.techTotalScore - a.techTotalScore)),
  };
}
