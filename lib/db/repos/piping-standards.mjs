/**
 * Repository for Parametric Project Piping Standards (IPS + NACE / ASME Base)
 * and 4-Way IFC Pre-Release Checklist Gate (PR-3.1).
 *
 * Call inside `withProject`.
 */
import {
  DEFAULT_IPS_NACE_STANDARDS,
  ASME_BASE_STANDARDS,
  normalizeStandards,
  evaluateIfcChecklist,
} from "../../piping/geometry-checks.mjs";
import { logEvent } from "./log.mjs";
import { ISOMETRIC, assertIsometricDocument } from "../run-scope.mjs";

const bad = (m) => Object.assign(new Error(m), { status: 400 });
const notFound = (w) => Object.assign(new Error(`${w} not found`), { status: 404 });

export async function getPipingStandards(db, { projectId }) {
  const { rows: [row] } = await db.query(
    `SELECT * FROM project_piping_standards WHERE project_id = $1`,
    [projectId],
  );
  return {
    persisted: Boolean(row),
    standards: normalizeStandards(row),
    updatedAt: row?.updated_at || null,
  };
}

export async function upsertPipingStandards(db, { projectId, patch = {}, userId = null }) {
  const profile = ["IPS_NACE", "ASME_BASE", "CUSTOM"].includes(patch.profile_code)
    ? patch.profile_code
    : "IPS_NACE";
  const base = profile === "ASME_BASE" ? ASME_BASE_STANDARDS : DEFAULT_IPS_NACE_STANDARDS;
  const merged = normalizeStandards({ ...base, ...patch, profile_code: profile });

  const { rows: [saved] } = await db.query(
    `INSERT INTO project_piping_standards (
       project_id, profile_code, hydro_hold_min, pneumatic_hold_min, austenitic_chloride_max_ppm,
       normal_rt_pct, category_m_rt_pct, min_weld_spacing_t_factor, min_weld_spacing_mm,
       alloy_weld_spacing_t_factor, alloy_weld_spacing_mm, branch_to_girth_min_mm,
       longitudinal_seam_min_mm, longitudinal_seam_min_deg, socket_weld_gap_mm,
       field_trim_allowance_mm, sour_max_hrc, sour_max_hv10, sour_max_hbw,
       sour_strict_hbw, sour_max_ni_pct, ferrite_min_pct, ferrite_max_pct, updated_by, updated_at
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,now()
     )
     ON CONFLICT (project_id) DO UPDATE SET
       profile_code = EXCLUDED.profile_code,
       hydro_hold_min = EXCLUDED.hydro_hold_min,
       pneumatic_hold_min = EXCLUDED.pneumatic_hold_min,
       austenitic_chloride_max_ppm = EXCLUDED.austenitic_chloride_max_ppm,
       normal_rt_pct = EXCLUDED.normal_rt_pct,
       category_m_rt_pct = EXCLUDED.category_m_rt_pct,
       min_weld_spacing_t_factor = EXCLUDED.min_weld_spacing_t_factor,
       min_weld_spacing_mm = EXCLUDED.min_weld_spacing_mm,
       alloy_weld_spacing_t_factor = EXCLUDED.alloy_weld_spacing_t_factor,
       alloy_weld_spacing_mm = EXCLUDED.alloy_weld_spacing_mm,
       branch_to_girth_min_mm = EXCLUDED.branch_to_girth_min_mm,
       longitudinal_seam_min_mm = EXCLUDED.longitudinal_seam_min_mm,
       longitudinal_seam_min_deg = EXCLUDED.longitudinal_seam_min_deg,
       socket_weld_gap_mm = EXCLUDED.socket_weld_gap_mm,
       field_trim_allowance_mm = EXCLUDED.field_trim_allowance_mm,
       sour_max_hrc = EXCLUDED.sour_max_hrc,
       sour_max_hv10 = EXCLUDED.sour_max_hv10,
       sour_max_hbw = EXCLUDED.sour_max_hbw,
       sour_strict_hbw = EXCLUDED.sour_strict_hbw,
       sour_max_ni_pct = EXCLUDED.sour_max_ni_pct,
       ferrite_min_pct = EXCLUDED.ferrite_min_pct,
       ferrite_max_pct = EXCLUDED.ferrite_max_pct,
       updated_by = EXCLUDED.updated_by,
       updated_at = now()
     RETURNING *`,
    [
      projectId, merged.profile_code, merged.hydro_hold_min, merged.pneumatic_hold_min,
      merged.austenitic_chloride_max_ppm, merged.normal_rt_pct, merged.category_m_rt_pct,
      merged.min_weld_spacing_t_factor, merged.min_weld_spacing_mm,
      merged.alloy_weld_spacing_t_factor, merged.alloy_weld_spacing_mm,
      merged.branch_to_girth_min_mm, merged.longitudinal_seam_min_mm,
      merged.longitudinal_seam_min_deg, merged.socket_weld_gap_mm,
      merged.field_trim_allowance_mm, merged.sour_max_hrc, merged.sour_max_hv10,
      merged.sour_max_hbw, merged.sour_strict_hbw, merged.sour_max_ni_pct,
      merged.ferrite_min_pct, merged.ferrite_max_pct, userId,
    ],
  );

  await logEvent(db, {
    projectId,
    section: "piping",
    entityType: "project_piping_standards",
    entityId: projectId,
    label: `پروفایل استاندارد پایپینگ: ${saved.profile_code}`,
    action: "updated",
    comment: `Hydro=${saved.hydro_hold_min}m, RT=${saved.normal_rt_pct}%, Cl=${saved.austenitic_chloride_max_ppm}ppm, HRC<=${saved.sour_max_hrc}`,
    userId,
  });

  return { persisted: true, standards: normalizeStandards(saved), updatedAt: saved.updated_at };
}

