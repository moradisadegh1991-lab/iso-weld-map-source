/**
 * Unified workflow-request change tracking & workflow-gating engine.
 *
 * Connects workflow requests (reports) to EPS/PMS, WBS, Activities (P6),
 * Planning, and Daily Progress screens:
 *  - eligibleRequestsForForm: lists requests whose workflow grants access to a form
 *  - assertRequestWriteAccess: verifies request is open & caller has stage permission
 *  - recordChange: logs create/update/delete diffs with current stage color
 *  - entityChangeHistory: returns per-request, per-stage audit table for an entity
 *  - changedEntitiesForRequests: returns created/updated/deleted IDs for preview filtering
 *  - requestFormChanges: returns a request's per-form diffs (with WBS tree parents) for /desk
 */
import * as rp from "./reports.mjs";
import * as wf from "../../reports/workflow.mjs";

const forbidden = (m) => Object.assign(new Error(m), { status: 403, code: "FORBIDDEN" });
const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_INPUT" });

export const FORM_TILES = {
  pms: ["/eps"],
  version: ["/eps"],
  wbs: ["/eps/wbs"],
  activity: ["/eps/activities"],
  planning: ["/eps/planning", "/eps/activities"],
  progress: ["/eps/progress", "/eps/progress/preview"],
  numbering: ["/project"],
};

export const FORM_PLANNING_KEYS = {
  wbs: "wbs",
  activity: "activity",
  planning: "planning",
  progress: "progress",
};

const FORM_LABELS_FA = {
  pms: "PMS و EPS",
  version: "نسخه‌های PMS",
  wbs: "ساختار شکست کار (WBS)",
  activity: "فعالیت‌ها (نمای P6)",
  planning: "Planning — برنامهٔ نسخه",
  progress: "گزارش روزانهٔ فعالیت‌ها",
  numbering: "کد فرم‌ها و شماره‌گذاری خودکار",
  form: "فرم",
};

function grantsFormAccess(grant, formKey, matchTiles = null) {
  const tiles = Array.isArray(grant?.tiles) ? grant.tiles : [];
  const pForms = grant?.planningForms && typeof grant.planningForms === "object" ? grant.planningForms : {};
  const pfKey = FORM_PLANNING_KEYS[formKey];
  const targets = matchTiles || FORM_TILES[formKey] || [];
  const hasExplicit = tiles.length > 0 || Object.keys(pForms).length > 0;
  if (!hasExplicit) return { explicit: false, allowed: true };
  const byTile = targets.some((href) => tiles.includes(href));
  const byPlan = !!(pfKey && pfKey in pForms);
  return { explicit: true, allowed: byTile || byPlan };
}

function workflowDefinesForm(stages, typeCode, formKey, matchTiles = null) {
  let anyExplicit = false;
  let matched = false;
  for (const st of stages || []) {
    for (const g of st.groups || []) {
      for (const d of g.duties || []) {
        const res = grantsFormAccess(d, formKey, matchTiles);
        if (res.explicit) anyExplicit = true;
        if (res.explicit && res.allowed) matched = true;
      }
      for (const m of g.members || []) {
        for (const gr of m.grants || [m]) {
          const res = grantsFormAccess(gr, formKey, matchTiles);
          if (res.explicit) anyExplicit = true;
          if (res.explicit && res.allowed) matched = true;
        }
      }
    }
  }
  if (matched) return true;
  // Workflows created explicitly for workflow requests (code starts with WF-) without tile narrowing
  // remain available across forms until narrowed.
  if (!anyExplicit && String(typeCode || "").startsWith("WF-")) return true;
  return false;
}

function userFormRightsOnSnapshot(snapshot, userId, formKey, matchTiles = null) {
  const perms = wf.editRights(snapshot, userId);
  const canCreate = perms.has("add_content") || perms.has("create");
  const canEdit = perms.has("edit");
  const canDelete = perms.has("delete_content") || perms.has("delete");
  const st = snapshot.stages.find((s) => s.seq === snapshot.stageSeq);
  const grants = [];
  for (const g of st?.groups || []) {
    for (const m of g.members || []) {
      if (m.userId !== userId) continue;
      for (const gr of m.grants || [m]) {
        const check = grantsFormAccess(gr, formKey, matchTiles);
        if (check.allowed) grants.push(gr);
      }
    }
  }
  const signed = wf.signaturesAt(snapshot, snapshot.stageSeq).some((s) => s.current && s.userId === userId);
  if (signed || !grants.length) {
    return { canCreate: false, canEdit: false, canDelete: false, canView: wf.canView(snapshot.stages, userId) };
  }
  const gPerms = new Set(grants.flatMap((g) => g.permissions || []));
  // Collect explicit PMS/WBS scope rows for this workflow's active stage (null = unrestricted)
  const pfKey = FORM_PLANNING_KEYS[formKey];
  const anyUnrestricted = grants.some((g) => {
    const pms = Array.isArray(g.pmsScope) ? g.pmsScope : [];
    const pf = pfKey && Array.isArray(g.planningForms?.[pfKey]) ? g.planningForms[pfKey] : [];
    return pms.length === 0 && pf.length === 0;
  });
  const seedScopeIds = anyUnrestricted
    ? null
    : [...new Set(grants.flatMap((g) => [
      ...(Array.isArray(g.pmsScope) ? g.pmsScope : []),
      ...(pfKey && Array.isArray(g.planningForms?.[pfKey]) ? g.planningForms[pfKey] : []),
    ]).filter(Boolean))];
  return {
    canView: true,
    canCreate: (canCreate && (gPerms.has("add_content") || gPerms.has("create") || perms.has("add_content") || perms.has("create"))),
    canEdit: canEdit && (gPerms.has("edit") || perms.has("edit")),
    canDelete: canDelete && (gPerms.has("delete_content") || gPerms.has("delete") || perms.has("delete_content") || perms.has("delete")),
    seedScopeIds,
  };
}

