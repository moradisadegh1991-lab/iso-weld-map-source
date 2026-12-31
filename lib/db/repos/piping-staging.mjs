/**
 * Mandatory Supervisory Engineer HITL Staging Gate Repository (`lib/db/repos/piping-staging.mjs`).
 *
 * Architectural Guarantee:
 *   Raw AI / OCR isometric outputs NEVER write directly into production `weld`, `spool`,
 *   `spool_material`, `iso_bom_row`, or `bom_allocation` tables.
 *   Every extraction enters `piping_extraction_staging` (`STAGING_DRAFT` -> `IN_REVIEW`),
 *   where edits via `FormDialog` (`MarkForm`, `BomForm`, `CutForm`) are logged field-by-field
 *   to Append-Only `piping_staging_edit_audit` and recomputed live against all 4 deterministic
 *   gates + Cauchy IRLS.
 *   Only an authorized Supervisory Engineer (`ACTIONS.APPROVE_REGISTER`) can invoke
 *   `promoteStagingAtomically`, which locks the row (`FOR UPDATE`), verifies optimistic
 *   `version` + deterministic gates, atomically creates & approves the production register,
 *   attaches an Ed25519 SHA-256 attestation, and enqueues `iso.staging.promoted` to `domain_outbox`.
 */
import { createHash } from "node:crypto";
import { modelFor } from "../../register/weld-list.mjs";
import { buildReconciliationReport } from "../../piping/bom-reconciliation.mjs";
import { solveIrls3D } from "../../piping/solver-3d-irls.mjs";
import { diffPayload } from "../../review/payload-diff.mjs";
import { diffRegisters } from "../../register/diff.mjs";
import { fromDb, fromEngine } from "../../register/normalize.mjs";
import { signCanonicalPayload } from "../../security/attestation.mjs";
import { publishOutboxEvent } from "../../jobs/outbox.mjs";
import { registerDocument, supersedePrevious } from "./documents.mjs";
import { createRun, getRegister, latestRunForDrawing } from "./runs.mjs";
import { approvedRunFor } from "./review.mjs";
import { lineForRegister, tieInRefsOf } from "./spine.mjs";
import { fillLineList } from "./line-list.mjs";
import { persistRegister, prepareSheetPayload, lockDocument, recordMarkWarnings } from "./register-persistence.mjs";
import { assertIsometricDocument } from "../run-scope.mjs";

const err = (msg, status, code, details = null) =>
  Object.assign(new Error(msg), { status, code, ...(details ? { details } : {}) });

/**
 * Recompute deterministic engineering model, 4-gate Reconciliation Report, and Cauchy IRLS
 * residuals from any staging payload. Purely deterministic (zero LLM).
 */
