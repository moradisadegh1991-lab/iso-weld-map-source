/**
 * Repository for PR-3.2: Weld Repairs (R1/R2/C1), Metallurgy Gates (PWHT,
 * NACE MR0175 Hardness, PMI, Ferrite), Consumable Batch/Oven/Re-Bake,
 * and Pipe Offcut Heat-Number Transfer (IPS-C-PI-240 §7.1.4).
 *
 * Call inside `withProject`.
 */
import {
  decideNextRepairSuffix,
  evaluateRepairClosure,
  evaluatePwht,
  evaluateHardness,
  evaluatePmi,
  evaluateFerrite,
  evaluateConsumableRebake,
  responsibleWelderForPass,
} from "../../piping/metallurgy-and-repairs.mjs";
import { getPipingStandards } from "./piping-standards.mjs";
import { logEvent } from "./log.mjs";

const bad = (m, code = "INVALID_INPUT") => Object.assign(new Error(m), { status: 400, code });
const notFound = (w) => Object.assign(new Error(`${w} not found`), { status: 404 });

// ── Weld Repairs (R1 / R2 / C1) ──────────────────────────────────────────

export async function listWeldRepairs(db, { projectId, weldUid = null }) {
  const { rows } = await db.query(
    `SELECT r.*, wr.stamp_no AS responsible_stamp, wp.stamp_no AS repair_stamp,
            e.pwht_status, e.pwht_required
       FROM weld_repair r
       LEFT JOIN welder wr ON wr.id = r.responsible_welder_id
       LEFT JOIN welder wp ON wp.id = r.repair_welder_id
       LEFT JOIN weld_execution e ON e.project_id = r.project_id AND e.weld_uid = r.weld_uid
      WHERE r.project_id = $1 AND ($2::text IS NULL OR r.weld_uid = $2)
      ORDER BY r.created_at DESC`,
    [projectId, weldUid],
  );
  return rows;
}

export async function registerWeldRepair(db, {
  projectId,
  contractId = null,
  weldUid,
  defectPass = "root",
  repairWelderId = null,
  clockFromHr,
  clockToHr,
  defectType = null,
  repairedAt = null,
  forceCutout = false,
  newFitupVerified = false,
  newHeatNo = null,
  penaltyWeldsRequired = 0,
  userId = null,
}) {
  const { rows: [exec] } = await db.query(
    `SELECT * FROM weld_execution WHERE project_id = $1 AND weld_uid = $2`,
    [projectId, weldUid],
  );
  if (!exec) throw bad(`جوش ${weldUid} هنوز جوشکاری ثبت‌شده ندارد — تعمیر فقط روی سرجوش اصلی ثبت می‌شود.`);

  const { rows: existing } = await db.query(
    `SELECT * FROM weld_repair WHERE project_id = $1 AND weld_uid = $2 ORDER BY created_at`,
    [projectId, weldUid],
  );

  const dec = decideNextRepairSuffix({ existingRepairs: existing, clockFromHr, clockToHr, forceCutout });
  if (!dec.ok) throw bad(dec.reason, "INVALID_REPAIR_CLOCK");

  const responsibleWelderId = responsibleWelderForPass({
    welderId: exec.welder_id,
    rootWelderId: exec.root_welder_id,
    fillCapWelderId: exec.fill_cap_welder_id,
    defectPass,
  });

  const { rows: [inserted] } = await db.query(
    `INSERT INTO weld_repair (
       project_id, contract_id, weld_uid, repair_suffix, repair_kind, defect_pass,
       responsible_welder_id, repair_welder_id, clock_from_hr, clock_to_hr,
       defect_type, repaired_at, new_fitup_verified, new_heat_no,
       penalty_welds_required, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
     RETURNING *`,
    [
      projectId, contractId || null, weldUid, dec.repairSuffix, dec.repairKind, defectPass,
      responsibleWelderId, repairWelderId || null, Number(clockFromHr), Number(clockToHr),
      defectType || null, repairedAt || null, Boolean(newFitupVerified), newHeatNo || null,
      Math.max(0, Number(penaltyWeldsRequired || 0)), userId,
    ],
  );

  // Re-fetch to capture trigger-updated `triggered_post_pwht`
  const { rows: [repair] } = await db.query(`SELECT * FROM weld_repair WHERE id = $1`, [inserted.id]);
  const { rows: [execAfter] } = await db.query(
    `SELECT pwht_required, pwht_status, pwht_report_no, pwht_at FROM weld_execution WHERE project_id = $1 AND weld_uid = $2`,
    [projectId, weldUid],
  );

  await logEvent(db, {
    projectId,
    section: "piping",
    entityType: "weld_repair",
    entityId: repair.id,
    label: `تعمیر سرجوش ${weldUid}-${repair.repair_suffix}`,
    action: repair.repair_kind === "cutout" ? "cutout_registered" : "repair_registered",
    comment: `${dec.reason}${repair.triggered_post_pwht ? " · PWHT به‌صورت خودکار بازگشایی شد" : ""}`,
    userId,
  });

  return { repair, decision: dec, pwhtAfter: execAfter };
}

