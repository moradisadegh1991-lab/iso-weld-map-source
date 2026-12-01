#!/usr/bin/env node
/**
 * Phase 07 — 3-Contract End-to-End Integration, Security & Regression Suite
 *
 * Verifies the entire contract-scoped organization, shared workflow extension,
 * central EffectivePermissionEngine, active contract appointment, planning PMS
 * activity rebinding & audit, and My Requests isolation lifecycle across:
 *   - Contract A (Base Contract publishing shared roles, duties & workflow)
 *   - Contract B (Consuming Contract 1 with local org/workflow/access overlays & PMS)
 *   - Contract C (Consuming Contract 2 with independent local users, Default Read-Only & Explicit Deny)
 * all residing inside the SAME project_id.
 */
import { test, run, assert, equal, throws, scratchDir } from "./harness.mjs";

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("overhaul-int-db-");
process.env.STORAGE_ROOT = await scratchDir("overhaul-int-store-");

const { getDb } = await import("../../lib/server/db.mjs");
const { withProject } = await import("../../lib/db/scope.mjs");
const projects = await import("../../lib/db/repos/projects.mjs");
const org = await import("../../lib/db/repos/org.mjs");
const ctr = await import("../../lib/db/repos/contracts.mjs");
const users = await import("../../lib/db/repos/users.mjs");
const wfs = await import("../../lib/db/repos/workflows.mjs");
const rp = await import("../../lib/db/repos/reports.mjs");
const forms = await import("../../lib/db/repos/forms.mjs");
const sharing = await import("../../lib/db/repos/structure-sharing.mjs");
const swf = await import("../../lib/db/repos/shared-workflows.mjs");
const eps = await import("../../lib/db/repos/eps.mjs");
const plan = await import("../../lib/db/repos/planning.mjs");
const { resolveFormPermission, READ_ONLY_BANNER } = await import("../../lib/permissions/effective.mjs");

const formsRoute = await import("../../app/api/forms/route.js");
const deskRoute = await import("../../app/api/desk/route.js");
const setupRoute = await import("../../app/api/report-setup/route.js");

const db = await getDb();
const U = {};
for (const k of ["admin", "baseMaker", "localB", "approverB", "localC", "readOnlyC", "suspendedC", "outsider"]) {
  U[k] = await projects.ensureUser(db, { subject: `kc|ov-${k}`, displayName: k });
}
const P = (await projects.createProject(db, { code: "OVH", name: "Overhaul 3-Contract Project", ownerUserId: U.admin.id })).id;
for (const k of ["baseMaker", "localB", "approverB", "localC", "readOnlyC", "suspendedC", "outsider"]) {
  await projects.addMember(db, { projectId: P, userId: U[k].id, role: "engineer" });
}

const inP = (fn) => withProject(db, P, fn);
const req = (who, path, body = null) => new Request(`http://x${path}`, {
  method: body ? "POST" : "GET",
  headers: { authorization: `Bearer kc|ov-${who}`, "content-type": "application/json" },
  body: body ? JSON.stringify(body) : undefined,
});
const today = new Date().toISOString().slice(0, 10);

let co, cA, cB, cC, sA, sB, sC;
let baseRole, baseDuty, baseWf, baseSt1, baseSt2, baseG1, baseG2, sharedForm;
let localRoleB, localDutyB, localRoleC, localDutyC, localStageB, localGroupB;
let repB, repC;

