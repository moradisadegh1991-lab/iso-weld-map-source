/**
 * Native Engineering Importers Repository (PR-2.3).
 *
 * 1. `importPcfIsometric`: ingests native `.pcf` piping files directly into
 *    `line`, `document`, `extraction_run`, `spool`, and `weld` with zero OCR/LLM.
 * 2. `publishPidWithRevisionDelta`: ingests DEXPI XML or structured P&ID payloads
 *    into `tag`, `line`, and `instrument`, computing a non-destructive Revision Delta
 *    (added, modified, unchanged, missingFromNewRevision) without deleting history.
 */
import { createHash } from "node:crypto";
import { parsePcf } from "../../piping/pcf-parser.mjs";
import { runPcfGeometryChecks } from "../../piping/geometry-checks.mjs";
import { getPipingStandards } from "./piping-standards.mjs";
import { upsertFlangeJoint } from "./flanges.mjs";
import { parseDexpi } from "../../pid/dexpi-parser.mjs";
import { publishOutboxEvent } from "../../jobs/outbox.mjs";
import { logEvent } from "./log.mjs";
import { ISOMETRIC, isIsometricDoc, assertIsometricDocument } from "../run-scope.mjs";

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

/**
 * Match incoming parsed welds against a prior run's welds to preserve stable
 * `weld_uid` and `spool_no` across isometric revisions (PR-3.1 Repeatability).
 * Priority: 1) exact `uci`, 2) exact `(spool_no, weld_no)`, 3) 3D coord <= 2mm.
 */
function matchPreviousWelds(parsedWelds, prevWelds) {
  const usedPrev = new Set();
  const byUci = new Map();
  const bySpoolWeld = new Map();
  for (const pw of prevWelds) {
    if (pw.uci) byUci.set(String(pw.uci), pw);
    bySpoolWeld.set(`${pw.spool_no || ""}|${pw.weld_no}`, pw);
  }

  const resolved = [];
  const preserved = [];
  for (const w of parsedWelds) {
    let hit = null;
    if (w.uci && byUci.has(String(w.uci)) && !usedPrev.has(byUci.get(String(w.uci)).weld_uid)) {
      hit = byUci.get(String(w.uci));
    } else if (bySpoolWeld.has(`${w.spoolNo || ""}|${w.weldNo}`) && !usedPrev.has(bySpoolWeld.get(`${w.spoolNo || ""}|${w.weldNo}`).weld_uid)) {
      hit = bySpoolWeld.get(`${w.spoolNo || ""}|${w.weldNo}`);
    } else if (w.posE != null && w.posN != null && w.posEl != null) {
      hit = prevWelds.find((pw) =>
        !usedPrev.has(pw.weld_uid) &&
        pw.pos_e != null && pw.pos_n != null && pw.pos_el != null &&
        Math.abs(Number(pw.pos_e) - w.posE) <= 2 &&
        Math.abs(Number(pw.pos_n) - w.posN) <= 2 &&
        Math.abs(Number(pw.pos_el) - w.posEl) <= 2,
      ) || null;
    }

    if (hit) {
      usedPrev.add(hit.weld_uid);
      preserved.push({
        weldUid: hit.weld_uid,
        weldNo: hit.weld_no,
        spoolNo: hit.spool_no || w.spoolNo,
        uci: w.uci || hit.uci || null,
        matchBy: w.uci && hit.uci === w.uci ? "UCI" : (hit.weld_no === w.weldNo ? "SPOOL_WELD" : "COORD_3D"),
      });
      resolved.push({
        ...w,
        weldUid: hit.weld_uid,
        weldNo: hit.weld_no,
        spoolNo: hit.spool_no || w.spoolNo,
        uci: w.uci || hit.uci || null,
      });
    } else {
      resolved.push(w);
    }
  }
  return { resolvedWelds: resolved, preserved, matchedPrevUids: usedPrev };
}

