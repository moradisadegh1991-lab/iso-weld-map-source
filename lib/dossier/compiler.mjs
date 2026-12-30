/**
 * Automated Final QC Dossier Compiler (PR-3.1).
 *
 * Deterministically compiles every verified QA/QC & Completion record of a
 * subsystem into an indexed, SHA-256-sealed Final Quality Dossier with a
 * cryptographically signed Ed25519 cover attestation & QR verification code.
 *
 * Sections compiled:
 *   01_INDEX        Subsystem Scope (Tags, Lines, Equipment)
 *   02_WELD_NDT     Weld Register, Heat Numbers (MTC), and NDT Acceptance
 *   03_TEST_PACKS   Hydrostatic / Pneumatic Test Packages & Accepted Records
 *   04_PRESERVATION Equipment Preservation Plans & Check Logs
 *   05_QUALITY      Punch List & NCR Closure Register
 *   06_COMPLETIONS  MC / RFC / RFSU Certificates
 */
import { canonicalJson, sha256Hex, recordDigitalAttestation } from "../security/attestation.mjs";
import { publishOutboxEvent } from "../jobs/outbox.mjs";
import { overduePreservationForSubsystem } from "../db/repos/preservation-loto.mjs";
import { logEvent } from "../db/repos/log.mjs";
import { isIsometricDoc } from "../db/run-scope.mjs";

const notFound = (w) => Object.assign(new Error(`${w} not found`), { status: 404 });

/**
 * Deterministic Final QC Dossier Readiness Checklist for a Subsystem.
 * Evaluates all 8 engineering & QA/QC gates directly from database registers.
 */