export function evaluateStagingPayload(payload, { strictBom = true, cauchyScaleMm = 5.0, residualThresholdMm = 5.0 } = {}) {
  const safePayload = payload && typeof payload === "object" ? payload : {};
  const model = modelFor(safePayload, { strictBom });
  const reconciliationReport = model.problems
    ? {
        allPassed: false,
        needsAutoRepair: true,
        gates: [
          {
            key: "weld_list_validation",
            label: "اعتبارسنجی فهرست جوش",
            ok: false,
            status: "warn",
            detail: model.error || "ردیف‌های فهرست جوش ناقص یا نامعتبرند",
          },
        ],
        items: [],
        summary: { fittingItemsTotal: 0, fittingItemsMatched: 0, weldCount: 0, spoolCount: 0, pipeLengthM: 0 },
        repairFeedbackLines: [model.error || "Invalid weld list"],
      }
    : buildReconciliationReport(safePayload, model);

  let irlsReport = { executed: false, maxResidualMm: 0, outlierCount: 0, outliers: [], needsTier3Escalation: false };
  const nodes = Array.isArray(safePayload.nodes) ? safePayload.nodes : [];
  const edges = Array.isArray(safePayload.edges) ? safePayload.edges : [];
  if (nodes.length >= 2 && edges.length >= 1) {
    try {
      const irlsNodes = nodes.map((n, i) => ({
        id: String(n.id || `N${i}`),
        E: Number(n.E),
        N: Number(n.N),
        EL: Number(n.EL),
        fixed: n.type === "tie-in" || i === 0 || i === nodes.length - 1,
      })).filter((n) => Number.isFinite(n.E) && Number.isFinite(n.N) && Number.isFinite(n.EL));

      const nodeById = new Map(irlsNodes.map((n) => [n.id, n]));
      const irlsEdges = edges
        .map((e, i) => {
          const a = nodeById.get(String(e.from));
          const b = nodeById.get(String(e.to));
          const ocrLen = Number(e.printedLengthMm ?? e.lengthMm);
          if (!a || !b || !Number.isFinite(ocrLen) || ocrLen <= 0) return null;
          const dE = b.E - a.E, dN = b.N - a.N, dEL = b.EL - a.EL;
          const dist = Math.hypot(dE, dN, dEL);
          if (!(dist > 1e-6)) return null;
          return {
            id: String(e.id || `${e.from}->${e.to}#${i}`),
            from: a.id,
            to: b.id,
            vec3: [dE / dist, dN / dist, dEL / dist],
            ocrLengthMm: ocrLen,
          };
        })
        .filter(Boolean);

      if (irlsNodes.length >= 2 && irlsEdges.length >= 1) {
        const solved = solveIrls3D({ nodes: irlsNodes, edges: irlsEdges }, { cauchyScaleMm, residualThresholdMm });
        const maxResidualMm = solved.edges.reduce((m, e) => Math.max(m, Math.abs(Number(e.residualMm) || 0)), 0);
        const outliers = (solved.outlierEdges || solved.tier3Rois || []).map((o) => ({
          edgeId: o.id || o.edgeId,
          ocrLengthMm: o.ocrLengthMm,
          solvedLengthMm: o.solvedLengthMm ?? o.expectedLengthMm,
          residualMm: o.residualMm,
        }));
        irlsReport = {
          executed: true,
          converged: Boolean(solved.converged),
          iterations: solved.iterations,
          maxResidualMm: Math.round(maxResidualMm * 100) / 100,
          outlierCount: outliers.length,
          outliers: outliers.slice(0, 20),
          needsTier3Escalation: Boolean(solved.needsTier3Escalation),
        };
      }
    } catch {
      /* non-fatal: coordinate closure gate still reports geometry faults */
    }
  }

  return { model, reconciliationReport, irlsReport };
}

/**
 * HARD STAGING GATE GUARD (proved via revert-and-fail test per CLAUDE.md).
 *
 * Refuses promotion to production DB whenever:
 *   - staging row is not in STAGING_DRAFT / IN_REVIEW (already PROMOTED or REJECTED)
 *   - docNo or revision is missing
 *   - deterministic engine (`buildModel` / `modelFor`) reported an error or row problems
 *   - zero welds were produced
 *   - Gate 1 (BOM fitting count match) or Gate 3 (3D coordinate closure) failed
 *   - Gate 2 (MTO pipe length) or Gate 4 (CL/spool) failed WITHOUT an explicit written
 *     Supervisory Engineer `overrideJustification` (min 8 chars)
 */