/** Expand selected PMS/WBS node IDs into the full allowed subtree (PMS + WBS descendants + their activities). */
async function expandAllowedScopeIds(db, projectId, seedIds) {
  if (!seedIds) return null; // unrestricted
  if (!seedIds.length) return [];
  const allowed = new Set(seedIds);
  const { rows: nodes } = await db.query(
    `SELECT id, pms_id, parent_id FROM wbs_node WHERE project_id = $1`,
    [projectId],
  );
  // Expand from PMS roots and WBS parents down to all descendants
  let changed = true;
  while (changed) {
    changed = false;
    for (const n of nodes) {
      if (allowed.has(n.id)) continue;
      if ((n.pms_id && allowed.has(n.pms_id)) || (n.parent_id && allowed.has(n.parent_id))) {
        allowed.add(n.id);
        changed = true;
      }
    }
  }
  const { rows: acts } = await db.query(
    `SELECT id, node_id FROM wbs_activity WHERE project_id = $1`,
    [projectId],
  );
  for (const a of acts) {
    if (allowed.has(a.node_id)) allowed.add(a.id);
  }
  return [...allowed];
}

/**
 * List requests whose workflow defines access to `formKey` (e.g. pms, wbs, activity, planning).
 */
export async function eligibleRequestsForForm(db, {
  projectId, contractId = null, userId, formKey, includeClosed = false, matchTiles = null,
}) {
  const { rows: reports } = await db.query(
    `SELECT r.id, r.report_no, r.report_date::text AS report_date, r.title, r.status, r.stage_seq, r.created_at, r.created_by,
            t.id AS report_type_id, t.code AS type_code, t.name AS type_name, t.workflow_id,
            w.code AS workflow_code, w.name AS workflow_name,
            COALESCE(r.contract_id, t.form_contract_id) AS eff_contract_id
       FROM report r
       JOIN report_type t ON t.id = r.report_type_id
       JOIN workflow w ON w.id = t.workflow_id
      WHERE r.project_id = $1
        AND w.active = true
        AND ($2::uuid IS NULL OR COALESCE(r.contract_id, t.form_contract_id) IS NULL OR COALESCE(r.contract_id, t.form_contract_id) = $2::uuid)
        AND ($3::boolean OR r.status = 'open')
      ORDER BY r.created_at DESC, r.report_date DESC, r.report_no DESC`,
    [projectId, contractId || null, !!includeClosed]);

  const stageCache = new Map();
  const out = [];
  for (const r of reports) {
    const cKey = `${r.report_type_id}:${r.eff_contract_id || ""}`;
    let stages = stageCache.get(cKey);
    if (!stages) {
      stages = await rp.workflowOf(db, { projectId, reportTypeId: r.report_type_id, contractId: r.eff_contract_id });
      stageCache.set(cKey, stages);
    }
    if (!workflowDefinesForm(stages, r.type_code, formKey, matchTiles)) continue;

    let snap;
    if (r.status === "open") {
      const s = await rp.snapshotOf(db, { projectId, reportId: r.id });
      snap = s.snapshot;
    } else {
      snap = { status: r.status, stageSeq: r.stage_seq, stages, signatures: [], decisions: [], versions: [], versionNo: 1 };
    }
    if (!includeClosed && snap.status !== "open") continue;

    const curStage = snap.stages.find((s) => s.seq === snap.stageSeq) || null;
    const canSee = wf.canView(snap.stages, userId) || r.created_by === userId;
    if (!canSee) continue;

    const rights = snap.status === "open"
      ? userFormRightsOnSnapshot(snap, userId, formKey, matchTiles)
      : { canCreate: false, canEdit: false, canDelete: false, canView: true, seedScopeIds: null };
    const allowedScopeIds = rights.seedScopeIds
      ? await expandAllowedScopeIds(db, projectId, rights.seedScopeIds)
      : null;

    out.push({
      id: r.id,
      reportNo: r.report_no,
      title: r.title || r.type_name || r.report_no,
      reportDate: r.report_date,
      status: snap.status,
      workflowId: r.workflow_id,
      workflowCode: r.workflow_code,
      workflowName: r.workflow_name,
      stageSeq: snap.stageSeq,
      stageName: curStage?.name || null,
      stageColor: curStage?.changeColor || null,
      canCreate: rights.canCreate,
      canEdit: rights.canEdit,
      canDelete: rights.canDelete,
      allowedScopeIds,
      createdAt: r.created_at,
    });
  }
  return out;
}

/**
 * Verify a request is open, grants access to `formKey`, and allows `action` ('create' | 'update' | 'delete')
 * for `userId` in its current stage.
 */
export async function assertRequestWriteAccess(db, {
  projectId, contractId = null, userId, reportId, formKey, action = "update", entityId = null,
}) {
  if (!reportId) throw bad("ابتدا یک درخواست از لیست «درخواست‌های ایجاد شده» انتخاب کنید.");
  const { rows: [meta] } = await db.query(
    `SELECT r.id, r.status, COALESCE(r.contract_id, t.form_contract_id) AS eff_contract_id,
            t.workflow_id, t.code AS type_code
       FROM report r JOIN report_type t ON t.id = r.report_type_id
      WHERE r.id = $1 AND r.project_id = $2`, [reportId, projectId]);
  if (!meta) throw bad("درخواست انتخاب‌شده یافت نشد.");
  if (contractId && meta.eff_contract_id && meta.eff_contract_id !== contractId) {
    throw forbidden("این درخواست متعلق به قرارداد دیگری است.");
  }
  const s = await rp.snapshotOf(db, { projectId, reportId });
  const snap = s.snapshot;
  if (snap.status !== "open") {
    throw forbidden(snap.status === "approved" ? "این درخواست تأیید نهایی شده و قابل تغییر نیست." : "این درخواست لغو شده و قابل تغییر نیست.");
  }
  if (!workflowDefinesForm(snap.stages, meta.type_code, formKey)) {
    throw forbidden("در گردش کار این درخواست دسترسی به این فرم تعریف نشده است.");
  }
  const act = action === "edit" ? "update" : action;
  if (!["create", "update", "delete"].includes(act)) {
    throw bad("نوع عملیات نامعتبر است.");
  }
  const rights = userFormRightsOnSnapshot(snap, userId, formKey);
  if (act === "create" && !rights.canCreate) {
    throw forbidden("مطابق گردش کار این درخواست، در این مرحله اجازهٔ ایجاد ردیف جدید را ندارید.");
  }
  if (act === "update" && !rights.canEdit) {
    throw forbidden("مطابق گردش کار این درخواست، در این مرحله اجازهٔ ویرایش را ندارید.");
  }
  if (act === "delete" && !rights.canDelete) {
    throw forbidden("مطابق گردش کار این درخواست، در این مرحله اجازهٔ حذف را ندارید.");
  }
  if (entityId && rights.seedScopeIds) {
    const allowedIds = await expandAllowedScopeIds(db, projectId, rights.seedScopeIds);
    if (!allowedIds.includes(entityId)) {
      throw forbidden("دسترسی مجاز به ردیف‌های جاری را ندارید.");
    }
  }
  const curStage = snap.stages.find((st) => st.seq === snap.stageSeq);
  return {
    reportId: meta.id,
    workflowId: meta.workflow_id,
    contractId: meta.eff_contract_id || contractId || null,
    stageSeq: snap.stageSeq,
    stageName: curStage?.name || null,
    stageColor: curStage?.changeColor || null,
  };
}