test("Phase 07 setup: 3 contracts (Base A, Consuming B & C) in the same project with shared org & workflow", async () => {
  await inP(async () => {
    co = await org.upsertCompany(db, { projectId: P, code: "OVCO", name: "EPC Main Co" });
    for (const k of ["admin", "baseMaker", "localB", "approverB", "localC", "readOnlyC", "suspendedC"]) {
      await users.updateProfile(db, { userId: U[k].id, companyId: co.id });
    }

    cA = await ctr.upsertContract(db, { projectId: P, contractNo: "OV-A", title: "Base Contract A", kind: "main", counterparty: "EPC", currency: "IRR", userId: U.admin.id });
    cB = await ctr.upsertContract(db, { projectId: P, contractNo: "OV-B", title: "Consuming Contract B", kind: "main", counterparty: "EPC", currency: "IRR", userId: U.admin.id });
    cC = await ctr.upsertContract(db, { projectId: P, contractNo: "OV-C", title: "Consuming Contract C", kind: "main", counterparty: "EPC", currency: "IRR", userId: U.admin.id });

    sA = await org.addContractStakeholder(db, { projectId: P, contractId: cA.id, companyId: co.id, role: "contractor" });
    sB = await org.addContractStakeholder(db, { projectId: P, contractId: cB.id, companyId: co.id, role: "contractor" });
    sC = await org.addContractStakeholder(db, { projectId: P, contractId: cC.id, companyId: co.id, role: "contractor" });

    // Appointments: active on respective contracts, suspended on C
    await users.setContractMember(db, { projectId: P, contractId: cA.id, userId: U.admin.id, position: "Base Reviewer", access: "edit", status: "active", decree: "A-0" });
    await users.setContractMember(db, { projectId: P, contractId: cA.id, userId: U.baseMaker.id, position: "Base Maker", access: "view", status: "active", decree: "A-1" });
    await users.setContractMember(db, { projectId: P, contractId: cB.id, userId: U.localB.id, position: "B Maker", access: "view", status: "active", decree: "B-1" });
    await users.setContractMember(db, { projectId: P, contractId: cB.id, userId: U.approverB.id, position: "B Approver", access: "view", status: "active", decree: "B-2" });
    await users.setContractMember(db, { projectId: P, contractId: cC.id, userId: U.localC.id, position: "C Maker", access: "view", status: "active", decree: "C-1" });
    await users.setContractMember(db, { projectId: P, contractId: cC.id, userId: U.readOnlyC.id, position: "C Observer", access: "view", status: "active", decree: "C-2" });
    await users.setContractMember(db, { projectId: P, contractId: cC.id, userId: U.suspendedC.id, position: "C Suspended", access: "view", status: "inactive", decree: "C-3" });

    // Contract A base role, duty, workflow & form
    baseRole = await wfs.saveRole(db, { projectId: P, contractId: cA.id, stakeholderId: sA.id, code: "R-BASE", name: "Base Engineering Role" });
    baseDuty = await wfs.saveDuty(db, { projectId: P, contractId: cA.id, roleId: baseRole.id, code: "D-BASE", name: "Base Inspector Duty", permissions: ["view", "create", "edit", "sign", "approve"] });
    await wfs.setDutyMember(db, { projectId: P, contractId: cA.id, dutyId: baseDuty.id, userId: U.baseMaker.id, decree: "A-1", permissions: ["view", "create", "edit", "sign", "approve"] });

    baseWf = await wfs.saveWorkflow(db, { projectId: P, contractId: cA.id, code: "WF-BASE", name: "Base Shared Workflow" });
    baseSt1 = await rp.upsertStage(db, { projectId: P, workflowId: baseWf.id, seq: 1, name: "ثبت پایه" });
    baseSt2 = await rp.upsertStage(db, { projectId: P, workflowId: baseWf.id, seq: 2, name: "بررسی پایه" });
    baseG1 = await rp.upsertGroup(db, { projectId: P, stageId: baseSt1.id, seq: 1, name: "گروه ثبت" });
    baseG2 = await rp.upsertGroup(db, { projectId: P, stageId: baseSt2.id, seq: 1, name: "گروه بررسی" });
    await wfs.setGroupDuty(db, { projectId: P, groupId: baseG1.id, dutyId: baseDuty.id, permissions: ["view", "create", "edit", "sign", "approve"] });
    await rp.setGroupMember(db, { projectId: P, groupId: baseG2.id, userId: U.admin.id, permissions: ["view", "sign", "approve", "return"] });

    sharedForm = await forms.saveFormType(db, {
      projectId: P, code: "OVHF", name: "فرم مشترک ۳-قراردادی", section: "quality",
      visibility: "project",
      definition: { source: null, header: [], columns: [{ key: "item", label: "شرح", type: "text" }] },
      membership: { role: "admin" }, userId: U.admin.id,
    });
    await wfs.attachWorkflow(db, { projectId: P, reportTypeId: sharedForm.id, workflowId: baseWf.id });

    // Publish Contract A as base & subscribe Contract B and Contract C
    await sharing.saveShare(db, { projectId: P, contractId: cA.id, stakeholderId: sA.id, kind: "share-base", enabled: true });
    const stateB = await sharing.shareState(db, { projectId: P, contractId: cB.id, stakeholderId: sB.id });
    const baseSource = stateB.sources[0];
    assert(baseSource, "Contract A appears as a share source for Contract B");

    await sharing.saveShare(db, {
      projectId: P, contractId: cB.id, stakeholderId: sB.id, kind: "share-selection",
      sourceId: baseSource.id, selection: { roles: [baseRole.id, baseDuty.id], workflows: [baseWf.id] },
    });
    await sharing.saveShare(db, {
      projectId: P, contractId: cC.id, stakeholderId: sC.id, kind: "share-selection",
      sourceId: baseSource.id, selection: { roles: [baseRole.id, baseDuty.id], workflows: [baseWf.id] },
    });

    // Contract B local role/duty + attach localB to shared baseDuty + local access override
    localRoleB = await wfs.saveRole(db, { projectId: P, contractId: cB.id, stakeholderId: sB.id, code: "R-LOC-B", name: "Contract B Local Role" });
    localDutyB = await wfs.saveDuty(db, { projectId: P, contractId: cB.id, roleId: localRoleB.id, code: "D-LOC-B", name: "Contract B Local Duty" });
    await sharing.editExtension(db, { projectId: P, contractId: cB.id, stakeholderId: sB.id, category: "roles", parentKey: baseDuty.id, localKey: U.localB.id });
    await sharing.saveSharedDutyAccess(db, {
      projectId: P, contractId: cB.id, stakeholderId: sB.id, sourceDutyId: baseDuty.id,
      permissions: ["view", "create", "edit", "sign", "approve"], tiles: ["/desk", "/forms/OVHF"],
    });

    // Contract C local role/duty + attach localC to shared baseDuty
    localRoleC = await wfs.saveRole(db, { projectId: P, contractId: cC.id, stakeholderId: sC.id, code: "R-LOC-C", name: "Contract C Local Role" });
    localDutyC = await wfs.saveDuty(db, { projectId: P, contractId: cC.id, roleId: localRoleC.id, code: "D-LOC-C", name: "Contract C Local Duty" });
    await sharing.editExtension(db, { projectId: P, contractId: cC.id, stakeholderId: sC.id, category: "roles", parentKey: baseDuty.id, localKey: U.localC.id });

    // Contract B adds local stage 3 on the shared workflow
    localStageB = await swf.saveSharedStage(db, {
      projectId: P, contractId: cB.id, stakeholderId: sB.id, sourceWorkflowId: baseWf.id,
      seq: 3, name: "تأیید محلی قرارداد B",
    });
    localGroupB = await swf.saveSharedGroup(db, {
      projectId: P, contractId: cB.id, stakeholderId: sB.id, sourceWorkflowId: baseWf.id,
      localStageId: localStageB.id, seq: 1, name: "تأییدکننده B",
    });
    await swf.setSharedGroupMember(db, {
      projectId: P, contractId: cB.id, stakeholderId: sB.id, sourceWorkflowId: baseWf.id,
      localGroupId: localGroupB.id, userId: U.approverB.id, permissions: ["view", "sign", "approve"],
    });
  });
});