export async function closeWeldRepair(db, {
  projectId,
  repairId,
  reNdtRecordId = null,
  reNdtAccepted = null,
  penaltyWeldsAccepted = null,
  newFitupVerified = null,
  newHeatNo = null,
  userId = null,
}) {
  const { rows: [r] } = await db.query(
    `SELECT * FROM weld_repair WHERE id = $1 AND project_id = $2`,
    [repairId, projectId],
  );
  if (!r) throw notFound("weld repair");
  if (r.status === "closed") return r;

  let ndtOk = reNdtAccepted != null ? Boolean(reNdtAccepted) : Boolean(r.re_ndt_accepted);
  if (reNdtRecordId) {
    const { rows: [nr] } = await db.query(
      `SELECT result FROM ndt_record WHERE id = $1 AND project_id = $2 AND weld_uid = $3`,
      [reNdtRecordId, projectId, r.weld_uid],
    );
    if (!nr) throw bad("رکورد NDT مجدد برای این سرجوش یافت نشد.");
    ndtOk = nr.result === "accept";
  }

  const penAcc = penaltyWeldsAccepted != null ? Number(penaltyWeldsAccepted) : Number(r.penalty_welds_accepted);
  const fitOk = newFitupVerified != null ? Boolean(newFitupVerified) : Boolean(r.new_fitup_verified);

  const { rows: [exec] } = await db.query(
    `SELECT pwht_status FROM weld_execution WHERE project_id = $1 AND weld_uid = $2`,
    [projectId, r.weld_uid],
  );

  const gate = evaluateRepairClosure({
    repairKind: r.repair_kind,
    reNdtAccepted: ndtOk,
    penaltyWeldsRequired: r.penalty_welds_required,
    penaltyWeldsAccepted: penAcc,
    newFitupVerified: fitOk,
    triggeredPostPwht: r.triggered_post_pwht,
    pwhtStatus: exec?.pwht_status || "not_required",
  });

  if (!gate.canClose) {
    // Persist progress while keeping status = 'open'
    await db.query(
      `UPDATE weld_repair
          SET re_ndt_record_id = COALESCE($3, re_ndt_record_id),
              re_ndt_accepted = $4,
              penalty_welds_accepted = $5,
              new_fitup_verified = $6,
              new_heat_no = COALESCE($7, new_heat_no)
        WHERE id = $1 AND project_id = $2`,
      [repairId, projectId, reNdtRecordId, ndtOk, penAcc, fitOk, newHeatNo || null],
    );
    const err = bad(`تعمیر ${r.weld_uid}-${r.repair_suffix} بسته نمی‌شود: ${gate.blockers.join(" · ")}`, "REPAIR_CLOSURE_LOCKED");
    err.blockers = gate.blockers;
    throw err;
  }

  const { rows: [closed] } = await db.query(
    `UPDATE weld_repair
        SET re_ndt_record_id = COALESCE($3, re_ndt_record_id),
            re_ndt_accepted = true,
            penalty_welds_accepted = $4,
            new_fitup_verified = $5,
            new_heat_no = COALESCE($6, new_heat_no),
            status = 'closed',
            closed_by = $7,
            closed_at = now()
      WHERE id = $1 AND project_id = $2
      RETURNING *`,
    [repairId, projectId, reNdtRecordId, penAcc, fitOk, newHeatNo || null, userId],
  );

  await logEvent(db, {
    projectId,
    section: "piping",
    entityType: "weld_repair",
    entityId: closed.id,
    label: `بستن تعمیر ${closed.weld_uid}-${closed.repair_suffix}`,
    action: "closed",
    comment: `Re-NDT=accept, Penalty=${closed.penalty_welds_accepted}/${closed.penalty_welds_required}`,
    userId,
  });

  return closed;
}

// ── Metallurgy Gates (PWHT, Hardness/NACE, PMI, Ferrite) ─────────────────

