/**
 * Repository for PR-3.3: ASME PCC-1 Flange Integrity Management Register
 * connected to Field QR multi-stage lifecycle & calibrated torque tools.
 *
 * Call inside `withProject`.
 */
import {
  FLANGE_STAGES,
  evaluateFlangeAlignment,
  evaluateFlangeTightening,
} from "../../piping/flange-pcc1.mjs";
import { logEvent } from "./log.mjs";

const bad = (m, code = "INVALID_INPUT") => Object.assign(new Error(m), { status: 400, code });
const notFound = (w) => Object.assign(new Error(`${w} not found`), { status: 404 });

export async function listFlangeTools(db, { projectId }) {
  const { rows } = await db.query(
    `SELECT * FROM flange_tool_calibration WHERE project_id = $1 ORDER BY expires_on DESC, tool_serial`,
    [projectId],
  );
  return rows;
}

export async function upsertFlangeTool(db, {
  projectId, contractId = null, toolSerial, toolKind, certNo,
  calibratedOn, expiresOn, rangeMinNm = null, rangeMaxNm = null, userId = null,
}) {
  if (!String(toolSerial || "").trim() || !String(certNo || "").trim() || !calibratedOn || !expiresOn) {
    throw bad("سریال ابزار، شماره گواهی و تاریخ کالیبراسیون/انقضا الزامی است.");
  }
  const { rows: [row] } = await db.query(
    `INSERT INTO flange_tool_calibration (
       project_id, contract_id, tool_serial, tool_kind, cert_no,
       calibrated_on, expires_on, range_min_nm, range_max_nm, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (project_id, tool_serial) DO UPDATE SET
       tool_kind = EXCLUDED.tool_kind,
       cert_no = EXCLUDED.cert_no,
       calibrated_on = EXCLUDED.calibrated_on,
       expires_on = EXCLUDED.expires_on,
       range_min_nm = EXCLUDED.range_min_nm,
       range_max_nm = EXCLUDED.range_max_nm,
       status = 'active'
     RETURNING *`,
    [
      projectId, contractId || null, String(toolSerial).trim().toUpperCase(), toolKind,
      String(certNo).trim(), calibratedOn, expiresOn, rangeMinNm ?? null, rangeMaxNm ?? null, userId,
    ],
  );
  return row;
}

export async function listFlangeJoints(db, { projectId, testPackageId = null, qrCode = null }) {
  const { rows } = await db.query(
    `SELECT * FROM reporting.v_flange_integrity_status
      WHERE project_id = $1
        AND ($2::uuid IS NULL OR test_package_id = $2)
        AND ($3::text IS NULL OR qr_code = $3)
      ORDER BY flange_joint_id`,
    [projectId, testPackageId, qrCode],
  );
  return rows;
}

export async function upsertFlangeJoint(db, {
  projectId, contractId = null, flangeJointId, qrCode = null,
  lineId = null, spoolId = null, testPackageId = null, subsystemId = null,
  flangeClass = "150#", nps = null, flangeType = "WN",
  gasketType = "ASME B16.20 SWG", gasketBatchNo = null, gasketThicknessMm = 4.5,
  boltSpec = "ASTM A193 B7/2H", boltBatchNo = null, isRotatingNozzle = false, userId = null,
}) {
  const fjId = String(flangeJointId || "").trim().toUpperCase();
  if (!fjId) throw bad("شناسه یکتای اتصال فلنج (Flange Joint ID) الزامی است.");
  const qr = String(qrCode || `QR-FLG-${fjId}`).trim().toUpperCase();

  const { rows: [row] } = await db.query(
    `INSERT INTO flange_joint (
       project_id, contract_id, flange_joint_id, qr_code, line_id, spool_id,
       test_package_id, subsystem_id, flange_class, nps, flange_type,
       gasket_type, gasket_batch_no, gasket_thickness_mm, bolt_spec, bolt_batch_no,
       is_rotating_nozzle, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
     ON CONFLICT (project_id, flange_joint_id) DO UPDATE SET
       line_id = COALESCE(EXCLUDED.line_id, flange_joint.line_id),
       spool_id = COALESCE(EXCLUDED.spool_id, flange_joint.spool_id),
       test_package_id = COALESCE(EXCLUDED.test_package_id, flange_joint.test_package_id),
       subsystem_id = COALESCE(EXCLUDED.subsystem_id, flange_joint.subsystem_id),
       flange_class = EXCLUDED.flange_class,
       nps = COALESCE(EXCLUDED.nps, flange_joint.nps),
       flange_type = EXCLUDED.flange_type,
       gasket_type = EXCLUDED.gasket_type,
       gasket_batch_no = COALESCE(EXCLUDED.gasket_batch_no, flange_joint.gasket_batch_no),
       gasket_thickness_mm = EXCLUDED.gasket_thickness_mm,
       bolt_spec = EXCLUDED.bolt_spec,
       bolt_batch_no = COALESCE(EXCLUDED.bolt_batch_no, flange_joint.bolt_batch_no),
       is_rotating_nozzle = EXCLUDED.is_rotating_nozzle,
       updated_at = now()
     RETURNING *`,
    [
      projectId, contractId || null, fjId, qr, lineId || null, spoolId || null,
      testPackageId || null, subsystemId || null, flangeClass, nps ?? null,
      String(flangeType || "WN").toUpperCase(), gasketType, gasketBatchNo || null,
      Number(gasketThicknessMm || 4.5), boltSpec, boltBatchNo || null,
      Boolean(isRotatingNozzle), userId,
    ],
  );
  return row;
}