export function assertStagingPromotionAllowed({
  staging,
  model,
  reconciliationReport,
  overrideJustification = "",
}) {
  if (!staging) throw err("رکورد پیش‌نویس یافت نشد.", 404, "STAGING_NOT_FOUND");
  if (staging.status === "PROMOTED") {
    throw err("این پیش‌نویس قبلاً تأیید و به دیتابیس تولید منتقل شده است.", 409, "STAGING_ALREADY_PROMOTED");
  }
  if (staging.status === "REJECTED") {
    throw err("این پیش‌نویس رد شده است و قابل انتقال به تولید نیست.", 409, "STAGING_REJECTED");
  }

  const docNo = String(staging.payload?.meta?.drawingNo || staging.doc_no || "").trim();
  const revision = String(staging.payload?.meta?.rev || staging.revision || "").trim();
  if (!docNo || !revision) {
    throw err("شماره نقشه (drawingNo) و رویژن (rev) پیش از انتقال به تولید الزامی است.", 422, "STAGING_GATE_MISSING_META");
  }

  if (model?.error || model?.problems?.length) {
    throw err(
      `موتور قطعی خطای هندسی/رجیستر دارد و اجازه انتقال به دیتابیس تولید را نمی‌دهد: ${model.error || "فهرست جوش نامعتبر"}`,
      422,
      "STAGING_GATE_ENGINE_ERROR",
      { problems: model?.problems || null },
    );
  }

  const weldCount = Array.isArray(model?.register) ? model.register.length : 0;
  if (weldCount === 0) {
    throw err("هیچ سرجوشی توسط موتور قطعی تولید نشده است؛ انتقال به تولید مسدود شد.", 422, "STAGING_GATE_ZERO_WELDS");
  }

  const gates = Array.isArray(reconciliationReport?.gates) ? reconciliationReport.gates : [];
  const hardGateKeys = new Set(["bom_fitting_reconciliation", "coordinate_closure", "weld_list_validation"]);
  const hardFailures = gates.filter((g) => hardGateKeys.has(g.key) && g.status === "warn");
  if (hardFailures.length > 0) {
    throw err(
      `دروازه‌های سخت مهندسی (تطبیق اتصالات BOM / بسته‌شدن مختصات ۳D) پاس نشدند: ${hardFailures.map((g) => g.detail).join(" | ")}`,
      422,
      "STAGING_GATE_HARD_BLOCK",
      { failedGates: hardFailures },
    );
  }

  const softFailures = gates.filter((g) => !hardGateKeys.has(g.key) && g.status === "warn");
  const cleanOverride = String(overrideJustification || "").trim();
  if (softFailures.length > 0 && cleanOverride.length < 8) {
    throw err(
      `هشدار تطبیق متراژ/اسپول وجود دارد (${softFailures.map((g) => g.label).join("، ")}). برای انتقال به تولید، توجیه مکتوب مهندس ناظر (حداقل ۸ کاراکتر) الزامی است.`,
      422,
      "STAGING_GATE_OVERRIDE_REQUIRED",
      { warningGates: softFailures },
    );
  }

  return {
    ok: true,
    docNo,
    revision,
    sheetNo: String(staging.payload?.meta?.sheet || staging.sheet_no || "1/1").trim() || "1/1",
    softOverridden: softFailures.length > 0,
    overrideJustification: softFailures.length > 0 ? cleanOverride : null,
  };
}

/** Persist a new extraction strictly into `piping_extraction_staging` (STAGING_DRAFT). */
export async function createStaging(db, {
  projectId,
  contractId = null,
  documentId = null,
  sourceTrack = "GROUNDED_AI",
  payload = {},
  somAnchors = [],
  extractionMeta = {},
  strictBom = true,
  userId = null,
}) {
  if (documentId) {
    await assertIsometricDocument(db, { projectId, documentId });
  }
  const { reconciliationReport, irlsReport } = evaluateStagingPayload(payload, { strictBom });
  const docNo = String(payload?.meta?.drawingNo || "").trim() || null;
  const revision = String(payload?.meta?.rev || "").trim() || null;
  const sheetNo = String(payload?.meta?.sheet || "1/1").trim() || "1/1";
  const lineNo = String(payload?.meta?.lineNo || "").trim() || null;

  const { rows: [row] } = await db.query(
    `INSERT INTO piping_extraction_staging (
       project_id, contract_id, document_id, doc_no, revision, sheet_no, line_no,
       source_track, status, version, payload, som_anchors,
       reconciliation_report, irls_report, extraction_meta, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'STAGING_DRAFT',1,$9::jsonb,$10::jsonb,$11::jsonb,$12::jsonb,$13::jsonb,$14)
     RETURNING *`,
    [
      projectId, contractId || null, documentId || null, docNo, revision, sheetNo, lineNo,
      sourceTrack,
      JSON.stringify(payload || {}),
      JSON.stringify(Array.isArray(somAnchors) ? somAnchors : []),
      JSON.stringify(reconciliationReport || {}),
      JSON.stringify(irlsReport || {}),
      JSON.stringify(extractionMeta || {}),
      userId || null,
    ],
  );
  return row;
}

