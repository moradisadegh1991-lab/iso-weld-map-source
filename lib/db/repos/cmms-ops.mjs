/**
 * Optional O&M / CMMS Operations Repository (PR-3.3).
 *
 * Manages Preventive/Corrective Work Orders (linked to `pm_task` & SPIR spares),
 * ISO 14224 Failure Reporting, Turnaround/Shutdown Events (linked to AWP CWA),
 * and API 580/581 Risk-Based Inspection (RBI) assessments.
 */

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_INPUT" });

/** Deterministic API 580/581 5x5 RBI Risk Matrix (PoF 1..5 × CoF 1..5). */
export function computeRbiRiskLevel(pof, cof) {
  const p = Number(pof), c = Number(cof);
  if (!(p >= 1 && p <= 5 && c >= 1 && c <= 5)) throw bad("امتیاز PoF و CoF باید بین ۱ تا ۵ باشد.");
  const score = p * c;
  if (score >= 15 || (p === 5 && c >= 3) || (c === 5 && p >= 3)) return "high";
  if (score >= 10) return "medium_high";
  if (score >= 5) return "medium";
  return "low";
}

export async function createWorkOrder(db, {
  projectId, woNo, tagId, pmTaskId = null, woKind = "preventive", priority = "medium",
  title, plannedStart = null, spareItemId = null, spareQty = null, notes = null, userId = null,
}) {
  if (!String(woNo || "").trim() || !tagId || !String(title || "").trim()) {
    throw bad("شماره دستور کار، تگ تجهیز و عنوان الزامی است.");
  }
  const { rows: [r] } = await db.query(
    `INSERT INTO cmms_work_order
       (project_id, wo_no, tag_id, pm_task_id, wo_kind, priority, title, planned_start, spare_item_id, spare_qty, notes, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (project_id, wo_no) DO UPDATE
       SET title = EXCLUDED.title, priority = EXCLUDED.priority, planned_start = EXCLUDED.planned_start, notes = EXCLUDED.notes
     RETURNING *`,
    [projectId, String(woNo).trim().toUpperCase(), tagId, pmTaskId || null, woKind, priority,
     title.trim(), plannedStart || null, spareItemId || null, spareQty != null ? Number(spareQty) : null, notes || null, userId],
  );
  return r;
}

export async function completeWorkOrder(db, { projectId, workOrderId, notes = null }) {
  const { rows: [r] } = await db.query(
    `UPDATE cmms_work_order SET status = 'completed', completed_at = now(), notes = COALESCE($3, notes)
      WHERE id = $1 AND project_id = $2 RETURNING *`,
    [workOrderId, projectId, notes || null],
  );
  if (!r) throw Object.assign(new Error("work order not found"), { status: 404 });
  return r;
}

export async function recordFailureReport(db, {
  projectId, workOrderId = null, tagId, failureModeCode, failureMechanismCode = null,
  failureCauseCode = null, downtimeHours = 0, occurredOn, rootCause = null, userId = null,
}) {
  if (!tagId || !String(failureModeCode || "").trim() || !occurredOn) {
    throw bad("تگ تجهیز، کد حالت خرابی (ISO 14224) و تاریخ وقوع الزامی است.");
  }
  const { rows: [r] } = await db.query(
    `INSERT INTO cmms_failure_report
       (project_id, work_order_id, tag_id, failure_mode_code, failure_mechanism_code, failure_cause_code,
        downtime_hours, occurred_on, root_cause, recorded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [projectId, workOrderId || null, tagId, String(failureModeCode).trim().toUpperCase(),
     failureMechanismCode ? String(failureMechanismCode).trim().toUpperCase() : null,
     failureCauseCode ? String(failureCauseCode).trim().toUpperCase() : null,
     Number(downtimeHours || 0), occurredOn, rootCause || null, userId],
  );
  return r;
}

export async function saveTurnaroundEvent(db, {
  projectId, tarCode, title, startOn, endOn, cwaId = null, status = "planned", userId = null,
}) {
  if (!String(tarCode || "").trim() || !String(title || "").trim() || !startOn || !endOn) {
    throw bad("کد تعمیرات اساسی (TAR)، عنوان و بازه تاریخ الزامی است.");
  }
  const { rows: [r] } = await db.query(
    `INSERT INTO turnaround_event (project_id, tar_code, title, start_on, end_on, cwa_id, status, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (project_id, tar_code) DO UPDATE
       SET title = EXCLUDED.title, start_on = EXCLUDED.start_on, end_on = EXCLUDED.end_on,
           cwa_id = EXCLUDED.cwa_id, status = EXCLUDED.status
     RETURNING *`,
    [projectId, String(tarCode).trim().toUpperCase(), title.trim(), startOn, endOn, cwaId || null, status, userId],
  );
  return r;
}

export async function recordRbiAssessment(db, {
  projectId, tagId, pofScore, cofScore, nextInspectionOn, basis = null, userId = null,
}) {
  if (!tagId || !nextInspectionOn) throw bad("تگ تجهیز و تاریخ بازرسی بعدی RBI الزامی است.");
  const riskLevel = computeRbiRiskLevel(pofScore, cofScore);
  const { rows: [r] } = await db.query(
    `INSERT INTO rbi_assessment (project_id, tag_id, pof_score, cof_score, risk_level, next_inspection_on, basis, assessed_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [projectId, tagId, Number(pofScore), Number(cofScore), riskLevel, nextInspectionOn, basis || null, userId],
  );
  return r;
}

export async function maintenanceBoard(db, { projectId }) {
  const [{ rows: workOrders }, { rows: failures }, { rows: turnarounds }, { rows: rbi }, { rows: syncLogs }] = await Promise.all([
    db.query(
      `SELECT wo.*, t.tag_no, mi.code AS spare_code
         FROM cmms_work_order wo
         JOIN tag t ON t.id = wo.tag_id
         LEFT JOIN material_item mi ON mi.id = wo.spare_item_id
        WHERE wo.project_id = $1 ORDER BY wo.created_at DESC`,
      [projectId],
    ),
    db.query(
      `SELECT fr.*, t.tag_no FROM cmms_failure_report fr JOIN tag t ON t.id = fr.tag_id
        WHERE fr.project_id = $1 ORDER BY fr.occurred_on DESC`,
      [projectId],
    ),
    db.query(`SELECT * FROM turnaround_event WHERE project_id = $1 ORDER BY start_on DESC`, [projectId]),
    db.query(
      `SELECT r.*, t.tag_no FROM rbi_assessment r JOIN tag t ON t.id = r.tag_id
        WHERE r.project_id = $1 ORDER BY r.assessed_at DESC`,
      [projectId],
    ),
    db.query(`SELECT * FROM cmms_sync_log WHERE project_id = $1 ORDER BY synced_at DESC LIMIT 30`, [projectId]),
  ]);
  return { workOrders, failures, turnarounds, rbi, syncLogs };
}
