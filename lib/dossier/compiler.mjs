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

const notFound = (w) => Object.assign(new Error(`${w} not found`), { status: 404 });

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
  ]);

  const sections = [
    { seqNo: 1, code: "01_INDEX", title: "فهرست تگ‌ها و خطوط ساب‌سیستم", data: { subsystem: sub.code, tags, lines }, count: tags.length + lines.length },
    { seqNo: 2, code: "02_WELD_NDT", title: "رجیستر جوش، شماره ذوب (MTC) و NDT", data: { welds }, count: welds.length },
    { seqNo: 3, code: "03_TEST_PACKS", title: "پکیج‌های تست فشار و تاییدیه‌ها", data: { testPacks }, count: testPacks.length },
    { seqNo: 4, code: "04_PRESERVATION", title: "گزارش حفاظت تجهیزات (Preservation)", data: { presPlans }, count: presPlans.length },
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

    return { package: sealed, sections, attestation: att, manifest };
  });
}

export async function listDossiers(db, { projectId }) {
  const { rows } = await db.query(
    `SELECT d.*, s.code AS subsystem_code, s.name AS subsystem_name
       FROM dossier_package d
       JOIN subsystem s ON s.id = d.subsystem_id
      WHERE d.project_id = $1
      ORDER BY d.compiled_at DESC`,
    [projectId],
  );
  return rows;
}
