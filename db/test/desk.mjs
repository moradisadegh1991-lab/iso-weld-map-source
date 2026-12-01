#!/usr/bin/env node
/**
 * The desk and notifications (owner's requirements of 2026-10-22, items
 * 13–15; lib/db/repos/desk.mjs, lib/db/repos/notifications.mjs, migration
 * 088): a member's active and archived requests, what waits on them, the
 * forms they may start; notifications sent to other members with files and
 * a day to reply by, read and answered once, private to sender and
 * recipients, and not changed once sent.
 */
import { test, run, assert, equal, throws, scratchDir } from "./harness.mjs";

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("desk-db-");
process.env.STORAGE_ROOT = await scratchDir("desk-store-");
const { getDb } = await import("../../lib/server/db.mjs");
const { withProject } = await import("../../lib/db/scope.mjs");
const projects = await import("../../lib/db/repos/projects.mjs");
const rp = await import("../../lib/db/repos/reports.mjs");
const wfs = await import("../../lib/db/repos/workflows.mjs");
const desk = await import("../../lib/db/repos/desk.mjs");
const nt = await import("../../lib/db/repos/notifications.mjs");
const { createLocalStore } = await import("../../lib/storage/content-store.mjs");

const db = await getDb();
const U = {};
for (const k of ["pm", "maker", "boss", "other", "viewer", "out"]) U[k] = await projects.ensureUser(db, { subject: `kc|dk-${k}`, displayName: k });
const P = (await projects.createProject(db, { code: "DSK", name: "Desk", ownerUserId: U.pm.id })).id;
const P2 = (await projects.createProject(db, { code: "DS2", name: "Other", ownerUserId: U.pm.id })).id;
for (const k of ["maker", "boss", "other"]) await projects.addMember(db, { projectId: P, userId: U[k].id, role: "engineer" });
await projects.addMember(db, { projectId: P, userId: U.viewer.id, role: "viewer" });
const as = (fn) => withProject(db, P, fn);
const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const store = createLocalStore({ root: process.env.STORAGE_ROOT });

let T, R1, R2, R3;
test("the desk: the requests a member takes part in, active and archived; what waits on them; the forms they may start", async () => {
  await as(async () => {
    const flow = await wfs.saveWorkflow(db, { projectId: P, code: "DF", name: "Desk flow" });
    const s1 = await rp.upsertStage(db, { projectId: P, workflowId: flow.id, seq: 1, name: "Site" });
    const s2 = await rp.upsertStage(db, { projectId: P, workflowId: flow.id, seq: 2, name: "Review" });
    const g1 = await rp.upsertGroup(db, { projectId: P, stageId: s1.id, seq: 1, name: "Makers" });
    const g2 = await rp.upsertGroup(db, { projectId: P, stageId: s2.id, seq: 1, name: "Reviewers" });
    await rp.setGroupMember(db, { projectId: P, groupId: g1.id, userId: U.maker.id, permissions: ["view", "create", "edit", "sign", "approve", "delete"] });
    await rp.setGroupMember(db, { projectId: P, groupId: g2.id, userId: U.boss.id, permissions: ["view", "sign", "approve", "return"] });
    T = await rp.upsertReportType(db, { projectId: P, code: "DK", name: "Desk form" });
    await wfs.attachWorkflow(db, { projectId: P, reportTypeId: T.id, workflowId: flow.id });
    R1 = await rp.createReport(db, { projectId: P, reportTypeId: T.id, reportDate: day(1), content: { a: 1 }, userId: U.maker.id });
    R2 = await rp.createReport(db, { projectId: P, reportTypeId: T.id, reportDate: day(2), content: { a: 2 }, userId: U.maker.id });
    await rp.signReport(db, { projectId: P, reportId: R2.id, userId: U.maker.id });
    await rp.approveStage(db, { projectId: P, reportId: R2.id, userId: U.maker.id });
    R3 = await rp.createReport(db, { projectId: P, reportTypeId: T.id, reportDate: day(3), content: { a: 3 }, userId: U.maker.id });
    await rp.cancelReport(db, { projectId: P, reportId: R3.id, comment: "duplicate", userId: U.maker.id });

    const m = await desk.deskOf(db, { projectId: P, userId: U.maker.id });
    equal(m.start.map((x) => x.code), [], "a form with no page of its own is not offered to start");
    equal(m.active.map((x) => [x.reportNo, x.stageName, x.waits]).sort(), [[R1.report_no, "Site", ["sign"]], [R2.report_no, "Review", []]].sort(),
      "the maker: R1 waits on their signature; R2 went on to review, nothing waits on them there");
    const b = await desk.deskOf(db, { projectId: P, userId: U.boss.id });
    equal(b.active[0].reportNo, R2.report_no, "what waits on a member comes first");
    equal(b.active.find((x) => x.id === R2.id).waits, ["sign", "return"], "the reviewer: sign, or return (approve after signing)");
    equal((await desk.deskOf(db, { projectId: P, userId: U.other.id })).active, [], "someone in none of its groups sees nothing");
    // sent to someone: on their desk too
    await rp.sendReport(db, { projectId: P, reportId: R1.id, userIds: [U.other.id], userId: U.maker.id });
    equal((await desk.deskOf(db, { projectId: P, userId: U.other.id })).active.map((x) => [x.id, x.waits]), [[R1.id, []]]);
    // approved: into the archive
    await rp.signReport(db, { projectId: P, reportId: R2.id, userId: U.boss.id });
    await rp.approveStage(db, { projectId: P, reportId: R2.id, userId: U.boss.id });
    const b2 = await desk.deskOf(db, { projectId: P, userId: U.boss.id });
    equal([b2.active.map((x) => [x.reportNo, x.waits]), b2.archive.map((x) => [x.reportNo, x.status])],
      [[[R1.report_no, []]], [[R2.report_no, "approved"], [R3.report_no, "cancelled"]]], "approved and cancelled: the archive; R1 still at the first stage, nothing on them");
    equal(desk.linkOf({ code: "CR" }, "x"), "/contract-reports?report=x");
    equal(desk.linkOf({ code: "HF", form: {} }, "x"), "/forms/HF?report=x");
  });
});