function diffFields(beforeData, afterData) {
  const b = beforeData && typeof beforeData === "object" ? beforeData : {};
  const a = afterData && typeof afterData === "object" ? afterData : {};
  const keys = new Set([...Object.keys(b), ...Object.keys(a)]);
  const changed = {};
  for (const k of keys) {
    if (["updated_at", "created_at", "children", "activities", "versions"].includes(k)) continue;
    const bv = b[k] ?? null;
    const av = a[k] ?? null;
    if (JSON.stringify(bv) !== JSON.stringify(av)) {
      changed[k] = { before: bv, after: av };
    }
  }
  return changed;
}

const FIELD_FA = {
  code: "کد",
  title: "عنوان",
  name: "نام",
  pms_type: "نوع",
  description: "توضیح",
  wf: "W.F",
  wf_typed: "W.F",
  budget_plan: "بودجهٔ برنامه",
  budget_actual: "بودجهٔ واقعی",
  volume_plan: "حجم برنامه",
  volume_actual: "حجم کل",
  done_before: "انجام‌شدهٔ قبلی",
  plan_start: "شروع برنامه",
  plan_end: "پایان برنامه",
  actual_start: "شروع واقعی",
  actual_end: "پایان واقعی",
  start_on: "شروع",
  end_on: "پایان",
  days: "روزها",
  unit: "واحد",
  master: "Master",
  active: "فعال",
  qty: "مقدار",
  mark: "مارک",
  notes: "ملاحظات",
  activity_no: "شماره فعالیت",
};

function summarizeChanges(action, changedFields, afterData, beforeData) {
  if (action === "delete") {
    const label = beforeData?.code || beforeData?.name || beforeData?.title || "";
    return label ? `حذف (${label})` : "حذف شد";
  }
  const entries = Object.entries(changedFields || {});
  if (action === "create") {
    const label = afterData?.code || afterData?.name || afterData?.title || "";
    const parts = [];
    if (label) parts.push(`ایجاد: ${label}`);
    for (const k of ["wf", "budget_plan", "volume_plan", "start_on", "end_on"]) {
      if (afterData?.[k] != null && afterData[k] !== "") parts.push(`${FIELD_FA[k] || k}: ${afterData[k]}`);
    }
    return parts.join(" · ") || "ایجاد شد";
  }
  if (!entries.length) return "به‌روزرسانی";
  return entries.slice(0, 6).map(([k, v]) => `${FIELD_FA[k] || k}: ${v.before ?? "—"} ← ${v.after ?? "—"}`).join(" | ");
}

/**
 * Record an entity create/update/delete under a workflow request.
 */
export async function recordChange(db, {
  projectId, contractId = null, reportId, workflowId = null, formKey,
  entityId, pmsId = null, versionId = null, parentId = null,
  action, stageSeq = 1, stageName = null, stageColor = null,
  beforeData = null, afterData = null, summaryValue = null, comment = null, userId = null,
  deleteStatus = null, deletePayload = null, deleteApprovals = null,
}) {
  if (!reportId || !entityId) return null;
  const changedFields = diffFields(beforeData, afterData);
  const summary = summaryValue || summarizeChanges(action, changedFields, afterData, beforeData);
  const { rows: [row] } = await db.query(
    `INSERT INTO request_change_log (
       project_id, contract_id, report_id, workflow_id, form_key, entity_id,
       pms_id, version_id, parent_id, action, stage_seq, stage_name, stage_color,
       before_data, after_data, changed_fields, summary_value, comment, created_by,
       delete_status, delete_payload, delete_approvals
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,$16::jsonb,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
     RETURNING *`,
    [
      projectId, contractId || null, reportId, workflowId || null, formKey, entityId,
      pmsId || null, versionId || null, parentId || null, action, Number(stageSeq) || 1,
      stageName || null, stageColor || null,
      beforeData ? JSON.stringify(beforeData) : null,
      afterData ? JSON.stringify(afterData) : null,
      JSON.stringify(changedFields),
      summary, comment || null, userId || null,
      deleteStatus || null,
      deletePayload ? JSON.stringify(deletePayload) : null,
      JSON.stringify(deleteApprovals && typeof deleteApprovals === "object" ? deleteApprovals : {}),
    ]);
  return row;
}

const labelOfRow = (row) => row?.code || row?.name || row?.title || row?.mark || "";

/**
 * Stage a row deletion request instead of deleting immediately.
 * Actual deletion happens only when final approvers across ALL workflow stages
 * confirm deletion and the last stage gives its final approval.
 */
export async function stageDeferredDelete(db, {
  projectId, contractId = null, reportId, workflowId = null, formKey,
  entityId, pmsId = null, versionId = null, parentId = null,
  stageSeq = 1, stageName = null, stageColor = null,
  beforeData = null, deletePayload = null, comment = null, userId = null,
}) {
  if (!reportId || !entityId) throw bad("درخواست یا ردیف مشخص نشده است.");
  const { rows: [existing] } = await db.query(
    `SELECT * FROM request_change_log
      WHERE project_id = $1 AND report_id = $2 AND form_key = $3 AND entity_id = $4
        AND action = 'delete' AND delete_status = 'pending'
      LIMIT 1`,
    [projectId, reportId, formKey, entityId]);
  if (existing) return { row: existing, duplicate: true };
  const lbl = labelOfRow(beforeData);
  const summaryValue = lbl ? `درخواست حذف (در انتظار تأیید مراحل): ${lbl}` : "درخواست حذف (در انتظار تأیید مراحل)";
  const row = await recordChange(db, {
    projectId, contractId, reportId, workflowId, formKey, entityId,
    pmsId, versionId, parentId, action: "delete", stageSeq, stageName, stageColor,
    beforeData, afterData: null, summaryValue, comment, userId,
    deleteStatus: "pending", deletePayload, deleteApprovals: {},
  });
  return { row, duplicate: false };
}

