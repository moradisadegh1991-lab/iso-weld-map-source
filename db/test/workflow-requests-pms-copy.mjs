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

await run();
