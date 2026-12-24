#!/usr/bin/env node
/**
 * Integration tests for workflow request headers/subform order,
 * workflow-request change tracking across PMS/WBS/Activities/Planning/Desk,
 * and cascading deep PMS copy (copyWbs, copyActivities, copyDailyReports, copyPlan).
 */
import { test, run, assert, equal, throws, scratchDir } from "./harness.mjs";

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("wf-req-pms-db-");
process.env.STORAGE_ROOT = await scratchDir("wf-req-pms-store-");

const { getDb } = await import("../../lib/server/db.mjs");
const { withProject } = await import("../../lib/db/scope.mjs");
const projects = await import("../../lib/db/repos/projects.mjs");
const contracts = await import("../../lib/db/repos/contracts.mjs");
const wfs = await import("../../lib/db/repos/workflows.mjs");
const rp = await import("../../lib/db/repos/reports.mjs");
const desk = await import("../../lib/db/repos/desk.mjs");
const eps = await import("../../lib/db/repos/eps.mjs");
const users = await import("../../lib/db/repos/users.mjs");
const org = await import("../../lib/db/repos/org.mjs");
const reqChanges = await import("../../lib/db/repos/request-changes.mjs");

const db = await getDb();
const U = {};
for (const k of ["pm", "eng", "rev"]) {
  U[k] = await projects.ensureUser(db, { subject: `kc|wfr-${k}`, displayName: `User ${k}` });
}
const P = (await projects.createProject(db, { code: "WFR", name: "Workflow Requests", ownerUserId: U.pm.id })).id;
await projects.addMember(db, { projectId: P, userId: U.eng.id, role: "engineer" });
await projects.addMember(db, { projectId: P, userId: U.rev.id, role: "engineer" });

const as = (fn) => withProject(db, P, fn);

let contractId, wfId, typeId, dutyId, req1Id, req2Id, pmsId, parentNodeId, childNodeId, actId, verId;