export async function listStaging(db, { projectId, status = null, limit = 50 }) {
  const { rows } = await db.query(
    `SELECT * FROM reporting.v_piping_staging_queue
      WHERE project_id = $1
        AND ($2::text IS NULL OR status = $2)
      ORDER BY
        CASE status WHEN 'IN_REVIEW' THEN 0 WHEN 'STAGING_DRAFT' THEN 1 WHEN 'PROMOTED' THEN 2 ELSE 3 END,
        all_gates_passed ASC,
        mismatch_count DESC,
        updated_at DESC
      LIMIT $3`,
    [projectId, status || null, Math.max(1, Math.min(200, Number(limit) || 50))],
  );
  return rows;
}

export async function getStaging(db, { projectId, stagingId }) {
  const { rows: [row] } = await db.query(
    `SELECT s.*, u.display_name AS created_by_name, p.display_name AS promoted_by_name
       FROM piping_extraction_staging s
       LEFT JOIN app_user u ON u.id = s.created_by
       LEFT JOIN app_user p ON p.id = s.promoted_by
      WHERE s.id = $1 AND s.project_id = $2`,
    [stagingId, projectId],
  );
  if (!row) throw err("پیش‌نویس یافت نشد.", 404, "STAGING_NOT_FOUND");

  const { rows: edits } = await db.query(
    `SELECT e.*, u.display_name, u.subject
       FROM piping_staging_edit_audit e
       LEFT JOIN app_user u ON u.id = e.edited_by
      WHERE e.project_id = $1 AND e.staging_id = $2
      ORDER BY e.edited_at ASC, e.path ASC`,
    [projectId, stagingId],
  );

  // Live deterministic Revision Delta preview against latest production run for this drawing+sheet
  let revisionDelta = null;
  const docNo = String(row.payload?.meta?.drawingNo || row.doc_no || "").trim();
  const sheetNo = String(row.payload?.meta?.sheet || row.sheet_no || "1/1").trim() || "1/1";
  const { model, reconciliationReport, irlsReport } = evaluateStagingPayload(row.payload);
  if (docNo && !model.error && !model.problems) {
    const prevRun = await latestRunForDrawing(db, { projectId, docNo, sheetNo });
    if (prevRun) {
      const prevReg = await getRegister(db, { projectId, runId: prevRun.id });
      const d = diffRegisters(fromDb(prevReg), fromEngine(model));
      revisionDelta = {
        previousRunId: prevRun.id,
        previousStatus: prevRun.status,
        summary: d.summary,
        added: d.added?.length || 0,
        removed: d.removed?.length || 0,
        changed: d.changed?.length || 0,
        unchanged: d.unchanged?.length || 0,
      };
    }
  }

  return {
    staging: row,
    edits,
    reconciliationReport,
    irlsReport,
    revisionDelta,
  };
}

/**
 * Form-driven edit on a staging sheet (`MarkForm`, `BomForm`, `CutForm`, or sheet right-click).
 * Enforces optimistic `version` check (`FOR UPDATE`), appends field-level diffs to Append-Only
 * `piping_staging_edit_audit`, transitions `STAGING_DRAFT -> IN_REVIEW`, and recomputes all
 * 4 deterministic gates + Cauchy IRLS live.
 */
