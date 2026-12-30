/**
 * Repository for PR-3.4: Blind/Spade List, Reinstatement Hard Gate,
 * ASME B31.3 §345.2.3(c) Golden / Closure Weld Protocol, and
 * Line Cleaning (Steam Blowing DF > 1.4) & N2 Preservation.
 *
 * Call inside `withProject`.
 */
import {
  GOLDEN_WELD_TRAVEL_STEPS,
  evaluateGoldenWeldGeometry,
  evaluateGoldenWeldAcceptance,
  evaluateReinstatement,
  evaluateSteamBlowing,
  evaluateN2Preservation,
} from "../../piping/golden-weld.mjs";
import { logEvent } from "./log.mjs";

const bad = (m, code = "INVALID_INPUT") => Object.assign(new Error(m), { status: 400, code });
const notFound = (w) => Object.assign(new Error(`${w} not found`), { status: 404 });

// ── Blind / Spade List & Reinstatement ───────────────────────────────────

export async function listBlinds(db, { projectId, packageId = null }) {
  const { rows } = await db.query(
    `SELECT b.*, tp.pack_no
       FROM test_blind_item b
       JOIN test_package tp ON tp.id = b.package_id
      WHERE b.project_id = $1 AND ($2::uuid IS NULL OR b.package_id = $2)
      ORDER BY tp.pack_no, b.blind_tag`,
    [projectId, packageId],
  );
  return rows;
}

export async function installBlind(db, {
  projectId, contractId = null, packageId, blindTag, locationDesc = null,
  kind = "spade", nps = null, installedOn, userId = null,
}) {
  const tag = String(blindTag || "").trim().toUpperCase();
  if (!tag || !packageId || !installedOn) throw bad("تگ کورکن، پکیج تست و تاریخ نصب الزامی است.");
  const { rows: [row] } = await db.query(
    `INSERT INTO test_blind_item (
       project_id, contract_id, package_id, blind_tag, location_desc, kind, nps, installed_on, installed_by, status
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'installed')
     ON CONFLICT (project_id, package_id, blind_tag) DO UPDATE SET
       location_desc = EXCLUDED.location_desc, kind = EXCLUDED.kind, nps = EXCLUDED.nps,
       installed_on = EXCLUDED.installed_on, status = 'installed', removed_on = NULL, removed_by = NULL
     RETURNING *`,
    [projectId, contractId || null, packageId, tag, locationDesc || null, kind, nps ?? null, installedOn, userId],
  );
  return row;
}

export async function removeBlind(db, { projectId, blindId, removedOn, userId = null }) {
  if (!removedOn) throw bad("تاریخ جمع‌آوری کورکن الزامی است.");
  const { rows: [row] } = await db.query(
    `UPDATE test_blind_item
        SET status = 'removed', removed_on = $3, removed_by = $4
      WHERE id = $1 AND project_id = $2
      RETURNING *`,
    [blindId, projectId, removedOn, userId],
  );
  if (!row) throw notFound("blind item");
  return row;
}

