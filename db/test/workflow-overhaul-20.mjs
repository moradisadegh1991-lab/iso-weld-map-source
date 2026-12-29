/**
 * End-to-end verification of the 20-item Workflow, Form Builder, Scope,
 * Auto-Numbering, Recovery, Notifications, and Planned Progress overhaul.
 */
import assert from "node:assert/strict";
import { scratchDir } from "./harness.mjs";

process.env.PGLITE_DIR = await scratchDir("wf-overhaul20-");
const { getDb } = await import("../../lib/server/db.mjs");
const projects = await import("../../lib/db/repos/projects.mjs");
import { withProject } from "../../lib/db/scope.mjs";
import { evaluateConditionalRules, evaluateFormula, evaluateConcat } from "../../lib/forms/conditional-engine.mjs";
import { checkDefinition, checkFormContent } from "../../lib/reports/forms.mjs";
import { workFront, periodColumns } from "../../lib/eps/activities.mjs";
import { plannedPct } from "../../lib/controls/evm.mjs";
import { checkSign } from "../../lib/reports/workflow.mjs";
import * as wfRepo from "../../lib/db/repos/workflows.mjs";
import * as rp from "../../lib/db/repos/reports.mjs";
import * as num from "../../lib/db/repos/numbering.mjs";
import * as notif from "../../lib/db/repos/notifications.mjs";
import * as rc from "../../lib/db/repos/request-changes.mjs";
import * as cd from "../../lib/reports/contract-daily.mjs";

// ── 1. Conditional field engine: PEMDAS parentheses, between, AND/OR/ELSE, concat ──
assert.equal(evaluateFormula("(2 + 3) * 4", {}), 20);
assert.equal(evaluateFormula("2 + 3 * 4", {}), 14);
assert.equal(evaluateFormula("(a + b) / (c - 1)", { a: 10, b: 20, c: 7 }), 5);
assert.equal(evaluateConcat("REQ & - & code & / & rev", { code: "PIP", rev: "02" }), "REQ-PIP/02");

const rules = [
  {
    logicOp: "IF",
    sourceTile: "current",
    sourceField: "qty",
    operator: "between",
    value1: "10",
    value2: "50",
    resultMode: "formula",
    resultExpr: "(qty + 5) * 2",
  },
  {
    logicOp: "AND",
    sourceTile: "current",
    sourceField: "unit",
    operator: "=",
    value1: "m",
    resultMode: "formula",
    resultExpr: "(qty + 5) * 2",
  },
  {
    logicOp: "ELSE",
    sourceTile: "current",
    sourceField: "qty",
    operator: ">",
    value1: "50",
    resultMode: "concat",
    resultExpr: "HIGH & : & qty",
  },
];
assert.equal(evaluateConditionalRules(rules, { qty: 20, unit: "m" }), 50);
assert.equal(evaluateConditionalRules(rules, { qty: 80, unit: "kg" }), "HIGH:80");
assert.equal(evaluateConditionalRules(rules, { qty: 5, unit: "m" }), "");

// ── 2. Rich field types: decimal, short_text, long_text, conditional, autoNumberCode, dataSource ──
const { def: checkedDef, problems: defProblems } = checkDefinition({
  header: [
    { key: "req_no", label: "شماره درخواست", type: "short_text", autoNumberCode: "permit" },
    { key: "price", label: "مبلغ اعشاری", type: "decimal", decimals: 3 },
    { key: "notes", label: "توضیحات بلند", type: "long_text" },
    { key: "vendor", label: "وندور", type: "combobox", dataSource: { mode: "default_list", items: [{ value: "V1", help: "شرکت اول" }] } },
    { key: "calc", label: "شرطی", type: "conditional", conditionalRules: rules },
  ],
  columns: [{ key: "col1", label: "ستون ۱", type: "short_text" }],
  subforms: [],
});
assert.equal(defProblems.length, 0);
const cleaned = checkedDef.header;
assert.equal(cleaned.length, 5);
assert.equal(cleaned[0].autoNumberCode, "permit");
assert.equal(cleaned[1].type, "decimal");
assert.equal(cleaned[1].decimals, 3);
assert.equal(cleaned[2].resizable, true);
assert.equal(cleaned[3].dataSource.mode, "default_list");
assert.equal(cleaned[4].conditionalRules.length, 3);

const formCheck = checkFormContent(
  { header: cleaned, columns: [], subforms: [] },
  { header: { req_no: "PTW-0001", price: "12.345", notes: "خط اول\nخط دوم", vendor: "V1", calc: "50" }, rows: [] }
);
assert.equal(formCheck.problems.length, 0);
assert.equal(formCheck.content.header.price, 12.345);