/**
 * Record the current stage's Final Approver confirmation ("approve") or rejection ("reject")
 * for a staged row deletion request.
 */
export async function decidePendingDelete(db, {
  projectId, reportId, changeId, decision, comment = null, userId,
}) {
  if (!["approve", "reject"].includes(decision)) throw bad("تصمیم حذف باید تأیید یا عدم تأیید باشد.");
  const { rows: [log] } = await db.query(
    `SELECT * FROM request_change_log WHERE id = $1 AND project_id = $2 AND report_id = $3`,
    [changeId, projectId, reportId]);
  if (!log) throw Object.assign(new Error("ردیف درخواست حذف یافت نشد."), { status: 404, code: "NOT_FOUND" });
  if (log.action !== "delete") throw bad("این ردیف مربوط به درخواست حذف نیست.");
  if (log.delete_status !== "pending") {
    throw bad("تصمیم‌گیری فقط برای درخواست‌های حذفِ در انتظار تأیید امکان‌پذیر است.");
  }

  const state = await rp.snapshotOf(db, { projectId, reportId });
  const snap = state.snapshot;
  if (snap.status !== "open") {
    throw forbidden("درخواست بسته شده و امکان تغییر تصمیم حذف وجود ندارد.");
  }
  if (!wf.isStageFinalApprover(snap, snap.stageSeq, userId)) {
    throw forbidden("فقط تأییدکنندهٔ نهایی مرحلهٔ فعلی (یا جانشین او) می‌تواند حذف ردیف را تأیید یا عدم تأیید کند.");
  }

  const curStage = snap.stages.find((s) => s.seq === snap.stageSeq);
  const { rows: [actor] } = await db.query(
    "SELECT COALESCE(display_name, email) AS name FROM app_user WHERE id = $1", [userId]);
  const approvals = (log.delete_approvals && typeof log.delete_approvals === "object" && !Array.isArray(log.delete_approvals))
    ? { ...log.delete_approvals }
    : {};
  approvals[String(snap.stageSeq)] = {
    stageSeq: snap.stageSeq,
    stageName: curStage?.name || `مرحله ${snap.stageSeq}`,
    decision,
    by: userId,
    byName: actor?.name || "—",
    onBehalfOf: wf.onBehalfOf(snap, snap.stageSeq, userId),
    at: new Date().toISOString(),
    comment: String(comment || "").trim() || null,
  };

  const seqKeys = snap.stages.map((s) => String(s.seq));
  const approvedCount = seqKeys.filter((k) => approvals[k]?.decision === "approve").length;
  const rejectedAny = seqKeys.some((k) => approvals[k]?.decision === "reject");
  const allApproved = seqKeys.length > 0 && approvedCount === seqKeys.length;
  const lbl = labelOfRow(log.before_data);
  const statusLabel = rejectedAny
    ? `عدم تأیید حذف در ${curStage?.name || `مرحله ${snap.stageSeq}`}${lbl ? `: ${lbl}` : ""}`
    : `تأیید حذف (${approvedCount} از ${seqKeys.length} مرحله)${lbl ? `: ${lbl}` : ""}`;

  const { rows: [updated] } = await db.query(
    `UPDATE request_change_log
        SET delete_approvals = $4::jsonb, summary_value = $5
      WHERE id = $1 AND project_id = $2 AND report_id = $3
      RETURNING *`,
    [changeId, projectId, reportId, JSON.stringify(approvals), statusLabel]);

  const verb = decision === "approve" ? "تأیید حذف" : "عدم تأیید حذف";
  const noteBody = `${verb} ردیف${lbl ? ` «${lbl}»` : ""} توسط تأییدکنندهٔ نهایی ${curStage?.name || `مرحله ${snap.stageSeq}`}${comment ? ` — ${String(comment).trim()}` : ""}`;
  await db.query(
    `INSERT INTO request_note (project_id, report_id, stage_seq, body, created_by)
     VALUES ($1,$2,$3,$4,$5)`,
    [projectId, reportId, snap.stageSeq, noteBody, userId]);

  return { row: updated, approvedStages: approvedCount, totalStages: seqKeys.length, allStagesApproved: allApproved };
}

const DELETE_ORDER = { progress: 1, planning: 2, req: 3, comment: 3, activitySub: 4, activity: 5, wbs: 6, version: 7, pms: 8 };
const sortWeightForDelete = (log) => {
  const kind = log.delete_payload?.kind || "";
  if (["relation-remove", "code-remove", "role-remove", "delay-remove", "scope-rule-remove"].includes(kind)) return DELETE_ORDER.activitySub;
  if (kind === "eps-remove" && log.delete_payload?.epsKind === "version") return DELETE_ORDER.version;
  return DELETE_ORDER[log.form_key] || 9;
};