test("the desk sees a stage's deadline: a request past it is moved on before it is listed", async () => {
  await as(async () => {
    const [s1] = await rp.workflowOf(db, { projectId: P, reportTypeId: T.id });
    await rp.setStageDeadline(db, { projectId: P, stageId: s1.id, days: 1, text: "approved by the deadline" });
    await db.query("UPDATE report SET created_at = now() - interval '2 days' WHERE id = $1", [R1.id]);
    const m = await desk.deskOf(db, { projectId: P, userId: U.maker.id });
    equal(m.active.find((x) => x.id === R1.id).stageName, "Review");
    await rp.setStageDeadline(db, { projectId: P, stageId: s1.id, days: null });
  });
});

let N;
test("a notification: to other members, a title, a day to reply by not past; files kept; the project's log says only that one was sent", async () => {
  await as(async () => {
    const send = (x) => nt.sendNotification(db, { projectId: P, userId: U.pm.id, title: "Pipe delivery", store, ...x });
    await throws(() => send({ title: " ", recipients: [U.boss.id] }), "عنوان");
    await throws(() => send({ recipients: [U.pm.id] }), "غیر از خودتان", "not to oneself only");
    await throws(() => send({ recipients: [U.out.id] }), "عضو پروژه");
    await throws(() => send({ recipients: [U.boss.id], replyDue: day(1) }), "گذشته است");
    N = await send({ recipients: [U.boss.id, U.viewer.id], body: "Is the pipe on site?", replyDue: day(-2),
      files: [{ name: "list.txt", bytes: Buffer.from("PIPE 6in x 40"), contentType: "text/plain" }] });
    const pmView = await nt.notificationsOf(db, { projectId: P, userId: U.pm.id });
    equal(pmView.sent[0].recipients.map((r) => [r.name, r.state]).sort(), [["boss", "unread"], ["viewer", "unread"]]);
    const { rows: [log] } = await db.query("SELECT entity_label, comment FROM workflow_event WHERE entity_id = $1", [N.id]);
    assert(log.entity_label === "نوتیفیکیشن" && !log.comment.includes("Pipe"), `the log keeps the title out (${log.entity_label}: ${log.comment})`);
  });
});

