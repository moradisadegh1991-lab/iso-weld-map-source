/**
 * AWP Work Packages Repository (CWA / CWP / IWP & 7-Gate Evaluation) — PR-1.2.
 * Call inside `withProject`.
 */
import { evaluateIwpGates, computeBacklogKpi } from "../../awp/gates.mjs";
import { publishOutboxEvent } from "../../jobs/outbox.mjs";

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_INPUT" });
const notFound = (w) => Object.assign(new Error(`${w} یافت نشد.`), { status: 404, code: "NOT_FOUND" });

export async function saveCwa(db, { projectId, id = null, unitId = null, code, name }) {
  if (!String(code || "").trim() || !String(name || "").trim()) throw bad("کد و نام CWA لازم است.");
  if (id) {
    const { rows: [r] } = await db.query(
      `UPDATE cwa SET unit_id = $3, code = $4, name = $5 WHERE id = $1 AND project_id = $2 RETURNING *`,
      [id, projectId, unitId || null, code.trim(), name.trim()],
    );
    if (!r) throw notFound("CWA");
    return r;
  }
  const { rows: [r] } = await db.query(
    `INSERT INTO cwa (project_id, unit_id, code, name) VALUES ($1,$2,$3,$4)
     ON CONFLICT (project_id, code) DO UPDATE SET unit_id = EXCLUDED.unit_id, name = EXCLUDED.name
     RETURNING *`,
    [projectId, unitId || null, code.trim(), name.trim()],
  );
  return r;
}