export async function patchStagingWithAudit(db, {
  projectId,
  contractId = null,
  stagingId,
  expectedVersion,
  payload,
  somAnchors = undefined,
  reason = null,
  strictBom = true,
  userId = null,
}) {
  return db.transaction(async (tx) => {
    const { rows: [cur] } = await tx.query(
      `SELECT * FROM piping_extraction_staging WHERE id = $1 AND project_id = $2 FOR UPDATE`,
      [stagingId, projectId],
    );
    if (!cur) throw err("پیش‌نویس یافت نشد.", 404, "STAGING_NOT_FOUND");
    if (cur.status === "PROMOTED") {
      throw err("این پیش‌نویس قبلاً به تولید منتقل و قفل شده است.", 409, "STAGING_ALREADY_PROMOTED");
    }
    if (cur.status === "REJECTED") {
      throw err("این پیش‌نویس رد شده است و قابل ویرایش نیست.", 409, "STAGING_REJECTED");
    }
    if (expectedVersion != null && Number(expectedVersion) !== Number(cur.version)) {
      throw err(
        "نسخهٔ این پیش‌نویس توسط مهندس دیگری تغییر کرده است؛ لطفاً صفحه را تازه کنید.",
        409,
        "STAGING_VERSION_CONFLICT",
        { expectedVersion: Number(expectedVersion), currentVersion: Number(cur.version) },
      );
    }

    const nextPayload = payload && typeof payload === "object" ? payload : cur.payload;
    const edits = diffPayload(cur.payload || {}, nextPayload || {});
    const { reconciliationReport, irlsReport } = evaluateStagingPayload(nextPayload, { strictBom });

    for (const e of edits) {
      await tx.query(
        `INSERT INTO piping_staging_edit_audit (
           project_id, contract_id, staging_id, path, field, kind,
           before_value, after_value, reason, edited_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10)`,
        [
          projectId,
          cur.contract_id || contractId || null,
          stagingId,
          e.path,
          e.field,
          e.kind,
          JSON.stringify(e.before ?? null),
          JSON.stringify(e.after ?? null),
          reason || null,
          userId || null,
        ],
      );
    }

    const docNo = String(nextPayload?.meta?.drawingNo || cur.doc_no || "").trim() || null;
    const revision = String(nextPayload?.meta?.rev || cur.revision || "").trim() || null;
    const sheetNo = String(nextPayload?.meta?.sheet || cur.sheet_no || "1/1").trim() || "1/1";
    const lineNo = String(nextPayload?.meta?.lineNo || cur.line_no || "").trim() || null;
    const nextAnchors = somAnchors !== undefined ? somAnchors : cur.som_anchors;

    const { rows: [updated] } = await tx.query(
      `UPDATE piping_extraction_staging
          SET status = 'IN_REVIEW',
              version = version + 1,
              doc_no = $3,
              revision = $4,
              sheet_no = $5,
              line_no = $6,
              payload = $7::jsonb,
              som_anchors = $8::jsonb,
              reconciliation_report = $9::jsonb,
              irls_report = $10::jsonb,
              updated_at = now()
        WHERE id = $1 AND project_id = $2
        RETURNING *`,
      [
        stagingId, projectId,
        docNo, revision, sheetNo, lineNo,
        JSON.stringify(nextPayload),
        JSON.stringify(nextAnchors || []),
        JSON.stringify(reconciliationReport),
        JSON.stringify(irlsReport),
      ],
    );

    return {
      staging: updated,
      edits,
      reconciliationReport,
      irlsReport,
    };
  });
}

/**
 * ATOMIC PROMOTION (`Approve & Commit to Production DB`).
 *
 * Inside ONE short PostgreSQL transaction:
 *   1. `SELECT ... FROM piping_extraction_staging ... FOR UPDATE` + optimistic `version` check.
 *   2. Final deterministic engine (`buildModel` / `modelFor`), 4-gate Reconciliation, and
 *      `assertStagingPromotionAllowed()` guard — rolls back completely on failure.
 *   3. Ensures `document` exists (and refuses `409 REVISION_ALREADY_APPROVED` if already signed).
 *   4. Creates `extraction_run`, runs `persistRegister()` (carrying `weld_uid` across revisions
 *      into production `spool`, `spool_material`, `weld`, `iso_bom_row`, `bom_allocation`, `iso_equipment`).
 *   5. Copies all `piping_staging_edit_audit` records into `extraction_edit` (`edit-hotspots`),
 *      plus records any documented minor-warning override in both tables.
 *   6. Signs `Ed25519` SHA-256 attestation (`signCanonicalPayload`), marks `extraction_run`
 *      `status = 'approved'` (firing DB `extraction_run_lock` trigger), and marks staging `PROMOTED`
 *      (firing `trg_piping_staging_promoted_immutable` for all future mutations).
 *   7. Publishes `iso.staging.promoted` into `domain_outbox` for `tools/worker.mjs`.
 */