test("read, replied once, late after the day; the files only to sender and recipients; another project sees none", async () => {
  await as(async () => {
    let inbox = await nt.notificationsOf(db, { projectId: P, userId: U.boss.id });
    equal([inbox.unread, inbox.awaitingReply, inbox.inbox[0].files.map((f) => f.name)], [1, 1, ["list.txt"]]);
    await nt.markRead(db, { projectId: P, id: N.id, userId: U.boss.id });
    await throws(() => nt.markRead(db, { projectId: P, id: N.id, userId: U.other.id }), "not found", "not sent to them");
    await throws(() => nt.reply(db, { projectId: P, id: N.id, userId: U.boss.id, text: " " }), "متن پاسخ");
    await nt.reply(db, { projectId: P, id: N.id, userId: U.boss.id, text: "Yes, 40 m" });
    await throws(() => nt.reply(db, { projectId: P, id: N.id, userId: U.boss.id, text: "again" }), "عوض نمی‌شود");
    inbox = await nt.notificationsOf(db, { projectId: P, userId: U.boss.id });
    equal([inbox.unread, inbox.awaitingReply, inbox.inbox[0].state, inbox.inbox[0].reply], [0, 0, "replied", "Yes, 40 m"]);
    // the viewer answers after the day: taken, and late
    const late = await nt.notificationsOf(db, { projectId: P, userId: U.viewer.id, today: day(-5) });
    equal(late.inbox[0].state, "overdue", "past the day without a reply: overdue");
    await nt.reply(db, { projectId: P, id: N.id, userId: U.viewer.id, text: "Checking" });
    const sent = await nt.notificationsOf(db, { projectId: P, userId: U.pm.id });
    equal(sent.sent[0].recipients.map((r) => r.state).sort(), ["replied", "replied"]);
    const fid = sent.sent[0].files[0].id;
    equal(String((await nt.readFile(db, { projectId: P, fileId: fid, userId: U.boss.id, store })).bytes), "PIPE 6in x 40");
    await throws(() => nt.readFile(db, { projectId: P, fileId: fid, userId: U.other.id, store }), "برای شما نیست");
    // what was sent is not changed
    await throws(() => db.query("UPDATE notification SET title = 'x' WHERE id = $1", [N.id]), "permission denied");
    await throws(() => db.query("DELETE FROM notification_recipient WHERE notification_id = $1", [N.id]), "permission denied");
  });
  await withProject(db, P2, async () => equal((await nt.notificationsOf(db, { projectId: P2, userId: U.boss.id })).inbox, []));
});