/**
 * Deterministic read-only preview of a native `.pcf`/`.idf` isometric file with
 * previous-revision Diff and Rework Alarm detection (zero DB writes).
 */
export async function previewPcfWithRevisionDiff(db, {
  projectId,
  pcfText,
  docNo = null,
  revision = null,
}) {
  const parsed = parsePcf(pcfText);
  const lineNo = parsed.header.pipelineReference;
  const rev = String(revision ?? parsed.header.revision ?? "0");
  const resolvedDocNo = docNo || `ISO-${lineNo}`;

  // Look up latest existing isometric run for this doc_no or line_no (run-scope guarded!)
  const { rows: [prevRun] } = await db.query(
    `SELECT r.id, d.doc_no, d.revision, r.model_name, r.pass_name
       FROM extraction_run r
       JOIN document d ON d.id = r.document_id AND d.project_id = r.project_id
       LEFT JOIN line l ON l.id = r.line_id
      WHERE r.project_id = $1
        AND ${isIsometricDoc("d")}
        AND (d.doc_no = $2 OR l.line_no = $3)
      ORDER BY (r.status = 'approved') DESC, r.created_at DESC
      LIMIT 1`,
    [projectId, resolvedDocNo, lineNo],
  );

  let diff = {
    addedWelds: parsed.welds.map((w) => w.weldNo),
    removedWelds: [],
    unchangedWelds: [],
    addedSpools: parsed.spools.map((s) => s.spoolNo),
    removedSpools: [],
    reworkAlarms: [],
  };

  if (prevRun) {
    const [{ rows: prevWelds }, { rows: prevSpools }] = await Promise.all([
      db.query(
        `SELECT w.weld_uid, w.weld_no, w.uci, w.shop_field, w.pos_e, w.pos_n, w.pos_el, s.spool_no,
                (e.weld_uid IS NOT NULL) AS is_welded,
                EXISTS (SELECT 1 FROM ndt_record nr WHERE nr.project_id = w.project_id AND nr.weld_uid = w.weld_uid) AS has_ndt
           FROM weld w
           LEFT JOIN spool s ON s.id = w.spool_id
           LEFT JOIN weld_execution e ON e.project_id = w.project_id AND e.weld_uid = w.weld_uid
          WHERE w.project_id = $1 AND w.extraction_run_id = $2`,
        [projectId, prevRun.id],
      ),
      db.query(`SELECT spool_no FROM spool WHERE project_id = $1 AND extraction_run_id = $2`, [projectId, prevRun.id]),
    ]);

    const { resolvedWelds, preserved, matchedPrevUids } = matchPreviousWelds(parsed.welds, prevWelds);
    parsed.welds = resolvedWelds;

    const nextSpoolNos = new Set(parsed.spools.map((s) => s.spoolNo));
    const prevSpoolNos = new Set(prevSpools.map((s) => s.spool_no));

    const addedWelds = resolvedWelds.filter((w) => !matchedPrevUids.has(w.weldUid)).map((w) => w.weldNo);
    const unchangedWelds = preserved.map((p) => p.weldNo);
    const removedWelds = prevWelds.filter((w) => !matchedPrevUids.has(w.weld_uid));
    const reworkAlarms = removedWelds
      .filter((w) => w.is_welded || w.has_ndt)
      .map((w) => ({
        weldNo: w.weld_no,
        weldUid: w.weld_uid,
        isWelded: !!w.is_welded,
        hasNdt: !!w.has_ndt,
        reason: w.has_ndt ? "Removed weld already has NDT records" : "Removed weld is already welded in shop/field",
      }));

    diff = {
      addedWelds,
      removedWelds: removedWelds.map((w) => w.weld_no),
      unchangedWelds,
      preservedWelds: preserved,
      addedSpools: [...nextSpoolNos].filter((s) => !prevSpoolNos.has(s)),
      removedSpools: [...prevSpoolNos].filter((s) => !nextSpoolNos.has(s)),
      reworkAlarms,
    };
  }

  const { standards } = await getPipingStandards(db, { projectId });
  const geometryChecks = runPcfGeometryChecks(parsed, { standards });

  return {
    dryRun: true,
    extractionSource: "Native PCF/IDF",
    docNo: resolvedDocNo,
    revision: rev,
    header: parsed.header,
    spools: parsed.spools,
    welds: parsed.welds,
    flanges: parsed.flanges || [],
    bom: parsed.bom,
    geometryChecks,
    previousRevision: prevRun ? { runId: prevRun.id, docNo: prevRun.doc_no, revision: prevRun.revision, source: prevRun.model_name } : null,
    diff,
  };
}