export async function listIfcChecklists(db, { projectId }) {
  const { rows } = await db.query(
    `SELECT d.id AS document_id, d.doc_no, d.revision, d.sheet_no,
            c.id AS checklist_id,
            COALESCE(c.pid_checked, false) AS pid_checked, c.pid_ref,
            COALESCE(c.line_list_checked, false) AS line_list_checked, c.line_list_ref,
            COALESCE(c.piping_class_checked, false) AS piping_class_checked, c.piping_class_ref,
            COALESCE(c.stress_ga_checked, false) AS stress_ga_checked, c.stress_ga_ref,
            COALESCE(c.released_for_shop, false) AS released_for_shop,
            c.released_at, c.notes, c.updated_at
       FROM document d
       LEFT JOIN document_ifc_checklist c ON c.project_id = d.project_id AND c.document_id = d.id
      WHERE d.project_id = $1 AND d.doc_type = $2
      ORDER BY d.doc_no, d.revision DESC, d.sheet_no`,
    [projectId, ISOMETRIC],
  );
  return rows.map((r) => ({ ...r, gate: evaluateIfcChecklist(r) }));
}

export async function upsertIfcChecklist(db, {
  projectId,
  documentId,
  contractId = null,
  pidChecked = false,
  pidRef = null,
  lineListChecked = false,
  lineListRef = null,
  pipingClassChecked = false,
  pipingClassRef = null,
  stressGaChecked = false,
  stressGaRef = null,
  notes = null,
  userId = null,
}) {
  const { rows: [doc] } = await db.query(
    `SELECT id, doc_no, revision, doc_type FROM document WHERE id = $1 AND project_id = $2`,
    [documentId, projectId],
  );
  if (!doc) throw notFound("document");
  await assertIsometricDocument(db, { projectId, documentId: doc.id });

  const { rows: [existing] } = await db.query(
    `SELECT * FROM document_ifc_checklist WHERE project_id = $1 AND document_id = $2`,
    [projectId, documentId],
  );
  if (existing?.released_for_shop) {
    throw bad("این نقشه قبلاً برای شاپ آزاد (Released for Shop) شده و چک‌لیست آن قفل است.");
  }

  const now = new Date().toISOString();
  const { rows: [row] } = await db.query(
    `INSERT INTO document_ifc_checklist (
       project_id, contract_id, document_id,
       pid_checked, pid_ref, pid_checked_by, pid_checked_at,
       line_list_checked, line_list_ref, line_list_checked_by, line_list_checked_at,
       piping_class_checked, piping_class_ref, piping_class_checked_by, piping_class_checked_at,
       stress_ga_checked, stress_ga_ref, stress_ga_checked_by, stress_ga_checked_at,
       notes, updated_at
     ) VALUES (
       $1,$2,$3,
       $4,$5,$6,$7,
       $8,$9,$10,$11,
       $12,$13,$14,$15,
       $16,$17,$18,$19,
       $20,now()
     )
     ON CONFLICT (project_id, document_id) DO UPDATE SET
       pid_checked = EXCLUDED.pid_checked,
       pid_ref = EXCLUDED.pid_ref,
       pid_checked_by = CASE WHEN EXCLUDED.pid_checked THEN EXCLUDED.pid_checked_by ELSE NULL END,
       pid_checked_at = CASE WHEN EXCLUDED.pid_checked THEN COALESCE(document_ifc_checklist.pid_checked_at, EXCLUDED.pid_checked_at) ELSE NULL END,
       line_list_checked = EXCLUDED.line_list_checked,
       line_list_ref = EXCLUDED.line_list_ref,
       line_list_checked_by = CASE WHEN EXCLUDED.line_list_checked THEN EXCLUDED.line_list_checked_by ELSE NULL END,
       line_list_checked_at = CASE WHEN EXCLUDED.line_list_checked THEN COALESCE(document_ifc_checklist.line_list_checked_at, EXCLUDED.line_list_checked_at) ELSE NULL END,
       piping_class_checked = EXCLUDED.piping_class_checked,
       piping_class_ref = EXCLUDED.piping_class_ref,
       piping_class_checked_by = CASE WHEN EXCLUDED.piping_class_checked THEN EXCLUDED.piping_class_checked_by ELSE NULL END,
       piping_class_checked_at = CASE WHEN EXCLUDED.piping_class_checked THEN COALESCE(document_ifc_checklist.piping_class_checked_at, EXCLUDED.piping_class_checked_at) ELSE NULL END,
       stress_ga_checked = EXCLUDED.stress_ga_checked,
       stress_ga_ref = EXCLUDED.stress_ga_ref,
       stress_ga_checked_by = CASE WHEN EXCLUDED.stress_ga_checked THEN EXCLUDED.stress_ga_checked_by ELSE NULL END,
       stress_ga_checked_at = CASE WHEN EXCLUDED.stress_ga_checked THEN COALESCE(document_ifc_checklist.stress_ga_checked_at, EXCLUDED.stress_ga_checked_at) ELSE NULL END,
       notes = EXCLUDED.notes,
       updated_at = now()
     RETURNING *`,
    [
      projectId, contractId || null, documentId,
      Boolean(pidChecked), pidRef || null, pidChecked ? userId : null, pidChecked ? now : null,
      Boolean(lineListChecked), lineListRef || null, lineListChecked ? userId : null, lineListChecked ? now : null,
      Boolean(pipingClassChecked), pipingClassRef || null, pipingClassChecked ? userId : null, pipingClassChecked ? now : null,
      Boolean(stressGaChecked), stressGaRef || null, stressGaChecked ? userId : null, stressGaChecked ? now : null,
      notes || null,
    ],
  );

  return { ...row, doc_no: doc.doc_no, revision: doc.revision, gate: evaluateIfcChecklist(row) };
}