async function executeDeletePayload(db, { projectId, log, userId }) {
  const p = log.delete_payload || {};
  const eps = await import("./eps.mjs");
  const planning = await import("./planning.mjs");
  const epsAct = await import("./eps-activities.mjs");
  const epsScope = await import("./eps-scope.mjs");

  const ignoreNotFound = async (fn) => {
    try { await fn(); }
    catch (err) {
      if (err?.code === "NOT_FOUND" || err?.status === 404) return;
      throw err;
    }
  };

  if (p.route === "eps" || ["pms", "version", "wbs", "activity"].includes(log.form_key)) {
    const kind = p.kind;
    if (kind === "eps-remove") {
      return ignoreNotFound(() => eps.removeEps(db, { projectId, kind: p.epsKind || (log.form_key === "version" ? "version" : "pms"), id: p.id || log.entity_id, all: !!p.all, userId }));
    }
    if (kind === "node-remove" || log.form_key === "wbs") {
      return ignoreNotFound(() => eps.removeNode(db, { projectId, pmsId: p.pmsId || log.pms_id, versionId: p.versionId || log.version_id, id: p.id || log.entity_id }));
    }
    if (kind === "activity-remove") {
      return ignoreNotFound(() => eps.removeActivity(db, { projectId, id: p.id || log.entity_id }));
    }
  }
  if (p.route === "planning" || log.form_key === "planning") {
    if (p.kind === "plan-remove") {
      const ids = Array.isArray(p.ids) ? p.ids : (p.id ? [p.id] : []);
      if (ids.length) return ignoreNotFound(() => planning.removePlanRows(db, { projectId, ids, userId }));
      return;
    }
    if (p.kind === "req-remove" && p.id) return ignoreNotFound(() => planning.removeRequirement(db, { projectId, id: p.id }));
    if (p.kind === "comment-remove" && p.id) return ignoreNotFound(() => planning.removeComment(db, { projectId, id: p.id }));
  }
  if (p.route === "activities" || log.form_key === "activity") {
    if (p.kind === "relation-remove") return ignoreNotFound(() => epsAct.removeRelation(db, { projectId, id: p.id }));
    if (p.kind === "code-remove") return ignoreNotFound(() => epsAct.removeCode(db, { projectId, id: p.id }));
    if (p.kind === "role-remove") return ignoreNotFound(() => epsAct.removeRole(db, { projectId, id: p.id }));
    if (p.kind === "delay-remove") return ignoreNotFound(() => epsAct.removeDelay(db, { projectId, id: p.id }));
    if (p.kind === "scope-rule-remove") return ignoreNotFound(() => epsScope.removeRule(db, { projectId, id: p.id }));
  }
}

/**
 * Executed upon final approval of the workflow's LAST stage:
 * only rows approved by EVERY stage's final approver are deleted and logged in history;
 * all other pending delete requests are marked rejected and kept intact.
 */
export async function finalizePendingDeletes(db, { projectId, reportId, snapshot, userId = null }) {
  const { rows: pending } = await db.query(
    `SELECT * FROM request_change_log
      WHERE project_id = $1 AND report_id = $2 AND action = 'delete' AND delete_status = 'pending'
      ORDER BY created_at ASC`,
    [projectId, reportId]);
  if (!pending.length) return { executed: [], rejected: [] };

  const ordered = [...pending].sort((a, b) => sortWeightForDelete(a) - sortWeightForDelete(b));
  // For WBS nodes, compute depth so deepest children delete before parents when multiple nodes are deleted together
  const wbsIds = ordered.filter((x) => x.form_key === "wbs").map((x) => x.entity_id);
  const depthMap = new Map();
  if (wbsIds.length) {
    const { rows: depths } = await db.query(
      `WITH RECURSIVE anc AS (
         SELECT id, parent_id, id AS root_id, 0 AS d FROM wbs_node WHERE project_id = $1 AND id = ANY($2::uuid[])
         UNION ALL
         SELECT n.id, n.parent_id, anc.root_id, anc.d + 1 FROM wbs_node n JOIN anc ON anc.parent_id = n.id
       )
       SELECT root_id AS id, max(d)::int AS depth FROM anc GROUP BY root_id`,
      [projectId, wbsIds]);
    for (const r of depths) depthMap.set(r.id, r.depth);
  }
  ordered.sort((a, b) => {
    const wa = sortWeightForDelete(a), wb = sortWeightForDelete(b);
    if (wa !== wb) return wa - wb;
    if (a.form_key === "wbs" && b.form_key === "wbs") {
      return (depthMap.get(b.entity_id) || 0) - (depthMap.get(a.entity_id) || 0);
    }
    return 0;
  });

  const stageSeqs = (snapshot?.stages || []).map((s) => String(s.seq));
  const executed = [];
  const rejected = [];
  const { logEvent } = await import("./log.mjs");

  for (const log of ordered) {
    const approvals = (log.delete_approvals && typeof log.delete_approvals === "object") ? log.delete_approvals : {};
    const allApproved = stageSeqs.length > 0 && stageSeqs.every((seq) => approvals[seq]?.decision === "approve");
    const lbl = labelOfRow(log.before_data);

    if (allApproved) {
      await executeDeletePayload(db, { projectId, log, userId });
      const summary = lbl ? `حذف نهایی شد (تأییدشده در همهٔ مراحل): ${lbl}` : "حذف نهایی شد (تأییدشده در همهٔ مراحل)";
      const { rows: [doneRow] } = await db.query(
        `UPDATE request_change_log
            SET delete_status = 'executed', executed_at = now(), executed_by = $4, summary_value = $5
          WHERE id = $1 AND project_id = $2 AND report_id = $3
          RETURNING *`,
        [log.id, projectId, reportId, userId || null, summary]);
      await db.query(
        `INSERT INTO request_note (project_id, report_id, stage_seq, body, created_by)
         VALUES ($1,$2,$3,$4,$5)`,
        [projectId, reportId, snapshot?.stageSeq || stageSeqs.length,
          `حذف نهایی ردیف${lbl ? ` «${lbl}»` : ""} پس از تأیید حذف در همهٔ مراحل و تأیید نهایی مرحلهٔ آخر انجام و در تاریخچه ثبت شد.`,
          userId || null]);
      await logEvent(db, {
        projectId,
        section: "reports",
        entityType: log.form_key,
        entityId: log.entity_id,
        label: lbl || log.form_key,
        action: "deleted",
        comment: `حذف نهایی از طریق درخواست گردش کار پس از تأیید همهٔ مراحل`,
        userId: userId || null,
      });
      executed.push(doneRow);
    } else {
      const summary = lbl ? `عدم تأیید حذف (ردیف حفظ شد): ${lbl}` : "عدم تأیید حذف (ردیف حفظ شد)";
      const { rows: [rejRow] } = await db.query(
        `UPDATE request_change_log
            SET delete_status = 'rejected', summary_value = $4
          WHERE id = $1 AND project_id = $2 AND report_id = $3
          RETURNING *`,
        [log.id, projectId, reportId, summary]);
      await db.query(
        `INSERT INTO request_note (project_id, report_id, stage_seq, body, created_by)
         VALUES ($1,$2,$3,$4,$5)`,
        [projectId, reportId, snapshot?.stageSeq || stageSeqs.length,
          `درخواست حذف ردیف${lbl ? ` «${lbl}»` : ""} به دلیل عدم تأیید حذف توسط همهٔ مراحل تأییدکنندهٔ نهایی اجرا نشد و ردیف حفظ گردید.`,
          userId || null]);
      rejected.push(rejRow);
    }
  }
  return { executed, rejected };
}