export async function promoteStagingAtomically(db, {
  projectId,
  contractId = null,
  stagingId,
  expectedVersion,
  overrideJustification = "",
  strictBom = true,
  userId,
}) {
  if (!userId) throw err("شناسه مهندس تأییدکننده الزامی است.", 401, "UNAUTHENTICATED");

  return db.transaction(async (tx) => {
    const { rows: [staging] } = await tx.query(
      `SELECT * FROM piping_extraction_staging WHERE id = $1 AND project_id = $2 FOR UPDATE`,
      [stagingId, projectId],
    );
    if (!staging) throw err("پیش‌نویس یافت نشد.", 404, "STAGING_NOT_FOUND");
    if (expectedVersion != null && Number(expectedVersion) !== Number(staging.version)) {
      throw err(
        "نسخهٔ پیش‌نویس تغییر کرده است؛ قبل از تأیید نهایی صفحه را تازه کنید.",
        409,
        "STAGING_VERSION_CONFLICT",
        { expectedVersion: Number(expectedVersion), currentVersion: Number(staging.version) },
      );
    }

    const { model, reconciliationReport, irlsReport } = evaluateStagingPayload(staging.payload, { strictBom });
    const verdict = assertStagingPromotionAllowed({
      staging,
      model,
      reconciliationReport,
      overrideJustification,
    });

    // Ensure document exists in production `document` table
    let documentId = staging.document_id;
    let superseded = [];
    if (!documentId) {
      const reg = await registerDocument(tx, {
        projectId,
        docNo: verdict.docNo,
        docType: "isometric",
        revision: verdict.revision,
        revisionDate: staging.payload?.meta?.revDate || null,
        sheetNo: verdict.sheetNo,
        noFile: true,
        createdBy: userId,
      });
      documentId = reg.document.id;
      superseded = await supersedePrevious(tx, { projectId, documentId });
    }

    const signed = await approvedRunFor(tx, { projectId, documentId });
    if (signed) {
      throw err(
        "برای این رویژن سند قبلاً رجیستر تأییدشده ثبت شده است؛ رویژن جدید ایجاد کنید.",
        409,
        "REVISION_ALREADY_APPROVED",
        { approvedRunId: signed.id, approvedAt: signed.approved_at },
      );
    }

    await lockDocument(tx, { projectId, documentId });
    const { rows: [lastOfRevision] } = await tx.query(
      `SELECT payload FROM extraction_run WHERE project_id = $1 AND document_id = $2 AND engine_error IS NULL
        ORDER BY created_at DESC, id DESC LIMIT 1`,
      [projectId, documentId],
    );
    const { payload: preparedPayload, report: markReport } = await prepareSheetPayload(tx, {
      projectId,
      documentId,
      previousItems: lastOfRevision?.payload?.sheetMarkup?.items || [],
      previousRows: lastOfRevision?.payload?.weldList || [],
      payload: staging.payload,
    });

    const previous = await latestRunForDrawing(tx, {
      projectId,
      docNo: verdict.docNo,
      sheetNo: verdict.sheetNo,
    });
    const lineNoOf = preparedPayload?.meta?.lineNo || staging.line_no || verdict.docNo;
    const line = lineNoOf
      ? await lineForRegister(tx, {
          projectId,
          lineNo: lineNoOf,
          docNo: verdict.docNo,
          unitCode: preparedPayload?.meta?.unit || null,
          pipingClass: preparedPayload?.meta?.pipingClass || null,
          tieInRefs: tieInRefsOf(preparedPayload),
        })
      : null;
    const theLine = line?.id || null;

    const run = await createRun(tx, {
      projectId,
      documentId,
      lineId: theLine,
      modelName: staging.extraction_meta?.model || staging.source_track,
      passName: staging.source_track === "NATIVE_PCF" ? "pcf" : "quality_grounded_hybrid",
      payload: preparedPayload,
      validationChecks: model.checks || [],
      engineError: null,
      createdBy: staging.created_by || userId,
    });

    const carryFrom = previous ? await getRegister(tx, { projectId, runId: previous.id }) : null;
    await recordMarkWarnings(tx, { projectId, documentId, runId: run.id, report: markReport });
    const { saved, dependents } = await persistRegister(tx, {
      projectId,
      runId: run.id,
      documentId,
      lineId: theLine,
      model,
      carryFrom,
      payload: preparedPayload,
      userId,
    });

    const register = await getRegister(tx, { projectId, runId: run.id });
    const named = preparedPayload?.meta?.lineNo && preparedPayload.meta.lineNo !== verdict.docNo
      ? preparedPayload.meta.lineNo
      : null;
    if (theLine && named && preparedPayload?.lineData) {
      await fillLineList(tx, { projectId, lineId: theLine, lineData: preparedPayload.lineData });
    }

    // Record documented supervisory override if any minor warning was waived
    if (verdict.softOverridden && verdict.overrideJustification) {
      await tx.query(
        `INSERT INTO piping_staging_edit_audit (
           project_id, contract_id, staging_id, path, field, kind,
           before_value, after_value, reason, edited_by
         ) VALUES ($1,$2,$3,'reconciliation.override','override','override','null'::jsonb,$4::jsonb,$5,$6)`,
        [
          projectId,
          staging.contract_id || contractId || null,
          stagingId,
          JSON.stringify({ justification: verdict.overrideJustification }),
          verdict.overrideJustification,
          userId,
        ],
      );
    }

    // Mirror staging edit history into `extraction_edit` so `edit-hotspots` stays complete
    const { rows: stagingEdits } = await tx.query(
      `SELECT path, field, kind, before_value, after_value, reason, edited_by
         FROM piping_staging_edit_audit
        WHERE project_id = $1 AND staging_id = $2
        ORDER BY edited_at ASC`,
      [projectId, stagingId],
    );
    for (const se of stagingEdits) {
      if (!["changed", "added", "removed"].includes(se.kind)) continue;
      await tx.query(
        `INSERT INTO extraction_edit (
           project_id, extraction_run_id, document_id, path, field, kind,
           before_value, after_value, reason, edited_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10)`,
        [
          projectId, run.id, documentId, se.path, se.field, se.kind,
          JSON.stringify(se.before_value ?? null),
          JSON.stringify(se.after_value ?? null),
          se.reason || null,
          se.edited_by || userId,
        ],
      );
    }

    // Cryptographic Ed25519 + SHA-256 Attestation over the exact promoted production register
    const attestationPayload = {
      stagingId,
      runId: run.id,
      documentId,
      docNo: verdict.docNo,
      revision: verdict.revision,
      sheetNo: verdict.sheetNo,
      sourceTrack: staging.source_track,
      welds: register.map((w) => ({
        no: w.weld_no,
        uid: w.weld_uid,
        kind: w.weld_kind,
        loc: w.shop_field,
        nps: w.nps,
        spool: w.spool_no,
      })),
      overrideJustification: verdict.overrideJustification,
    };
    const attestation = signCanonicalPayload(attestationPayload);
    const approvedSha = createHash("sha256")
      .update(JSON.stringify({ payload: preparedPayload, welds: register }))
      .digest("hex");

    // Lock the production `extraction_run` via DB trigger `extraction_run_lock`
    const { rows: [approvedRun] } = await tx.query(
      `UPDATE extraction_run
          SET status = 'approved',
              approved_by = $1,
              approved_at = now(),
              approved_sha256 = $2
        WHERE id = $3 AND project_id = $4
        RETURNING *`,
      [userId, approvedSha, run.id, projectId],
    );

    // Mark staging row PROMOTED (triggers immutability for all future edits/deletes)
    const { rows: [promotedStaging] } = await tx.query(
      `UPDATE piping_extraction_staging
          SET status = 'PROMOTED',
              version = version + 1,
              document_id = $3,
              doc_no = $4,
              revision = $5,
              sheet_no = $6,
              payload = $7::jsonb,
              reconciliation_report = $8::jsonb,
              irls_report = $9::jsonb,
              promoted_run_id = $10,
              promoted_by = $11,
              promoted_at = now(),
              attestation_sha256 = $12,
              attestation_sig = $13,
              attestation_code = $14,
              updated_at = now()
        WHERE id = $1 AND project_id = $2
        RETURNING *`,
      [
        stagingId, projectId,
        documentId, verdict.docNo, verdict.revision, verdict.sheetNo,
        JSON.stringify(preparedPayload),
        JSON.stringify(reconciliationReport),
        JSON.stringify(irlsReport),
        approvedRun.id,
        userId,
        attestation.payloadSha256,
        attestation.signatureB64,
        attestation.verificationCode,
      ],
    );

    // Publish transactional outbox event for `tools/worker.mjs`
    const outboxEvent = await publishOutboxEvent(tx, {
      projectId,
      contractId: staging.contract_id || contractId || null,
      eventType: "iso.staging.promoted",
      entityType: "extraction_run",
      entityId: approvedRun.id,
      payload: {
        stagingId,
        runId: approvedRun.id,
        documentId,
        docNo: verdict.docNo,
        revision: verdict.revision,
        sheetNo: verdict.sheetNo,
        weldCount: register.length,
        spoolCount: saved.spools,
        carriedIdentities: saved.carried,
        attestationCode: attestation.verificationCode,
      },
      userId,
    });

    return {
      staging: promotedStaging,
      run: approvedRun,
      register,
      saved,
      dependents,
      superseded,
      attestation,
      outboxEventId: outboxEvent.id,
      reconciliationReport,
      irlsReport,
    };
  });
}

