/**
 * Pre-Qualification (PQ) & Approved Vendor List (AVL) Repository (PR-2.1).
 *
 * Enforces hard PO placement lock (`VENDOR_NOT_APPROVED`, HTTP 422) whenever a
 * vendor is suspended, blacklisted, or expired in the project's AVL.
 */

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_INPUT" });

export async function savePqEvaluation(db, {
  projectId,
  id = null,
  subjectKind,
  companyId = null,
  vendorId = null,
  applicantName,
  disciplineScope = null,
  scoreTechnical = 0,
  scoreFinancial = 0,
  scoreHse = 0,
  scoreExperience = 0,
  status = null,
  validUntil = null,
  notes = null,
  userId = null,
}) {
  if (!String(applicantName || "").trim()) throw bad("نام متقاضی ارزیابی صلاحیت (PQ) الزامی است.");
  const st = Number(scoreTechnical || 0);
  const sf = Number(scoreFinancial || 0);
  const sh = Number(scoreHse || 0);
  const se = Number(scoreExperience || 0);
  // Deterministic petrochemical PQ weighting: 35% Tech, 25% Financial, 20% HSE, 20% Experience
  const total = Math.round(((st * 0.35) + (sf * 0.25) + (sh * 0.20) + (se * 0.20)) * 100) / 100;
  const resolvedStatus = status || (total >= 70 ? "qualified" : total >= 55 ? "conditional" : "disqualified");

  if (id) {
    const { rows: [r] } = await db.query(
      `UPDATE pq_evaluation
          SET subject_kind = $3, company_id = $4, vendor_id = $5, applicant_name = $6,
              discipline_scope = $7, score_technical = $8, score_financial = $9,
              score_hse = $10, score_experience = $11, total_score = $12,
              status = $13, valid_until = $14, notes = $15, evaluated_by = $16, evaluated_at = now()
        WHERE id = $1 AND project_id = $2 RETURNING *`,
      [id, projectId, subjectKind, companyId || null, vendorId || null, applicantName.trim(),
       disciplineScope || null, st, sf, sh, se, total, resolvedStatus, validUntil || null, notes || null, userId],
    );
    return r;
  }

  const { rows: [r] } = await db.query(
    `INSERT INTO pq_evaluation
       (project_id, subject_kind, company_id, vendor_id, applicant_name, discipline_scope,
        score_technical, score_financial, score_hse, score_experience, total_score,
        status, valid_until, notes, evaluated_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     RETURNING *`,
    [projectId, subjectKind, companyId || null, vendorId || null, applicantName.trim(),
     disciplineScope || null, st, sf, sh, se, total, resolvedStatus, validUntil || null, notes || null, userId],
  );
  return r;
}

export async function listPqEvaluations(db, { projectId, subjectKind = null } = {}) {
  const { rows } = await db.query(
    `SELECT * FROM pq_evaluation
      WHERE project_id = $1 AND ($2::text IS NULL OR subject_kind = $2)
      ORDER BY evaluated_at DESC`,
    [projectId, subjectKind || null],
  );
  return rows;
}

export async function upsertAvlEntry(db, {
  projectId,
  vendorId,
  categoryCode,
  categoryTitle,
  status = "approved",
  validUntil = null,
  pqId = null,
  reason = null,
  userId = null,
}) {
  if (!vendorId || !String(categoryCode || "").trim() || !String(categoryTitle || "").trim()) {
    throw bad("فروشنده، کد کلاس کالا و عنوان کلاس برای ثبت در AVL الزامی است.");
  }
  const { rows: [r] } = await db.query(
    `INSERT INTO avl_entry (project_id, vendor_id, category_code, category_title, status, valid_until, pq_id, reason, approved_by, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
     ON CONFLICT (project_id, vendor_id, category_code) DO UPDATE
       SET category_title = EXCLUDED.category_title,
           status = EXCLUDED.status,
           valid_until = EXCLUDED.valid_until,
           pq_id = COALESCE(EXCLUDED.pq_id, avl_entry.pq_id),
           reason = EXCLUDED.reason,
           approved_by = EXCLUDED.approved_by,
           updated_at = now()
     RETURNING *`,
    [projectId, vendorId, String(categoryCode).trim().toUpperCase(), categoryTitle.trim(),
     status, validUntil || null, pqId || null, reason || null, userId],
  );
  return r;
}

export async function listAvlEntries(db, { projectId, vendorId = null } = {}) {
  const { rows } = await db.query(
    `SELECT a.*, v.code AS vendor_code, v.name AS vendor_name
       FROM avl_entry a
       JOIN vendor v ON v.id = a.vendor_id
      WHERE a.project_id = $1 AND ($2::uuid IS NULL OR a.vendor_id = $2)
      ORDER BY v.code, a.category_code`,
    [projectId, vendorId || null],
  );
  return rows;
}

/**
 * Hard PO Gate: refuses PO placement (HTTP 422 VENDOR_NOT_APPROVED) whenever
 * the vendor is suspended, blacklisted, or has only expired AVL records.
 * When `strictRequireAvl` is true, vendors with zero AVL rows are also blocked.
 */
export async function assertVendorApprovedForPo(db, { projectId, vendorId, onDate = null, strictRequireAvl = false }) {
  const checkDate = onDate ? String(onDate).slice(0, 10) : new Date().toISOString().slice(0, 10);
  const { rows } = await db.query(
    `SELECT status, valid_until, category_code, reason FROM avl_entry WHERE project_id = $1 AND vendor_id = $2`,
    [projectId, vendorId],
  );

  if (rows.length === 0) {
    if (strictRequireAvl) {
      throw Object.assign(
        new Error("صدور PO مجاز نیست: این فروشنده در فهرست سازندگان مجاز پروژه (AVL) ثبت نشده است."),
        { status: 422, code: "VENDOR_NOT_APPROVED" },
      );
    }
    return { approved: true, mode: "unrestricted" };
  }

  const blocked = rows.find((r) => r.status === "blacklisted" || r.status === "suspended");
  if (blocked) {
    throw Object.assign(
      new Error(`صدور PO مجاز نیست: فروشنده در AVL در وضعیت «${blocked.status}» قرار دارد${blocked.reason ? ` (${blocked.reason})` : ""}.`),
      { status: 422, code: "VENDOR_NOT_APPROVED" },
    );
  }

  const hasValid = rows.some((r) => {
    if (!["approved", "conditional"].includes(r.status)) return false;
    if (!r.valid_until) return true;
    const vu = r.valid_until instanceof Date ? r.valid_until.toISOString().slice(0, 10) : String(r.valid_until).slice(0, 10);
    return vu >= checkDate;
  });

  if (!hasValid) {
    throw Object.assign(
      new Error("صدور PO مجاز نیست: اعتبار صلاحیت این فروشنده در فهرست AVL منقضی شده است."),
      { status: 422, code: "VENDOR_NOT_APPROVED" },
    );
  }

  return { approved: true, mode: "avl_verified", entries: rows.length };
}