export async function upsertReinstatement(db, {
  projectId, contractId = null, packageId,
  permanentGasketsInstalled = false, spectacleBlindsFlowPos = false,
  springHangerGagsReleased = false, tempPlugsSealWeldedPt = false,
  alloyLinePresent = false, postReinstatementPmiDone = false,
  close = false, notes = null, userId = null,
}) {
  const { rows: [cnt] } = await db.query(
    `SELECT count(*) FILTER (WHERE status = 'installed')::int AS open_blinds
       FROM test_blind_item WHERE project_id = $1 AND package_id = $2`,
    [projectId, packageId],
  );
  const openBlindsCount = Number(cnt?.open_blinds || 0);

  if (close) {
    const gate = evaluateReinstatement({
      openBlindsCount,
      permanentGasketsInstalled: Boolean(permanentGasketsInstalled),
      spectacleBlindsFlowPos: Boolean(spectacleBlindsFlowPos),
      springHangerGagsReleased: Boolean(springHangerGagsReleased),
      tempPlugsSealWeldedPt: Boolean(tempPlugsSealWeldedPt),
      alloyLinePresent: Boolean(alloyLinePresent),
      postReinstatementPmiDone: Boolean(postReinstatementPmiDone),
    });
    if (!gate.ok) {
      const err = bad(`بازبست (Reinstatement) بسته نمی‌شود: ${gate.reasons.join(" · ")}`, "REINSTATEMENT_BLOCKED");
      err.reasons = gate.reasons;
      throw err;
    }
  }

  const { rows: [row] } = await db.query(
    `INSERT INTO test_reinstatement_check (
       project_id, contract_id, package_id,
       permanent_gaskets_installed, spectacle_blinds_flow_pos,
       spring_hanger_gags_released, temp_plugs_seal_welded_pt,
       alloy_line_present, post_reinstatement_pmi_done,
       closed, closed_by, closed_at, notes, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,now())
     ON CONFLICT (package_id) DO UPDATE SET
       permanent_gaskets_installed = EXCLUDED.permanent_gaskets_installed,
       spectacle_blinds_flow_pos = EXCLUDED.spectacle_blinds_flow_pos,
       spring_hanger_gags_released = EXCLUDED.spring_hanger_gags_released,
       temp_plugs_seal_welded_pt = EXCLUDED.temp_plugs_seal_welded_pt,
       alloy_line_present = EXCLUDED.alloy_line_present,
       post_reinstatement_pmi_done = EXCLUDED.post_reinstatement_pmi_done,
       closed = EXCLUDED.closed,
       closed_by = CASE WHEN EXCLUDED.closed THEN EXCLUDED.closed_by ELSE NULL END,
       closed_at = CASE WHEN EXCLUDED.closed THEN COALESCE(test_reinstatement_check.closed_at, EXCLUDED.closed_at) ELSE NULL END,
       notes = EXCLUDED.notes,
       updated_at = now()
     RETURNING *`,
    [
      projectId, contractId || null, packageId,
      Boolean(permanentGasketsInstalled), Boolean(spectacleBlindsFlowPos),
      Boolean(springHangerGagsReleased), Boolean(tempPlugsSealWeldedPt),
      Boolean(alloyLinePresent), Boolean(postReinstatementPmiDone),
      Boolean(close), close ? userId : null, close ? new Date().toISOString() : null,
      notes || null,
    ],
  );
  return { reinstatement: row, openBlindsCount };
}

// ── Golden / Closure Weld Protocol (ASME B31.3 §345.2.3(c)) ──────────────

export async function listGoldenWelds(db, { projectId, subsystemId = null }) {
  const { rows } = await db.query(
    `SELECT g.*, l.line_no, s.code AS subsystem_code,
            uc.display_name AS chief_inspector_name, ud.display_name AS designer_name
       FROM golden_weld_record g
       LEFT JOIN line l ON l.id = g.line_id
       LEFT JOIN subsystem s ON s.id = g.subsystem_id
       LEFT JOIN app_user uc ON uc.id = g.chief_inspector_id
       LEFT JOIN app_user ud ON ud.id = g.designer_id
      WHERE g.project_id = $1 AND ($2::uuid IS NULL OR g.subsystem_id = $2)
      ORDER BY g.created_at DESC`,
    [projectId, subsystemId],
  );
  return rows.map((r) => ({ ...r, gate: evaluateGoldenWeldAcceptance(r) }));
}

