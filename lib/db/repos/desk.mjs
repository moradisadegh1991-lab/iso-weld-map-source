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

/** Where a request of a form opens: the form's own page, with the request named. */
export function linkOf(type, reportId) {
  if (type.code === "CR") return `/contract-reports?report=${reportId}`;
  if (type.code === "DR") return `/daily-reports?report=${reportId}`;
  if (type.form) return `/forms/${encodeURIComponent(type.code)}?report=${reportId}`;
  return null;
}
const startOf = (type) => (type.code === "CR" ? "/contract-reports" : type.code === "DR" ? "/daily-reports" : type.form ? `/forms/${encodeURIComponent(type.code)}` : null);

export async function deskOf(db, { projectId, userId, contractId = null, contractIds = null, allowType = () => true }) {
  const types = (await rp.reportTypes(db, { projectId, contractId })).filter((t) => t.workflow_id && t.active !== false && allowType(t)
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
  const typeTree = await db.query("SELECT id, parent_id, name FROM workflow WHERE project_id = $1 ORDER BY seq, name", [projectId]);
  for (const type of types) {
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
    if (inWorkflow || canCreate) participatingCodes.add(type.code);
    if (canCreate && startOf(type)) start.push({ code: type.code, name: type.name, href: startOf(type), contractId: type.form_contract_id || null });
    const { rows } = await db.query(
      `SELECT r.id, r.contract_id, r.report_no, r.report_date::text AS report_date, r.title, r.status, r.stage_seq, r.created_by, r.created_at,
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
        typeCode: type.code,
        typeName: type.name,
        reportNo: r.report_no,
        reportDate: r.report_date,
        title: r.title,
        createdAt: r.created_at,
        acted: r.acted,
        href: linkOf(type, r.id),
      };
      if (r.status !== "open") {
        const stName = rStages.find((x) => x.seq === r.stage_seq)?.name || null;
        archive.push({ ...base, status: r.status, stageSeq: r.stage_seq, stageName: stName });
        continue;
      }
      // an open request: its deadlines applied, then what waits on this member
      const s = await rp.snapshotOf(db, { projectId, reportId: r.id });
      const snap = s.snapshot;
      if (snap.status !== "open") {
        const stName = snap.stages.find((x) => x.seq === snap.stageSeq)?.name || null;
        archive.push({ ...base, status: snap.status, stageSeq: snap.stageSeq, stageName: stName });
        continue;
      }
      const stage = snap.stages.find((x) => x.seq === snap.stageSeq);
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
  const countByCode = new Map();
  for (const row of [...active, ...archive]) countByCode.set(row.typeCode, (countByCode.get(row.typeCode) || 0) + 1);
  const applicable = new Set([...countByCode.keys(), ...participatingCodes]);
  const nodes = new Map(typeTree.rows.map((w) => [w.id, { id: w.id, name: w.name, parentId: w.parent_id, children: [] }]));
  const roots = [];
  for (const node of nodes.values()) (nodes.get(node.parentId)?.children || roots).push(node);
  for (const type of types.filter((entry) => applicable.has(entry.code))) {
    (nodes.get(type.workflow_id)?.children || roots).push({ id: `type:${type.code}`, code: type.code, name: type.name, count: countByCode.get(type.code) || 0 });
  }
  const prune = (node) => {
    if (node.code) return node;
    const children = node.children.map(prune).filter((item) => item.code || item.children.length);
    return { ...node, children, count: children.reduce((sum, item) => sum + (item.count || 0), 0) };
  };
  return { active, archive, start, types: roots.map(prune).filter((item) => item.code || item.children.length) };
}