export async function dossierReadiness(db, { projectId, subsystemId }) {
  const { rows: [sub] } = await db.query(
    `SELECT s.*, u.code AS unit_code FROM subsystem s LEFT JOIN unit u ON u.id = s.unit_id WHERE s.id = $1 AND s.project_id = $2`,
    [subsystemId, projectId],
  );
  if (!sub) throw notFound("subsystem");

  const [
    { rows: [isoStat] },
    { rows: [weldStat] },
    { rows: [tpStat] },
    { rows: [qStat] },
    overduePres,
    { rows: [lotoStat] },
    { rows: [mcRow] },
  ] = await Promise.all([
    db.query(
      `SELECT count(DISTINCT d.id)::int AS total_docs,
              count(DISTINCT d.id) FILTER (WHERE r.status = 'approved')::int AS approved_docs
         FROM document d
         LEFT JOIN extraction_run r ON r.document_id = d.id AND r.project_id = d.project_id AND r.status = 'approved'
        WHERE d.project_id = $1 AND d.subsystem_id = $2 AND ${isIsometricDoc("d")}`,
      [projectId, subsystemId],
    ),
    db.query(
      `SELECT count(*)::int AS total_welds,
              count(*) FILTER (WHERE COALESCE(f.is_accepted, false))::int AS accepted_welds,
              count(*) FILTER (WHERE e.heat_no_a IS NOT NULL OR e.heat_no_b IS NOT NULL)::int AS heat_traced
         FROM weld w
         JOIN line l ON l.id = w.line_id
         LEFT JOIN weld_execution e ON e.project_id = w.project_id AND e.weld_uid = w.weld_uid
         LEFT JOIN reporting.fact_weld f ON f.project_key = w.project_id AND f.weld_uid = w.weld_uid
        WHERE w.project_id = $1 AND l.subsystem_id = $2`,
      [projectId, subsystemId],
    ),
    db.query(
      `SELECT count(DISTINCT tp.id)::int AS total_packs,
              count(DISTINCT tp.id) FILTER (WHERE tr.accepted_at IS NOT NULL)::int AS accepted_packs
         FROM test_package tp
         LEFT JOIN test_record tr ON tr.package_id = tp.id AND tr.accepted_at IS NOT NULL
        WHERE tp.project_id = $1 AND tp.subsystem_id = $2`,
      [projectId, subsystemId],
    ),
    db.query(
      `SELECT (SELECT count(*)::int FROM punch_item WHERE project_id = $1 AND subsystem_id = $2 AND category = 'A' AND closed_on IS NULL) AS open_punch_a,
              (SELECT count(*)::int FROM ncr WHERE project_id = $1 AND subsystem_id = $2 AND closed_on IS NULL) AS open_ncr`,
      [projectId, subsystemId],
    ),
    overduePreservationForSubsystem(db, { projectId, subsystemId }),
    db.query(
      `SELECT count(*) FILTER (WHERE status IN ('isolated', 'isolated_verified'))::int AS active_loto
         FROM loto_certificate
        WHERE project_id = $1 AND subsystem_id = $2`,
      [projectId, subsystemId],
    ),
    db.query(
      `SELECT signed_at, accepted_at FROM mc_certificate WHERE project_id = $1 AND subsystem_id = $2 LIMIT 1`,
      [projectId, subsystemId],
    ),
  ]);

  const checks = [
    {
      key: "asbuilt_iso",
      ok: Number(isoStat.total_docs) === 0 || Number(isoStat.approved_docs) >= Number(isoStat.total_docs),
      total: Number(isoStat.total_docs),
      done: Number(isoStat.approved_docs),
      blocker: Number(isoStat.total_docs) > Number(isoStat.approved_docs)
        ? `${Number(isoStat.total_docs) - Number(isoStat.approved_docs)} unapproved drawing(s)`
        : null,
    },
    {
      key: "weld_ndt",
      ok: Number(weldStat.total_welds) === 0 || Number(weldStat.accepted_welds) >= Number(weldStat.total_welds),
      total: Number(weldStat.total_welds),
      done: Number(weldStat.accepted_welds),
      blocker: Number(weldStat.total_welds) > Number(weldStat.accepted_welds)
        ? `${Number(weldStat.total_welds) - Number(weldStat.accepted_welds)} weld(s) pending NDT acceptance`
        : null,
    },
    {
      key: "mtc_heat",
      ok: Number(weldStat.total_welds) === 0 || Number(weldStat.heat_traced) >= Number(weldStat.total_welds),
      total: Number(weldStat.total_welds),
      done: Number(weldStat.heat_traced),
      blocker: Number(weldStat.total_welds) > Number(weldStat.heat_traced)
        ? `${Number(weldStat.total_welds) - Number(weldStat.heat_traced)} weld(s) missing Heat No / MTC link`
        : null,
    },
    {
      key: "hydro_test",
      ok: Number(tpStat.total_packs) === 0 || Number(tpStat.accepted_packs) >= Number(tpStat.total_packs),
      total: Number(tpStat.total_packs),
      done: Number(tpStat.accepted_packs),
      blocker: Number(tpStat.total_packs) > Number(tpStat.accepted_packs)
        ? `${Number(tpStat.total_packs) - Number(tpStat.accepted_packs)} test pack(s) not accepted`
        : null,
    },
    {
      key: "punch_closed",
      ok: Number(qStat.open_punch_a) === 0 && Number(qStat.open_ncr) === 0,
      total: Number(qStat.open_punch_a) + Number(qStat.open_ncr),
      done: 0,
      blocker: (Number(qStat.open_punch_a) + Number(qStat.open_ncr)) > 0
        ? `${qStat.open_punch_a} open Punch A, ${qStat.open_ncr} open NCR`
        : null,
    },
    {
      key: "preservation",
      ok: overduePres.length === 0,
      total: overduePres.length,
      done: 0,
      blocker: overduePres.length > 0
        ? `${overduePres.length} overdue preservation plan(s): ${overduePres.slice(0, 3).map((p) => `${p.tag_no}/${p.activity_code}`).join(", ")}`
        : null,
    },
    {
      key: "loto_clear",
      ok: Number(lotoStat.active_loto) === 0,
      total: Number(lotoStat.active_loto),
      done: 0,
      blocker: Number(lotoStat.active_loto) > 0
        ? `${lotoStat.active_loto} active LOTO lock(s) still applied`
        : null,
    },
    {
      key: "mc_rfc",
      ok: !!mcRow?.accepted_at,
      total: 1,
      done: mcRow?.accepted_at ? 1 : 0,
      blocker: !mcRow?.accepted_at
        ? (mcRow?.signed_at ? "MC signed — awaiting employer acceptance" : "MC certificate not signed/accepted")
        : null,
    },
  ];

  const blockers = checks.filter((c) => !c.ok).map((c) => ({ key: c.key, reason: c.blocker }));
  return {
    subsystem: { id: sub.id, code: sub.code, name: sub.name, unitCode: sub.unit_code },
    ready: blockers.length === 0,
    checks,
    blockers,
  };
}