export async function rejectPendingDeletes(db, { projectId, reportId }) {
  await db.query(
    `UPDATE request_change_log
        SET delete_status = 'rejected',
            summary_value = CASE WHEN summary_value LIKE 'درخواست حذف%' OR summary_value LIKE 'تأیید حذف%'
              THEN 'درخواست لغو شد (حذف اجرا نشد)'
              ELSE summary_value END
      WHERE project_id = $1 AND report_id = $2 AND action = 'delete' AND delete_status = 'pending'`,
    [projectId, reportId]);
}

function buildStageDeleteVotes(stagesMeta = [], approvalsObj = {}) {
  const approvals = (approvalsObj && typeof approvalsObj === "object") ? approvalsObj : {};
  return (stagesMeta || []).map((st) => {
    const seqKey = String(st.seq);
    const v = approvals[seqKey] || null;
    return {
      stageSeq: st.seq,
      stageName: st.name || v?.stageName || `مرحله ${st.seq}`,
      decision: v?.decision || null,
      byName: v?.byName || null,
      at: v?.at || null,
      comment: v?.comment || null,
    };
  });
}

/**
 * History of change requests on an entity (or a PMS + its versions), ordered newest request first,
 * showing every workflow stage that changed/decided it with stage colors and comments.
 */
export async function entityChangeHistory(db, {
  projectId, formKey, entityId = null, pmsId = null, includePmsChildren = false, userId = null,
}) {
  if (!entityId && !pmsId) return [];
  const { rows: logs } = includePmsChildren && pmsId
    ? await db.query(
      `SELECT l.*, r.report_no, r.title AS report_title, r.report_date::text AS report_date,
              r.status AS report_status, r.stage_seq AS report_stage_seq, r.created_at AS report_created_at,
              t.workflow_id AS type_workflow_id,
              COALESCE(u.display_name, u.email) AS actor_name
         FROM request_change_log l
         JOIN report r ON r.id = l.report_id
         JOIN report_type t ON t.id = r.report_type_id
         LEFT JOIN app_user u ON u.id = l.created_by
        WHERE l.project_id = $1 AND l.pms_id = $2 AND l.form_key IN ('pms', 'version')
        ORDER BY r.created_at DESC, l.created_at DESC`,
      [projectId, pmsId])
    : await db.query(
      `SELECT l.*, r.report_no, r.title AS report_title, r.report_date::text AS report_date,
              r.status AS report_status, r.stage_seq AS report_stage_seq, r.created_at AS report_created_at,
              t.workflow_id AS type_workflow_id,
              COALESCE(u.display_name, u.email) AS actor_name
         FROM request_change_log l
         JOIN report r ON r.id = l.report_id
         JOIN report_type t ON t.id = r.report_type_id
         LEFT JOIN app_user u ON u.id = l.created_by
        WHERE l.project_id = $1 AND l.form_key = $2 AND l.entity_id = $3
        ORDER BY r.created_at DESC, l.created_at DESC`,
      [projectId, formKey, entityId]);

  if (!logs.length) return [];
  const reportIds = [...new Set(logs.map((l) => l.report_id))];
  const workflowIds = [...new Set(logs.map((l) => l.workflow_id || l.type_workflow_id).filter(Boolean))];

  const { rows: stages } = workflowIds.length
    ? await db.query(
      "SELECT workflow_id, seq, name, change_color FROM report_stage WHERE project_id = $1 AND workflow_id = ANY($2::uuid[]) ORDER BY seq",
      [projectId, workflowIds])
    : { rows: [] };
  const { rows: decisions } = await db.query(
    `SELECT d.report_id, d.stage_seq, d.action, d.comment, d.at, COALESCE(u.display_name, u.email) AS by_name
       FROM report_decision d LEFT JOIN app_user u ON u.id = d.user_id
      WHERE d.project_id = $1 AND d.report_id = ANY($2::uuid[])
      ORDER BY d.at`, [projectId, reportIds]);
  const { rows: notes } = await db.query(
    `SELECT n.report_id, n.stage_seq, n.body, n.created_at, COALESCE(u.display_name, u.email) AS by_name
       FROM request_note n LEFT JOIN app_user u ON u.id = n.created_by
      WHERE n.project_id = $1 AND n.report_id = ANY($2::uuid[])
      ORDER BY n.created_at`, [projectId, reportIds]);

  const approverByReport = new Map();
  if (userId) {
    const openPendingReportIds = [...new Set(logs.filter((l) => l.report_status === "open" && l.action === "delete" && l.delete_status === "pending").map((l) => l.report_id))];
    for (const rid of openPendingReportIds) {
      try {
        const st = await rp.snapshotOf(db, { projectId, reportId: rid });
        approverByReport.set(rid, wf.isStageFinalApprover(st.snapshot, st.snapshot.stageSeq, userId));
      } catch {
        approverByReport.set(rid, false);
      }
    }
  }

  const byReport = new Map();
  for (const l of logs) {
    if (!byReport.has(l.report_id)) {
      byReport.set(l.report_id, {
        reportId: l.report_id,
        reportNo: l.report_no,
        reportTitle: l.report_title || l.report_no,
        reportDate: l.report_date,
        status: l.report_status,
        reportStageSeq: l.report_stage_seq,
        workflowId: l.workflow_id || l.type_workflow_id,
        action: l.action,
        createdAt: l.report_created_at,
        logs: [],
      });
    }
    byReport.get(l.report_id).logs.push(l);
  }

  const out = [];
  for (const req of byReport.values()) {
    const wfStages = stages.filter((s) => s.workflow_id === req.workflowId);
    const reqDecs = decisions.filter((d) => d.report_id === req.reportId);
    const reqNotes = notes.filter((n) => n.report_id === req.reportId);
    const deleteLog = req.logs.find((l) => l.action === "delete") || null;
    const deleteApprovals = deleteLog?.delete_approvals || {};
    const stageDeleteVotes = deleteLog ? buildStageDeleteVotes(wfStages, deleteApprovals) : [];
    const canDecideDelete = !!(deleteLog && deleteLog.delete_status === "pending" && req.status === "open" && approverByReport.get(req.reportId));
    const myStageDeleteDecision = deleteLog ? (deleteApprovals?.[String(req.reportStageSeq)]?.decision || null) : null;

    const seqs = [...new Set([
      ...wfStages.map((s) => s.seq),
      ...req.logs.map((l) => l.stage_seq),
      ...reqDecs.map((d) => d.stage_seq),
      ...Object.keys(deleteApprovals).map((k) => Number(k)).filter(Number.isFinite),
    ])].sort((a, b) => a - b);

    const stageRows = [];
    for (const seq of seqs) {
      const sLogs = req.logs.filter((l) => l.stage_seq === seq);
      const sDecs = reqDecs.filter((d) => d.stage_seq === seq);
      const sNotes = reqNotes.filter((n) => n.stage_seq === seq);
      const sDelVote = deleteApprovals?.[String(seq)] || null;
      if (!sLogs.length && !sDecs.length && !sNotes.length && !sDelVote) continue;
      const meta = wfStages.find((s) => s.seq === seq);
      const approved = [...sDecs].reverse().find((d) => d.action === "approved");
      const rejected = [...sDecs].reverse().find((d) => d.action === "returned" || d.action === "cancelled");
      const delVoteLabel = sDelVote
        ? `${sDelVote.decision === "approve" ? "تأیید حذف" : "عدم تأیید حذف"} (${sDelVote.byName || "—"})`
        : null;
      const comments = [
        ...sLogs.map((l) => l.comment).filter(Boolean),
        ...sDecs.map((d) => (d.comment ? `${d.by_name || ""}: ${d.comment}`.trim() : null)).filter(Boolean),
        ...sNotes.map((n) => `${n.by_name || ""}: ${n.body}`.trim()),
      ];
      stageRows.push({
        stageSeq: seq,
        stageName: sLogs[0]?.stage_name || sDelVote?.stageName || meta?.name || `مرحله ${seq}`,
        color: sLogs[0]?.stage_color || meta?.change_color || null,
        approvedAt: approved?.at || null,
        rejectedAt: rejected?.at || null,
        decisionAction: rejected?.action || approved?.action || null,
        value: [
          ...sLogs.map((l) => `${l.form_key === "version" ? "[نسخه] " : ""}${l.summary_value || ""}`).filter(Boolean),
          ...(delVoteLabel ? [delVoteLabel] : []),
        ].join(" ؛ "),
        changedFields: sLogs[0]?.changed_fields || {},
        deleteDecision: sDelVote?.decision || null,
        comments: comments.join(" | ") || null,
      });
    }
    out.push({
      reportId: req.reportId,
      reportNo: req.reportNo,
      reportTitle: req.reportTitle,
      reportDate: req.reportDate,
      status: req.status,
      action: req.logs[0]?.action || req.action,
      createdAt: req.createdAt,
      changeId: deleteLog?.id || req.logs[0]?.id || null,
      deleteStatus: deleteLog?.delete_status || null,
      deleteApprovals,
      executedAt: deleteLog?.executed_at || null,
      stageDeleteVotes,
      canDecideDelete,
      myStageDeleteDecision,
      currentStageSeq: req.reportStageSeq,
      stages: stageRows,
    });
  }
  return out;
}