/**
 * List recent Native PCF/IDF isometric imports for audit & traceability.
 */
export async function listPcfImports(db, { projectId }) {
  const { rows } = await db.query(
    `SELECT r.id AS run_id, d.id AS document_id, d.doc_no, d.revision, r.status,
            r.model_name, r.pass_name, r.created_at, l.line_no, l.piping_class,
            (SELECT count(*)::int FROM spool s WHERE s.extraction_run_id = r.id) AS spool_count,
            (SELECT count(*)::int FROM weld w WHERE w.extraction_run_id = r.id) AS weld_count
       FROM extraction_run r
       JOIN document d ON d.id = r.document_id AND d.project_id = r.project_id
       LEFT JOIN line l ON l.id = r.line_id
      WHERE r.project_id = $1
        AND ${isIsometricDoc("d")}
        AND r.model_name = 'native-pcf-parser'
      ORDER BY r.created_at DESC
      LIMIT 40`,
    [projectId],
  );
  return rows.map((r) => ({ ...r, extractionSource: "Native PCF/IDF" }));
}

/**
 * Import a native `.pcf` isometric file directly into the piping database registers.
 */
export async function importPcfIsometric(db, {
  projectId,
  pcfText,
  docNo = null,
  revision = null,
  subsystemId = null,
  approve = true,
  userId = null,
}) {
  const parsed = parsePcf(pcfText);
  const lineNo = parsed.header.pipelineReference;
  const rev = String(revision ?? parsed.header.revision ?? "0");
  const resolvedDocNo = docNo || `ISO-${lineNo}`;
  const hash = sha256(pcfText);

  return db.transaction(async () => {
    const { rows: [line] } = await db.query(
      `INSERT INTO line (project_id, line_no, piping_class, service, insulation, subsystem_id)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (project_id, line_no) DO UPDATE
         SET piping_class = COALESCE(EXCLUDED.piping_class, line.piping_class),
             service = COALESCE(EXCLUDED.service, line.service),
             insulation = COALESCE(EXCLUDED.insulation, line.insulation),
             subsystem_id = COALESCE(EXCLUDED.subsystem_id, line.subsystem_id)
       RETURNING *`,
      [projectId, lineNo, parsed.header.pipingSpec, parsed.header.service, parsed.header.insulation, subsystemId || null],
    );

    const { rows: [doc] } = await db.query(
      `INSERT INTO document (project_id, doc_no, revision, sheet_no, file_sha256, storage_uri, subsystem_id, doc_type)
       VALUES ($1,$2,$3,'1/1',$4,$5,$6,$7)
       ON CONFLICT (project_id, doc_no, revision, sheet_no) DO UPDATE
         SET file_sha256 = EXCLUDED.file_sha256, storage_uri = EXCLUDED.storage_uri
       RETURNING *`,
      [projectId, resolvedDocNo, rev, hash, `native://pcf/${resolvedDocNo}-R${rev}.pcf`, subsystemId || null, ISOMETRIC],
    );
    await assertIsometricDocument(db, { projectId, documentId: doc.id });

    // PR-3.1 Repeatability: preserve prior weld_uid & spool_no on untouched joints across revisions
    const { rows: [prevRun] } = await db.query(
      `SELECT r.id
         FROM extraction_run r
         JOIN document d ON d.id = r.document_id AND d.project_id = r.project_id
        WHERE r.project_id = $1
          AND ${isIsometricDoc("d")}
          AND (d.doc_no = $2 OR r.line_id = $3)
        ORDER BY (r.status = 'approved') DESC, r.created_at DESC
        LIMIT 1`,
      [projectId, resolvedDocNo, line.id],
    );
    let preservedWelds = [];
    if (prevRun) {
      const { rows: prevWelds } = await db.query(
        `SELECT w.weld_uid, w.weld_no, w.uci, w.pos_e, w.pos_n, w.pos_el, s.spool_no
           FROM weld w
           LEFT JOIN spool s ON s.id = w.spool_id
          WHERE w.project_id = $1 AND w.extraction_run_id = $2`,
        [projectId, prevRun.id],
      );
      const matched = matchPreviousWelds(parsed.welds, prevWelds);
      parsed.welds = matched.resolvedWelds;
      preservedWelds = matched.preserved;
    }

    const { standards } = await getPipingStandards(db, { projectId });
    const geometryChecks = runPcfGeometryChecks(parsed, { standards });

    const payload = {
      source: "native-pcf",
      header: parsed.header,
      bom: parsed.bom,
      spools: parsed.spools,
      welds: parsed.welds,
      flanges: parsed.flanges || [],
      preservedWelds,
      geometryChecks,
    };
    const isApproved = Boolean(approve && userId);
    const { rows: [run] } = await db.query(
      `INSERT INTO extraction_run
         (project_id, document_id, line_id, model_name, model_version, pass_name, payload,
          status, approved_by, approved_at, approved_sha256, created_by)
       VALUES ($1,$2,$3,'native-pcf-parser','1.0','deterministic-pcf',$4::jsonb,$5,$6,$7,$8,$9)
       RETURNING *`,
      [
        projectId, doc.id, line.id, JSON.stringify(payload),
        isApproved ? "approved" : "extracted",
        isApproved ? userId : null,
        isApproved ? new Date().toISOString() : null,
        isApproved ? sha256(JSON.stringify(payload)) : null,
        userId,
      ],
    );

    const spoolIdByNo = new Map();
    for (const sp of parsed.spools) {
      const { rows: [sRow] } = await db.query(
        `INSERT INTO spool (project_id, extraction_run_id, line_id, spool_no, length_mm, nps_max)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [projectId, run.id, line.id, sp.spoolNo, sp.lengthMm, sp.npsMax || null],
      );
      spoolIdByNo.set(sp.spoolNo, sRow.id);
    }

    const insertedWelds = [];
    for (const w of parsed.welds) {
      const { rows: [wRow] } = await db.query(
        `INSERT INTO weld
           (project_id, extraction_run_id, document_id, line_id, spool_id, weld_uid, weld_no,
            weld_kind, shop_field, nps, pos_e, pos_n, pos_el,
            uci, continuation_ref, socket_gap_mm, seam_rotation_deg, field_trim_mm)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
         RETURNING *`,
        [
          projectId, run.id, doc.id, line.id, spoolIdByNo.get(w.spoolNo) || null,
          w.weldUid, w.weldNo, w.weldKind, w.shopField, w.nps, w.posE, w.posN, w.posEl,
          w.uci || null, w.continuationRef || null, w.socketGapMm ?? null,
          w.seamRotationDeg ?? null, w.fieldTrimMm ?? null,
        ],
      );
      insertedWelds.push(wRow);
    }

    // Auto-seed PCC-1 flange register entries from PCF FLANGE components (PR-3.3)
    const registeredFlanges = [];
    for (const fl of parsed.flanges || []) {
      const fType = fl.flangeType === "FLANGE-BLIND" ? "BLIND" : /SO/i.test(String(fl.skey || "")) ? "SO" : "WN";
      const fj = await upsertFlangeJoint(db, {
        projectId,
        flangeJointId: fl.flangeTag,
        lineId: line.id,
        spoolId: spoolIdByNo.get(fl.spoolNo) || null,
        subsystemId: subsystemId || null,
        flangeClass: parsed.header.pipingSpec || "150#",
        nps: fl.nps || null,
        flangeType: fType,
        userId,
      });
      registeredFlanges.push(fj);
    }

    await publishOutboxEvent(db, {
      projectId,
      eventType: "iso.pcf_imported",
      entityType: "extraction_run",
      entityId: run.id,
      payload: { docNo: resolvedDocNo, revision: rev, lineNo, spoolCount: parsed.spools.length, weldCount: insertedWelds.length, bomCount: parsed.bom.length },
      userId,
    });

    await logEvent(db, {
      projectId,
      section: "piping",
      entityType: "extraction_run",
      entityId: run.id,
      label: `Native PCF/IDF: ${resolvedDocNo} Rev ${rev}`,
      action: "imported",
      comment: `Line=${lineNo}, Spools=${parsed.spools.length}, Welds=${insertedWelds.length}, Source=Native PCF/IDF`,
      userId,
    });

    return {
      extractionSource: "Native PCF/IDF",
      document: doc,
      line,
      extractionRun: run,
      preservedWelds,
      geometryChecks,
      flanges: parsed.flanges || [],
      spools: parsed.spools,
      welds: insertedWelds,
      bom: parsed.bom,
    };
  });
}

/**
 * Deterministic read-only preview of DEXPI XML / P&ID payload showing added,
 * modified, unchanged, missing records AND clashing tag/class warnings (zero DB writes).
 */
export async function previewDexpiDelta(db, {
  projectId,
  dexpiXml = null,
  payload = null,
}) {
  const parsed = dexpiXml ? parseDexpi(dexpiXml) : {
    docNo: payload?.docNo || "PID-PUB",
    revision: payload?.revision || "0",
    equipment: payload?.equipment || [],
    lines: payload?.lines || [],
    instruments: payload?.instruments || [],
  };

  const [{ rows: prevTags }, { rows: prevLines }, { rows: prevInsts }] = await Promise.all([
    db.query(`SELECT id, tag_no, discipline, kind, description FROM tag WHERE project_id = $1`, [projectId]),
    db.query(`SELECT id, line_no, piping_class, service, insulation FROM line WHERE project_id = $1`, [projectId]),
    db.query(`SELECT id, tag_no, service, loop_no FROM instrument WHERE project_id = $1`, [projectId]),
  ]);

  const prevTagMap = new Map(prevTags.map((t) => [t.tag_no.toUpperCase(), t]));
  const prevLineMap = new Map(prevLines.map((l) => [l.line_no.toUpperCase(), l]));
  const prevInstMap = new Map(prevInsts.map((i) => [i.tag_no.toUpperCase(), i]));

  const clashes = [];
  const previewDelta = {
    docNo: parsed.docNo,
    revision: parsed.revision,
    equipment: { added: [], modified: [], unchanged: [], missingFromNewRevision: [] },
    lines: { added: [], modified: [], unchanged: [], missingFromNewRevision: [] },
    instruments: { added: [], modified: [], unchanged: [], missingFromNewRevision: [] },
  };

  const seenEq = new Set();
  for (const eq of parsed.equipment) {
    const key = eq.tagNo.toUpperCase();
    if (seenEq.has(key)) {
      clashes.push({ severity: "warn", kind: "duplicate_tag", tag: key, message: `Duplicate equipment tag ${key} inside DEXPI file` });
      continue;
    }
    seenEq.add(key);
    const prev = prevTagMap.get(key);
    if (!prev) {
      previewDelta.equipment.added.push(key);
    } else {
      if (eq.kind && prev.kind && eq.kind !== prev.kind) {
        clashes.push({ severity: "warn", kind: "kind_clash", tag: key, message: `Tag ${key}: class changes from ${prev.kind} to ${eq.kind}` });
      }
      const changed = (eq.kind && eq.kind !== prev.kind) || (eq.description && eq.description !== prev.description);
      if (changed) previewDelta.equipment.modified.push({ tagNo: key, from: prev.description || prev.kind, to: eq.description || eq.kind });
      else previewDelta.equipment.unchanged.push(key);
    }
  }
  for (const prev of prevTags) {
    if (!seenEq.has(prev.tag_no.toUpperCase())) previewDelta.equipment.missingFromNewRevision.push(prev.tag_no);
  }

  const seenLines = new Set();
  for (const ln of parsed.lines) {
    const key = ln.lineNo.toUpperCase();
    if (seenLines.has(key)) {
      clashes.push({ severity: "warn", kind: "duplicate_line", tag: key, message: `Duplicate line ${key} inside DEXPI file` });
      continue;
    }
    seenLines.add(key);
    const prev = prevLineMap.get(key);
    if (!prev) {
      previewDelta.lines.added.push(key);
    } else {
      if (ln.pipingClass && prev.piping_class && ln.pipingClass !== prev.piping_class) {
        clashes.push({ severity: "bad", kind: "class_clash", tag: key, message: `Line ${key}: piping class conflict (${prev.piping_class} -> ${ln.pipingClass})` });
      }
      const changed = (ln.pipingClass && ln.pipingClass !== prev.piping_class)
        || (ln.service && ln.service !== prev.service)
        || (ln.insulation && ln.insulation !== prev.insulation);
      if (changed) previewDelta.lines.modified.push({ lineNo: key, fromClass: prev.piping_class, toClass: ln.pipingClass });
      else previewDelta.lines.unchanged.push(key);
    }
  }
  for (const prev of prevLines) {
    if (!seenLines.has(prev.line_no.toUpperCase())) previewDelta.lines.missingFromNewRevision.push(prev.line_no);
  }

  const allKnownEq = new Set([...prevTagMap.keys(), ...seenEq]);
  const seenInst = new Set();
  for (const ins of parsed.instruments) {
    const key = ins.tagNo.toUpperCase();
    if (seenInst.has(key)) {
      clashes.push({ severity: "warn", kind: "duplicate_instrument", tag: key, message: `Duplicate instrument tag ${key} inside DEXPI file` });
      continue;
    }
    seenInst.add(key);
    if (ins.eqTagNo && !allKnownEq.has(ins.eqTagNo.toUpperCase())) {
      clashes.push({ severity: "warn", kind: "missing_equipment_ref", tag: key, message: `Instrument ${key} references unknown equipment tag ${ins.eqTagNo}` });
    }
    const prev = prevInstMap.get(key);
    if (!prev) {
      previewDelta.instruments.added.push(key);
    } else {
      const changed = (ins.service && ins.service !== prev.service) || (ins.loopNo && ins.loopNo !== prev.loop_no);
      if (changed) previewDelta.instruments.modified.push({ tagNo: key, fromService: prev.service, toService: ins.service });
      else previewDelta.instruments.unchanged.push(key);
    }
  }
  for (const prev of prevInsts) {
    if (!seenInst.has(prev.tag_no.toUpperCase())) previewDelta.instruments.missingFromNewRevision.push(prev.tag_no);
  }

  return {
    dryRun: true,
    extractionSource: "Native DEXPI",
    docNo: parsed.docNo,
    revision: parsed.revision,
    counts: {
      equipment: parsed.equipment.length,
      lines: parsed.lines.length,
      instruments: parsed.instruments.length,
      clashes: clashes.length,
    },
    previewDelta,
    clashes,
  };
}

export async function listDexpiHistory(db, { projectId }) {
  const { rows } = await db.query(
    `SELECT e.id, e.entity_label AS label, e.comment, e.at AS created_at, u.display_name AS actor_name
       FROM workflow_event e
       LEFT JOIN app_user u ON u.id = e.user_id
      WHERE e.project_id = $1
        AND e.section = 'documents'
        AND e.entity_type = 'pid_revision'
      ORDER BY e.at DESC
      LIMIT 30`,
    [projectId],
  );
  return rows.map((r) => ({ ...r, extractionSource: "Native DEXPI" }));
}

/**
 * Publish DEXPI XML or structured P&ID extraction into `tag`, `line`, and `instrument`
 * with a non-destructive Revision Delta report (never deletes prior records).
 */
export async function publishPidWithRevisionDelta(db, {
  projectId,
  dexpiXml = null,
  payload = null,
  subsystemId = null,
  userId = null,
}) {
  const parsed = dexpiXml ? parseDexpi(dexpiXml) : {
    docNo: payload?.docNo || "PID-PUB",
    revision: payload?.revision || "0",
    equipment: payload?.equipment || [],
    lines: payload?.lines || [],
    instruments: payload?.instruments || [],
  };

  const delta = {
    docNo: parsed.docNo,
    revision: parsed.revision,
    equipment: { added: [], modified: [], unchanged: [], missingFromNewRevision: [] },
    lines: { added: [], modified: [], unchanged: [], missingFromNewRevision: [] },
    instruments: { added: [], modified: [], unchanged: [], missingFromNewRevision: [] },
  };

  return db.transaction(async () => {
    // 1. Equipment -> tag
    const { rows: prevTags } = await db.query(
      `SELECT id, tag_no, kind, description, subsystem_id FROM tag WHERE project_id = $1`,
      [projectId],
    );
    const prevTagMap = new Map(prevTags.map((t) => [t.tag_no.toUpperCase(), t]));
    const seenTags = new Set();

    for (const eq of parsed.equipment) {
      const key = eq.tagNo.toUpperCase();
      seenTags.add(key);
      const prev = prevTagMap.get(key);
      if (!prev) {
        await db.query(
          `INSERT INTO tag (project_id, subsystem_id, tag_no, discipline, kind, description)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [projectId, subsystemId || null, key, eq.discipline || "equipment", eq.kind || null, eq.description || null],
        );
        delta.equipment.added.push(key);
      } else {
        const changed = (eq.kind && eq.kind !== prev.kind) || (eq.description && eq.description !== prev.description);
        if (changed) {
          await db.query(
            `UPDATE tag SET kind = COALESCE($3, kind), description = COALESCE($4, description),
                            subsystem_id = COALESCE($5, subsystem_id)
              WHERE id = $1 AND project_id = $2`,
            [prev.id, projectId, eq.kind || null, eq.description || null, subsystemId || null],
          );
          delta.equipment.modified.push({ tagNo: key, from: prev.description, to: eq.description });
        } else {
          delta.equipment.unchanged.push(key);
        }
      }
    }
    for (const prev of prevTags) {
      if (!seenTags.has(prev.tag_no.toUpperCase())) {
        delta.equipment.missingFromNewRevision.push(prev.tag_no);
      }
    }

    // Reload tags map for instrument eq_tag_id linking
    const { rows: allTags } = await db.query(`SELECT id, tag_no FROM tag WHERE project_id = $1`, [projectId]);
    const tagIdByNo = new Map(allTags.map((t) => [t.tag_no.toUpperCase(), t.id]));

    // 2. Lines -> line
    const { rows: prevLines } = await db.query(
      `SELECT id, line_no, piping_class, service, schedule, insulation FROM line WHERE project_id = $1`,
      [projectId],
    );
    const prevLineMap = new Map(prevLines.map((l) => [l.line_no.toUpperCase(), l]));
    const seenLines = new Set();

    for (const ln of parsed.lines) {
      const key = ln.lineNo.toUpperCase();
      seenLines.add(key);
      const prev = prevLineMap.get(key);
      if (!prev) {
        await db.query(
          `INSERT INTO line (project_id, subsystem_id, line_no, piping_class, service, schedule, insulation)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [projectId, subsystemId || null, key, ln.pipingClass || null, ln.service || null, ln.schedule || null, ln.insulation || null],
        );
        delta.lines.added.push(key);
      } else {
        const changed = (ln.pipingClass && ln.pipingClass !== prev.piping_class)
          || (ln.service && ln.service !== prev.service)
          || (ln.insulation && ln.insulation !== prev.insulation);
        if (changed) {
          await db.query(
            `UPDATE line SET piping_class = COALESCE($3, piping_class), service = COALESCE($4, service),
                             schedule = COALESCE($5, schedule), insulation = COALESCE($6, insulation)
              WHERE id = $1 AND project_id = $2`,
            [prev.id, projectId, ln.pipingClass || null, ln.service || null, ln.schedule || null, ln.insulation || null],
          );
          delta.lines.modified.push({ lineNo: key, fromClass: prev.piping_class, toClass: ln.pipingClass });
        } else {
          delta.lines.unchanged.push(key);
        }
      }
    }
    for (const prev of prevLines) {
      if (!seenLines.has(prev.line_no.toUpperCase())) {
        delta.lines.missingFromNewRevision.push(prev.line_no);
      }
    }

    // 3. Instruments -> instrument
    const { rows: prevInsts } = await db.query(
      `SELECT id, tag_no, service, type_text, category, loop_no FROM instrument WHERE project_id = $1`,
      [projectId],
    );
    const prevInstMap = new Map(prevInsts.map((i) => [i.tag_no.toUpperCase(), i]));
    const seenInsts = new Set();

    for (const ins of parsed.instruments) {
      const key = ins.tagNo.toUpperCase();
      seenInsts.add(key);
      const eqTagId = ins.eqTagNo ? (tagIdByNo.get(ins.eqTagNo.toUpperCase()) || null) : null;
      const prev = prevInstMap.get(key);
      if (!prev) {
        await db.query(
          `INSERT INTO instrument
             (project_id, tag_no, service, type_text, category, loop_no, eq_tag_id, subsystem_id, range_lo, range_hi, range_unit)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [projectId, key, ins.service || null, ins.typeText || null, ins.category || null, ins.loopNo || null,
           eqTagId, subsystemId || null, ins.rangeLo ?? null, ins.rangeHi ?? null, ins.rangeUnit || null],
        );
        delta.instruments.added.push(key);
      } else {
        const changed = (ins.service && ins.service !== prev.service) || (ins.loopNo && ins.loopNo !== prev.loop_no);
        if (changed) {
          await db.query(
            `UPDATE instrument SET service = COALESCE($3, service), loop_no = COALESCE($4, loop_no),
                                   eq_tag_id = COALESCE($5, eq_tag_id)
              WHERE id = $1 AND project_id = $2`,
            [prev.id, projectId, ins.service || null, ins.loopNo || null, eqTagId],
          );
          delta.instruments.modified.push({ tagNo: key, fromService: prev.service, toService: ins.service });
        } else {
          delta.instruments.unchanged.push(key);
        }
      }
    }
    for (const prev of prevInsts) {
      if (!seenInsts.has(prev.tag_no.toUpperCase())) {
        delta.instruments.missingFromNewRevision.push(prev.tag_no);
      }
    }

    await publishOutboxEvent(db, {
      projectId,
      eventType: "pid.published",
      entityType: "pid_revision",
      entityId: subsystemId || projectId,
      payload: {
        docNo: parsed.docNo,
        revision: parsed.revision,
        addedTotal: delta.equipment.added.length + delta.lines.added.length + delta.instruments.added.length,
        modifiedTotal: delta.equipment.modified.length + delta.lines.modified.length + delta.instruments.modified.length,
      },
      userId,
    });

    await logEvent(db, {
      projectId,
      section: "documents",
      entityType: "pid_revision",
      entityId: subsystemId || null,
      label: `Native DEXPI: ${parsed.docNo} Rev ${parsed.revision}`,
      action: "imported",
      comment: `Equipment=${parsed.equipment.length}, Lines=${parsed.lines.length}, Instruments=${parsed.instruments.length}, Source=Native DEXPI`,
      userId,
    });

    return { ok: true, extractionSource: "Native DEXPI", revisionDelta: delta };
  });
}