export async function recordMetallurgyGate(db, {
  projectId,
  weldUid,
  gateType, // 'pwht' | 'hardness' | 'pmi' | 'ferrite'
  payload = {},
  userId = null,
}) {
  const { rows: [exec] } = await db.query(
    `SELECT * FROM weld_execution WHERE project_id = $1 AND weld_uid = $2`,
    [projectId, weldUid],
  );
  if (!exec) throw notFound("weld execution");

  const { standards } = await getPipingStandards(db, { projectId });

  if (gateType === "pwht") {
    const sour = payload.sourService ?? exec.sour_service ?? false;
    const verdict = evaluatePwht({
      pNumber: payload.pNumber || "P-1",
      wallThicknessMm: payload.wallThicknessMm,
      pwhtTempC: payload.pwhtTempC,
      pwhtSoakMin: payload.pwhtSoakMin,
      sourService: sour,
      stressCorrosionService: Boolean(payload.stressCorrosionService),
      chartUri: payload.chartUri,
      requestExemption: Boolean(payload.requestExemption),
    });
    if (!verdict.ok) {
      const err = bad(`کنترل PWHT رد شد: ${verdict.reasons.join(" · ")}`, "PWHT_FAILED");
      err.verdict = verdict;
      throw err;
    }
    const { rows: [updated] } = await db.query(
      `UPDATE weld_execution
          SET pwht_required = $3,
              pwht_status = $4,
              pwht_report_no = $5,
              pwht_at = $6,
              pwht_chart_uri = $7,
              pwht_temp_c = $8,
              pwht_soak_min = $9,
              pwht_exemption_basis = $10,
              sour_service = $11
        WHERE project_id = $1 AND weld_uid = $2
        RETURNING *`,
      [
        projectId, weldUid,
        verdict.status !== "exempt",
        verdict.status,
        payload.reportNo || null,
        verdict.status === "passed" ? (payload.pwhtAt || new Date().toISOString().slice(0, 10)) : null,
        payload.chartUri || null,
        payload.pwhtTempC ?? null,
        payload.pwhtSoakMin ?? null,
        payload.requestExemption ? verdict.clause : null,
        Boolean(sour),
      ],
    );
    return { execution: updated, verdict };
  }

  if (gateType === "hardness") {
    const sour = payload.sourService ?? exec.sour_service ?? false;
    const verdict = evaluateHardness({
      value: payload.value,
      scale: payload.scale || "HRC",
      sourService: sour,
      electrodeNiPct: payload.electrodeNiPct ?? exec.electrode_ni_pct,
      standards,
    });
    const { rows: [updated] } = await db.query(
      `UPDATE weld_execution
          SET sour_service = $3,
              hardness_value = $4,
              hardness_scale = $5,
              hardness_verdict = $6,
              electrode_ni_pct = COALESCE($7, electrode_ni_pct)
        WHERE project_id = $1 AND weld_uid = $2
        RETURNING *`,
      [projectId, weldUid, Boolean(sour), Number(payload.value), String(payload.scale || "HRC").toUpperCase(), verdict.verdict, payload.electrodeNiPct ?? null],
    );
    return { execution: updated, verdict };
  }

  if (gateType === "pmi") {
    const verdict = evaluatePmi({
      method: payload.method,
      result: payload.result,
      reportNo: payload.reportNo,
    });
    const { rows: [updated] } = await db.query(
      `UPDATE weld_execution
          SET pmi_method = $3, pmi_result = $4, pmi_alloy_grade = $5, pmi_report_no = $6
        WHERE project_id = $1 AND weld_uid = $2
        RETURNING *`,
      [projectId, weldUid, String(payload.method || "XRF").toUpperCase(), verdict.verdict, payload.alloyGrade || null, payload.reportNo || null],
    );
    return { execution: updated, verdict };
  }

  if (gateType === "ferrite") {
    const verdict = evaluateFerrite({
      ferritePct: payload.ferritePct,
      ferriteFn: payload.ferriteFn,
      materialGroup: payload.materialGroup || "AUSTENITIC_SS",
      standards,
    });
    const { rows: [updated] } = await db.query(
      `UPDATE weld_execution
          SET ferrite_pct = $3, ferrite_fn = $4, ferrite_standard = $5, ferrite_verdict = $6
        WHERE project_id = $1 AND weld_uid = $2
        RETURNING *`,
      [projectId, weldUid, payload.ferritePct ?? null, payload.ferriteFn ?? null, verdict.standard, verdict.verdict],
    );
    return { execution: updated, verdict };
  }

  throw bad(`نوع گیت متالورژیکی ناشناخته است: ${gateType}`);
}

// ── Consumable Batch / Oven / Max-2 Re-Bake ──────────────────────────────

export async function listConsumableBatches(db, { projectId }) {
  const { rows } = await db.query(
    `SELECT * FROM consumable_batch_oven WHERE project_id = $1 ORDER BY created_at DESC`,
    [projectId],
  );
  return rows;
}

