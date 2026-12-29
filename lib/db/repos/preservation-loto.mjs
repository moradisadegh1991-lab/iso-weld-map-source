/**
 * Expediting Milestones, Equipment Preservation (with MC Gate), LOTO & Tie-in Repository (PR-2.4).
 *
 * Call inside `withProject`.
 */

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_INPUT" });

function addDaysIso(isoDate, days) {
  const base = Date.parse(`${String(isoDate).slice(0, 10)}T00:00:00Z`);
  return new Date(base + Number(days) * 86400000).toISOString().slice(0, 10);
}

// ── PO Expediting Milestones ─────────────────────────────────────────────

export async function savePoMilestone(db, {
  projectId, poId, poLineId = null, milestoneCode, title, weightPct = 0,
  plannedOn = null, forecastOn = null, actualOn = null, status = null, note = null, userId = null,
}) {
  if (!poId || !milestoneCode || !String(title || "").trim()) {
    throw bad("شناسه PO، کد مایلستون و عنوان الزامی است.");
  }
  const resolvedStatus = status || (actualOn ? "done" : (forecastOn && plannedOn && forecastOn > plannedOn ? "delayed" : "pending"));
  const { rows: [r] } = await db.query(
    `INSERT INTO po_milestone
       (project_id, po_id, po_line_id, milestone_code, title, weight_pct, planned_on, forecast_on, actual_on, status, note, updated_by, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now())
     ON CONFLICT (po_id, milestone_code) DO UPDATE
       SET title = EXCLUDED.title, weight_pct = EXCLUDED.weight_pct, planned_on = EXCLUDED.planned_on,
           forecast_on = EXCLUDED.forecast_on, actual_on = EXCLUDED.actual_on, status = EXCLUDED.status,
           note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = now()
     RETURNING *`,
    [projectId, poId, poLineId || null, String(milestoneCode).toUpperCase(), title.trim(),
     Number(weightPct || 0), plannedOn || null, forecastOn || null, actualOn || null, resolvedStatus, note || null, userId],
  );
  return r;
}

export async function listPoMilestones(db, { projectId, poId = null } = {}) {
  const { rows } = await db.query(
    `SELECT m.*, po.po_no
       FROM po_milestone m
       JOIN purchase_order po ON po.id = m.po_id
      WHERE m.project_id = $1 AND ($2::uuid IS NULL OR m.po_id = $2)
      ORDER BY po.po_no, m.planned_on NULLS LAST`,
    [projectId, poId || null],
  );
  return rows;
}

// ── Equipment Preservation Program ───────────────────────────────────────

export async function savePreservationPlan(db, {
  projectId, tagId, subsystemId = null, activityCode, title, intervalDays = 30, nextDueOn, active = true, userId = null,
}) {
  if (!tagId || !String(activityCode || "").trim() || !String(title || "").trim() || !nextDueOn) {
    throw bad("تگ تجهیز، کد فعالیت حفاظت، عنوان و تاریخ سررسید بعدی الزامی است.");
  }
  let subId = subsystemId;
  if (!subId) {
    const { rows: [t] } = await db.query(`SELECT subsystem_id FROM tag WHERE id = $1 AND project_id = $2`, [tagId, projectId]);
    subId = t?.subsystem_id || null;
  }
  const { rows: [r] } = await db.query(
    `INSERT INTO preservation_plan (project_id, tag_id, subsystem_id, activity_code, title, interval_days, next_due_on, active, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (project_id, tag_id, activity_code) DO UPDATE
       SET title = EXCLUDED.title, interval_days = EXCLUDED.interval_days, next_due_on = EXCLUDED.next_due_on,
           active = EXCLUDED.active, subsystem_id = COALESCE(EXCLUDED.subsystem_id, preservation_plan.subsystem_id)
     RETURNING *`,
    [projectId, tagId, subId, String(activityCode).trim().toUpperCase(), title.trim(), Number(intervalDays), nextDueOn, !!active, userId],
  );
  return r;
}