export async function createGoldenWeld(db, {
  projectId, contractId = null, weldUid, lineId = null, subsystemId = null,
  justification, straightToStraight = true, pipeOdMm = null, wallThicknessMm = null,
  distanceToNextGoldenMm = null, internalMisalignmentMm = null, userId = null,
}) {
  if (!String(weldUid || "").trim() || !String(justification || "").trim()) {
    throw bad("شناسه سرجوش و توجیه فنی جوش طلایی (§345.2.3(c)) الزامی است.");
  }
  const geom = evaluateGoldenWeldGeometry({
    straightToStraight: Boolean(straightToStraight),
    pipeOdMm, wallThicknessMm, distanceToNextGoldenMm, internalMisalignmentMm,
  });
  if (!geom.ok) throw bad(`کنترل هندسی جوش طلایی مردود است: ${geom.reasons.join(" · ")}`, "GOLDEN_GEOMETRY_FAILED");

  const { rows: [row] } = await db.query(
    `INSERT INTO golden_weld_record (
       project_id, contract_id, weld_uid, line_id, subsystem_id, justification,
       straight_to_straight, pipe_od_mm, wall_thickness_mm,
       distance_to_next_golden_mm, internal_misalignment_mm, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     RETURNING *`,
    [
      projectId, contractId || null, String(weldUid).trim(), lineId || null, subsystemId || null,
      String(justification).trim(), Boolean(straightToStraight), pipeOdMm ?? null, wallThicknessMm ?? null,
      distanceToNextGoldenMm ?? null, internalMisalignmentMm ?? null, userId,
    ],
  );
  return { goldenWeld: row, geometry: geom };
}

/** Dual Pre-Approval: Chief Inspector + Designer (must be two distinct people). */
export async function preApproveGoldenWeld(db, { projectId, goldenId, roleSlot, userId }) {
  if (!["chief_inspector", "designer"].includes(roleSlot)) throw bad("نقش تایید پیشینی باید chief_inspector یا designer باشد.");
  const { rows: [g] } = await db.query(`SELECT * FROM golden_weld_record WHERE id = $1 AND project_id = $2`, [goldenId, projectId]);
  if (!g) throw notFound("golden weld");
  if (roleSlot === "chief_inspector" && g.designer_id && g.designer_id === userId) {
    throw bad("Chief Inspector و Designer برای جوش طلایی نمی‌توانند یک نفر باشند.");
  }
  if (roleSlot === "designer" && g.chief_inspector_id && g.chief_inspector_id === userId) {
    throw bad("Chief Inspector و Designer برای جوش طلایی نمی‌توانند یک نفر باشند.");
  }

  const colId = roleSlot === "chief_inspector" ? "chief_inspector_id" : "designer_id";
  const colAt = roleSlot === "chief_inspector" ? "chief_inspector_signed_at" : "designer_signed_at";
  const { rows: [updated] } = await db.query(
    `UPDATE golden_weld_record
        SET ${colId} = $3, ${colAt} = now(),
            status = CASE
              WHEN (${roleSlot === "chief_inspector" ? "designer_signed_at" : "chief_inspector_signed_at"}) IS NOT NULL
                   AND status = 'draft' THEN 'pre_approved'
              ELSE status
            END,
            updated_at = now()
      WHERE id = $1 AND project_id = $2
      RETURNING *`,
    [goldenId, projectId, userId],
  );
  return updated;
}