test("Phase 01 & 02: same-project cross-contract org/workflow isolation, local shared duty holders, and stage guards", async () => {
  // /api/report-setup in Contract B must NOT leak Contract C's local roles or duties
  const setupB = await (await setupRoute.GET(req("admin", `/api/report-setup?projectId=${P}&contractId=${cB.id}`))).json();
  assert(setupB.roles.some((r) => r.id === localRoleB.id), "Contract B sees its own local role");
  equal(setupB.roles.some((r) => r.id === localRoleC.id), false, "Contract B does NOT see Contract C local role");
  equal(setupB.duties.some((d) => d.id === localDutyC.id), false, "Contract B does NOT see Contract C local duty");

  await inP(async () => {
    // Contract B cannot mutate Contract A's shared role or Contract C's local duty
    await throws(() => wfs.saveRole(db, { projectId: P, contractId: cB.id, stakeholderId: sB.id, id: baseRole.id, name: "Hacked Base" }), "قرارداد");
    await throws(() => wfs.removeDuty(db, { projectId: P, contractId: cB.id, id: localDutyC.id }), "قرارداد");

    // Local shared duty holders resolve ONLY in their own contract's workflowOf
    const wfB = await rp.workflowOf(db, { projectId: P, reportTypeId: sharedForm.id, contractId: cB.id });
    const wfC = await rp.workflowOf(db, { projectId: P, reportTypeId: sharedForm.id, contractId: cC.id });
    equal(wfB.map((s) => s.seq), [1, 2, 3], "Contract B includes its local stage 3");
    equal(wfC.map((s) => s.seq), [1, 2], "Contract C sees only shared stages 1 & 2 (no B extension leak)");

    const st1MembersB = wfB[0].groups[0].members.map((m) => m.userId);
    const st1MembersC = wfC[0].groups[0].members.map((m) => m.userId);
    assert(st1MembersB.includes(U.localB.id) && !st1MembersB.includes(U.localC.id), "localB resolves in B, not localC");
    assert(st1MembersC.includes(U.localC.id) && !st1MembersC.includes(U.localB.id), "localC resolves in C, not localB");

    // Shared stage seq collision guard in Contract B
    await throws(() => swf.saveSharedStage(db, {
      projectId: P, contractId: cB.id, stakeholderId: sB.id, sourceWorkflowId: baseWf.id,
      seq: 1, name: "Colliding Stage",
    }), "تداخل");
  });
});