export async function recordPreservationCheck(db, {
  projectId, planId, performedOn, conditionOk = true, note = null, userId = null,
}) {
  if (!planId || !performedOn) throw bad("شناسه برنامه حفاظت و تاریخ انجام الزامی است.");
  return db.transaction(async () => {
    const { rows: [plan] } = await db.query(
      `SELECT * FROM preservation_plan WHERE id = $1 AND project_id = $2`,
      [planId, projectId],
    );
    if (!plan) throw Object.assign(new Error("preservation plan not found"), { status: 404 });

    const { rows: [rec] } = await db.query(
      `INSERT INTO preservation_record (project_id, plan_id, performed_on, condition_ok, note, recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [projectId, planId, performedOn, !!conditionOk, note || null, userId],
    );

    const nextDue = addDaysIso(performedOn, plan.interval_days);
    const { rows: [updatedPlan] } = await db.query(
      `UPDATE preservation_plan SET next_due_on = $2 WHERE id = $1 RETURNING *`,
      [planId, nextDue],
    );
    return { record: rec, plan: updatedPlan };
  });
}

/**
 * Deterministic MC/RFC Gate helper: returns active preservation plans whose
 * `next_due_on < asOf` (or whose latest check failed `condition_ok = false`).
 */
export async function overduePreservationForSubsystem(db, { projectId, subsystemId, asOf = null }) {
  const today = asOf ? String(asOf).slice(0, 10) : new Date().toISOString().slice(0, 10);
  const { rows } = await db.query(
    `SELECT p.id, p.activity_code, p.title, p.next_due_on, t.tag_no,
            (SELECT pr.condition_ok FROM preservation_record pr WHERE pr.plan_id = p.id ORDER BY pr.performed_on DESC, pr.created_at DESC LIMIT 1) AS last_ok
       FROM preservation_plan p
       JOIN tag t ON t.id = p.tag_id
      WHERE p.project_id = $1
        AND p.active = true
        AND COALESCE(p.subsystem_id, t.subsystem_id) = $2
        AND (
          p.next_due_on < $3::date
          OR EXISTS (
            SELECT 1 FROM (
              SELECT pr.condition_ok FROM preservation_record pr WHERE pr.plan_id = p.id ORDER BY pr.performed_on DESC, pr.created_at DESC LIMIT 1
            ) last_rec WHERE last_rec.condition_ok = false
          )
        )
      ORDER BY p.next_due_on ASC`,
    [projectId, subsystemId, today],
  );
  return rows;
}

// ── LOTO Certificates & Tie-in Packages ──────────────────────────────────

export async function saveLotoCertificate(db, {
  projectId, certNo, subsystemId = null, lineId = null, tagId = null,
  isolationType = "mechanical_blind", status = "draft", points = [], notes = null, userId = null,
}) {
  if (!String(certNo || "").trim()) throw bad("شماره گواهی ایزولاسیون (LOTO) الزامی است.");
  return db.transaction(async () => {
    const { rows: [cert] } = await db.query(
      `INSERT INTO loto_certificate
         (project_id, cert_no, subsystem_id, line_id, tag_id, isolation_type, status, isolated_by, isolated_at, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (project_id, cert_no) DO UPDATE
         SET isolation_type = EXCLUDED.isolation_type, status = EXCLUDED.status, notes = EXCLUDED.notes
       RETURNING *`,
      [projectId, String(certNo).trim().toUpperCase(), subsystemId || null, lineId || null, tagId || null,
       isolationType, status, status === "isolated" ? userId : null, status === "isolated" ? new Date().toISOString() : null, notes || null],
    );

    for (const pt of points || []) {
      if (!pt.pointTag || !pt.lockNo) continue;
      await db.query(
        `INSERT INTO loto_point (project_id, cert_id, point_tag, lock_no, state)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (cert_id, point_tag) DO UPDATE SET lock_no = EXCLUDED.lock_no, state = EXCLUDED.state`,
        [projectId, cert.id, String(pt.pointTag).trim(), String(pt.lockNo).trim(), pt.state || "locked"],
      );
    }
    return cert;
  });
}

export async function verifyLotoCertificate(db, { projectId, certId, userId }) {
  const { rows: [cert] } = await db.query(
    `SELECT * FROM loto_certificate WHERE id = $1 AND project_id = $2`,
    [certId, projectId],
  );
  if (!cert) throw Object.assign(new Error("LOTO certificate not found"), { status: 404 });
  if (cert.isolated_by && cert.isolated_by === userId) {
    throw bad("تاییدکننده ایزولاسیون LOTO نمی‌تواند همان مجری قفل‌گذاری باشد (اصل دوامضایی).");
  }
  await db.query(`UPDATE loto_point SET state = 'verified' WHERE cert_id = $1 AND state = 'locked'`, [certId]);
  const { rows: [updated] } = await db.query(
    `UPDATE loto_certificate SET status = 'isolated_verified', verified_by = $2, verified_at = now()
      WHERE id = $1 AND project_id = $3 RETURNING *`,
    [certId, userId, projectId],
  );
  return updated;
}

export async function saveTieInPackage(db, {
  projectId, tieInNo, subsystemId = null, lineId = null, tieInType = "cold_cut",
  shutdownWindow = null, lotoCertId = null, status = "planned", userId = null,
}) {
  if (!String(tieInNo || "").trim()) throw bad("شماره پکیج Tie-in الزامی است.");
  if (status === "ready" && lotoCertId) {
    const { rows: [cert] } = await db.query(`SELECT status FROM loto_certificate WHERE id = $1 AND project_id = $2`, [lotoCertId, projectId]);
    if (!cert || cert.status !== "isolated_verified") {
      throw bad("پکیج Tie-in تا پیش از تایید نهایی ایزولاسیون (LOTO isolated_verified) آماده اجرا نمی‌شود.");
    }
  }
  const { rows: [r] } = await db.query(
    `INSERT INTO tie_in_package (project_id, tie_in_no, subsystem_id, line_id, tie_in_type, shutdown_window, loto_cert_id, status, ready_at, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (project_id, tie_in_no) DO UPDATE
       SET tie_in_type = EXCLUDED.tie_in_type, shutdown_window = EXCLUDED.shutdown_window,
           loto_cert_id = EXCLUDED.loto_cert_id, status = EXCLUDED.status,
           ready_at = COALESCE(EXCLUDED.ready_at, tie_in_package.ready_at)
     RETURNING *`,
    [projectId, String(tieInNo).trim().toUpperCase(), subsystemId || null, lineId || null,
     tieInType, shutdownWindow || null, lotoCertId || null, status, status === "ready" ? new Date().toISOString() : null, userId],
  );
  return r;
}

export async function listPreservationBoard(db, { projectId }) {
  const [{ rows: plans }, { rows: lotos }, { rows: tieIns }, { rows: milestones }] = await Promise.all([
    db.query(
      `SELECT p.*, t.tag_no, s.code AS subsystem_code
         FROM preservation_plan p
         JOIN tag t ON t.id = p.tag_id
         LEFT JOIN subsystem s ON s.id = COALESCE(p.subsystem_id, t.subsystem_id)
        WHERE p.project_id = $1 ORDER BY p.next_due_on ASC`,
      [projectId],
    ),
    db.query(`SELECT * FROM loto_certificate WHERE project_id = $1 ORDER BY created_at DESC`, [projectId]),
    db.query(`SELECT * FROM tie_in_package WHERE project_id = $1 ORDER BY created_at DESC`, [projectId]),
    listPoMilestones(db, { projectId }),
  ]);
  return { plans, lotos, tieIns, milestones };
}