/**
 * Hard 4-Way Gate: Release an isometric drawing for Shop fabrication ONLY when all 4 checks are signed.
 */
export async function releaseDocumentForShop(db, { projectId, documentId, userId = null }) {
  const { rows: [doc] } = await db.query(
    `SELECT id, doc_no, revision, doc_type FROM document WHERE id = $1 AND project_id = $2`,
    [documentId, projectId],
  );
  if (!doc) throw notFound("document");
  await assertIsometricDocument(db, { projectId, documentId: doc.id });

  const { rows: [chk] } = await db.query(
    `SELECT * FROM document_ifc_checklist WHERE project_id = $1 AND document_id = $2`,
    [projectId, documentId],
  );
  const gate = evaluateIfcChecklist(chk);
  if (!gate.ready) {
    const err = bad(
      `آزادسازی برای شاپ مسدود است — موارد تطبیق ۴گانه IFC تکمیل نشده: ${gate.missing.map((m) => m.label).join("، ")}`,
    );
    err.code = "IFC_GATE_BLOCKED";
    err.missing = gate.missing;
    throw err;
  }
  if (chk.released_for_shop) {
    return { ...chk, doc_no: doc.doc_no, revision: doc.revision, gate };
  }

  const { rows: [released] } = await db.query(
    `UPDATE document_ifc_checklist
        SET released_for_shop = true, released_by = $3, released_at = now(), updated_at = now()
      WHERE project_id = $1 AND document_id = $2
      RETURNING *`,
    [projectId, documentId, userId],
  );

  await logEvent(db, {
    projectId,
    section: "piping",
    entityType: "document_ifc_checklist",
    entityId: released.id,
    label: `آزادسازی شاپ IFC: ${doc.doc_no} R${doc.revision}`,
    action: "released_for_shop",
    comment: `4-Way Verified (P&ID=${released.pid_ref || "OK"}, LineList=${released.line_list_ref || "OK"}, Class=${released.piping_class_ref || "OK"}, Stress/GA=${released.stress_ga_ref || "OK"})`,
    userId,
  });

  return { ...released, doc_no: doc.doc_no, revision: doc.revision, gate: evaluateIfcChecklist(released) };
}