test("Phase 03 & 04: EffectivePermissionEngine Priority, Default Read-Only Banner, Explicit Deny & active appointment check", async () => {
  await inP(async () => {
    // Contract access enforces active appointment
    equal(await users.contractAccess(db, { projectId: P, contractId: cC.id, userId: U.readOnlyC.id, role: "engineer" }), "view");
    equal(Boolean(await users.contractAccess(db, { projectId: P, contractId: cC.id, userId: U.suspendedC.id, role: "engineer" })), false);
    equal(Boolean(await users.contractAccess(db, { projectId: P, contractId: cC.id, userId: U.outsider.id, role: "engineer" })), false);

    const stagesC = await rp.workflowOf(db, { projectId: P, reportTypeId: sharedForm.id, contractId: cC.id });

    // Active Contract C member with NO workflow role -> Default Read-Only with exact Persian banner
    const ro = await resolveFormPermission(db, {
      projectId: P, contractId: cC.id,
      user: { id: U.readOnlyC.id, is_active: true, is_developer: false },
      membership: { role: "engineer", company_id: co.id, tiles: null },
      reportType: sharedForm, stages: stagesC,
    });
    equal([ro.allowed, ro.readOnly, ro.canCreate, ro.banner], [true, true, false, READ_ONLY_BANNER]);

    // Suspended Contract C member -> Explicit Deny (must NOT fall back to Default Read-Only)
    const denied = await resolveFormPermission(db, {
      projectId: P, contractId: cC.id,
      user: { id: U.suspendedC.id, is_active: true, is_developer: false },
      membership: { role: "engineer", company_id: co.id, tiles: null },
      reportType: sharedForm, stages: stagesC,
    });
    equal([denied.allowed, denied.readOnly, denied.source], [false, false, "deny"]);
  });
});

test("Phase 05: Planning transactional PMS activity rebinding, cross-contract guard, and 9-field audit", async () => {
  await inP(async () => {
    const pmsB = await eps.savePms(db, { projectId: P, contractId: cB.id, code: "PMS-B", title: "B PMS", userId: U.admin.id });
    const pmsC = await eps.savePms(db, { projectId: P, contractId: cC.id, code: "PMS-C", title: "C PMS", userId: U.admin.id });
    const verB = await eps.saveVersion(db, { projectId: P, pmsId: pmsB.id, code: "B-V1", title: "V1", userId: U.admin.id });
    const wbsB = await eps.saveNode(db, { projectId: P, pmsId: pmsB.id, code: "WB-1", name: "Civil", wf: 100 });
    const wbsC = await eps.saveNode(db, { projectId: P, pmsId: pmsC.id, code: "WC-1", name: "Piping", wf: 100 });
    const actB1 = await eps.saveActivity(db, { projectId: P, nodeId: wbsB.id, code: "B-ACT-1", activityNo: "BA-10", name: "Excavation", wf: 50 });
    const actB2 = await eps.saveActivity(db, { projectId: P, nodeId: wbsB.id, code: "B-ACT-2", activityNo: "BA-20", name: "Backfill", wf: 50 });
    const actC1 = await eps.saveActivity(db, { projectId: P, nodeId: wbsC.id, code: "C-ACT-1", activityNo: "CA-10", name: "Foreign", wf: 100 });

    await plan.addToPlan(db, { projectId: P, versionId: verB.id, activityIds: [actB1.id], startOn: "2027-03-01", days: 4, volumePlan: 120, description: "Phase 07 Row", userId: U.admin.id });
    const rowB = (await plan.planRows(db, { projectId: P, versionId: verB.id })).rows[0];

    // Cross-contract / cross-PMS rebind must be refused
    await throws(() => plan.changePlanIdentifiers(db, { projectId: P, id: rowB.id, targetActivityId: actC1.id, code: actC1.code, userId: U.admin.id }), "PMS");

    // Valid rebind inside Contract B PMS
    const res = await plan.changePlanIdentifiers(db, {
      projectId: P, id: rowB.id, targetActivityId: actB2.id, code: actB2.code, activityNo: actB2.activity_no, userId: U.admin.id,
    });
    equal([res.rebound, res.code, res.activityNo], [true, "B-ACT-2", "BA-20"]);
    const audit = await plan.planIdentifierAudit(db, { projectId: P, planId: rowB.id });
    equal(audit.length, 1);
    equal([audit[0].contract_id, audit[0].old_activity_code, audit[0].new_activity_code, audit[0].old_activity_no, audit[0].new_activity_no],
      [cB.id, "B-ACT-1", "B-ACT-2", "BA-10", "BA-20"]);
  });
});