/** Update 17-step Travel Sheet & mandatory 100% MT/PT root + RT/UT + MT/PT final, and optionally accept. */
export async function updateGoldenWeldProgress(db, {
  projectId, goldenId, completedSteps = null,
  rootMtPtPassed = null, rootMtPtReport = null,
  finalRtUtPassed = null, finalRtUtReport = null,
  finalMtPtPassed = null, finalMtPtReport = null,
  internalMisalignmentMm = null,
  accept = false, userId = null,
}) {
  const { rows: [g] } = await db.query(`SELECT * FROM golden_weld_record WHERE id = $1 AND project_id = $2`, [goldenId, projectId]);
  if (!g) throw notFound("golden weld");
  if (!g.chief_inspector_signed_at || !g.designer_signed_at) {
    throw bad("پیش از تکمیل امضای دوگانه Chief Inspector + Designer، اجرای جوش طلایی مجاز نیست.");
  }

  const sheet = { ...(g.travel_sheet_json || {}) };
  if (Array.isArray(completedSteps)) {
    for (const s of completedSteps) {
      const n = Number(s);
      if (n >= 1 && n <= 17) sheet[String(n)] = { done: true, at: new Date().toISOString(), by: userId };
    }
  }
  const count = GOLDEN_WELD_TRAVEL_STEPS.filter((st) => sheet[String(st.step)]?.done).length;

  const candidate = {
    ...g,
    travel_sheet_json: sheet,
    travel_steps_completed: count,
    root_mt_pt_passed: rootMtPtPassed != null ? Boolean(rootMtPtPassed) : g.root_mt_pt_passed,
    root_mt_pt_report: rootMtPtReport ?? g.root_mt_pt_report,
    final_rt_ut_passed: finalRtUtPassed != null ? Boolean(finalRtUtPassed) : g.final_rt_ut_passed,
    final_rt_ut_report: finalRtUtReport ?? g.final_rt_ut_report,
    final_mt_pt_passed: finalMtPtPassed != null ? Boolean(finalMtPtPassed) : g.final_mt_pt_passed,
    final_mt_pt_report: finalMtPtReport ?? g.final_mt_pt_report,
    internal_misalignment_mm: internalMisalignmentMm ?? g.internal_misalignment_mm,
  };

  if (accept) {
    const gate = evaluateGoldenWeldAcceptance(candidate);
    if (!gate.ok) {
      const err = bad(`جوش طلایی پذیرفته نمی‌شود: ${gate.reasons.join(" · ")}`, "GOLDEN_ACCEPT_BLOCKED");
      err.reasons = gate.reasons;
      throw err;
    }
  }

  const nextStatus = accept ? "accepted" : (count > 0 ? "executed" : g.status);
  const { rows: [updated] } = await db.query(
    `UPDATE golden_weld_record
        SET travel_sheet_json = $3::jsonb,
            travel_steps_completed = $4,
            root_mt_pt_passed = $5,
            root_mt_pt_report = $6,
            final_rt_ut_passed = $7,
            final_rt_ut_report = $8,
            final_mt_pt_passed = $9,
            final_mt_pt_report = $10,
            internal_misalignment_mm = $11,
            status = $12,
            accepted_by = CASE WHEN $12 = 'accepted' THEN $13 ELSE accepted_by END,
            accepted_at = CASE WHEN $12 = 'accepted' THEN now() ELSE accepted_at END,
            updated_at = now()
      WHERE id = $1 AND project_id = $2
      RETURNING *`,
    [
      goldenId, projectId, JSON.stringify(sheet), count,
      candidate.root_mt_pt_passed, candidate.root_mt_pt_report,
      candidate.final_rt_ut_passed, candidate.final_rt_ut_report,
      candidate.final_mt_pt_passed, candidate.final_mt_pt_report,
      candidate.internal_misalignment_mm, nextStatus, userId,
    ],
  );

  if (accept) {
    await logEvent(db, {
      projectId, section: "completions", entityType: "golden_weld_record", entityId: updated.id,
      label: `پذیرش جوش طلایی (§345.2.3(c)): ${updated.weld_uid}`,
      action: "accepted", comment: `17/17 Travel Sheet + 100% MT/PT root + RT/UT + MT/PT final`, userId,
    });
  }

  return updated;
}

// ── Steam Blowing Target Plate & N2 Preservation ─────────────────────────

export async function listCleaningPreservation(db, { projectId, subsystemId = null }) {
  const { rows } = await db.query(
    `SELECT c.*, s.code AS subsystem_code, tp.pack_no, l.line_no
       FROM line_cleaning_preservation c
       LEFT JOIN subsystem s ON s.id = c.subsystem_id
       LEFT JOIN test_package tp ON tp.id = c.package_id
       LEFT JOIN line l ON l.id = c.line_id
      WHERE c.project_id = $1 AND ($2::uuid IS NULL OR c.subsystem_id = $2)
      ORDER BY c.inspected_on DESC, c.created_at DESC`,
    [projectId, subsystemId],
  );
  return rows;
}

