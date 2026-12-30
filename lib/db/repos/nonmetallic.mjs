/**
 * Repository for PR-3.5: Non-Metallic Piping QC Profiles (GRE/GRP & HDPE)
 * connected to Line, Test Pack, Subsystem, and Final QC Dossier.
 *
 * Call inside `withProject`.
 */
import { evaluateNonMetallicJoint } from "../../piping/nonmetallic-qc.mjs";
import { logEvent } from "./log.mjs";

const bad = (m, code = "INVALID_INPUT") => Object.assign(new Error(m), { status: 400, code });

export async function listQualifications(db, { projectId, materialFamily = null }) {
  const { rows } = await db.query(
    `SELECT * FROM nonmetallic_qualification
      WHERE project_id = $1 AND ($2::text IS NULL OR material_family = $2)
      ORDER BY expires_on DESC, card_no`,
    [projectId, materialFamily],
  );
  return rows;
}

export async function upsertQualification(db, {
  projectId, contractId = null, materialFamily, cardNo, personName,
  employer = null, jointTypes = [], qualifiedOn, expiresOn, userId = null,
}) {
  if (!["GRE_GRP", "HDPE"].includes(materialFamily)) throw bad("materialFamily باید GRE_GRP یا HDPE باشد.");
  if (!String(cardNo || "").trim() || !String(personName || "").trim() || !qualifiedOn || !expiresOn) {
    throw bad("شماره کارت، نام فرد و تاریخ اعتبار صلاحیت الزامی است.");
  }
  const stdRef = materialFamily === "GRE_GRP" ? "ISO 14692-4" : "ASTM F3190";
  const { rows: [row] } = await db.query(
    `INSERT INTO nonmetallic_qualification (
       project_id, contract_id, material_family, standard_ref, card_no, person_name,
       employer, joint_types, qualified_on, expires_on, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (project_id, card_no) DO UPDATE SET
       person_name = EXCLUDED.person_name, employer = EXCLUDED.employer,
       joint_types = EXCLUDED.joint_types, qualified_on = EXCLUDED.qualified_on,
       expires_on = EXCLUDED.expires_on, revoked_at = NULL
     RETURNING *`,
    [
      projectId, contractId || null, materialFamily, stdRef,
      String(cardNo).trim().toUpperCase(), String(personName).trim(),
      employer || null, Array.isArray(jointTypes) ? jointTypes : [],
      qualifiedOn, expiresOn, userId,
    ],
  );
  return row;
}

export async function listNonMetallicJoints(db, { projectId, subsystemId = null, materialFamily = null }) {
  const { rows } = await db.query(
    `SELECT * FROM reporting.v_nonmetallic_qc_summary
      WHERE project_id = $1
        AND ($2::uuid IS NULL OR subsystem_id = $2)
        AND ($3::text IS NULL OR material_family = $3)
      ORDER BY inspected_on DESC, joint_id, attempt_no DESC`,
    [projectId, subsystemId, materialFamily],
  );
  return rows;
}

export async function recordNonMetallicJoint(db, {
  projectId, contractId = null, materialFamily, jointId, lineId = null,
  testPackageId = null, subsystemId = null, qualificationId = null,
  inspectedOn, data = {}, userId = null,
}) {
  const jid = String(jointId || "").trim().toUpperCase();
  if (!jid || !inspectedOn) throw bad("شناسه اتصال (Joint ID) و تاریخ بازرسی الزامی است.");

  const qual = qualificationId
    ? (await db.query(`SELECT * FROM nonmetallic_qualification WHERE id = $1 AND project_id = $2`, [qualificationId, projectId])).rows[0]
    : null;

  const evalRes = evaluateNonMetallicJoint({ materialFamily, qualification: qual, inspectedOn, data });

  const { rows: [prev] } = await db.query(
    `SELECT COALESCE(MAX(attempt_no), 0)::int AS last_no
       FROM nonmetallic_joint_qc WHERE project_id = $1 AND joint_id = $2`,
    [projectId, jid],
  );
  const attemptNo = Number(prev.last_no) + 1;

  const { rows: [row] } = await db.query(
    `INSERT INTO nonmetallic_joint_qc (
       project_id, contract_id, material_family, joint_id, attempt_no,
       line_id, test_package_id, subsystem_id, qualification_id, inspected_on,
       ambient_temp_c, relative_humidity_pct, barcol_hardness, barcol_min_required,
       hydro_design_barg, hydro_achieved_barg, hydro_hold_hours,
       fusion_kind, datalogger_uri, datalogger_sha256, double_bead_ok, v_notch_ok,
       destructive_test_kind, destructive_test_result,
       profile_data, verdict, reasons, signed_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
       $11,$12,$13,$14,$15,$16,$17,
       $18,$19,$20,$21,$22,$23,$24,
       $25::jsonb,$26,$27::jsonb,$28
     ) RETURNING *`,
    [
      projectId, contractId || null, materialFamily, jid, attemptNo,
      lineId || null, testPackageId || null, subsystemId || null, qualificationId || null, inspectedOn,
      data.ambientTempC ?? null, data.relativeHumidityPct ?? null,
      data.barcolHardness ?? null, data.barcolMinRequired ?? null,
      data.hydroDesignBarg ?? null, data.hydroAchievedBarg ?? null, data.hydroHoldHours ?? null,
      data.fusionKind || null, data.dataloggerUri || null, data.dataloggerSha256 || null,
      data.doubleBeadOk ?? null, data.vNotchOk ?? null,
      data.destructiveTestKind || null, data.destructiveTestResult || null,
      JSON.stringify(data || {}), evalRes.verdict, JSON.stringify(evalRes.reasons), userId,
    ],
  );

  await logEvent(db, {
    projectId, section: "piping", entityType: "nonmetallic_joint_qc", entityId: row.id,
    label: `${materialFamily} QC (${jid}#${attemptNo}): ${evalRes.verdict}`,
    action: evalRes.verdict === "pass" ? "passed" : "failed",
    comment: evalRes.reasons.join(" · ") || evalRes.standard,
    userId,
  });

  return { record: row, evaluation: evalRes };
}