export async function compileSubsystemDossier(db, {
  projectId,
  subsystemId,
  revision = "0",
  userId = null,
  onBehalfOfUserId = null,
}) {
  const { rows: [sub] } = await db.query(
    `SELECT s.*, u.code AS unit_code FROM subsystem s LEFT JOIN unit u ON u.id = s.unit_id WHERE s.id = $1 AND s.project_id = $2`,
    [subsystemId, projectId],
  );
  if (!sub) throw notFound("subsystem");

  const [
    { rows: tags },
    { rows: lines },
    { rows: welds },
    { rows: testPacks },
    { rows: presPlans },
    { rows: punches },
    { rows: ncrs },
    { rows: mcRows },
    { rows: goldenWelds },
    { rows: blinds },
    { rows: cleaningPres },
    { rows: nonMetallicJoints },
  ] = await Promise.all([
    db.query(`SELECT id, tag_no, discipline, kind, description FROM tag WHERE project_id = $1 AND subsystem_id = $2 ORDER BY tag_no`, [projectId, subsystemId]),
    db.query(`SELECT id, line_no, piping_class, service, schedule, insulation FROM line WHERE project_id = $1 AND subsystem_id = $2 ORDER BY line_no`, [projectId, subsystemId]),
    db.query(
      `SELECT w.weld_no, w.weld_uid, w.weld_kind, w.shop_field, w.nps, l.line_no,
              e.welded_at, e.heat_no_a, e.heat_no_b, e.consumable_heat_no, e.wps_rev,
              f.is_welded, f.is_accepted
         FROM weld w
         JOIN line l ON l.id = w.line_id
         LEFT JOIN weld_execution e ON e.project_id = w.project_id AND e.weld_uid = w.weld_uid
         LEFT JOIN reporting.fact_weld f ON f.project_key = w.project_id AND f.weld_uid = w.weld_uid
        WHERE w.project_id = $1 AND l.subsystem_id = $2
        ORDER BY l.line_no, w.weld_no`,
      [projectId, subsystemId],
    ),
    db.query(
      `SELECT tp.pack_no, tp.medium, tp.stress_ratio,
              tr.tested_on, tr.required_barg, tr.achieved_barg, tr.hold_min, tr.verdict, tr.accepted_at
         FROM test_package tp
         LEFT JOIN test_record tr ON tr.package_id = tp.id
        WHERE tp.project_id = $1 AND tp.subsystem_id = $2
        ORDER BY tp.pack_no, tr.tested_on`,
      [projectId, subsystemId],
    ),
    db.query(
      `SELECT p.activity_code, p.title, p.interval_days, p.next_due_on, t.tag_no,
              (SELECT count(*)::int FROM preservation_record pr WHERE pr.plan_id = p.id) AS checks_done
         FROM preservation_plan p
         JOIN tag t ON t.id = p.tag_id
        WHERE p.project_id = $1 AND COALESCE(p.subsystem_id, t.subsystem_id) = $2
        ORDER BY t.tag_no, p.activity_code`,
      [projectId, subsystemId],
    ),
    db.query(`SELECT punch_no, category, status, description, raised_on, cleared_on, closed_on FROM punch_item WHERE project_id = $1 AND subsystem_id = $2 ORDER BY punch_no`, [projectId, subsystemId]),
    db.query(`SELECT ncr_no, severity, status, description, raised_on, closed_on FROM ncr WHERE project_id = $1 AND subsystem_id = $2 ORDER BY ncr_no`, [projectId, subsystemId]),
    db.query(`SELECT id, signed_at, accepted_at FROM mc_certificate WHERE project_id = $1 AND subsystem_id = $2`, [projectId, subsystemId]),
    db.query(`SELECT weld_uid, justification, travel_steps_completed, root_mt_pt_passed, final_rt_ut_passed, final_mt_pt_passed, status, accepted_at FROM golden_weld_record WHERE project_id = $1 AND subsystem_id = $2 ORDER BY created_at`, [projectId, subsystemId]),
    db.query(`SELECT tp.pack_no, b.blind_tag, b.kind, b.status, b.installed_on, b.removed_on FROM test_blind_item b JOIN test_package tp ON tp.id = b.package_id WHERE b.project_id = $1 AND tp.subsystem_id = $2 ORDER BY tp.pack_no, b.blind_tag`, [projectId, subsystemId]),
    db.query(`SELECT kind, disturbance_factor, target_plate_accepted, dew_point_c, blind_thickness_mm, verdict, inspected_on FROM line_cleaning_preservation WHERE project_id = $1 AND subsystem_id = $2 ORDER BY inspected_on`, [projectId, subsystemId]),
    db.query(`SELECT material_family, joint_id, attempt_no, barcol_hardness, hydro_achieved_barg, hydro_hold_hours, fusion_kind, datalogger_uri, double_bead_ok, v_notch_ok, destructive_test_kind, destructive_test_result, verdict, inspected_on FROM nonmetallic_joint_qc WHERE project_id = $1 AND subsystem_id = $2 ORDER BY joint_id, attempt_no`, [projectId, subsystemId]),
  ]);

  const sections = [
    { seqNo: 1, code: "01_INDEX", title: "فهرست تگ‌ها و خطوط ساب‌سیستم", data: { subsystem: sub.code, tags, lines }, count: tags.length + lines.length },
    { seqNo: 2, code: "02_WELD_NDT", title: "رجیستر جوش، شماره ذوب (MTC)، غیرفلزی و NDT", data: { welds, goldenWelds, nonMetallicJoints }, count: welds.length + goldenWelds.length + nonMetallicJoints.length },
    { seqNo: 3, code: "03_TEST_PACKS", title: "پکیج‌های تست فشار، لیست کورکن و بازبست", data: { testPacks, blinds }, count: testPacks.length + blinds.length },
    { seqNo: 4, code: "04_PRESERVATION", title: "حفاظت تجهیزات، بخارزنی و حفاظت نیتروژن", data: { presPlans, cleaningPres }, count: presPlans.length + cleaningPres.length },
    { seqNo: 5, code: "05_QUALITY", title: "فهرست بسته شدن پانچ‌ها و NCRها", data: { punches, ncrs }, count: punches.length + ncrs.length },
    { seqNo: 6, code: "06_COMPLETIONS", title: "گواهی‌های تکمیل مکانیکی (MC/RFC/RFSU)", data: { mc: mcRows }, count: mcRows.length },
  ].map((s) => ({
    ...s,
    sha256: sha256Hex(canonicalJson(s.data)),
  }));

  const dossierNo = `FQC-${sub.code}`;
  const manifest = {
    dossierNo,
    revision: String(revision),
    subsystemId,
    subsystemCode: sub.code,
    sections: sections.map((s) => ({ seqNo: s.seqNo, code: s.code, recordCount: s.count, sha256: s.sha256 })),
  };
  const manifestSha256 = sha256Hex(canonicalJson(manifest));
  const totalRecords = sections.reduce((a, s) => a + s.count, 0);

  return db.transaction(async () => {
    const { rows: [pkg] } = await db.query(
      `INSERT INTO dossier_package
         (project_id, subsystem_id, dossier_no, revision, status, manifest_sha256, section_count, record_count, compiled_by, compiled_at)
       VALUES ($1,$2,$3,$4,'sealed',$5,$6,$7,$8,now())
       ON CONFLICT (project_id, dossier_no, revision) DO UPDATE
         SET status = 'sealed', manifest_sha256 = EXCLUDED.manifest_sha256, section_count = EXCLUDED.section_count,
             record_count = EXCLUDED.record_count, compiled_by = EXCLUDED.compiled_by, compiled_at = now()
       RETURNING *`,
      [projectId, subsystemId, dossierNo, String(revision), manifestSha256, sections.length, totalRecords, userId],
    );

    await db.query(`DELETE FROM dossier_section WHERE dossier_id = $1`, [pkg.id]);
    for (const s of sections) {
      await db.query(
        `INSERT INTO dossier_section (project_id, dossier_id, seq_no, section_code, title, record_count, section_sha256, content_json)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
        [projectId, pkg.id, s.seqNo, s.code, s.title, s.count, s.sha256, JSON.stringify(s.data)],
      );
    }

    // Cryptographically seal the dossier cover with Ed25519 + QR verification code
    const att = await recordDigitalAttestation(db, {
      projectId,
      entityType: "dossier_package",
      entityId: pkg.id,
      documentLabel: `کتابچه نهایی کیفیت ${dossierNo} (Rev ${revision})`,
      payload: manifest,
      signerUserId: userId,
      onBehalfOfUserId,
      metadata: { subsystemCode: sub.code, sectionCount: sections.length, recordCount: totalRecords },
    });

    const { rows: [sealed] } = await db.query(
      `UPDATE dossier_package SET attestation_id = $2, verification_code = $3 WHERE id = $1 RETURNING *`,
      [pkg.id, att.id, att.verification_code],
    );

    await publishOutboxEvent(db, {
      projectId,
      eventType: "dossier.sealed",
      entityType: "dossier_package",
      entityId: sealed.id,
      payload: { dossierNo, revision: String(revision), verificationCode: att.verification_code, manifestSha256 },
      userId,
    });

    await logEvent(db, {
      projectId,
      section: "handover",
      entityType: "dossier_package",
      entityId: sealed.id,
      label: `Final QC Dossier ${dossierNo} Rev ${revision}`,
      action: "signed",
      to: "sealed",
      comment: `Ed25519 QR=${att.verification_code} SHA256=${manifestSha256.slice(0, 16)}`,
      userId,
    });

    return { package: sealed, sections, attestation: att, manifest };
  });
}

export async function listDossiers(db, { projectId }) {
  const { rows } = await db.query(
    `SELECT d.*, s.code AS subsystem_code, s.name AS subsystem_name,
            a.signature_alg AS algorithm, a.public_key_fp, a.signature_b64, a.attested_at AS signed_at,
            u.display_name AS signer_name, u2.display_name AS on_behalf_of_name
       FROM dossier_package d
       JOIN subsystem s ON s.id = d.subsystem_id
       LEFT JOIN digital_attestation a ON a.id = d.attestation_id
       LEFT JOIN app_user u ON u.id = COALESCE(a.signer_user_id, d.compiled_by)
       LEFT JOIN app_user u2 ON u2.id = a.on_behalf_of_user_id
      WHERE d.project_id = $1
      ORDER BY d.compiled_at DESC`,
    [projectId],
  );
  return rows;
}

export async function getDossierManifest(db, { projectId, dossierId }) {
  const { rows: [pkg] } = await db.query(
    `SELECT d.*, s.code AS subsystem_code, s.name AS subsystem_name,
            a.signature_alg AS algorithm, a.public_key_fp, a.signature_b64, a.payload_sha256, a.attested_at AS signed_at
       FROM dossier_package d
       JOIN subsystem s ON s.id = d.subsystem_id
       LEFT JOIN digital_attestation a ON a.id = d.attestation_id
      WHERE d.id = $1 AND d.project_id = $2`,
    [dossierId, projectId],
  );
  if (!pkg) throw notFound("dossier_package");
  const { rows: sections } = await db.query(
    `SELECT seq_no, section_code, title, record_count, section_sha256, content_json
       FROM dossier_section
      WHERE dossier_id = $1 AND project_id = $2
      ORDER BY seq_no ASC`,
    [dossierId, projectId],
  );
  return {
    filename: `${pkg.dossier_no}-Rev${pkg.revision}.json`,
    package: pkg,
    sections,
  };
}