test("migration 152 schema: workflow header_fields/subform_order/cover_enabled, request tables & cover kind", async () => {
  await as(async () => {
    const { rows: cols } = await db.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_name = 'workflow' AND column_name = ANY($1::text[])
        ORDER BY column_name`,
      [["cover_enabled", "header_fields", "subform_order"]]
    );
    equal(cols.map((c) => c.column_name), ["cover_enabled", "header_fields", "subform_order"]);

    const { rows: tables } = await db.query(
      `SELECT tablename FROM pg_tables
        WHERE schemaname = 'public' AND tablename = ANY($1::text[])
        ORDER BY tablename`,
      [["request_change_log", "request_note"]]
    );
    equal(tables.map((t) => t.tablename), ["request_change_log", "request_note"]);
  });
});

test("workflow header_fields (listbox/combobox), cover_enabled, subform_order persistence", async () => {
  await as(async () => {
    const c = await contracts.upsertContract(db, {
      projectId: P, contractNo: "C-WFR-1", title: "Contract One", kind: "main", counterparty: "شرکت کارفرما", currency: "IRR",
    });
    contractId = c.id;
    const co = await org.upsertCompany(db, { code: "WFR-CO", name: "شرکت پیمانکار تست" });
    await org.addContractStakeholder(db, { projectId: P, contractId, companyId: co.id, role: "contractor" });
    await users.updateProfile(db, { userId: U.eng.id, companyId: co.id });
    await users.updateProfile(db, { userId: U.rev.id, companyId: co.id });
    await users.setContractMember(db, { projectId: P, contractId, userId: U.eng.id, position: "کارشناس", access: "manage", status: "active", decree: "WFR-1" });
    await users.setContractMember(db, { projectId: P, contractId, userId: U.rev.id, position: "ناظر", access: "view", status: "active", decree: "WFR-2" });

    const wf = await wfs.saveWorkflow(db, {
      projectId: P, code: "WF-CHG", name: "Change Control Flow", contractId,
    });
    wfId = wf.id;

    await wfs.saveWorkflowHeaders(db, {
      projectId: P,
      workflowId: wfId,
      coverEnabled: true,
      headerFields: [
        { key: "discipline", label: "دیسیپلین", type: "listbox", options: ["Piping", "Civil"], required: true },
        { key: "zone", label: "ناحیه", type: "combobox", options: ["North", "South"], required: false },
        { key: "summary", label: "خلاصه", type: "text", required: false },
      ],
    });
    await wfs.saveWorkflowSubformOrder(db, {
      projectId: P,
      workflowId: wfId,
      subformOrder: ["headers", "pages", "stages", "details"],
    });

    const tree = await wfs.workflowTree(db, { projectId: P, contractId });
    const found = tree.find((w) => w.id === wfId);
    assert(found, "workflow exists in workflowTree");
    equal(found.coverEnabled, true);
    equal(found.headerFields.map((f) => [f.key, f.type]), [["discipline", "listbox"], ["zone", "combobox"], ["summary", "text"]]);
    equal(found.subformOrder, ["headers", "pages", "stages", "details"]);
  });
});

test("deskOf actionableWorkflows, fieldHistory for listbox/combobox, request_change_log + WBS ancestors", async () => {
  await as(async () => {
    const s1 = await rp.upsertStage(db, { projectId: P, workflowId: wfId, seq: 1, name: "پیشنهاد" });
    const s2 = await rp.upsertStage(db, { projectId: P, workflowId: wfId, seq: 2, name: "بررسی مهندسی" });
    await db.query("UPDATE report_stage SET change_color = '#1e88e5' WHERE id = $1", [s1.id]);
    await db.query("UPDATE report_stage SET change_color = '#43a047' WHERE id = $1", [s2.id]);

    const g1 = await rp.upsertGroup(db, { projectId: P, stageId: s1.id, seq: 1, name: "مهندسان" });
    const g2 = await rp.upsertGroup(db, { projectId: P, stageId: s2.id, seq: 1, name: "تأییدکنندگان" });

    const role = await wfs.saveRole(db, { projectId: P, contractId, name: "مهندسی تغییرات" });
    const duty = await wfs.saveDuty(db, {
      projectId: P,
      roleId: role.id,
      name: "تنظیم درخواست تغییرات",
      permissions: ["view", "create", "add_content", "edit", "delete", "delete_content", "sign", "approve"],
      tiles: ["/desk", "/eps", "/eps/wbs", "/eps/activities", "/eps/planning"],
    });
    dutyId = duty.id;
    await wfs.setDutyMember(db, { projectId: P, dutyId, userId: U.eng.id, contractId });
    await wfs.setGroupDuty(db, {
      projectId: P, groupId: g1.id, dutyId, contractId,
      permissions: ["view", "create", "add_content", "edit", "delete", "delete_content", "sign", "approve"],
      tiles: ["/desk", "/eps", "/eps/wbs", "/eps/activities", "/eps/planning"],
    });
    await rp.setGroupMember(db, {
      projectId: P, groupId: g2.id, userId: U.rev.id,
      permissions: ["view", "edit", "sign", "approve", "return"],
    });

    const rt = await rp.upsertReportType(db, { projectId: P, code: "WF-CHG-R", name: "فرم تغییرات" });
    typeId = rt.id;
    await wfs.attachWorkflow(db, { projectId: P, reportTypeId: typeId, workflowId: wfId });

    const r1 = await rp.createReport(db, {
      projectId: P, reportTypeId: typeId, contractId,
      reportDate: "2026-10-10", title: "درخواست اول",
      content: { header: { discipline: "Piping", zone: "East", summary: "Initial scope" }, rows: [] },
      userId: U.eng.id,
    });
    req1Id = r1.id;

    // Desk check for eng: actionableWorkflows present with fieldHistory containing "East" from req1
    const dk = await desk.deskOf(db, { projectId: P, contractId, userId: U.eng.id });
    const aw = dk.actionableWorkflows.find((w) => w.id === wfId);
    assert(aw, "actionableWorkflows includes WF-CHG");
    equal(aw.canCreate, true);
    equal(aw.canDelete, true);
    assert(aw.fieldHistory.zone.includes("East"), "combobox fieldHistory summarizes recorded values");
    assert(aw.fieldHistory.discipline.includes("Piping"), "listbox fieldHistory summarizes recorded values");

    // Approve req1 stage 1 and advance to stage 2
    await rp.signReport(db, { projectId: P, reportId: req1Id, userId: U.eng.id });
    await rp.approveStage(db, { projectId: P, reportId: req1Id, comment: "تأیید مرحله ۱", userId: U.eng.id });

    // Create second request (open at stage 1 for eng)
    const r2 = await rp.createReport(db, {
      projectId: P, reportTypeId: typeId, contractId,
      reportDate: "2026-10-12", title: "درخواست دوم",
      content: { header: { discipline: "Civil", zone: "West" }, rows: [] },
      userId: U.eng.id,
    });
    req2Id = r2.id;

    // Access control check: eng can write via req2, rev can write via req1 (stage 2)
    const ctxEng = await reqChanges.assertRequestWriteAccess(db, { projectId: P, contractId, reportId: req2Id, userId: U.eng.id, formKey: "wbs", action: "create" });
    equal(ctxEng.stageColor, "#1e88e5");
    await throws(() => reqChanges.assertRequestWriteAccess(db, { projectId: P, contractId, reportId: req1Id, userId: U.eng.id, formKey: "wbs", action: "edit" }), "اجازهٔ ویرایش");

    // Create PMS + WBS parent + WBS child + activity + version + planning row
    const pmsRow = await eps.savePms(db, {
      projectId: P, contractId, code: "PM01", title: "Main Plan",
      budgetPlan: 100, budgetActual: 0, userId: U.eng.id,
    });
    pmsId = pmsRow.id;
    const pNode = await eps.saveNode(db, {
      projectId: P, pmsId, parentId: null, code: "01", name: "Area 1", wf: 100, userId: U.eng.id,
    });
    parentNodeId = pNode.id;
    const cNode = await eps.saveNode(db, {
      projectId: P, pmsId, parentId: parentNodeId, code: "01.01", name: "Unit 1", wf: 50, userId: U.eng.id,
    });
    childNodeId = cNode.id;
    const act = await eps.saveActivity(db, {
      projectId: P, nodeId: childNodeId, code: "01.01-A1", name: "Install Pipe", wf: 100,
      actType: "Task Dependent", activityNo: "A100", wfRate: 1, volumePlan: 20, unit: "m", userId: U.eng.id,
    });
    actId = act.id;
    const ver = await eps.saveVersion(db, {
      projectId: P, pmsId, code: "V01", title: "Rev 0", startOn: "2026-10-01", endOn: "2026-10-30", userId: U.eng.id,
    });
    verId = ver.id;

    // Record change log entries across req1 and req2
    await reqChanges.recordChange(db, {
      projectId: P, contractId, reportId: req1Id, workflowId: wfId, formKey: "wbs",
      entityId: childNodeId, pmsId, parentId: parentNodeId, action: "create",
      stageSeq: 1, stageName: "پیشنهاد", stageColor: "#1e88e5",
      afterData: { code: "01.01", name: "Unit 1", wf: 50 },
    });
    await reqChanges.recordChange(db, {
      projectId: P, contractId, reportId: req2Id, workflowId: wfId, formKey: "wbs",
      entityId: childNodeId, pmsId, parentId: parentNodeId, action: "update",
      stageSeq: 1, stageName: "پیشنهاد", stageColor: "#1e88e5",
      beforeData: { wf: 50 }, afterData: { wf: 60 },
      comment: "تغییر وزن به ۶۰",
    });

    // entityChangeHistory returns newest request first (req2 before req1) with stage color & approved date on req1
    const hist = await reqChanges.entityChangeHistory(db, { projectId: P, formKey: "wbs", entityId: childNodeId });
    equal(hist.length, 2);
    equal(hist[0].reportId, req2Id);
    equal(hist[0].stages[0].color, "#1e88e5");
    equal(hist[1].reportId, req1Id);
    assert(hist[1].stages[0].approvedAt, "stage 1 of req1 records approval timestamp");

    // changedEntitiesForRequests filters preview IDs
    const changed = await reqChanges.changedEntitiesForRequests(db, { projectId: P, formKey: "wbs", reportIds: [req1Id, req2Id] });
    equal(changed.entityIds, [childNodeId]);
    equal(changed.createdIds, [childNodeId]);
    equal(changed.updatedIds, [childNodeId]);

    // requestFormChanges attaches parentChain [Area 1] to modified WBS child
    const byForm = await reqChanges.requestFormChanges(db, { projectId: P, reportId: req2Id });
    assert(byForm.wbs, "wbs form present in requestFormChanges");
    equal(byForm.wbs.items[0].parentChain.map((n) => n.code), ["01"]);
  });
});

test("copyPms dependency guards and full deep copy (WBS + activities + daily reports + plan + change logs)", async () => {
  await as(async () => {
    // Dependency guards
    await throws(() => eps.copyPms(db, {
      projectId: P, contractId, sourcePmsId: pmsId, copyWbs: false, copyActivities: true, userId: U.eng.id,
    }), "کپی WBS");
    await throws(() => eps.copyPms(db, {
      projectId: P, contractId, sourcePmsId: pmsId, copyWbs: false, copyDailyReports: true, userId: U.eng.id,
    }), "کپی WBS");
    await throws(() => eps.copyPms(db, {
      projectId: P, contractId, sourcePmsId: pmsId, copyWbs: true, copyActivities: false, copyPlan: true, userId: U.eng.id,
    }), "کپی فعالیت‌ها");

    // Seed an activity_plan row & an activity change log + daily contract report activity line
    await db.query(
      `INSERT INTO activity_plan (project_id, version_id, activity_id, start_on, end_on, volume_plan)
       VALUES ($1,$2,$3,'2026-10-01','2026-10-10',20)`,
      [P, verId, actId]);

    await reqChanges.recordChange(db, {
      projectId: P, contractId, reportId: req2Id, workflowId: wfId, formKey: "activity",
      entityId: actId, pmsId, parentId: childNodeId, action: "create",
      stageSeq: 1, stageName: "پیشنهاد", stageColor: "#1e88e5",
      afterData: { code: "01.01-A1", name: "Install Pipe" },
    });

    // Attach a contract daily report CR touching actId
    const crType = await rp.upsertReportType(db, { projectId: P, code: "CR", name: "گزارش روزانه قرارداد" });
    const crFlow = await wfs.saveWorkflow(db, { projectId: P, code: "CR-F", name: "CR Flow", contractId });
    const crS1 = await rp.upsertStage(db, { projectId: P, workflowId: crFlow.id, seq: 1, name: "ثبت" });
    const crG1 = await rp.upsertGroup(db, { projectId: P, stageId: crS1.id, seq: 1, name: "مجری" });
    await rp.setGroupMember(db, { projectId: P, groupId: crG1.id, userId: U.eng.id, permissions: ["view", "create", "edit", "sign", "approve"] });
    await wfs.attachWorkflow(db, { projectId: P, reportTypeId: crType.id, workflowId: crFlow.id });
    await rp.createReport(db, {
      projectId: P, reportTypeId: crType.id, contractId,
      reportDate: "2026-10-05", title: "CR Day 1",
      content: { activities: [{ id: "line-1", base: { activityId: actId, qty: 4 } }] },
      userId: U.eng.id,
    });

    // Execute full cascading copyPms
    const copied = await eps.copyPms(db, {
      projectId: P,
      contractId,
      sourcePmsId: pmsId,
      code: "PM01-COPY",
      title: "Copied Plan",
      copyWbs: true,
      copyActivities: true,
      copyDailyReports: true,
      copyPlan: true,
      userId: U.eng.id,
    });

    equal(copied.row.code, "PM01-COPY");
    equal(copied.counts.nodes, 2);
    equal(copied.counts.activities, 1);
    equal(copied.counts.versions, 1);
    equal(copied.counts.plans, 1);
    equal(copied.counts.dailyLines, 1);

    // Verify cloned request_change_log entries point to the new PMS and new WBS/activity IDs
    const { rows: copiedNodes } = await db.query("SELECT id, code FROM wbs_node WHERE pms_id = $1 ORDER BY code", [copied.row.id]);
    equal(copiedNodes.map((n) => n.code), ["01", "01.01"]);
    const newChildId = copiedNodes[1].id;
    const wbsHist = await reqChanges.entityChangeHistory(db, { projectId: P, formKey: "wbs", entityId: newChildId });
    equal(wbsHist.length, 2, "copied WBS node preserves request_change_log entries");

    const { rows: copiedActs } = await db.query("SELECT id FROM wbs_activity WHERE node_id = $1", [newChildId]);
    const actHist = await reqChanges.entityChangeHistory(db, { projectId: P, formKey: "activity", entityId: copiedActs[0].id });
    equal(actHist.length, 1, "copied activity preserves request_change_log entries");

    // Verify cloned daily report references the copied activity
    const { rows: [clonedCr] } = await db.query(
      "SELECT r.id, v.content FROM report r JOIN report_version v ON v.report_id = r.id WHERE r.report_type_id = $1 ORDER BY r.created_at DESC LIMIT 1",
      [crType.id]);
    equal(clonedCr.content.activities[0].base.activityId, copiedActs[0].id);
  });
});

test("deferred row deletion: unanimous multi-stage final approver confirmation executes on last stage approval & records history", async () => {
  await as(async () => {
    const { rows: [engRow] } = await db.query("SELECT company_id FROM app_user WHERE id = $1", [U.eng.id]);
    await users.updateProfile(db, { userId: U.pm.id, companyId: engRow.company_id });
    await users.setContractMember(db, { projectId: P, contractId, userId: U.pm.id, position: "مدیر", access: "manage", status: "active", decree: "WFR-PM" });

    // Build 3-stage workflow with explicit final approvers per stage
    const delWf = await wfs.saveWorkflow(db, { projectId: P, code: "WF-DEL", name: "Three-Stage Delete Flow", contractId });
    const st1 = await rp.upsertStage(db, { projectId: P, workflowId: delWf.id, seq: 1, name: "مهندسی", approverUserId: U.eng.id });
    const st2 = await rp.upsertStage(db, { projectId: P, workflowId: delWf.id, seq: 2, name: "کنترل پروژه", approverUserId: U.rev.id });
    const st3 = await rp.upsertStage(db, { projectId: P, workflowId: delWf.id, seq: 3, name: "مدیریت طرح", approverUserId: U.pm.id });
    const g1 = await rp.upsertGroup(db, { projectId: P, stageId: st1.id, seq: 1, name: "G1" });
    const g2 = await rp.upsertGroup(db, { projectId: P, stageId: st2.id, seq: 1, name: "G2" });
    const g3 = await rp.upsertGroup(db, { projectId: P, stageId: st3.id, seq: 1, name: "G3" });
    await rp.setGroupMember(db, { projectId: P, groupId: g1.id, userId: U.eng.id, permissions: ["view", "create", "edit", "delete", "delete_content", "sign", "approve"] });
    await rp.setGroupMember(db, { projectId: P, groupId: g1.id, userId: U.rev.id, permissions: ["view", "edit"] });
    await rp.setGroupMember(db, { projectId: P, groupId: g2.id, userId: U.rev.id, permissions: ["view", "edit", "sign", "approve"] });
    await rp.setGroupMember(db, { projectId: P, groupId: g3.id, userId: U.pm.id, permissions: ["view", "sign", "approve"] });

    const delType = await rp.upsertReportType(db, { projectId: P, code: "WF-DEL-R", name: "درخواست حذف سه مرحله‌ای" });
    await wfs.attachWorkflow(db, { projectId: P, reportTypeId: delType.id, workflowId: delWf.id });

    // Create two leaf WBS nodes to test unanimous approval (delNodeA) vs rejection (delNodeB) and cancel (delNodeC)
    const delNodeA = await eps.saveNode(db, { projectId: P, pmsId, parentId: parentNodeId, code: "01.98", name: "Node A to delete", wf: 0, userId: U.eng.id });
    const delNodeB = await eps.saveNode(db, { projectId: P, pmsId, parentId: parentNodeId, code: "01.99", name: "Node B to preserve", wf: 0, userId: U.eng.id });
    const delNodeC = await eps.saveNode(db, { projectId: P, pmsId, parentId: parentNodeId, code: "01.97", name: "Node C cancel test", wf: 0, userId: U.eng.id });

    // Case A & B in same multi-stage request
    const reqDel = await rp.createReport(db, {
      projectId: P, reportTypeId: delType.id, contractId, reportDate: "2026-10-15", title: "درخواست حذف ردیف‌ها",
      content: { schema: "wf1", header: {} }, userId: U.eng.id,
    });

    const stagedA = await reqChanges.stageDeferredDelete(db, {
      projectId: P, contractId, reportId: reqDel.id, workflowId: delWf.id, formKey: "wbs",
      entityId: delNodeA.id, pmsId, parentId: parentNodeId, stageSeq: 1, stageName: "مهندسی",
      beforeData: delNodeA, deletePayload: { route: "eps", kind: "node-remove", pmsId, id: delNodeA.id }, userId: U.eng.id,
    });
    const stagedB = await reqChanges.stageDeferredDelete(db, {
      projectId: P, contractId, reportId: reqDel.id, workflowId: delWf.id, formKey: "wbs",
      entityId: delNodeB.id, pmsId, parentId: parentNodeId, stageSeq: 1, stageName: "مهندسی",
      beforeData: delNodeB, deletePayload: { route: "eps", kind: "node-remove", pmsId, id: delNodeB.id }, userId: U.eng.id,
    });
    equal(stagedA.row.delete_status, "pending");

    // Non-approver (U.rev is in g1 without final approver role at stage 1) cannot decide delete
    await throws(
      () => reqChanges.decidePendingDelete(db, { projectId: P, reportId: reqDel.id, changeId: stagedA.row.id, decision: "approve", userId: U.rev.id }),
      "تأییدکنندهٔ نهایی مرحلهٔ فعلی"
    );

    // Stage 1 final approver approves delete for both A and B, and approves stage 1 -> rows STILL exist in DB
    await reqChanges.decidePendingDelete(db, { projectId: P, reportId: reqDel.id, changeId: stagedA.row.id, decision: "approve", userId: U.eng.id });
    await reqChanges.decidePendingDelete(db, { projectId: P, reportId: reqDel.id, changeId: stagedB.row.id, decision: "approve", userId: U.eng.id });
    await rp.signReport(db, { projectId: P, reportId: reqDel.id, userId: U.eng.id });
    await rp.approveStage(db, { projectId: P, reportId: reqDel.id, userId: U.eng.id });
    assert((await db.query("SELECT 1 FROM wbs_node WHERE id = $1", [delNodeA.id])).rows.length === 1, "Node A not deleted after stage 1");

    // Stage 2 final approver approves A, REJECTS B -> still neither deleted yet before last stage approval
    await reqChanges.decidePendingDelete(db, { projectId: P, reportId: reqDel.id, changeId: stagedA.row.id, decision: "approve", userId: U.rev.id });
    await reqChanges.decidePendingDelete(db, { projectId: P, reportId: reqDel.id, changeId: stagedB.row.id, decision: "reject", comment: "نیاز به حفظ ردیف B", userId: U.rev.id });
    await rp.signReport(db, { projectId: P, reportId: reqDel.id, userId: U.rev.id });
    await rp.approveStage(db, { projectId: P, reportId: reqDel.id, userId: U.rev.id });
    assert((await db.query("SELECT 1 FROM wbs_node WHERE id = $1", [delNodeA.id])).rows.length === 1, "Node A not deleted before final stage");

    // Stage 3 (LAST) final approver confirms delete of A (and even approves B, which was rejected at stage 2)
    await reqChanges.decidePendingDelete(db, { projectId: P, reportId: reqDel.id, changeId: stagedA.row.id, decision: "approve", userId: U.pm.id });
    await reqChanges.decidePendingDelete(db, { projectId: P, reportId: reqDel.id, changeId: stagedB.row.id, decision: "approve", userId: U.pm.id });

    // Still exists right BEFORE approveStage(last)!
    assert((await db.query("SELECT 1 FROM wbs_node WHERE id = $1", [delNodeA.id])).rows.length === 1, "Node A still exists before final stage approval");

    // Check canDecideDelete flag before final approval
    const snapBeforeFinal = (await rp.snapshotOf(db, { projectId: P, reportId: reqDel.id })).snapshot;
    const fcBefore = await reqChanges.requestFormChanges(db, { projectId: P, reportId: reqDel.id, userId: U.pm.id, snapshot: snapBeforeFinal });
    equal(fcBefore.wbs.items.find((x) => x.entityId === delNodeA.id).canDecideDelete, true);

    // Final stage approval triggers deferred delete execution!
    await rp.signReport(db, { projectId: P, reportId: reqDel.id, userId: U.pm.id });
    await rp.approveStage(db, { projectId: P, reportId: reqDel.id, userId: U.pm.id });

    // Verify Node A is NOW deleted from wbs_node, while Node B (rejected at stage 2) is preserved!
    equal((await db.query("SELECT 1 FROM wbs_node WHERE id = $1", [delNodeA.id])).rows.length, 0, "Node A deleted after unanimous + last stage approval");
    equal((await db.query("SELECT 1 FROM wbs_node WHERE id = $1", [delNodeB.id])).rows.length, 1, "Node B preserved because stage 2 rejected delete");

    const { rows: finalLogs } = await db.query(
      "SELECT entity_id, delete_status, executed_at FROM request_change_log WHERE report_id = $1 AND action = 'delete'",
      [reqDel.id]);
    const logA = finalLogs.find((x) => x.entity_id === delNodeA.id);
    const logB = finalLogs.find((x) => x.entity_id === delNodeB.id);
    equal(logA.delete_status, "executed");
    assert(logA.executed_at, "executed_at timestamp recorded on executed delete");
    equal(logB.delete_status, "rejected");

    const histA = await reqChanges.entityChangeHistory(db, { projectId: P, formKey: "wbs", entityId: delNodeA.id });
    equal(histA[0].deleteStatus, "executed");
    equal(histA[0].stages.length, 3);

    // Case C: Cancelling an open request marks pending deletes rejected and preserves row
    const reqCancel = await rp.createReport(db, {
      projectId: P, reportTypeId: delType.id, contractId, reportDate: "2026-10-16", title: "لغو حذف",
      content: { schema: "wf1", header: {} }, userId: U.eng.id,
    });
    await reqChanges.stageDeferredDelete(db, {
      projectId: P, contractId, reportId: reqCancel.id, workflowId: delWf.id, formKey: "wbs",
      entityId: delNodeC.id, pmsId, parentId: parentNodeId, stageSeq: 1, stageName: "مهندسی",
      beforeData: delNodeC, deletePayload: { route: "eps", kind: "node-remove", pmsId, id: delNodeC.id }, userId: U.eng.id,
    });
    await rp.cancelReport(db, { projectId: P, reportId: reqCancel.id, comment: "انصراف از حذف", userId: U.eng.id });
    equal((await db.query("SELECT 1 FROM wbs_node WHERE id = $1", [delNodeC.id])).rows.length, 1, "Node C kept on cancel");
    const { rows: [cLog] } = await db.query("SELECT delete_status FROM request_change_log WHERE report_id = $1 AND entity_id = $2", [reqCancel.id, delNodeC.id]);
    equal(cLog.delete_status, "rejected");
  });
});

test("stage change aggregation, custom subforms + attachment field, duty delta sync, accessibleForms daily report, and exact scope error", async () => {
  const { buildAccessibleForms } = await import("../../lib/db/repos/desk.mjs");
  const { assertPmsTargets } = await import("../../lib/db/repos/duty-pms-scope.mjs");
  const { checkDefinition, FIELD_TYPES } = await import("../../lib/reports/forms.mjs");

  equal(FIELD_TYPES.attachment, "پیوست‌ها");
  const defCheck = checkDefinition({
    header: [{ key: "doc", label: "مستند", type: "attachment", required: false }],
    columns: [{ key: "c1", label: "شرح", type: "text", required: true }],
    subforms: [
      { key: "tech", title: "مشخصات فنی", fields: [{ key: "f1", label: "فایل", type: "attachment" }, { key: "f2", label: "یادداشت", type: "text" }] },
    ],
  });
  equal(defCheck.problems, []);
  equal(defCheck.def.subforms.length, 1);
  equal(defCheck.def.subforms[0].fields[0].type, "attachment");

  // accessibleForms includes contract-reports when granted in tiles
  const formsList = buildAccessibleForms({
    tileSet: new Set(["/eps", "/contract-reports"]),
    pFormKeys: new Set(),
    hasExplicitTiles: true,
  });
  assert(formsList.some((x) => x.href === "/contract-reports"), "contract-reports tile included in accessibleForms");

  await withProject(db, P, async () => {
    // 1. Exact scope error message
    let errMsg = "";
    try {
      await assertPmsTargets(db, P, { pmsIds: new Set(), whole: new Set(), nodes: new Set(), activities: new Set() }, [["pms", pmsId]]);
    } catch (e) { errMsg = e.message; }
    equal(errMsg, "دسترسی مجاز به ردیف های جاری را ندارید");

    // 2. Workflow custom subforms persistence
    const sfWf = await wfs.saveWorkflow(db, { projectId: P, code: "WF-SF", name: "گردش کار زیرفرم", contractId });
    const savedWf = await wfs.saveWorkflowHeaders(db, {
      projectId: P,
      workflowId: sfWf.id,
      headerFields: [{ key: "att", label: "پیوست", type: "attachment" }],
      subforms: [
        { key: "sub1", title: "زیرفرم اول", fields: [{ key: "n1", label: "عنوان", type: "text" }, { key: "f1", label: "پیوست", type: "attachment" }] },
        { key: "sub2", title: "زیرفرم دوم", fields: [{ key: "d1", label: "تاریخ", type: "date" }] },
      ],
      coverEnabled: true,
    });
    equal(savedWf.subforms.length, 2);

    // 3. Stage change aggregation: 2 edits on same entity in same stage -> 1 merged row with both changed fields
    const st1 = await rp.upsertStage(db, { projectId: P, workflowId: sfWf.id, seq: 1, name: "مرحله اول" });
    const g1 = await rp.upsertGroup(db, { projectId: P, stageId: st1.id, seq: 1, name: "گروه ۱" });
    await rp.setGroupMember(db, { projectId: P, groupId: g1.id, userId: U.eng.id, permissions: ["view", "create", "edit", "sign"] });
    await rp.setGroupMember(db, { projectId: P, groupId: g1.id, userId: U.rev.id, permissions: ["view", "edit", "sign"] });
    const rt = await rp.upsertReportType(db, { projectId: P, code: "WF-SF-R", name: "درخواست ادغام" });
    await wfs.attachWorkflow(db, { projectId: P, reportTypeId: rt.id, workflowId: sfWf.id });
    const rep = await rp.createReport(db, {
      projectId: P, reportTypeId: rt.id, contractId, reportDate: "2026-10-18", title: "تست ادغام",
      content: { schema: "wf1", header: {} }, userId: U.eng.id,
    });
    const aggNode = await eps.saveNode(db, { projectId: P, pmsId, parentId: parentNodeId, code: "01.88", name: "نام قدیم", wf: 10, unit: "m", userId: U.pm.id });
    await reqChanges.recordChange(db, {
      projectId: P, contractId, reportId: rep.id, workflowId: sfWf.id, formKey: "wbs",
      entityId: aggNode.id, pmsId, parentId: parentNodeId, action: "update", stageSeq: 1, stageName: "مرحله اول",
      beforeData: { name: "نام قدیم", unit: "m" }, afterData: { name: "نام جدید", unit: "m" }, userId: U.eng.id,
    });
    await reqChanges.recordChange(db, {
      projectId: P, contractId, reportId: rep.id, workflowId: sfWf.id, formKey: "wbs",
      entityId: aggNode.id, pmsId, parentId: parentNodeId, action: "update", stageSeq: 1, stageName: "مرحله اول",
      beforeData: { name: "نام جدید", unit: "m" }, afterData: { name: "نام جدید", unit: "kg" }, userId: U.rev.id,
    });
    const fcAgg = await reqChanges.requestFormChanges(db, { projectId: P, reportId: rep.id, userId: U.eng.id });
    equal(fcAgg.wbs.items.length, 1, "Two edits in same stage merged into one row");
    equal(fcAgg.wbs.items[0].changedFields.name.before, "نام قدیم");
    equal(fcAgg.wbs.items[0].changedFields.name.after, "نام جدید");
    equal(fcAgg.wbs.items[0].changedFields.unit.before, "m");
    equal(fcAgg.wbs.items[0].changedFields.unit.after, "kg");
    assert(fcAgg.wbs.items[0].summaryValue.includes("نام جدید") && fcAgg.wbs.items[0].summaryValue.includes("kg"), "Summary contains both changed fields");

    // 4. Duty delta sync to attached workflows preserves workflow-specific overrides
    const duty = await wfs.saveDuty(db, {
      projectId: P, contractId, name: "وظیفه همگام‌سازی", permissions: ["view", "edit"], tiles: ["/eps", "/eps/wbs"],
    });
    await wfs.setGroupDuty(db, {
      projectId: P, groupId: g1.id, dutyId: duty.id,
      permissions: ["view", "edit", "sign"], // workflow-specific extra: sign
      tiles: ["/eps", "/eps/wbs", "/hse"],   // workflow-specific extra: /hse
    });
    const syncRes = await wfs.syncDutyDeltaToWorkflows(db, {
      projectId: P,
      dutyId: duty.id,
      delta: {
        permissions: { added: ["create"], removed: ["edit"] },
        tiles: { added: ["/contract-reports"], removed: ["/eps/wbs"] },
      },
    });
    equal(syncRes.updatedCount, 1);
    const { rows: [gdAfter] } = await db.query("SELECT permissions, tiles FROM group_duty WHERE group_id = $1 AND duty_id = $2", [g1.id, duty.id]);
    assert(gdAfter.permissions.includes("sign") && gdAfter.permissions.includes("create") && !gdAfter.permissions.includes("edit"), "Delta permissions applied while keeping sign");
    assert(gdAfter.tiles.includes("/hse") && gdAfter.tiles.includes("/contract-reports") && !gdAfter.tiles.includes("/eps/wbs"), "Delta tiles applied while keeping /hse");
  });
});

await run();