/**
 * Record a multi-stage QR flange step (face_inspected -> gasket_installed -> torqued -> reinstated).
 * Enforces ASME PCC-1 alignment limits, tool calibration expiry, star pattern 30/60/100% + CW,
 * rotating nozzle dial indicator, Slip-on/Orifice IPS-C-PI-240 §7.6, and new permanent gasket on reinstatement.
 */
export async function recordFlangeStep(db, {
  projectId, contractId = null, flangeId = null, qrCode = null, stageAfter, performedOn,
  lateralMm = null, parallelismMm = null, rotationalMm = null, gapMm = null, serrationsOk = null,
  dialIndicatorMm = null, slipOnOrificeVerified = null,
  method = null, toolId = null, kFactor = null, lubricant = null, targetTorqueNm = null,
  pass30Done = false, pass60Done = false, pass100Done = false, clockwisePassDone = false,
  newPermanentGasketUsed = false, newPermanentGasketBatch = null,
  userId = null,
}) {
  if (!FLANGE_STAGES.includes(stageAfter) || stageAfter === "registered") {
    throw bad(`مرحله فلنج معتبر نیست: ${stageAfter}`);
  }
  const { rows: [flange] } = flangeId
    ? await db.query(`SELECT * FROM flange_joint WHERE id = $1 AND project_id = $2`, [flangeId, projectId])
    : await db.query(`SELECT * FROM flange_joint WHERE qr_code = $1 AND project_id = $2`, [String(qrCode || "").toUpperCase(), projectId]);
  if (!flange) throw notFound("flange joint");

  // Enforce sequential multi-stage QR progression
  const curIdx = FLANGE_STAGES.indexOf(flange.stage);
  const nextIdx = FLANGE_STAGES.indexOf(stageAfter);
  if (nextIdx > curIdx + 1) {
    throw bad(`ترتیب مراحل تگ QR فلنج رعایت نشده: مرحله جاری «${flange.stage}» است و نمی‌توان مستقیم به «${stageAfter}» رفت.`);
  }

  const reasons = [];
  if (stageAfter === "face_inspected") {
    const al = evaluateFlangeAlignment({
      lateralMm, parallelismMm, rotationalMm, gapMm,
      gasketThicknessMm: flange.gasket_thickness_mm,
      serrationsOk: Boolean(serrationsOk),
      flangeType: flange.flange_type,
      isRotatingNozzle: flange.is_rotating_nozzle,
      dialIndicatorMm,
      slipOnOrificeVerified: Boolean(slipOnOrificeVerified),
    });
    reasons.push(...al.reasons);
  }

  if (stageAfter === "gasket_installed") {
    if (!String(newPermanentGasketBatch || flange.gasket_batch_no || "").trim()) {
      reasons.push("شماره بچ گسکت (ASME B16.20) پیش از نصب گسکت الزامی است.");
    }
  }

  if (stageAfter === "torqued" || stageAfter === "reinstated") {
    const tool = toolId
      ? (await db.query(`SELECT * FROM flange_tool_calibration WHERE id = $1 AND project_id = $2`, [toolId, projectId])).rows[0]
      : null;
    const tq = evaluateFlangeTightening({
      method,
      tool,
      performedOn,
      kFactor,
      lubricant,
      targetTorqueNm,
      pass30Done: Boolean(pass30Done),
      pass60Done: Boolean(pass60Done),
      pass100Done: Boolean(pass100Done),
      clockwisePassDone: Boolean(clockwisePassDone),
      isReinstatement: stageAfter === "reinstated",
      newPermanentGasketUsed: Boolean(newPermanentGasketUsed),
      newPermanentGasketBatch,
    });
    reasons.push(...tq.reasons);
  }

  const verdict = reasons.length === 0 ? "pass" : "fail";
  const { rows: [rec] } = await db.query(
    `INSERT INTO flange_torque_record (
       project_id, contract_id, flange_id, stage_after, performed_on,
       lateral_mm, parallelism_mm, rotational_mm, gap_mm, serrations_ok,
       dial_indicator_mm, slip_on_orifice_verified,
       method, tool_id, k_factor, lubricant, target_torque_nm,
       pass_30_done, pass_60_done, pass_100_done, clockwise_pass_done,
       new_permanent_gasket_used, new_permanent_gasket_batch,
       verdict, reasons, signed_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25::jsonb,$26)
     RETURNING *`,
    [
      projectId, contractId || null, flange.id, stageAfter, performedOn,
      lateralMm ?? null, parallelismMm ?? null, rotationalMm ?? null, gapMm ?? null,
      serrationsOk ?? null, dialIndicatorMm ?? null, slipOnOrificeVerified ?? null,
      method || null, toolId || null, kFactor ?? null, lubricant || null, targetTorqueNm ?? null,
      Boolean(pass30Done), Boolean(pass60Done), Boolean(pass100Done), Boolean(clockwisePassDone),
      Boolean(newPermanentGasketUsed), newPermanentGasketBatch || null,
      verdict, JSON.stringify(reasons), userId,
    ],
  );

  if (verdict === "fail") {
    const err = bad(`گیت ASME PCC-1 روی فلنج ${flange.flange_joint_id} مردود شد: ${reasons.join(" · ")}`, "PCC1_GATE_FAILED");
    err.record = rec;
    err.reasons = reasons;
    throw err;
  }

  const { rows: [updated] } = await db.query(
    `UPDATE flange_joint
        SET stage = $3,
            gasket_batch_no = COALESCE($4, gasket_batch_no),
            permanent_gasket_batch_no = CASE WHEN $3 = 'reinstated' THEN COALESCE($4, permanent_gasket_batch_no) ELSE permanent_gasket_batch_no END,
            last_torque_nm = COALESCE($5, last_torque_nm),
            last_signed_at = now(),
            updated_at = now()
      WHERE id = $1 AND project_id = $2
      RETURNING *`,
    [flange.id, projectId, stageAfter, newPermanentGasketBatch || null, targetTorqueNm ?? null],
  );

  await logEvent(db, {
    projectId,
    section: "piping",
    entityType: "flange_joint",
    entityId: updated.id,
    label: `فلنج PCC-1 (${updated.flange_joint_id}): ${stageAfter}`,
    action: stageAfter,
    comment: `QR=${updated.qr_code}${targetTorqueNm ? `, Torque=${targetTorqueNm}Nm` : ""}`,
    userId,
  });

  return { flange: updated, record: rec };
}

export async function flangeHistory(db, { projectId, flangeId }) {
  const { rows } = await db.query(
    `SELECT r.*, t.tool_serial, t.cert_no, u.display_name AS signed_by_name
       FROM flange_torque_record r
       LEFT JOIN flange_tool_calibration t ON t.id = r.tool_id
       LEFT JOIN app_user u ON u.id = r.signed_by
      WHERE r.project_id = $1 AND r.flange_id = $2
      ORDER BY r.signed_at DESC`,
    [projectId, flangeId],
  );
  return rows;
}
