/**
 * Contract Bank Bonds & Claims Repository (PR-2.1).
 *
 * Tracks Bid/Performance/Advance/Retention guarantees and EOT/Prolongation/Variation
 * claims per contract with PostgreSQL RESTRICTIVE contract RLS.
 */
import { publishOutboxEvent } from "../../jobs/outbox.mjs";

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_INPUT" });

export async function saveContractBond(db, {
  projectId, contractId, bondKind, bondNo, bankName, currency, amount, issuedOn, expiresOn, status = "active", notes = null, userId = null,
}) {
  if (!contractId || !String(bondNo || "").trim() || !String(bankName || "").trim()) {
    throw bad("قرارداد، شماره ضمانت‌نامه و نام بانک الزامی است.");
  }
  if (!(Number(amount) > 0)) throw bad("مبلغ ضمانت‌نامه باید مثبت باشد.");
  const { rows: [r] } = await db.query(
    `INSERT INTO contract_bond (project_id, contract_id, bond_kind, bond_no, bank_name, currency, amount, issued_on, expires_on, status, notes, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (contract_id, bond_no) DO UPDATE
       SET bank_name = EXCLUDED.bank_name, amount = EXCLUDED.amount, expires_on = EXCLUDED.expires_on,
           status = EXCLUDED.status, notes = EXCLUDED.notes
     RETURNING *`,
    [projectId, contractId, bondKind, String(bondNo).trim().toUpperCase(), bankName.trim(),
     String(currency).trim().toUpperCase(), Number(amount), issuedOn, expiresOn, status, notes || null, userId],
  );
  return r;
}

export async function listContractBonds(db, { projectId, contractId = null } = {}) {
  const { rows } = await db.query(
    `SELECT b.*, c.contract_no, c.title AS contract_title
       FROM contract_bond b
       JOIN contract c ON c.id = b.contract_id
      WHERE b.project_id = $1 AND ($2::uuid IS NULL OR b.contract_id = $2)
      ORDER BY b.expires_on ASC`,
    [projectId, contractId || null],
  );
  return rows;
}

export async function saveContractClaim(db, {
  projectId, contractId, claimNo, claimKind, title, claimedDays = 0, claimedAmount = 0, currency = "IRR", submittedOn = null, userId = null,
}) {
  if (!contractId || !String(claimNo || "").trim() || !String(title || "").trim()) {
    throw bad("قرارداد، شماره ادعا و عنوان الزامی است.");
  }
  const { rows: [r] } = await db.query(
    `INSERT INTO contract_claim (project_id, contract_id, claim_no, claim_kind, title, claimed_days, claimed_amount, currency, submitted_on, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9::date, CURRENT_DATE),$10)
     ON CONFLICT (contract_id, claim_no) DO UPDATE
       SET title = EXCLUDED.title, claim_kind = EXCLUDED.claim_kind, claimed_days = EXCLUDED.claimed_days, claimed_amount = EXCLUDED.claimed_amount
     RETURNING *`,
    [projectId, contractId, String(claimNo).trim().toUpperCase(), claimKind, title.trim(),
     Number(claimedDays || 0), Number(claimedAmount || 0), String(currency).trim().toUpperCase(), submittedOn || null, userId],
  );
  return r;
}

export async function decideContractClaim(db, {
  projectId, claimId, status, approvedDays = 0, approvedAmount = 0, decisionNote = null, userId = null,
}) {
  if (!["under_review", "approved", "partially_approved", "rejected", "withdrawn"].includes(status)) {
    throw bad("وضعیت تصمیم ادعا نامعتبر است.");
  }
  const { rows: [r] } = await db.query(
    `UPDATE contract_claim
        SET status = $3, approved_days = $4, approved_amount = $5,
            decision_note = $6, decided_by = $7, decided_on = CURRENT_DATE
      WHERE id = $1 AND project_id = $2
      RETURNING *`,
    [claimId, projectId, status, Number(approvedDays || 0), Number(approvedAmount || 0), decisionNote || null, userId],
  );
  if (!r) throw Object.assign(new Error("claim not found"), { status: 404 });

  if (["approved", "partially_approved"].includes(status)) {
    await publishOutboxEvent(db, {
      projectId,
      contractId: r.contract_id,
      eventType: "contract.claim_approved",
      entityType: "contract_claim",
      entityId: r.id,
      payload: { claimNo: r.claim_no, approvedDays: r.approved_days, approvedAmount: Number(r.approved_amount), currency: r.currency },
      userId,
    });
  }
  return r;
}

export async function listContractClaims(db, { projectId, contractId = null } = {}) {
  const { rows } = await db.query(
    `SELECT cl.*, c.contract_no, c.title AS contract_title
       FROM contract_claim cl
       JOIN contract c ON c.id = cl.contract_id
      WHERE cl.project_id = $1 AND ($2::uuid IS NULL OR cl.contract_id = $2)
      ORDER BY cl.created_at DESC`,
    [projectId, contractId || null],
  );
  return rows;
}