test("Phase 06: 3-contract My Requests isolation, shared form report.contract_id, cross-contract 404, and remaining stages", async () => {
  // localB creates a request on shared form OVHF in Contract B
  const resB = await formsRoute.POST(req("localB", "/api/forms", {
    projectId: P, contractId: cB.id, kind: "create", code: "OVHF",
    reportDate: today, title: "درخواست B", header: {}, rows: [{ id: "1", item: "B item" }],
  }));
  equal(resB.status, 200);
  repB = (await resB.json()).row;
  equal(repB.contract_id, cB.id);

  // localC creates a request on the SAME shared form OVHF in Contract C
  const resC = await formsRoute.POST(req("localC", "/api/forms", {
    projectId: P, contractId: cC.id, kind: "create", code: "OVHF",
    reportDate: today, title: "درخواست C", header: {}, rows: [{ id: "1", item: "C item" }],
  }));
  equal(resC.status, 200);
  repC = (await resC.json()).row;
  equal(repC.contract_id, cC.id);

  // Contract B desk & forms list see ONLY repB (zero leakage of repC)
  const deskB = await (await deskRoute.GET(req("localB", `/api/desk?projectId=${P}&contractId=${cB.id}`))).json();
  equal(deskB.myRequests.map((x) => x.id), [repB.id]);
  equal(deskB.myWorkflows.map((w) => [w.code, w.count]), [["WF-BASE", 1]]);

  const listB = await (await formsRoute.GET(req("localB", `/api/forms?projectId=${P}&contractId=${cB.id}&code=OVHF`))).json();
  equal(listB.reports.map((r) => r.id), [repB.id]);

  // Contract C desk & forms list see ONLY repC (zero leakage of repB)
  const deskC = await (await deskRoute.GET(req("localC", `/api/desk?projectId=${P}&contractId=${cC.id}`))).json();
  equal(deskC.myRequests.map((x) => x.id), [repC.id]);

  const listC = await (await formsRoute.GET(req("localC", `/api/forms?projectId=${P}&contractId=${cC.id}&code=OVHF`))).json();
  equal(listC.reports.map((r) => r.id), [repC.id]);

  // Cross-contract direct report GET and POST return 404
  equal((await formsRoute.GET(req("localC", `/api/forms?projectId=${P}&contractId=${cC.id}&id=${repB.id}`))).status, 404);
  equal((await formsRoute.POST(req("localC", "/api/forms", { projectId: P, contractId: cC.id, kind: "sign", reportId: repB.id }))).status, 404);

  // Desk detail for repB includes remainingStages with Contract B's local stage 3 ("تأیید محلی قرارداد B")
  const detB = await (await deskRoute.GET(req("localB", `/api/desk?projectId=${P}&id=${repB.id}`))).json();
  equal(detB.remainingStages.map((s) => s.stageName), ["بررسی پایه", "تأیید محلی قرارداد B"]);
  assert(detB.remainingStages[1].assignees.includes("approverB"), "local stage 3 shows approverB as assignee");

  // Default Read-Only observer in Contract C sees repC in Read-Only mode with exact banner
  const roList = await (await formsRoute.GET(req("readOnlyC", `/api/forms?projectId=${P}&contractId=${cC.id}&code=OVHF`))).json();
  equal([roList.may.create, roList.may.hasWorkflowAccess, roList.may.readOnlyBanner], [false, false, READ_ONLY_BANNER]);
  equal(roList.reports.map((r) => r.id), [repC.id]);
});

await run();