/**
 * Which entity IDs were created, updated, or deleted across the given requests (for preview pages).
 */
export async function changedEntitiesForRequests(db, { projectId, formKey, reportIds = [] }) {
  const ids = [...new Set((reportIds || []).filter(Boolean))];
  if (!ids.length) {
    return { entityIds: [], createdIds: [], updatedIds: [], deletedIds: [], pmsIds: [], versionIds: [], deletedItems: [] };
  }
  const keys = formKey === "pms" ? ["pms", "version"] : [formKey];
  const { rows } = await db.query(
    `SELECT l.*
       FROM request_change_log l
      WHERE l.project_id = $1 AND l.report_id = ANY($2::uuid[]) AND l.form_key = ANY($3::text[])
      ORDER BY l.created_at DESC`,
    [projectId, ids, keys]);

  const entityIds = new Set();
  const createdIds = new Set();
  const updatedIds = new Set();
  const deletedIds = new Set();
  const pmsIds = new Set();
  const versionIds = new Set();
  const deletedItems = [];

  for (const r of rows) {
    entityIds.add(r.entity_id);
    if (r.pms_id) pmsIds.add(r.pms_id);
    if (r.version_id) versionIds.add(r.version_id);
    if (r.action === "create") createdIds.add(r.entity_id);
    else if (r.action === "update") updatedIds.add(r.entity_id);
    else if (r.action === "delete") {
      deletedIds.add(r.entity_id);
      deletedItems.push({
        entityId: r.entity_id,
        formKey: r.form_key,
        parentId: r.parent_id,
        pmsId: r.pms_id,
        versionId: r.version_id,
        beforeData: r.before_data,
        reportId: r.report_id,
        stageColor: r.stage_color,
        stageName: r.stage_name,
        summaryValue: r.summary_value,
      });
    }
  }
  return {
    entityIds: [...entityIds],
    createdIds: [...createdIds],
    updatedIds: [...updatedIds],
    deletedIds: [...deletedIds],
    pmsIds: [...pmsIds],
    versionIds: [...versionIds],
    deletedItems,
  };
}

/**
 * Grouped per-form changes for a single request (used by /desk horizontal subforms),
 * aggregating multiple edits of the same entity within the same stage into a single
 * row with all changed fields combined, plus WBS tree ancestors for tree forms.
 */