export async function saveCwp(db, { projectId, contractId = null, id = null, cwaId, subsystemId = null, discipline, code, title, plannedStart = null, plannedEnd = null, budgetHours = 0 }) {
  if (!cwaId || !discipline || !String(code || "").trim() || !String(title || "").trim()) {
    throw bad("CWA، رشته، کد و عنوان CWP الزامی است.");
  }
  if (id) {
    const { rows: [r] } = await db.query(
      `UPDATE cwp SET contract_id = $3, cwa_id = $4, subsystem_id = $5, discipline = $6, code = $7, title = $8,
                      planned_start = $9, planned_end = $10, budget_hours = $11
        WHERE id = $1 AND project_id = $2 RETURNING *`,
      [id, projectId, contractId || null, cwaId, subsystemId || null, discipline, code.trim(), title.trim(), plannedStart || null, plannedEnd || null, Number(budgetHours || 0)],
    );
    if (!r) throw notFound("CWP");
    return r;
  }
  const { rows: [r] } = await db.query(
    `INSERT INTO cwp (project_id, contract_id, cwa_id, subsystem_id, discipline, code, title, planned_start, planned_end, budget_hours)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [projectId, contractId || null, cwaId, subsystemId || null, discipline, code.trim(), title.trim(), plannedStart || null, plannedEnd || null, Number(budgetHours || 0)],
  );
  return r;
}

export async function saveIwp(db, {
  projectId, contractId = null, id = null, cwpId, wbsActivityId = null, subsystemId = null,
  code, title, plannedHours = 400, plannedStart = null, plannedEnd = null, foremanUserId = null, userId = null,
}) {
  if (!cwpId || !String(code || "").trim() || !String(title || "").trim()) {
    throw bad("CWP، کد و عنوان IWP الزامی است.");
  }
  const hrs = Number(plannedHours);
  if (!Number.isFinite(hrs) || hrs <= 0 || hrs > 2500) throw bad("نفر-ساعت IWP باید بین ۱ تا ۲۵۰۰ باشد.");
  if (id) {
    const { rows: [r] } = await db.query(
      `UPDATE iwp SET contract_id = $3, cwp_id = $4, wbs_activity_id = $5, subsystem_id = $6, code = $7, title = $8,
                      planned_hours = $9, planned_start = $10, planned_end = $11, foreman_user_id = $12
        WHERE id = $1 AND project_id = $2 RETURNING *`,
      [id, projectId, contractId || null, cwpId, wbsActivityId || null, subsystemId || null, code.trim(), title.trim(), hrs, plannedStart || null, plannedEnd || null, foremanUserId || null],
    );
    if (!r) throw notFound("IWP");
    return r;
  }
  const { rows: [r] } = await db.query(
    `INSERT INTO iwp (project_id, contract_id, cwp_id, wbs_activity_id, subsystem_id, code, title, planned_hours, planned_start, planned_end, foreman_user_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [projectId, contractId || null, cwpId, wbsActivityId || null, subsystemId || null, code.trim(), title.trim(), hrs, plannedStart || null, plannedEnd || null, foremanUserId || null, userId || null],
  );
  return r;
}

export async function attachIwpItems(db, { projectId, iwpId, items = [] }) {
  const inserted = [];
  for (const it of items) {
    if (!it?.entityType || !it?.entityId) continue;
    const { rows: [r] } = await db.query(
      `INSERT INTO iwp_item (project_id, iwp_id, entity_type, entity_id, label)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (project_id, iwp_id, entity_type, entity_id) DO UPDATE SET label = EXCLUDED.label
       RETURNING *`,
      [projectId, iwpId, it.entityType, it.entityId, it.label || null],
    );
    if (r) inserted.push(r);
  }
  return inserted;
}

export async function upsertConstraint(db, { projectId, iwpId, gateNo, constraintCode, description = "", status = "open", ownerUserId = null, dueOn = null, waiveReason = null, userId = null }) {
  if (!iwpId || !gateNo || !String(constraintCode || "").trim()) throw bad("شناسه IWP، شماره گیت و کد مانع لازم است.");
  if (status === "waived" && !String(waiveReason || "").trim()) throw bad("برای چشم‌پوشی (Waive) ثبت دلیل الزامی است.");
  const { rows: [r] } = await db.query(
    `INSERT INTO iwp_constraint (project_id, iwp_id, gate_no, constraint_code, description, status, owner_user_id, due_on, waived_by, waive_reason, cleared_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, CASE WHEN $6 IN ('cleared','waived') THEN now() ELSE NULL END)
     ON CONFLICT (iwp_id, gate_no, constraint_code) DO UPDATE
       SET description = EXCLUDED.description,
           status = EXCLUDED.status,
           owner_user_id = EXCLUDED.owner_user_id,
           due_on = EXCLUDED.due_on,
           waived_by = CASE WHEN EXCLUDED.status = 'waived' THEN EXCLUDED.waived_by ELSE iwp_constraint.waived_by END,
           waive_reason = CASE WHEN EXCLUDED.status = 'waived' THEN EXCLUDED.waive_reason ELSE iwp_constraint.waive_reason END,
           cleared_at = CASE WHEN EXCLUDED.status IN ('cleared','waived') THEN now() ELSE NULL END
     RETURNING *`,
    [projectId, iwpId, Number(gateNo), constraintCode.trim(), description, status, ownerUserId || null, dueOn || null, status === "waived" ? userId : null, waiveReason || null],
  );
  return r;
}

/**
 * Evaluate all 7 AWP gates for one IWP against real project/contract records
 * and store the deterministic snapshot on `iwp.gates_snapshot`.
 */
export async function evaluateIwp(db, { projectId, iwpId }) {
  const { rows: [w] } = await db.query(
    `SELECT i.*, c.discipline, c.cwa_id, c.code AS cwp_code, c.title AS cwp_title,
            ct.status AS contract_status, ct.contractor_id
       FROM iwp i
       JOIN cwp c ON c.id = i.cwp_id
       LEFT JOIN contract ct ON ct.id = COALESCE(i.contract_id, c.contract_id)
      WHERE i.id = $1 AND i.project_id = $2`,
    [iwpId, projectId],
  );
  if (!w) throw notFound("IWP");

  const { rows: items } = await db.query(
    `SELECT * FROM iwp_item WHERE iwp_id = $1 AND project_id = $2`,
    [iwpId, projectId],
  );
  const { rows: manualConstraints } = await db.query(
    `SELECT * FROM iwp_constraint WHERE iwp_id = $1 AND project_id = $2`,
    [iwpId, projectId],
  );

  // Gate 1: Engineering IFC & Open TQs on attached MDR docs / subsystem
  const docIds = items.filter((x) => x.entity_type === "mdr_document").map((x) => x.entity_id);
  const nonIfcDocs = [];
  if (docIds.length) {
    const { rows: docs } = await db.query(
      `SELECT d.doc_no,
              (SELECT r.purpose FROM mdr_revision r WHERE r.document_id = d.id ORDER BY r.issued_on DESC, r.created_at DESC LIMIT 1) AS purpose
         FROM mdr_document d
        WHERE d.project_id = $1 AND d.id = ANY($2::uuid[])`,
      [projectId, docIds],
    );
    for (const d of docs) {
      if (!d.purpose || !/^ifc/i.test(String(d.purpose))) nonIfcDocs.push(`${d.doc_no} (${d.purpose || "بدون رویژن"})`);
    }
  }
  const { rows: openTqs } = await db.query(
    `SELECT tq.tq_no
       FROM tech_query tq
       LEFT JOIN line l ON l.id = tq.line_id
       LEFT JOIN tag tg ON tg.id = tq.tag_id
      WHERE tq.project_id = $1 AND tq.status = 'open'
        AND (
          ($2::uuid[] IS NOT NULL AND tq.mdr_document_id = ANY($2::uuid[]))
          OR ($3::uuid IS NOT NULL AND (l.subsystem_id = $3 OR tg.subsystem_id = $3))
        )
      LIMIT 10`,
    [projectId, docIds.length ? docIds : null, w.subsystem_id || null],
  );

  // Gate 2: Material shortages & quarantined lots on attached spools/tags
  const spoolIds = items.filter((x) => x.entity_type === "spool").map((x) => x.entity_id);
  const materialShortages = [];
  const quarantinedLots = [];
  if (spoolIds.length) {
    const { rows: spMats } = await db.query(
      `SELECT sm.spool_id, s.spool_no, mi.code AS item_code, sm.qty_required,
              COALESCE((SELECT SUM(mr.qty) FROM material_reservation mr
                         WHERE mr.project_id = $1 AND mr.item_id = sm.item_id
                           AND mr.spool_id = sm.spool_id AND mr.released_at IS NULL), 0) AS qty_reserved
         FROM spool_material sm
         JOIN spool s ON s.id = sm.spool_id
         JOIN material_item mi ON mi.id = sm.item_id
        WHERE sm.project_id = $1 AND sm.spool_id = ANY($2::uuid[])`,
      [projectId, spoolIds],
    );
    for (const m of spMats) {
      if (Number(m.qty_reserved) < Number(m.qty_required)) {
        materialShortages.push(`${m.spool_no}/${m.item_code} (${m.qty_reserved}/${m.qty_required})`);
      }
    }
    const { rows: qLots } = await db.query(
      `SELECT DISTINCT ml.heat_no, mi.code
         FROM material_reservation mr
         JOIN material_lot ml ON ml.id = mr.lot_id
         JOIN material_item mi ON mi.id = mr.item_id
        WHERE mr.project_id = $1 AND mr.spool_id = ANY($2::uuid[])
          AND mr.released_at IS NULL
          AND (ml.mir_status <> 'accepted' OR ml.mtc_status <> 'accepted')`,
      [projectId, spoolIds],
    );
    for (const l of qLots) quarantinedLots.push(`${l.code} (Heat ${l.heat_no || "—"})`);
  }

  // Gate 4: Quality (Approved ITP + active qualified welders + open NCRs on subsystem)
  const { rows: [itpRow] } = await db.query(
    `SELECT count(*)::int AS n FROM itp
      WHERE project_id = $1 AND status = 'approved'`,
    [projectId],
  );
  const { rows: [anyItp] } = await db.query(`SELECT count(*)::int AS n FROM itp WHERE project_id = $1`, [projectId]);
  const hasApprovedItp = anyItp.n === 0 ? true : itpRow.n > 0;

  const needsQualifiedWelder = w.discipline === "piping" && spoolIds.length > 0;
  let activeQualifiedWelders = 1;
  if (needsQualifiedWelder) {
    const { rows: [wq] } = await db.query(
      `SELECT count(DISTINCT wq.welder_id)::int AS n
         FROM welder_qualification wq
         JOIN welder wl ON wl.id = wq.welder_id AND wl.active = true
        WHERE wq.project_id = $1 AND (wq.expires_on IS NULL OR wq.expires_on >= CURRENT_DATE)`,
      [projectId],
    );
    activeQualifiedWelders = wq.n;
  }

  const { rows: openNcrs } = await db.query(
    `SELECT ncr_no FROM ncr
      WHERE project_id = $1 AND status NOT IN ('closed', 'cancelled')
        AND ($2::uuid IS NOT NULL AND subsystem_id = $2)
      LIMIT 10`,
    [projectId, w.subsystem_id || null],
  );

  // Gate 7: Contractor PQ expiry
  let contractorPqExpired = false;
  if (w.contractor_id) {
    const { rows: [ctr] } = await db.query(
      `SELECT prequalified_until FROM contractor WHERE id = $1 AND project_id = $2`,
      [w.contractor_id, projectId],
    );
    if (ctr?.prequalified_until && new Date(ctr.prequalified_until) < new Date()) {
      contractorPqExpired = true;
    }
  }

  const evaluation = evaluateIwpGates({
    discipline: w.discipline,
    foremanUserId: w.foreman_user_id,
    nonIfcDocs,
    openBlockingTqs: openTqs.map((x) => x.tq_no),
    materialShortages,
    quarantinedLots,
    hasApprovedItp,
    needsQualifiedWelder,
    activeQualifiedWelders,
    openBlockingNcrs: openNcrs.map((x) => x.ncr_no),
    contractStatus: w.contract_status || "active",
    contractorPqExpired,
    manualConstraints,
  });

  const nextStatus = ["issued", "in_progress", "completed", "closed"].includes(w.status)
    ? w.status
    : evaluation.ready ? "ready" : "constraint_check";

  const { rows: [updated] } = await db.query(
    `UPDATE iwp
        SET status = $3,
            gates_snapshot = $4::jsonb,
            evaluated_at = now()
      WHERE id = $1 AND project_id = $2
      RETURNING *`,
    [iwpId, projectId, nextStatus, JSON.stringify(evaluation)],
  );
  return { iwp: updated, evaluation };
}

export async function releaseIwp(db, { projectId, iwpId, userId }) {
  const { iwp: current, evaluation } = await evaluateIwp(db, { projectId, iwpId });
  if (!evaluation.ready) {
    const failedNames = evaluation.gates.filter((g) => g.status === "fail").map((g) => `${g.short}: ${g.blockers[0] || "مانع باز"}`);
    throw Object.assign(
      new Error(`آزادسازی IWP مجاز نیست؛ موانع باز در ۷-گیت AWP: ${failedNames.join(" | ")}`),
      { status: 422, code: "AWP_GATE_BLOCKED", evaluation },
    );
  }
  const { rows: [released] } = await db.query(
    `UPDATE iwp SET status = 'issued', released_by = $3, released_at = now()
      WHERE id = $1 AND project_id = $2 RETURNING *`,
    [iwpId, projectId, userId || null],
  );
  await publishOutboxEvent(db, {
    projectId,
    contractId: released.contract_id,
    eventType: "iwp.released",
    entityType: "iwp",
    entityId: released.id,
    payload: { code: released.code, plannedHours: Number(released.planned_hours) },
    userId,
  });
  return { iwp: released, evaluation };
}

export async function evaluateAllIwps(db, { projectId, contractId = null }) {
  const { rows } = await db.query(
    `SELECT id FROM iwp
      WHERE project_id = $1
        AND ($2::uuid IS NULL OR contract_id = $2)
        AND status NOT IN ('completed', 'closed')`,
    [projectId, contractId || null],
  );
  let ready = 0, blocked = 0;
  for (const r of rows) {
    const { evaluation } = await evaluateIwp(db, { projectId, iwpId: r.id });
    if (evaluation.ready) ready += 1; else blocked += 1;
  }
  return { evaluated: rows.length, ready, blocked };
}

export async function awpBoard(db, { projectId, contractId = null, weeklyCapacityHours = 400 }) {
  const { rows: cwas } = await db.query(`SELECT * FROM cwa WHERE project_id = $1 ORDER BY code`, [projectId]);
  const { rows: cwps } = await db.query(
    `SELECT c.*, a.code AS cwa_code, a.name AS cwa_name, s.code AS subsystem_code
       FROM cwp c
       JOIN cwa a ON a.id = c.cwa_id
       LEFT JOIN subsystem s ON s.id = c.subsystem_id
      WHERE c.project_id = $1
        AND ($2::uuid IS NULL OR c.contract_id IS NULL OR c.contract_id = $2)
      ORDER BY c.code`,
    [projectId, contractId || null],
  );
  const { rows: iwps } = await db.query(
    `SELECT i.*, c.code AS cwp_code, c.discipline, a.code AS cwa_code,
            s.code AS subsystem_code, u.display_name AS foreman_name,
            (SELECT count(*)::int FROM iwp_item it WHERE it.iwp_id = i.id) AS items_count
       FROM iwp i
       JOIN cwp c ON c.id = i.cwp_id
       JOIN cwa a ON a.id = c.cwa_id
       LEFT JOIN subsystem s ON s.id = i.subsystem_id
       LEFT JOIN app_user u ON u.id = i.foreman_user_id
      WHERE i.project_id = $1
        AND ($2::uuid IS NULL OR i.contract_id IS NULL OR i.contract_id = $2)
      ORDER BY i.planned_start NULLS LAST, i.code`,
    [projectId, contractId || null],
  );
  const kpi = computeBacklogKpi(iwps, { weeklyCapacityHours });
  return { cwas, cwps, iwps, kpi };
}