export async function upsertConsumableBatch(db, {
  projectId, contractId = null, batchNo, classification, heatNo = null,
  niPct = null, bakeTempC, holdTempC = null, issuedQuiverNo = null, userId = null,
}) {
  if (!String(batchNo || "").trim() || !String(classification || "").trim()) {
    throw bad("شماره بچ و کلاس الکترود الزامی است.");
  }
  const { rows: [row] } = await db.query(
    `INSERT INTO consumable_batch_oven (
       project_id, contract_id, batch_no, classification, heat_no, ni_pct,
       bake_temp_c, hold_temp_c, issued_quiver_no, last_baked_at, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now(),$10)
     ON CONFLICT (project_id, batch_no) DO UPDATE SET
       classification = EXCLUDED.classification,
       heat_no = COALESCE(EXCLUDED.heat_no, consumable_batch_oven.heat_no),
       ni_pct = COALESCE(EXCLUDED.ni_pct, consumable_batch_oven.ni_pct),
       bake_temp_c = EXCLUDED.bake_temp_c,
       hold_temp_c = EXCLUDED.hold_temp_c,
       issued_quiver_no = COALESCE(EXCLUDED.issued_quiver_no, consumable_batch_oven.issued_quiver_no)
     RETURNING *`,
    [projectId, contractId || null, String(batchNo).trim().toUpperCase(), String(classification).trim(),
     heatNo || null, niPct ?? null, Number(bakeTempC), holdTempC ?? null, issuedQuiverNo || null, userId],
  );
  return row;
}

export async function rebakeConsumableBatch(db, { projectId, batchId, bakeTempC, userId = null }) {
  const { rows: [b] } = await db.query(
    `SELECT * FROM consumable_batch_oven WHERE id = $1 AND project_id = $2`,
    [batchId, projectId],
  );
  if (!b) throw notFound("consumable batch");

  const check = evaluateConsumableRebake({ currentRebakeCount: b.rebake_count, bakeTempC });
  if (!check.ok) {
    if (b.rebake_count >= 2 && b.status === "active") {
      await db.query(`UPDATE consumable_batch_oven SET status = 'quarantined' WHERE id = $1`, [batchId]);
    }
    throw bad(check.reasons.join(" · "), "MAX_REBAKE_EXCEEDED");
  }

  const { rows: [updated] } = await db.query(
    `UPDATE consumable_batch_oven
        SET rebake_count = rebake_count + 1, bake_temp_c = $3, last_baked_at = now()
      WHERE id = $1 AND project_id = $2
      RETURNING *`,
    [batchId, projectId, Number(bakeTempC)],
  );

  await logEvent(db, {
    projectId, section: "piping", entityType: "consumable_batch_oven", entityId: updated.id,
    label: `Re-bake #${updated.rebake_count} بچ ${updated.batch_no}`,
    action: "rebaked", comment: `Temp=${updated.bake_temp_c}°C`, userId,
  });

  return updated;
}

// ── Pipe Offcut Heat-Number Transfer (IPS-C-PI-240 §7.1.4) ───────────────

export async function listOffcuts(db, { projectId }) {
  const { rows } = await db.query(
    `SELECT o.*, l.receipt_no AS source_receipt_no, u.display_name AS verified_by_name
       FROM material_offcut o
       LEFT JOIN material_lot l ON l.id = o.source_lot_id
       LEFT JOIN app_user u ON u.id = o.marking_verified_by
      WHERE o.project_id = $1
      ORDER BY o.created_at DESC`,
    [projectId],
  );
  return rows;
}

export async function registerOffcut(db, {
  projectId, contractId = null, offcutTag, sourceLotId = null, heatNo = null,
  pipingSpec = null, nps = null, schedule = null, lengthMm, location = null,
  markingVerified = true, userId = null,
}) {
  let resolvedHeat = heatNo;
  if (sourceLotId) {
    const { rows: [lot] } = await db.query(
      `SELECT heat_no, mtc_status FROM material_lot WHERE id = $1 AND project_id = $2`,
      [sourceLotId, projectId],
    );
    if (!lot) throw notFound("source material lot");
    if (lot.mtc_status === "rejected") throw bad("انتقال Heat Number از لات با MTC مردود مجاز نیست.");
    resolvedHeat = resolvedHeat || lot.heat_no;
  }
  if (!String(resolvedHeat || "").trim()) throw bad("شماره ذوب (Heat Number) برای ثبت ته‌مانده لوله (IPS-C-PI-240 §7.1.4) الزامی است.");
  if (!(Number(lengthMm) > 0)) throw bad("طول ته‌مانده لوله (mm) باید بزرگ‌تر از صفر باشد.");

  const { rows: [row] } = await db.query(
    `INSERT INTO material_offcut (
       project_id, contract_id, offcut_tag, source_lot_id, heat_no, piping_spec,
       nps, schedule, length_mm, marking_verified_by, marking_verified_at, location, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     RETURNING *`,
    [
      projectId, contractId || null, String(offcutTag).trim().toUpperCase(),
      sourceLotId || null, String(resolvedHeat).trim(), pipingSpec || null,
      nps ?? null, schedule || null, Number(lengthMm),
      markingVerified ? userId : null, markingVerified ? new Date().toISOString() : null,
      location || null, userId,
    ],
  );
  return row;
}