// ── 3. Planned progress strictly capped at <= 100% ──
const wfOver = workFront(
  { plan_start: "2026-01-01", plan_end: "2026-01-05", volumePlan: 500, volumeActual: 100 },
  { "2026-01-05": 120 }
);
assert.ok(wfOver.rows.every((r) => r.planPct <= 100), "workFront planPct must never exceed 100%");
const pCols = periodColumns(
  [{
    id: "n1",
    wf: 100,
    children: [],
    activities: [{ id: "a1", wf: 100, plan_start: "2026-01-01", plan_end: "2026-01-02", volumePlan: 250, volumeActual: 100 }],
  }],
  [],
  ["2026-01-02"]
);
assert.ok(pCols.get("a1").TPP <= 100, "periodColumns TPP must be <= 100%");
assert.ok(pCols.get("a1").CPP <= 100, "periodColumns CPP must be <= 100%");
assert.ok(plannedPct([{ date: "2026-01-01", pct: 0 }, { date: "2026-01-10", pct: 100 }], "2026-02-01") <= 100);

// ── 4. Shared duties across stages / multiple groups signing priority ──
const sharedSnap = {
  status: "open",
  stageSeq: 1,
  versionNo: 1,
  signatures: [],
  decisions: [],
  versions: [],
  stages: [
    {
      seq: 1,
      name: "پیمانکار",
      approverId: "u1",
      groups: [
        { id: "g1", seq: 1, name: "گروه اول", members: [{ userId: "u1", permissions: ["sign", "edit"] }] },
        { id: "g2", seq: 2, name: "گروه دوم", members: [{ userId: "u1", permissions: ["sign"] }] },
      ],
    },
    {
      seq: 2,
      name: "مشاور",
      approverId: "u1",
      groups: [
        { id: "g3", seq: 1, name: "نظارت", members: [{ userId: "u1", permissions: ["sign"] }] },
      ],
    },
  ],
};
const signRes = checkSign(sharedSnap, "u1");
assert.equal(signRes.ok, true, "User in shared duties/groups must be allowed to sign by stage/group priority");
assert.equal(signRes.groupId, "g1");

// ── 5. Dual Stage-1 vs Later-Stage qty detection in daily report activityLines ──
const dailyLines = cd.activityLines(
  {
    activities: [
      { id: "r1", base: { activityId: "a1", qty: 10 }, stages: { "2": { qty: 15 } } },
    ],
  },
  [{ seq: 1, name: "پیمانکار", changeColor: "#111111" }, { seq: 2, name: "مشاور", changeColor: "#e11d48" }]
);
assert.equal(dailyLines[0].qty, 15);
assert.equal(dailyLines[0].stage1Qty, 10);
assert.equal(dailyLines[0].stageChanged, true);
assert.equal(dailyLines[0].stageColor, "#e11d48");

