/**
 * A member's desk (owner's requirements of 2026-10-22, items 13 and 14):
 * every request — a report of a form that follows a workflow — they take
 * part in, in two lists: the active ones (still in their workflow) and the
 * archive (approved or cancelled); and the forms they may start, those whose
 * first stage gives them the right to create.
 *
 * Taking part: a member of one of its workflow's groups (by name or through
 * a duty held today), its maker, or someone it was sent to. An active
 * request says what waits on the member now — sign, approve, return — read
 * from the same rules the request's own page follows (lib/reports/
 * workflow.mjs), with its stage's deadline and the member's review days.
 * Reading a request applies its stage deadlines first (reports.snapshotOf).
 * Call inside `withProject`.
 */
import * as rp from "./reports.mjs";
import * as wf from "../../reports/workflow.mjs";
import { ALL_TABS } from "../../platform/navigation.mjs";

const TAB_TITLE_BY_HREF = new Map(ALL_TABS.map((t) => [t.href, t.title]));

/**
 * Build the list of accessible forms/tiles for a user in a workflow:
 * includes EPS change-tracked forms, daily reports (/contract-reports, /daily-reports),
 * and every other tile or custom form (/forms/<code>) granted to the user in the workflow.
 */
export function buildAccessibleForms({
  tileSet = new Set(),
  pFormKeys = new Set(),
  hasExplicitTiles = false,
  formChanges = {},
  customFormTypes = [],
  reportTypeCode = null,
}) {
  const out = [];
  const seenHref = new Set();
  const push = (item) => {
    if (!item || !item.href || seenHref.has(item.href)) return;
    seenHref.add(item.href);
    out.push(item);
  };

  if (!hasExplicitTiles || tileSet.has("/eps") || formChanges.pms || formChanges.version) {
    push({ formKey: "pms", label: "PMS و EPS", href: "/eps", tracked: true });
  }
  if (!hasExplicitTiles || tileSet.has("/eps/wbs") || pFormKeys.has("wbs") || formChanges.wbs) {
    push({ formKey: "wbs", label: "ساختار شکست کار (WBS)", href: "/eps/wbs", tracked: true });
  }
  if (!hasExplicitTiles || tileSet.has("/eps/activities") || pFormKeys.has("activity") || formChanges.activity) {
    push({ formKey: "activity", label: "فعالیت‌ها (P6)", href: "/eps/activities", tracked: true });
  }
  if (!hasExplicitTiles || tileSet.has("/eps/planning") || pFormKeys.has("planning") || formChanges.planning) {
    push({ formKey: "planning", label: "Planning — برنامهٔ نسخه", href: "/eps/planning", tracked: true });
  }
  if (tileSet.has("/eps/progress") || pFormKeys.has("progress") || formChanges.progress) {
    push({ formKey: "progress", label: "ثبت کار روزانه", href: "/eps/progress", tracked: true });
  }
  if (tileSet.has("/contract-reports") || reportTypeCode === "CR") {
    push({ formKey: "contract-reports", label: TAB_TITLE_BY_HREF.get("/contract-reports") || "گزارش روزانهٔ قرارداد", href: "/contract-reports", tracked: false });
  }
  if (tileSet.has("/daily-reports") || reportTypeCode === "DR") {
    push({ formKey: "daily-reports", label: TAB_TITLE_BY_HREF.get("/daily-reports") || "گزارش روزانه", href: "/daily-reports", tracked: false });
  }

  const customByHref = new Map((customFormTypes || []).map((ft) => [`/forms/${ft.code}`, ft]));
  for (const href of tileSet) {
    if (seenHref.has(href) || !href || href === "/" || href === "/desk") continue;
    const custom = customByHref.get(href);
    if (custom) {
      push({ formKey: `form:${custom.code}`, label: custom.name || custom.code, href, tracked: false });
      continue;
    }
    const title = TAB_TITLE_BY_HREF.get(href);
    if (title) {
      push({ formKey: `tile:${href}`, label: title, href, tracked: false });
    }
  }
  return out;
}

/** Where a request of a form opens: the form's own page, with the request named. */
export function linkOf(type, reportId) {
  if (type.code === "CR") return `/contract-reports?report=${reportId}`;
  if (type.code === "DR") return `/daily-reports?report=${reportId}`;
  if (type.form) return `/forms/${encodeURIComponent(type.code)}?report=${reportId}`;
  return null;
}
const startOf = (type) => (type.code === "CR" ? "/contract-reports" : type.code === "DR" ? "/daily-reports" : type.form ? `/forms/${encodeURIComponent(type.code)}` : null);