test("through the routes: the desk is one's own; a viewer replies; a notification's file to its people only", async () => {
  const deskRoute = await import("../../app/api/desk/route.js");
  const route = await import("../../app/api/notifications/route.js");
  const req = (as2, path, body) => new Request(`http://x${path}`, { method: body ? "POST" : "GET",
    headers: { authorization: `Bearer kc|dk-${as2}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const d = await (await deskRoute.GET(req("boss", `/api/desk?projectId=${P}`))).json();
  equal([d.archive.map((x) => x.status).sort(), d.notifications], [["approved", "cancelled"], { unread: 0, awaitingReply: 0 }], JSON.stringify(d).slice(0, 300));
  const n = await (await route.GET(req("viewer", `/api/notifications?projectId=${P}`))).json();
  assert(n.people.every((p) => p.id !== U.viewer.id) && n.inbox.length === 1, "the people to send to, without oneself");
  equal((await route.POST(req("viewer", "/api/notifications", { projectId: P, kind: "send", title: "Hi", recipients: [U.pm.id] }))).status, 200, "a viewer sends too");
  const fid = n.inbox[0].files[0].id;
  equal((await route.GET(req("other", `/api/notifications?projectId=${P}&file=${fid}`))).status, 403);
  equal((await route.GET(req("viewer", `/api/notifications?projectId=${P}&file=${fid}`))).status, 200);
});

test("the desk exposes the request workflow and editors receive an alert when editing first opens", async () => {
  await as(async () => {
    const [site, review] = await rp.workflowOf(db, { projectId: P, reportTypeId: T.id });
    await rp.setGroupMember(db, { projectId: P, groupId: review.groups[0].id, userId: U.other.id, permissions: ["view", "edit"] });
    const report = await rp.createReport(db, { projectId: P, reportTypeId: T.id, reportDate: day(1), userId: U.maker.id });
    await rp.signReport(db, { projectId: P, reportId: report.id, groupId: site.groups[0].id, userId: U.maker.id });
    await rp.approveStage(db, { projectId: P, reportId: report.id, userId: U.maker.id });
    const deskModule = await import("../../lib/db/repos/desk.mjs");
    const requests = await deskModule.deskOf(db, { projectId: P, userId: U.other.id });
    const editable = requests.active.find((row) => row.id === report.id);
    assert(editable.editable && !editable.acted);
    assert(requests.types.some((node) => node.children.some((child) => child.code === T.code)));
    const notification = (await nt.notificationsOf(db, { projectId: P, userId: U.other.id })).inbox;
    assert(notification.some((row) => row.title.includes(report.report_no)));
  });
});

test("desk detail exposes workflow edit/delete permissions, decision/version history, and contract-scoped requests across project view", async () => {
  const ctr = await import("../../lib/db/repos/contracts.mjs");
  const org = await import("../../lib/db/repos/org.mjs");
  const users = await import("../../lib/db/repos/users.mjs");
  const forms = await import("../../lib/db/repos/forms.mjs");
  const deskRoute = await import("../../app/api/desk/route.js");
  const req = (who, path) => new Request(`http://x${path}`, { headers: { authorization: `Bearer kc|dk-${who}` } });

  let c1, fReport;
  await as(async () => {
    const co = await org.upsertCompany(db, { projectId: P, code: "DKCO", name: "Desk Co" });
    await users.updateProfile(db, { userId: U.maker.id, companyId: co.id });
    await users.updateProfile(db, { userId: U.boss.id, companyId: co.id });
    c1 = await ctr.upsertContract(db, { projectId: P, contractNo: "DK-C1", title: "Desk Contract", kind: "main", counterparty: "Co", currency: "IRR", userId: U.pm.id });
    await org.addContractStakeholder(db, { projectId: P, contractId: c1.id, companyId: co.id, role: "contractor" });
    await users.setContractMember(db, { projectId: P, contractId: c1.id, userId: U.maker.id, position: "مسئول", access: "view", status: "active", decree: "DK-M1" });
    await users.setContractMember(db, { projectId: P, contractId: c1.id, userId: U.boss.id, position: "ناظر", access: "view", status: "active", decree: "DK-B1" });

    const wfC = await wfs.saveWorkflow(db, { projectId: P, contractId: c1.id, code: "DK-CF", name: "گردش قراردادی کارتابل" });
    const st1 = await rp.upsertStage(db, { projectId: P, workflowId: wfC.id, seq: 1, name: "ثبت پیمانکار" });
    const st2 = await rp.upsertStage(db, { projectId: P, workflowId: wfC.id, seq: 2, name: "تأیید نظارت" });
    const g1 = await rp.upsertGroup(db, { projectId: P, stageId: st1.id, seq: 1, name: "پیمانکار" });
    const g2 = await rp.upsertGroup(db, { projectId: P, stageId: st2.id, seq: 1, name: "نظارت" });
    await rp.setGroupMember(db, { projectId: P, groupId: g1.id, userId: U.maker.id, permissions: ["view", "create", "edit", "delete", "sign", "approve"] });
    await rp.setGroupMember(db, { projectId: P, groupId: g2.id, userId: U.boss.id, permissions: ["view", "sign", "approve", "return"] });

    const fType = await forms.saveFormType(db, {
      projectId: P, code: "DKCF", name: "فرم قراردادی کارتابل", section: "quality",
      visibility: "contract", formContractId: c1.id,
      definition: { source: null, header: [], columns: [{ key: "item", label: "شرح", type: "text" }] },
      membership: { role: "admin" }, userId: U.pm.id,
    });
    await wfs.attachWorkflow(db, { projectId: P, reportTypeId: fType.id, workflowId: wfC.id });
    fReport = await rp.createReport(db, { projectId: P, reportTypeId: fType.id, reportDate: day(0), title: "درخواست قراردادی ۱", content: { header: {}, rows: [{ id: "r1", item: "تست" }] }, userId: U.maker.id, contractId: c1.id });
  });

  // All-project desk view (contractId="") includes the active contract's form request with contractId and deletable/editable flags
  const listAll = await (await deskRoute.GET(req("maker", `/api/desk?projectId=${P}&contractId=`))).json();
  const row = listAll.active.find((x) => x.id === fReport.id);
  assert(row, "contract-scoped form request appears on desk in all-project view");
  equal([row.contractId, row.editable, row.deletable, row.stageName, row.href], [c1.id, true, true, "ثبت پیمانکار", `/forms/DKCF?report=${fReport.id}`]);

  // Detail endpoint returns granular may flags + versions + decisions
  let det = await (await deskRoute.GET(req("maker", `/api/desk?projectId=${P}&id=${fReport.id}`))).json();
  equal([det.editable, det.deletable, det.may.editContent, det.may.addContent, det.may.deleteContent, det.may.cancel], [true, true, true, false, false, true]);
  equal(det.versions.length, 1);

  // Advance to stage 2 and verify decisions & versions appear on desk detail, and cancel is no longer allowed
  await as(async () => {
    await rp.editReport(db, { projectId: P, reportId: fReport.id, content: { header: {}, rows: [{ id: "r1", item: "تست ویرایش" }] }, userId: U.maker.id });
    await rp.signReport(db, { projectId: P, reportId: fReport.id, userId: U.maker.id });
    await rp.approveStage(db, { projectId: P, reportId: fReport.id, comment: "ارسال به نظارت", userId: U.maker.id });
  });
  det = await (await deskRoute.GET(req("boss", `/api/desk?projectId=${P}&id=${fReport.id}`))).json();
  equal([det.stage, det.stageName, det.editable, det.deletable, det.versions.length, det.decisions.length], [2, "تأیید نظارت", false, false, 2, 1]);
  equal([det.decisions[0].action, det.decisions[0].comment], ["approved", "ارسال به نظارت"]);
});

test("Phase 06: report.contract_id persistence, My Requests contract isolation, metadata columns, myWorkflows, and remaining stages", async () => {
  const ctr = await import("../../lib/db/repos/contracts.mjs");
  const org = await import("../../lib/db/repos/org.mjs");
  const users = await import("../../lib/db/repos/users.mjs");
  const forms = await import("../../lib/db/repos/forms.mjs");
  const deskRoute = await import("../../app/api/desk/route.js");
  const req = (who, path) => new Request(`http://x${path}`, { headers: { authorization: `Bearer kc|dk-${who}` } });

  let cB, cC, wfShared, sharedType, repB, repC;
  await as(async () => {
    const co = await org.upsertCompany(db, { projectId: P, code: "P6CO", name: "Phase 06 Co" });
    await users.updateProfile(db, { userId: U.maker.id, companyId: co.id });
    await users.updateProfile(db, { userId: U.boss.id, companyId: co.id });
    cB = await ctr.upsertContract(db, { projectId: P, contractNo: "P6-CB", title: "Contract B", kind: "main", counterparty: "Co", currency: "IRR", userId: U.pm.id });
    cC = await ctr.upsertContract(db, { projectId: P, contractNo: "P6-CC", title: "Contract C", kind: "main", counterparty: "Co", currency: "IRR", userId: U.pm.id });
    await org.addContractStakeholder(db, { projectId: P, contractId: cB.id, companyId: co.id, role: "contractor" });
    await org.addContractStakeholder(db, { projectId: P, contractId: cC.id, companyId: co.id, role: "contractor" });
    for (const c of [cB, cC]) {
      await users.setContractMember(db, { projectId: P, contractId: c.id, userId: U.maker.id, position: "کارشناس", access: "view", status: "active", decree: `P6-M-${c.contract_no}` });
      await users.setContractMember(db, { projectId: P, contractId: c.id, userId: U.boss.id, position: "مدیر", access: "view", status: "active", decree: `P6-B-${c.contract_no}` });
    }

    wfShared = await wfs.saveWorkflow(db, { projectId: P, code: "WF-P6", name: "گردش‌کار مشترک فاز ۶" });
    const s1 = await rp.upsertStage(db, { projectId: P, workflowId: wfShared.id, seq: 1, name: "ایجاد" });
    const s2 = await rp.upsertStage(db, { projectId: P, workflowId: wfShared.id, seq: 2, name: "بررسی فنی" });
    const s3 = await rp.upsertStage(db, { projectId: P, workflowId: wfShared.id, seq: 3, name: "تأیید نهایی" });
    const g1 = await rp.upsertGroup(db, { projectId: P, stageId: s1.id, seq: 1, name: "ثبت‌کنندگان" });
    const g2 = await rp.upsertGroup(db, { projectId: P, stageId: s2.id, seq: 1, name: "بازبین‌ها" });
    const g3 = await rp.upsertGroup(db, { projectId: P, stageId: s3.id, seq: 1, name: "تصویب‌کنندگان" });
    await rp.setGroupMember(db, { projectId: P, groupId: g1.id, userId: U.maker.id, permissions: ["view", "create", "edit", "sign", "approve"] });
    await rp.setGroupMember(db, { projectId: P, groupId: g2.id, userId: U.boss.id, permissions: ["view", "sign", "approve", "return"] });
    await rp.setGroupMember(db, { projectId: P, groupId: g3.id, userId: U.pm.id, permissions: ["view", "sign", "approve"] });

    sharedType = await forms.saveFormType(db, {
      projectId: P, code: "P6SH", name: "فرم مشترک فاز ۶", section: "quality",
      visibility: "project",
      definition: { source: null, header: [], columns: [{ key: "note", label: "شرح", type: "text" }] },
      membership: { role: "admin" }, userId: U.pm.id,
    });
    await wfs.attachWorkflow(db, { projectId: P, reportTypeId: sharedType.id, workflowId: wfShared.id });

    // Create report on project-wide form inside Contract B and another in Contract C
    repB = await forms.createFormReport(db, {
      projectId: P, code: "P6SH", reportDate: day(0), title: "درخواست قرارداد B",
      header: {}, rows: [{ id: "r1", note: "B" }], userId: U.maker.id, contractId: cB.id,
    });
    repC = await forms.createFormReport(db, {
      projectId: P, code: "P6SH", reportDate: day(0), title: "درخواست قرارداد C",
      header: {}, rows: [{ id: "r1", note: "C" }], userId: U.maker.id, contractId: cC.id,
    });
    // Persisted contract_id prevents cross-contract leakage
    equal(repB.contract_id, cB.id);
    equal(repC.contract_id, cC.id);
  });

  // Maker's desk in Contract B sees ONLY Contract B's request in myRequests (zero leakage from Contract C)
  const deskB = await (await deskRoute.GET(req("maker", `/api/desk?projectId=${P}&contractId=${cB.id}`))).json();
  equal(deskB.myRequests.map((x) => x.id), [repB.id]);
  equal(deskB.myWorkflows.map((w) => [w.code, w.name, w.count]), [["WF-P6", "گردش‌کار مشترک فاز ۶", 1]]);
  const itemB = deskB.myRequests[0];
  equal([itemB.workflowCode, itemB.workflowName, itemB.stageName, itemB.currentAssignee], ["WF-P6", "گردش‌کار مشترک فاز ۶", "ایجاد", "maker"]);
  assert(itemB.updatedAt, "updatedAt is populated");

  // Boss (who did NOT create repB) sees repB in Cartable (active), NOT in myRequests
  const bossDeskB = await (await deskRoute.GET(req("boss", `/api/desk?projectId=${P}&contractId=${cB.id}`))).json();
  assert(bossDeskB.active.some((x) => x.id === repB.id), "boss sees repB in cartable");
  equal(bossDeskB.myRequests.some((x) => x.id === repB.id), false, "boss does NOT see maker's request in myRequests");

  // Desk detail exposes currentAssignees and remainingStages (stages 2 & 3)
  const detailB = await (await deskRoute.GET(req("maker", `/api/desk?projectId=${P}&id=${repB.id}`))).json();
  equal(detailB.currentAssignees, ["maker"]);
  equal(detailB.remainingStages.map((s) => [s.stageSeq, s.stageName, s.assignees]), [
    [2, "بررسی فنی", ["boss"]],
    [3, "تأیید نهایی", ["pm"]],
  ]);
});

await run();