export async function recordCleaningPreservation(db, {
  projectId, contractId = null, subsystemId = null, packageId = null, lineId = null,
  kind, inspectedOn, disturbanceFactor = null, targetPlateAccepted = null, targetPlateReportNo = null,
  dewPointC = null, n2PressureBarg = null, blindMaterial = null, blindThicknessMm = null,
  plasticCapsAbsent = null, userId = null,
}) {
  if (!["steam_blowing", "n2_preservation"].includes(kind)) throw bad("نوع عملیات باید steam_blowing یا n2_preservation باشد.");
  if (!inspectedOn) throw bad("تاریخ بازرسی الزامی است.");

  const v = kind === "steam_blowing"
    ? evaluateSteamBlowing({ disturbanceFactor, targetPlateAccepted: Boolean(targetPlateAccepted), targetPlateReportNo })
    : evaluateN2Preservation({ dewPointC, blindMaterial, blindThicknessMm, plasticCapsAbsent: Boolean(plasticCapsAbsent) });

  const { rows: [row] } = await db.query(
    `INSERT INTO line_cleaning_preservation (
       project_id, contract_id, subsystem_id, package_id, line_id, kind,
       disturbance_factor, target_plate_accepted, target_plate_report_no,
       dew_point_c, n2_pressure_barg, blind_material, blind_thickness_mm, plastic_caps_absent,
       verdict, reasons, inspected_on, signed_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17,$18)
     RETURNING *`,
    [
      projectId, contractId || null, subsystemId || null, packageId || null, lineId || null, kind,
      disturbanceFactor ?? null, targetPlateAccepted ?? null, targetPlateReportNo || null,
      dewPointC ?? null, n2PressureBarg ?? null, blindMaterial || null, blindThicknessMm ?? null,
      plasticCapsAbsent ?? null, v.verdict, JSON.stringify(v.reasons), inspectedOn, userId,
    ],
  );
  return { record: row, verdict: v };
}

/** Subsystem MC blockers for open blinds, unclosed reinstatement, and unaccepted golden welds. */
export async function subsystemPipingMcBlockers(db, { projectId, subsystemId }) {
  const [{ rows: openBlinds }, { rows: openReinst }, { rows: openGolden }] = await Promise.all([
    db.query(
      `SELECT b.blind_tag, tp.pack_no
         FROM test_blind_item b
         JOIN test_package tp ON tp.id = b.package_id
        WHERE b.project_id = $1 AND tp.subsystem_id = $2 AND b.status = 'installed'`,
      [projectId, subsystemId],
    ),
    db.query(
      `SELECT tp.pack_no
         FROM test_reinstatement_check rc
         JOIN test_package tp ON tp.id = rc.package_id
        WHERE rc.project_id = $1 AND tp.subsystem_id = $2 AND NOT rc.closed`,
      [projectId, subsystemId],
    ),
    db.query(
      `SELECT weld_uid, status FROM golden_weld_record
        WHERE project_id = $1 AND subsystem_id = $2 AND status <> 'accepted'`,
      [projectId, subsystemId],
    ),
  ]);

  const blockers = [];
  if (openBlinds.length > 0) {
    blockers.push({
      kind: "blinds_open",
      count: openBlinds.length,
      detail: openBlinds.map((b) => `${b.pack_no}:${b.blind_tag}`),
    });
  }
  if (openReinst.length > 0) {
    blockers.push({
      kind: "reinstatement_open",
      count: openReinst.length,
      detail: openReinst.map((r) => r.pack_no),
    });
  }
  if (openGolden.length > 0) {
    blockers.push({
      kind: "golden_weld_open",
      count: openGolden.length,
      detail: openGolden.map((g) => `${g.weld_uid} (${g.status})`),
    });
  }
  return blockers;
}