/** Extract human-readable responsible users / duties / groups for a workflow stage. */
export function assigneesOf(stage) {
  if (!stage) return [];
  const names = new Set();
  for (const g of stage.groups || []) {
    for (const m of g.members || []) {
      if (m.name) names.add(m.name);
    }
    if (!g.members?.length) {
      for (const d of g.duties || []) if (d.name) names.add(d.name);
      if (!g.duties?.length && g.name) names.add(g.name);
    }
  }
  if (stage.approverName) names.add(stage.approverName);
  if (stage.approverDutyName) names.add(stage.approverDutyName);
  return [...names];
}

export async function deskOf(db, { projectId, userId, contractId = null, contractIds = null, allowType = () => true }) {
  const allTypes = (await rp.reportTypes(db, { projectId, contractId })).filter((t) => t.workflow_id && t.active !== false
    && (!t.form_contract_id || (contractId ? t.form_contract_id === contractId : (!contractIds || contractIds.includes(t.form_contract_id)))));
  const active = [], archive = [], start = [];
  const participatingCodes = new Set();
  const stageCache = new Map();
  const stagesFor = async (type, cid) => {
    const eff = cid || type.form_contract_id || contractId || null;
    if (!eff || eff === contractId) return type.stages;
    const key = `${type.id}:${eff}`;
    if (!stageCache.has(key)) stageCache.set(key, await rp.workflowOf(db, { projectId, reportTypeId: type.id, contractId: eff }));
    return stageCache.get(key);
  };
  const typeWfIds = [...new Set(allTypes.map((t) => t.workflow_id).filter(Boolean))];
  const { rows: rawWorkflows } = await db.query(
    `SELECT w.id, w.parent_id, w.code, w.name, w.contract_id, w.active, w.header_fields, w.subforms, w.cover_enabled
       FROM workflow w
      WHERE w.project_id = $1
        AND ($2::uuid IS NULL OR w.contract_id IS NULL OR w.contract_id = $2::uuid OR w.id = ANY($3::uuid[]))
      ORDER BY w.seq, w.name`,
    [projectId, contractId || null, typeWfIds]);
  const workflowById = new Map(rawWorkflows.map((w) => [w.id, w]));
  const typeTree = { rows: rawWorkflows };
  const types = [];
  for (const type of allTypes) {
    const wfMeta = workflowById.get(type.workflow_id) || null;
    const stages = type.stages;
    let inWorkflow = wf.canView(stages, userId);
    let canCreate = stages.length > 0 && wf.checkCreate(stages, userId).ok;
    if (!contractId && contractIds?.length && !type.form_contract_id) {
      for (const cid of contractIds) {
        const cStages = await stagesFor(type, cid);
        if (!inWorkflow && wf.canView(cStages, userId)) inWorkflow = true;
        if (!canCreate && cStages.length > 0 && wf.checkCreate(cStages, userId).ok) canCreate = true;
      }
    }
    // Workflow-defined access takes precedence over global tile narrowing; keep allowType for non-participating types
    if (!inWorkflow && !canCreate && !allowType(type)) continue;
    types.push(type);
    if (inWorkflow || canCreate) participatingCodes.add(type.code);
    if (canCreate && startOf(type)) start.push({ code: type.code, name: type.name, href: startOf(type), contractId: type.form_contract_id || null });
    const { rows } = await db.query(
      `SELECT r.id, r.contract_id, r.report_no, r.report_date::text AS report_date, r.title, r.status, r.stage_seq, r.created_by, r.created_at,
          GREATEST(
            r.created_at,
            COALESCE((SELECT MAX(v.edited_at) FROM report_version v WHERE v.report_id = r.id), r.created_at),
            COALESCE((SELECT MAX(d.at) FROM report_decision d WHERE d.report_id = r.id), r.created_at),
            COALESCE((SELECT MAX(s.at) FROM report_signature s WHERE s.report_id = r.id), r.created_at)
          ) AS updated_at,
          EXISTS (SELECT 1 FROM workflow_event e WHERE e.project_id = $1 AND e.entity_type = 'report' AND e.entity_id = r.id AND e.user_id = $3) AS acted,
          EXISTS (SELECT 1 FROM report_recipient x WHERE x.report_id = r.id AND x.user_id = $3) AS is_recipient
         FROM report r WHERE r.project_id = $1 AND r.report_type_id = $2
          AND ($4::uuid[] IS NULL OR r.contract_id IS NULL OR r.contract_id = ANY($4))
          AND ($5::uuid IS NULL OR COALESCE(r.contract_id, $6::uuid) IS NULL OR COALESCE(r.contract_id, $6::uuid) = $5::uuid)
        ORDER BY r.report_date DESC, r.report_no DESC`,
      [projectId, type.id, userId, contractIds, contractId, type.form_contract_id || null]);
    for (const r of rows) {
      const rContractId = r.contract_id || type.form_contract_id || null;
      const rStages = await stagesFor(type, rContractId);
      if (!wf.canView(rStages, userId) && r.created_by !== userId && !r.is_recipient) continue;
      const base = {
        id: r.id,
        contractId: rContractId,
        workflowId: type.workflow_id || null,
        workflowCode: wfMeta?.code || null,
        workflowName: wfMeta?.name || null,
        typeCode: type.code,
        typeName: type.name,
        reportNo: r.report_no,
        reportDate: r.report_date,
        title: r.title,
        createdBy: r.created_by,
        isMine: r.created_by === userId,
        createdAt: r.created_at,
        updatedAt: r.updated_at || r.created_at,
        acted: r.acted,
        href: linkOf(type, r.id),
      };
      if (r.status !== "open") {
        const stName = rStages.find((x) => x.seq === r.stage_seq)?.name || null;
        archive.push({ ...base, status: r.status, stageSeq: r.stage_seq, stageName: stName, currentAssignee: null, currentAssignees: [] });
        continue;
      }
      // an open request: its deadlines applied, then what waits on this member
      const s = await rp.snapshotOf(db, { projectId, reportId: r.id });
      const snap = s.snapshot;
      if (snap.status !== "open") {
        const stName = snap.stages.find((x) => x.seq === snap.stageSeq)?.name || null;
        archive.push({ ...base, status: snap.status, stageSeq: snap.stageSeq, stageName: stName, currentAssignee: null, currentAssignees: [] });
        continue;
      }
      const stage = snap.stages.find((x) => x.seq === snap.stageSeq);
      const currentAssignees = assigneesOf(stage);
      const mine = wf.groupsOf(snap.stages, userId, snap.stageSeq);
      const waits = [];
      if (mine.some((g) => wf.checkSign(snap, userId, g.groupId).ok)) waits.push("sign");
      if (wf.checkApprove(snap, userId).ok) waits.push("approve");
      if (mine.length && wf.checkReturn(snap, userId, "-").ok) waits.push("return");
      const due = wf.reviewDue(snap, snap.stageSeq).filter((d) => d.due && mine.some((g) => g.groupId === d.groupId)).map((d) => d.due).sort()[0] || null;
      const deadlineAt = stage?.deadlineDays
        ? new Date(Number((wf.arrivedAt(snap, snap.stageSeq) + BigInt(stage.deadlineDays) * 86400000000n) / 1000n)).toISOString() : null;
      active.push({
        ...base,
        editable: wf.checkEdit(snap, userId).ok,
        deletable: wf.checkCancel(snap, userId, "-").ok,
        status: "open",
        stageSeq: snap.stageSeq,
        stageName: stage?.name || null,
        currentAssignee: currentAssignees.length ? currentAssignees.join("، ") : null,
        currentAssignees,
        atMyStage: mine.length > 0,
        waits,
        reviewDue: due,
        overdue: !!due && Date.parse(due) < Date.now() && waits.includes("sign"),
        deadlineAt,
      });
    }
  }
  // what waits on the member first, then the rest; newest first within each
  active.sort((a, b) => (b.waits.length > 0) - (a.waits.length > 0) || String(b.reportDate).localeCompare(String(a.reportDate)));
  archive.sort((a, b) => String(b.reportDate).localeCompare(String(a.reportDate)));

  // Actionable & accessible workflows where user participates (lifted from attached duties/members)
  const customFormTypes = allTypes.filter((t) => t.form);
  const actionableWorkflows = [];
  const accessibleWorkflows = [];
  const participatingWfIds = new Set();
  for (const w of rawWorkflows) {
    if (w.active === false) continue;
    const wfStages = await rp.workflowOf(db, { projectId, workflowId: w.id, contractId });
    if (!wfStages.length) continue;
    const hasView = wf.canView(wfStages, userId);
    const hasCreate = wf.checkCreate(wfStages, userId).ok || wfStages.some((st) => wf.rightsAt(wfStages, userId, st.seq).has("create"));
    const hasDelete = wfStages.some((st) => wf.rightsAt(wfStages, userId, st.seq).has("delete"));
    if (!hasView && !hasCreate && !hasDelete) continue;
    participatingWfIds.add(w.id);

    const tileSet = new Set();
    const pFormKeys = new Set();
    let hasExplicitTiles = false;
    for (const st of wfStages) {
      for (const g of st.groups || []) {
        for (const m of g.members || []) {
          if (m.userId !== userId) continue;
          for (const gr of m.grants || [m]) {
            if ((gr.tiles || []).length || Object.keys(gr.planningForms || {}).length) hasExplicitTiles = true;
            for (const t of gr.tiles || []) tileSet.add(t);
            for (const k of Object.keys(gr.planningForms || {})) pFormKeys.add(k);
          }
        }
      }
    }
    const accessibleForms = buildAccessibleForms({ tileSet, pFormKeys, hasExplicitTiles, customFormTypes });

    const headerFields = Array.isArray(w.header_fields) ? w.header_fields : [];
    const subforms = Array.isArray(w.subforms) ? w.subforms : [];
    const fieldHistory = {};
    const listKeys = headerFields.filter((f) => ["listbox", "combobox"].includes(f.type)).map((f) => f.key);
    if (listKeys.length && (hasCreate || hasDelete)) {
      const { rows: prevVersions } = await db.query(
        `SELECT v.content
           FROM report_version v
           JOIN report r ON r.id = v.report_id
           JOIN report_type t ON t.id = r.report_type_id
          WHERE r.project_id = $1 AND t.workflow_id = $2 AND r.status <> 'cancelled'
          ORDER BY v.edited_at DESC LIMIT 200`,
        [projectId, w.id]);
      for (const fk of listKeys) {
        const vals = new Set();
        for (const pv of prevVersions) {
          const h = pv.content?.header;
          const raw = h && typeof h === "object" ? (h.base && typeof h.base === "object" ? h.base[fk] : h[fk]) : null;
          if (raw !== undefined && raw !== null && String(raw).trim() !== "") vals.add(String(raw).trim());
        }
        fieldHistory[fk] = [...vals];
      }
    }

    const wfEntry = {
      id: w.id,
      code: w.code || null,
      name: w.name,
      headerFields,
      subforms,
      coverEnabled: !!w.cover_enabled,
      canCreate: hasCreate,
      canDelete: hasDelete,
      accessibleForms,
      fieldHistory,
    };
    accessibleWorkflows.push(wfEntry);
    if (hasCreate || hasDelete) actionableWorkflows.push(wfEntry);
  }

  const actionableWfIds = new Set(actionableWorkflows.map((w) => w.id));
  // Phase 06 + Workflow Requests: include user's own requests AND requests in workflows where user has create/delete or participates
  const myRequests = [...active, ...archive]
    .filter((row) => (row.isMine || actionableWfIds.has(row.workflowId))
      && (!contractId || row.contractId === contractId))
    .sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt) || String(b.reportDate).localeCompare(String(a.reportDate)));

  // Dedicated list of workflows in which the user has created/participating requests in the current contract
  const myWfMap = new Map();
  for (const row of myRequests) {
    if (!row.workflowId) continue;
    const prev = myWfMap.get(row.workflowId);
    if (prev) prev.count += 1;
    else myWfMap.set(row.workflowId, { id: row.workflowId, code: row.workflowCode, name: row.workflowName, count: 1 });
  }
  const myWorkflows = [...myWfMap.values()].sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "fa"));

  const countByCode = new Map();
  const countByWf = new Map();
  for (const row of [...active, ...archive]) {
    countByCode.set(row.typeCode, (countByCode.get(row.typeCode) || 0) + 1);
    if (row.workflowId) countByWf.set(row.workflowId, (countByWf.get(row.workflowId) || 0) + 1);
  }
  const applicable = new Set([...countByCode.keys(), ...participatingCodes]);
  const nodes = new Map(typeTree.rows.map((w) => [w.id, {
    id: w.id,
    code: w.code,
    name: w.name,
    parentId: w.parent_id,
    workflowId: participatingWfIds.has(w.id) ? w.id : null,
    children: [],
  }]));
  const roots = [];
  for (const node of nodes.values()) (nodes.get(node.parentId)?.children || roots).push(node);
  for (const type of types.filter((entry) => applicable.has(entry.code))) {
    (nodes.get(type.workflow_id)?.children || roots).push({ id: `type:${type.code}`, code: type.code, name: type.name, workflowId: type.workflow_id, count: countByCode.get(type.code) || 0 });
  }
  const prune = (node) => {
    if (node.code && String(node.id).startsWith("type:")) return node;
    const children = node.children.map(prune).filter((item) => (item.code && String(item.id).startsWith("type:")) || item.workflowId || item.children?.length);
    const childSum = children.reduce((sum, item) => sum + (item.count || 0), 0);
    return { ...node, children, count: children.length ? childSum : (countByWf.get(node.id) || 0) };
  };
  return {
    active,
    archive,
    myRequests,
    myWorkflows,
    actionableWorkflows,
    accessibleWorkflows,
    start,
    types: roots.map(prune).filter((item) => (item.code && String(item.id).startsWith("type:")) || item.workflowId || item.children?.length),
  };
}
