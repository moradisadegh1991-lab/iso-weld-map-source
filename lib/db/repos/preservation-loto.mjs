/**
 * Expediting Milestones, Equipment Preservation (with MC Gate), LOTO & Tie-in Repository (PR-2.4).
 *
 * Call inside `withProject`.
 */

import { logEvent } from "./log.mjs";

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
  await logEvent(db, {
    projectId,
    section: "procurement",
    entityType: "po_milestone",
    entityId: r.id,
    label: `PO Milestone ${r.milestone_code}: ${r.title}`,
    action: resolvedStatus === "done" ? "approved" : "updated",
    to: resolvedStatus,
    comment: note || (actualOn ? `Actual: ${actualOn}` : forecastOn ? `ETA: ${forecastOn}` : null),
    userId,
  });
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
    await logEvent(db, {
      projectId,
      section: "completions",
      entityType: "preservation_plan",
      entityId: planId,
      label: `Preservation ${plan.activity_code}`,
      action: "recorded",
      to: conditionOk ? "ok" : "fail",
      comment: note || `Performed ${performedOn}, next due ${nextDue}`,
      userId,
    });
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
    await logEvent(db, {
      projectId,
      section: "hse",
      entityType: "loto_certificate",
      entityId: cert.id,
      label: `LOTO ${cert.cert_no}`,
      action: "recorded",
      to: cert.status,
      comment: notes || `Type=${isolationType}, Points=${(points || []).length}`,
      userId,
    });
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
  await logEvent(db, {
    projectId,
    section: "hse",
    entityType: "loto_certificate",
    entityId: certId,
    label: `LOTO ${cert.cert_no}`,
    action: "verified",
    from: cert.status,
    to: "isolated_verified",
    comment: "4-eyes energy isolation verified",
    userId,
  });
  return updated;
}

export async function deisolateLotoCertificate(db, { projectId, certId, userId, reason = null }) {
  const { rows: [cert] } = await db.query(
    `SELECT * FROM loto_certificate WHERE id = $1 AND project_id = $2`,
    [certId, projectId],
  );
  if (!cert) throw Object.assign(new Error("LOTO certificate not found"), { status: 404 });
  if (!["isolated", "isolated_verified"].includes(cert.status)) {
    throw bad("فقط گواهی‌های LOTO در وضعیت قفل‌شده قابل آزادسازی هستند.");
  }
  await db.query(`UPDATE loto_point SET state = 'removed' WHERE cert_id = $1`, [certId]);
  const { rows: [updated] } = await db.query(
    `UPDATE loto_certificate SET status = 'deisolated', deisolated_at = now(),
            notes = CASE WHEN $3::text IS NOT NULL THEN COALESCE(notes || ' | ', '') || $3 ELSE notes END
      WHERE id = $1 AND project_id = $2 RETURNING *`,
    [certId, projectId, reason || null],
  );
  await logEvent(db, {
    projectId,
    section: "hse",
    entityType: "loto_certificate",
    entityId: certId,
    label: `LOTO ${cert.cert_no}`,
    action: "closed",
    from: cert.status,
    to: "deisolated",
    comment: reason || "Locks removed & energy restored",
    userId,
  });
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
  const today = new Date().toISOString().slice(0, 10);
  const soon = addDaysIso(today, 7);
  const [
    { rows: plans },
    { rows: lotos },
    { rows: points },
    { rows: tieIns },
    milestones,
    { rows: tags },
    { rows: subsystems },
    { rows: orders },
  ] = await Promise.all([
    db.query(
      `SELECT p.*, t.tag_no, s.code AS subsystem_code,
              (SELECT count(*)::int FROM preservation_record pr WHERE pr.plan_id = p.id) AS checks_count,
              (SELECT pr.performed_on FROM preservation_record pr WHERE pr.plan_id = p.id ORDER BY pr.performed_on DESC, pr.created_at DESC LIMIT 1) AS last_performed_on,
              (SELECT pr.condition_ok FROM preservation_record pr WHERE pr.plan_id = p.id ORDER BY pr.performed_on DESC, pr.created_at DESC LIMIT 1) AS last_ok
         FROM preservation_plan p
         JOIN tag t ON t.id = p.tag_id
         LEFT JOIN subsystem s ON s.id = COALESCE(p.subsystem_id, t.subsystem_id)
        WHERE p.project_id = $1 ORDER BY p.next_due_on ASC`,
      [projectId],
    ),
    db.query(
      `SELECT c.*, t.tag_no, s.code AS subsystem_code,
              u1.display_name AS isolated_by_name, u2.display_name AS verified_by_name
         FROM loto_certificate c
         LEFT JOIN tag t ON t.id = c.tag_id
         LEFT JOIN subsystem s ON s.id = c.subsystem_id
         LEFT JOIN app_user u1 ON u1.id = c.isolated_by
         LEFT JOIN app_user u2 ON u2.id = c.verified_by
        WHERE c.project_id = $1 ORDER BY c.created_at DESC`,
      [projectId],
    ),
    db.query(`SELECT * FROM loto_point WHERE project_id = $1 ORDER BY point_tag ASC`, [projectId]),
    db.query(`SELECT * FROM tie_in_package WHERE project_id = $1 ORDER BY created_at DESC`, [projectId]),
    listPoMilestones(db, { projectId }),
    db.query(`SELECT id, tag_no, description, subsystem_id FROM tag WHERE project_id = $1 ORDER BY tag_no LIMIT 300`, [projectId]),
    db.query(`SELECT id, code, name FROM subsystem WHERE project_id = $1 ORDER BY code LIMIT 200`, [projectId]),
    db.query(`SELECT id, po_no, title FROM purchase_order WHERE project_id = $1 AND status = 'placed' ORDER BY po_no LIMIT 200`, [projectId]),
  ]);

  const ptsByCert = new Map();
  for (const pt of points) {
    const list = ptsByCert.get(pt.cert_id) || [];
    list.push(pt);
    ptsByCert.set(pt.cert_id, list);
  }

  const enrichedPlans = plans.map((p) => {
    const dueIso = p.next_due_on ? (p.next_due_on instanceof Date ? p.next_due_on.toISOString().slice(0, 10) : String(p.next_due_on).slice(0, 10)) : null;
    const state = !p.active ? "completed"
      : (p.last_ok === false || (dueIso && dueIso < today)) ? "overdue"
      : (dueIso && dueIso <= soon) ? "due"
      : "completed";
    return { ...p, next_due_on: dueIso, state, blocksMc: state === "overdue" };
  });

  const enrichedLotos = lotos.map((c) => ({
    ...c,
    points: ptsByCert.get(c.id) || [],
  }));

  return {
    plans: enrichedPlans,
    lotos: enrichedLotos,
    tieIns,
    milestones,
    catalog: { tags, subsystems, orders },
  };
}