export async function requestFormChanges(db, { projectId, reportId, userId = null, snapshot = null }) {
  const { rows: logs } = await db.query(
    `SELECT l.*, COALESCE(u.display_name, u.email) AS actor_name
       FROM request_change_log l LEFT JOIN app_user u ON u.id = l.created_by
      WHERE l.project_id = $1 AND l.report_id = $2
      ORDER BY l.created_at ASC`,
    [projectId, reportId]);

  const stagesMeta = snapshot?.stages || [];
  const isOpen = snapshot?.status === "open";
  const curSeq = snapshot?.stageSeq || null;
  const isApprover = !!(userId && isOpen && curSeq != null && wf.isStageFinalApprover(snapshot, curSeq, userId));

  const byForm = {};
  const groupedByKey = new Map();
  const needParentsFor = new Set();

  for (const l of logs) {
    if (!byForm[l.form_key]) {
      byForm[l.form_key] = { formKey: l.form_key, label: FORM_LABELS_FA[l.form_key] || l.form_key, items: [], ancestors: {} };
    }
    const isDelete = l.action === "delete";
    const deleteApprovals = (l.delete_approvals && typeof l.delete_approvals === "object") ? l.delete_approvals : {};
    const stageDeleteVotes = isDelete ? buildStageDeleteVotes(stagesMeta, deleteApprovals) : [];
    const canDecideDelete = !!(isDelete && l.delete_status === "pending" && isApprover);
    const myStageDeleteDecision = isDelete && curSeq != null ? (deleteApprovals?.[String(curSeq)]?.decision || null) : null;
    const allStagesApprovedDelete = isDelete && stagesMeta.length > 0 && stagesMeta.every((st) => deleteApprovals?.[String(st.seq)]?.decision === "approve");
    const logChanged = (l.changed_fields && typeof l.changed_fields === "object") ? l.changed_fields : {};

    // Aggregate per (form_key, entity_id, stage_seq) so each entity appears once per stage with all merged changes
    const aggKey = `${l.form_key}:${l.entity_id}:${l.stage_seq}`;
    const existing = groupedByKey.get(aggKey);
    if (!existing) {
      const actors = new Set();
      if (l.actor_name) actors.add(l.actor_name);
      const entry = {
        id: l.id,
        changeId: l.id,
        entityId: l.entity_id,
        pmsId: l.pms_id,
        versionId: l.version_id,
        parentId: l.parent_id,
        action: l.action,
        stageSeq: l.stage_seq,
        stageName: l.stage_name,
        stageColor: l.stage_color,
        beforeData: l.before_data,
        afterData: l.after_data,
        changedFields: { ...logChanged },
        summaryValue: l.summary_value,
        comment: l.comment,
        actorName: l.actor_name || null,
        _actors: actors,
        createdAt: l.created_at,
        deleteStatus: l.delete_status || null,
        deleteApprovals,
        executedAt: l.executed_at || null,
        stageDeleteVotes,
        canDecideDelete,
        myStageDeleteDecision,
        allStagesApprovedDelete,
        currentStageSeq: curSeq,
      };
      groupedByKey.set(aggKey, entry);
      byForm[l.form_key].items.push(entry);
    } else {
      if (l.actor_name) existing._actors.add(l.actor_name);
      existing.actorName = [...existing._actors].join("، ") || existing.actorName;
      existing.createdAt = l.created_at;
      existing.parentId = l.parent_id || existing.parentId;
      existing.pmsId = l.pms_id || existing.pmsId;
      existing.versionId = l.version_id || existing.versionId;
      existing.stageName = l.stage_name || existing.stageName;
      existing.stageColor = l.stage_color || existing.stageColor;
      if (l.comment) {
        existing.comment = existing.comment && existing.comment !== l.comment
          ? `${existing.comment} | ${l.comment}`
          : l.comment;
      }
      if (isDelete) {
        existing.id = l.id;
        existing.changeId = l.id;
        existing.action = "delete";
        existing.deleteStatus = l.delete_status || null;
        existing.deleteApprovals = deleteApprovals;
        existing.executedAt = l.executed_at || null;
        existing.stageDeleteVotes = stageDeleteVotes;
        existing.canDecideDelete = canDecideDelete;
        existing.myStageDeleteDecision = myStageDeleteDecision;
        existing.allStagesApprovedDelete = allStagesApprovedDelete;
        existing.summaryValue = l.summary_value;
      } else {
        existing.afterData = l.after_data ?? existing.afterData;
        for (const [fk, fv] of Object.entries(logChanged)) {
          if (existing.changedFields[fk]) {
            const origBefore = existing.changedFields[fk].before;
            if (JSON.stringify(origBefore) === JSON.stringify(fv.after)) {
              delete existing.changedFields[fk];
            } else {
              existing.changedFields[fk] = { before: origBefore, after: fv.after };
            }
          } else {
            existing.changedFields[fk] = { before: fv.before, after: fv.after };
          }
        }
        if (existing.action !== "create" && l.action === "create") existing.action = "create";
        existing.summaryValue = summarizeChanges(existing.action, existing.changedFields, existing.afterData, existing.beforeData);
      }
    }

    if (["wbs", "activity", "planning"].includes(l.form_key) && l.parent_id) {
      needParentsFor.add(l.parent_id);
    }
  }

  for (const f of Object.values(byForm)) {
    for (const item of f.items) delete item._actors;
    f.items.sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
  }

  if (needParentsFor.size) {
    const { rows: chain } = await db.query(
      `WITH RECURSIVE anc AS (
         SELECT id, parent_id, code, name, 0 AS depth FROM wbs_node WHERE project_id = $1 AND id = ANY($2::uuid[])
         UNION ALL
         SELECT n.id, n.parent_id, n.code, n.name, anc.depth + 1
           FROM wbs_node n JOIN anc ON anc.parent_id = n.id
          WHERE n.project_id = $1
       )
       SELECT DISTINCT id, parent_id, code, name, depth FROM anc ORDER BY depth DESC`,
      [projectId, [...needParentsFor]]);
    const nodeById = new Map(chain.map((n) => [n.id, n]));
    for (const fk of ["wbs", "activity", "planning"]) {
      if (!byForm[fk]) continue;
      for (const item of byForm[fk].items) {
        const path = [];
        let cur = item.parentId ? nodeById.get(item.parentId) : null;
        const guard = new Set();
        while (cur && !guard.has(cur.id)) {
          guard.add(cur.id);
          path.unshift({ id: cur.id, code: cur.code, name: cur.name });
          cur = cur.parent_id ? nodeById.get(cur.parent_id) : null;
        }
        item.parentChain = path;
      }
    }
  }
  return byForm;
}