export async function rejectStaging(db, { projectId, stagingId, expectedVersion = null, reason = null, userId = null }) {
  return db.transaction(async (tx) => {
    const { rows: [cur] } = await tx.query(
      `SELECT * FROM piping_extraction_staging WHERE id = $1 AND project_id = $2 FOR UPDATE`,
      [stagingId, projectId],
    );
    if (!cur) throw err("پیش‌نویس یافت نشد.", 404, "STAGING_NOT_FOUND");
    if (cur.status === "PROMOTED") throw err("پیش‌نویس منتقل‌شده قابل رد نیست.", 409, "STAGING_ALREADY_PROMOTED");
    if (expectedVersion != null && Number(expectedVersion) !== Number(cur.version)) {
      throw err("تعارض نسخهٔ پیش‌نویس.", 409, "STAGING_VERSION_CONFLICT");
    }
    if (reason) {
      await tx.query(
        `INSERT INTO piping_staging_edit_audit (
           project_id, contract_id, staging_id, path, field, kind,
           before_value, after_value, reason, edited_by
         ) VALUES ($1,$2,$3,'status','status','changed',$4::jsonb,'"REJECTED"'::jsonb,$5,$6)`,
        [projectId, cur.contract_id || null, stagingId, JSON.stringify(cur.status), reason, userId || null],
      );
    }
    const { rows: [updated] } = await tx.query(
      `UPDATE piping_extraction_staging
          SET status = 'REJECTED', version = version + 1, updated_at = now()
        WHERE id = $1 AND project_id = $2
        RETURNING *`,
      [stagingId, projectId],
    );
    return updated;
  });
}