// ── 6. Database end-to-end: Workflow metadata, Auto-Numbering tree, Notifications, 24h Hard Delete & Restore ──
const db = await getDb();
{
  const user = await projects.ensureUser(db, { subject: "kc|wf20-owner", email: "owner@wf20.test", displayName: "Owner" });
  const other = await projects.ensureUser(db, { subject: "kc|wf20-other", email: "other@wf20.test", displayName: "Other" });
  const project = await projects.createProject(db, { code: "WF20", name: "WF20 Test", ownerUserId: user.id });
  await db.query("INSERT INTO project_member (project_id, user_id, role) VALUES ($1, $2, 'engineer') ON CONFLICT DO NOTHING", [project.id, other.id]);
  await withProject(db, project.id, async () => {
    // 6a. Hierarchical Form Codes & Auto-Numbering tree
    const afterRoot = await num.setFormCode(db, {
      projectId: project.id,
      code: "EPC-DOC",
      title: "اسناد مهندسی EPC",
      description: "گروه اصلی مدارک مهندسی",
      version: "Rev.01",
      isCustom: true,
      userId: user.id,
    });
    const rootNode = afterRoot.find((x) => x.code === "EPC-DOC");
    assert.ok(rootNode?.dbId, "Custom form code root must be saved with UUID");
    assert.equal(rootNode.version, "Rev.01");
    assert.equal(rootNode.description, "گروه اصلی مدارک مهندسی");

    const afterChild = await num.setFormCode(db, {
      projectId: project.id,
      code: "ISO-DWG",
      title: "نقشه‌های ایزومتریک",
      description: "زیرمجموعه ایزومتریک",
      version: "Rev.02",
      parentId: rootNode.dbId,
      isCustom: true,
      userId: user.id,
    });
    const childNode = afterChild.find((x) => x.code === "ISO-DWG");
    assert.equal(childNode.parentId, rootNode.dbId);

    const issued1 = await num.nextNumber(db, { projectId: project.id, form: childNode.form });
    assert.equal(issued1, "ISO-DWG-0001");

    // 6b. Workflow document metadata (docNo, revisionNo, revisionDate, requesterName)
    const wf = await wfRepo.saveWorkflow(db, {
      projectId: project.id,
      name: "گردش کار تغییرات مهندسی",
      code: "WF-ENG-01",
      docNo: "DOC-WF-001",
      revisionNo: "Rev.03",
      revisionDate: "2026-12-20",
      requesterName: "واحد کنترل پروژه",
      headerFields: [{ key: "auto_no", label: "شماره خودکار", type: "short_text", autoNumberCode: childNode.form }],
      userId: user.id,
    });
    assert.equal(wf.doc_no, "DOC-WF-001");
    assert.equal(wf.revision_no, "Rev.03");
    assert.equal(wf.requester_name, "واحد کنترل پروژه");

    // Setup report type + stage + group with both user & other
    const { rows: [rt] } = await db.query(
      `INSERT INTO report_type (project_id, workflow_id, code, name)
       VALUES ($1, $2, 'WF-ENG-01', 'گردش کار تغییرات مهندسی') RETURNING *`,
      [project.id, wf.id]
    );
    const st1 = await rp.upsertStage(db, { projectId: project.id, workflowId: wf.id, seq: 1, name: "مرحله اول", approverId: user.id, changeColor: "#0f766e" });
    const grp1 = await rp.upsertGroup(db, { projectId: project.id, stageId: st1.id, seq: 1, name: "تیم درخواست" });
    await rp.setGroupMember(db, { projectId: project.id, groupId: grp1.id, userId: user.id, permissions: ["create", "edit", "sign", "delete", "add_content", "delete_content"] });
    await rp.setGroupMember(db, { projectId: project.id, groupId: grp1.id, userId: other.id, permissions: ["edit", "sign"] });

    // Create report -> must emit notification to `other`
    const rep = await rp.createReport(db, {
      projectId: project.id,
      reportTypeId: rt.id,
      reportDate: "2026-12-29",
      title: "درخواست تست ۱",
      content: { header: { auto_no: "ISO-DWG-0002" } },
      userId: user.id,
    });
    const notifs = await notif.notificationsOf(db, { projectId: project.id, userId: other.id });
    assert.ok(notifs.inbox.some((n) => String(n.title || "").includes(rep.report_no)), "Participant must receive notification on request creation");

    // Record a change log on numbering to verify history
    await rc.recordChange(db, {
      projectId: project.id,
      reportId: rep.id,
      workflowId: wf.id,
      formKey: "numbering",
      entityId: childNode.dbId,
      action: "update",
      stageSeq: 1,
      stageName: "مرحله اول",
      stageColor: "#0f766e",
      beforeData: { version: "Rev.01" },
      afterData: { version: "Rev.02" },
      userId: user.id,
    });
    const numHist = await rc.entityChangeHistory(db, { projectId: project.id, formKey: "numbering", entityId: childNode.dbId });
    assert.equal(numHist.length, 1);
    assert.equal(numHist[0].stages[0].color, "#0f766e");

    // 6c. Hard delete request + 24-hour restore
    await rp.hardDeleteReport(db, { projectId: project.id, reportId: rep.id, comment: "حذف آزمایشی کامل", userId: user.id });
    const { rows: gone } = await db.query("SELECT id FROM report WHERE id = $1", [rep.id]);
    assert.equal(gone.length, 0, "Hard-deleted request must be removed from report table");

    const recList = await rp.listRecoverableRequests(db, { projectId: project.id });
    const rec = recList.find((x) => x.report_id === rep.id);
    assert.ok(rec, "Hard-deleted request must be listed in 24h recovery table");
    assert.equal(rec.delete_mode, "hard_deleted");

    await rp.restoreDeletedRequest(db, { projectId: project.id, recoveryId: rec.id, userId: user.id });
    const { rows: restored } = await db.query("SELECT id, status, title FROM report WHERE id = $1", [rep.id]);
    assert.equal(restored.length, 1, "Restored request must reappear in report table");
    assert.equal(restored[0].status, "open");
    assert.equal(restored[0].title, "درخواست تست ۱");

    // 6d. Cancel request + 24-hour restore
    await rp.cancelReport(db, { projectId: project.id, reportId: rep.id, comment: "لغو آزمایشی", userId: user.id });
    const recCancel = (await rp.listRecoverableRequests(db, { projectId: project.id })).find((x) => x.report_id === rep.id && x.delete_mode === "cancelled");
    assert.ok(recCancel, "Cancelled request must also be restorable within 24h");
    await rp.restoreDeletedRequest(db, { projectId: project.id, recoveryId: recCancel.id, userId: user.id });
    const { rows: reopened } = await db.query("SELECT status FROM report WHERE id = $1", [rep.id]);
    assert.equal(reopened[0].status, "open");
  });
}

console.log("workflow-overhaul-20: ok");
