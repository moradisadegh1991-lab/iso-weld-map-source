#!/usr/bin/env node
/**
 * Duties and the workflow tree (migration 079, lib/db/repos/workflows.mjs,
 * lib/reports/workflow.mjs; owner's requirements of 2026-10-18, items 1–3):
 * a duty held by people and placed in a review group; a tree of workflows,
 * one of which a form follows; pages and tree rows a duty reaches; days to
 * review; and a form that is not written without a workflow.
 * And (owner's requirements of 2026-10-22, items 1 and 2-a): roles under a
 * contract gathering duties; a holder's own access level and temporary
 * access between two days; the final approver and deputy named by a duty;
 * a stage's deadline that approves it when the days run out, its text in
 * place of the signature.
 */
import { test, run, assert, equal, throws, scratchDir } from "./harness.mjs";

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("workflows-db-");
const { getDb } = await import("../../lib/server/db.mjs");
const { withProject } = await import("../../lib/db/scope.mjs");
const projects = await import("../../lib/db/repos/projects.mjs");
const rp = await import("../../lib/db/repos/reports.mjs");
const wfs = await import("../../lib/db/repos/workflows.mjs");
const wf = await import("../../lib/reports/workflow.mjs");

const db = await getDb();
const pm = await projects.ensureUser(db, { subject: "kc|wf-pm", displayName: "PM" });
const ali = await projects.ensureUser(db, { subject: "kc|wf-ali", displayName: "Ali" });       // holds «site manager»
const sara = await projects.ensureUser(db, { subject: "kc|wf-sara", displayName: "Sara" });    // holds «resources clerk»: one page, one branch
const reza = await projects.ensureUser(db, { subject: "kc|wf-reza", displayName: "Reza" });    // named in a group directly
const outsider = await projects.ensureUser(db, { subject: "kc|wf-out" });
const P = (await projects.createProject(db, { code: "WFT", name: "W", ownerUserId: pm.id })).id;
for (const u of [ali, sara, reza]) await projects.addMember(db, { projectId: P, userId: u.id, role: "viewer" });
const as = (fn) => withProject(db, P, fn);
const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

let site, clerk, folder, flow, A, B, G = {}, pages = {};
test("a duty: a name, the access it carries and who holds it — every holder a project member", async () => {
  await as(async () => {
    await throws(() => wfs.saveDuty(db, { projectId: P, name: " " }), "نام وظیفه");
    await throws(() => wfs.saveDuty(db, { projectId: P, name: "x", permissions: ["fly"] }), "ناشناخته");
    site = await wfs.saveDuty(db, { projectId: P, code: "SM", name: "مدیر کارگاه", permissions: ["view", "create", "edit", "sign", "approve"] });
    clerk = await wfs.saveDuty(db, { projectId: P, code: "RC", name: "کارشناس منابع", permissions: ["view", "edit"] });
    await throws(() => wfs.saveDuty(db, { projectId: P, code: "SM", name: "دیگر" }), "ثبت شده");
    await throws(() => wfs.setDutyMembers(db, { projectId: P, dutyId: site.id, userIds: [outsider.id] }), "عضو پروژه");
    equal(await wfs.setDutyMembers(db, { projectId: P, dutyId: site.id, userIds: [ali.id] }), 1);
    await wfs.setDutyMembers(db, { projectId: P, dutyId: clerk.id, userIds: [sara.id] });
    const list = await wfs.duties(db, { projectId: P });
    equal(list.map((d) => [d.code, d.members.map((m) => m.name)]).sort(), [["RC", ["Sara"]], ["SM", ["Ali"]]]);
  });
});

test("the workflow tree: folders and workflows; a node does not go under its own branch, nor is removed while used", async () => {
  await as(async () => {
    folder = await wfs.saveWorkflow(db, { projectId: P, name: "گزارش‌های کارگاه" });
    flow = await wfs.saveWorkflow(db, { projectId: P, parentId: folder.id, code: "SITE", name: "گردش گزارش روزانه" });
    await throws(() => wfs.saveWorkflow(db, { projectId: P, id: folder.id, parentId: flow.id, name: "گزارش‌های کارگاه" }), "زیر خودش");
    await throws(() => wfs.removeWorkflow(db, { projectId: P, id: folder.id }), "گره‌های دیگری");
    const st1 = await rp.upsertStage(db, { projectId: P, workflowId: flow.id, seq: 1, name: "پیمانکار" });
    const st2 = await rp.upsertStage(db, { projectId: P, workflowId: flow.id, seq: 2, name: "نظارت" });
    G.site = await rp.upsertGroup(db, { projectId: P, stageId: st1.id, seq: 1, name: "کارگاه" });
    G.sup = await rp.upsertGroup(db, { projectId: P, stageId: st2.id, seq: 1, name: "نظارت" });
    const tree = await wfs.workflowTree(db, { projectId: P });
    equal(tree.map((w) => [w.name, w.parentId === folder.id, w.stages]), [["گردش گزارش روزانه", true, 2], ["گزارش‌های کارگاه", false, 0]]);
  });
});

test("a form follows one workflow; one workflow serves two forms; no workflow, no report; changed only before its first report", async () => {
  await as(async () => {
    A = await rp.upsertReportType(db, { projectId: P, code: "RA", name: "فرم الف" });
    B = await rp.upsertReportType(db, { projectId: P, code: "RB", name: "فرم ب" });
    await throws(() => wfs.attachWorkflow(db, { projectId: P, reportTypeId: A.id, workflowId: folder.id }), "مرحله‌ای ندارد", "a folder is not a workflow");
    await rp.setGroupMember(db, { projectId: P, groupId: G.site.id, userId: reza.id, permissions: ["view", "create", "edit", "sign"] });
    await throws(() => rp.createReport(db, { projectId: P, reportTypeId: A.id, reportDate: day(1), userId: reza.id }), "گردش کاری تعیین نشده",
      "a form is not written without a workflow (item 3)");
    await wfs.attachWorkflow(db, { projectId: P, reportTypeId: A.id, workflowId: flow.id });
    await wfs.attachWorkflow(db, { projectId: P, reportTypeId: B.id, workflowId: flow.id });
    equal((await rp.workflowOf(db, { projectId: P, reportTypeId: B.id })).map((s) => s.name), ["پیمانکار", "نظارت"], "B follows the same stages");
    await throws(() => wfs.removeWorkflow(db, { projectId: P, id: flow.id }), "فرم از این گردش کار");
    await rp.createReport(db, { projectId: P, reportTypeId: B.id, reportDate: day(1), content: {}, userId: reza.id });
    const other = await wfs.saveWorkflow(db, { projectId: P, name: "دیگری" });
    await rp.upsertStage(db, { projectId: P, workflowId: other.id, seq: 1, name: "یک" });
    await throws(() => wfs.attachWorkflow(db, { projectId: P, reportTypeId: B.id, workflowId: other.id }), "عوض نمی‌شود",
      "a report's history is tied to its workflow's stages");
    const second = (await rp.workflowOf(db, { projectId: P, workflowId: flow.id }))[1].id;
    await throws(() => rp.removeStage(db, { projectId: P, stageId: second }), "گزارش ثبت شده",
      "a stage of a workflow that a report of any of its forms used stays");
  });
});

test("a type set up the old way gets a workflow of its own, named after it", async () => {
  await as(async () => {
    const C = await rp.upsertReportType(db, { projectId: P, code: "RC", name: "فرم ج" });
    await rp.upsertStage(db, { projectId: P, reportTypeId: C.id, seq: 1, name: "تنها" });
    const t = (await rp.reportTypes(db, { projectId: P })).find((x) => x.code === "RC");
    equal([t.workflow_name, t.stages.map((s) => s.name)], ["فرم ج", ["تنها"]]);
  });
});

test("a duty in a group: its holders are members with its rights; whoever holds it acts, and a duty in use is not deleted", async () => {
  await as(async () => {
    await wfs.setGroupDuty(db, { projectId: P, groupId: G.site.id, dutyId: site.id, reviewDays: 2 });
    let m = (await rp.workflowOf(db, { projectId: P, workflowId: flow.id }))[0].groups[0].members;
    equal(m.map((x) => [x.name, x.permissions.includes("approve"), x.via]).sort(), [["Ali", true, ["مدیر کارگاه"]], ["Reza", false, []]],
      "the duty's own rights when the group gives none");
    const r = await rp.createReport(db, { projectId: P, reportTypeId: A.id, reportDate: day(1), content: { n: 1 }, userId: ali.id });
    equal(r.stage_seq, 1, "Ali creates through his duty");
    await throws(() => wfs.removeDuty(db, { projectId: P, id: site.id }), "از گروه‌ها بردارید");
    await rp.setStageApprover(db, { projectId: P, stageId: (await rp.workflowOf(db, { projectId: P, workflowId: flow.id }))[0].id, approverId: ali.id });
    // the duty changes hands: Ali leaves it, Reza's rights stay his own
    await wfs.setDutyMembers(db, { projectId: P, dutyId: site.id, userIds: [] });
    m = (await rp.workflowOf(db, { projectId: P, workflowId: flow.id }))[0].groups[0].members;
    equal(m.map((x) => x.name), ["Reza"]);
    await throws(() => rp.createReport(db, { projectId: P, reportTypeId: A.id, reportDate: day(1), userId: ali.id }), "حق ایجاد");
    await wfs.setDutyMembers(db, { projectId: P, dutyId: site.id, userIds: [ali.id] });
  });
});

test("inactive duty holders lose access immediately and inactive duties cannot be assigned", async () => {
  await as(async () => {
    const members = async () => (await rp.workflowOf(db, { projectId: P, workflowId: flow.id }))[0].groups[0].members.map((m) => m.userId);
    await wfs.setDutyMember(db, { projectId: P, dutyId: site.id, userId: ali.id, active: false });
    assert(!(await members()).includes(ali.id));
    await wfs.setDutyMember(db, { projectId: P, dutyId: site.id, userId: ali.id, active: true });
    assert((await members()).includes(ali.id));
    const data = { projectId: P, id: site.id, code: "SM", name: site.name, permissions: site.permissions };
    await wfs.saveDuty(db, { ...data, active: false });
    await throws(() => wfs.setGroupDuty(db, { projectId: P, groupId: G.site.id, dutyId: site.id }), "وظیفهٔ فعال");
    assert(!(await members()).includes(ali.id));
    await wfs.saveDuty(db, { ...data, active: true });
    assert((await members()).includes(ali.id));
  });
});

let rep;
test("pages and rows: a duty reaches only its pages and the branches it was given; a member named directly reaches all", async () => {
  await as(async () => {
    pages.work = await wfs.savePage(db, { projectId: P, workflowId: flow.id, pageNo: 1, name: "شرح کار", sections: ["narrative"] });
    pages.res = await wfs.savePage(db, { projectId: P, workflowId: flow.id, pageNo: 2, name: "منابع", sections: ["resources"] });
    await throws(() => wfs.savePage(db, { projectId: P, workflowId: flow.id, pageNo: 2, name: "x" }), "در این گردش کار هست");
    await wfs.setGroupDuty(db, { projectId: P, groupId: G.site.id, dutyId: clerk.id, pages: [pages.res.id], scope: ["branch-pipe"] });
    rep = await rp.createReport(db, { projectId: P, reportTypeId: A.id, reportDate: day(1), content: { v: 1 }, userId: reza.id });
    const edit = (userId, v, touched) => rp.editReport(db, { projectId: P, reportId: rep.id, content: { v }, userId,
      inspect: async () => ({ added: 0, changed: 1, removed: 0, touched }) });
    await throws(() => edit(sara.id, 2, [{ section: "narrative", path: ["branch-pipe"], label: "فیت‌آپ" }]), "بیرون از صفحه‌ها",
      "the narrative is on page 1, which her duty does not reach");
    await throws(() => edit(sara.id, 2, [{ section: "resources", path: ["welder", "branch-civil"], label: "بنا" }]), "«بنا»",
      "a resource under another branch is not hers");
    equal((await edit(sara.id, 2, [{ section: "resources", path: ["welder", "branch-pipe"], label: "جوشکار" }])).versionNo, 2,
      "a resource anywhere under her branch is");
    equal((await edit(reza.id, 3, [{ section: "narrative", path: [] }, { section: "header", path: [] }])).versionNo, 3,
      "a member named in the group, not through a duty, reaches the whole form");
  });
});

test("days to review: the group's deadline runs from the report's arrival at the stage; past it, unsigned, it is overdue", async () => {
  await as(async () => {
    const v = await rp.reportView(db, { projectId: P, reportId: rep.id, userId: reza.id });
    const g = v.signatureBoxes[0].groups[0];
    equal([g.reviewDays, g.overdue], [2, false]);
    assert(Math.abs(Date.parse(g.due) - (Date.parse(v.report.created_at) + 2 * 86_400_000)) < 1000, `due two days after arrival (${g.due})`);
    // the rule on its own: a report that arrived three days ago is past a two-day review
    const s = (await rp.snapshotOf(db, { projectId: P, reportId: rep.id })).snapshot;
    const due = wf.reviewDue({ ...s, createdT: BigInt(Date.now() - 3 * 86_400_000) * 1000n }, 1).find((x) => x.groupId === G.site.id);
    assert(Date.parse(due.due) < Date.now(), "three days in, the two days are past");
    equal(wf.reviewDue(s, 2)[0].reviewDays, null, "a group without a duty's days has no deadline");
  });
});

// ── 2026-10-22: roles, a holder's own access, temporary access, approver by duty, stage deadlines ──

let K, role;
test("roles under a contract gather its duties; a role with duties is not removed; the same name once per contract", async () => {
  const ctr = await import("../../lib/db/repos/contracts.mjs");
  await as(async () => {
    K = await ctr.upsertContract(db, { projectId: P, contractNo: "WF-C1", title: "Piping", kind: "main", counterparty: "KPC", currency: "IRR", userId: pm.id });
    await throws(() => wfs.saveRole(db, { projectId: P, contractId: K.id, name: " " }), "نام نقش");
    role = await wfs.saveRole(db, { projectId: P, contractId: K.id, name: "نظارت کارگاه" });
    await throws(() => wfs.saveRole(db, { projectId: P, contractId: K.id, name: "نظارت کارگاه" }), "در این قرارداد هست");
    await wfs.saveDuty(db, { projectId: P, id: site.id, code: "SM", name: site.name, permissions: site.permissions, roleId: role.id });
    const d = (await wfs.duties(db, { projectId: P })).find((x) => x.id === site.id);
    equal([d.roleName, d.contractNo], ["نظارت کارگاه", "WF-C1"]);
    await throws(() => wfs.removeRole(db, { projectId: P, id: role.id }), "۱ وظیفه".replace("۱", "1"));
    equal((await wfs.roles(db, { projectId: P })).map((r) => [r.name, r.contract_no]), [["نظارت کارگاه", "WF-C1"]]);
  });
});

test("contract role branches move without changing their duties; cycles and foreign parents are refused", async () => {
  const ctr = await import("../../lib/db/repos/contracts.mjs");
  await as(async () => {
    const save = (v) => wfs.saveRole(db, { projectId: P, contractId: K.id, ...v });
    const lead = await save({ name: "سرپرست" });
    const child = await save({ name: "کارشناس", parentId: lead.id });
    const leaf = await save({ name: "دستیار", parentId: child.id });
    await throws(() => save({ id: lead.id, parentId: leaf.id }), "زیر خودش");
    await throws(() => save({ id: child.id, parentId: child.id }), "زیر خودش");
    await throws(() => wfs.removeRole(db, { projectId: P, id: lead.id }), "زیرمجموعه");
    const foreign = await ctr.upsertContract(db, { projectId: P, contractNo: "WF-C2", title: "Foreign", kind: "main", counterparty: "KPC", currency: "IRR", userId: pm.id });
    const target = await save({ name: "نقش دیگر", contractId: foreign.id });
    await throws(() => save({ id: child.id, parentId: target.id }), "همین قرارداد");
    await save({ id: role.id, parentId: child.id });
    const moved = await save({ id: child.id, parentId: null });
    equal([moved.parent_id, moved.name], [null, child.name]);
    const tree = await wfs.roles(db, { projectId: P });
    equal([tree.find((x) => x.id === leaf.id).parent_id, tree.find((x) => x.id === role.id).parent_id], [child.id, child.id]);
    equal((await wfs.duties(db, { projectId: P })).find((x) => x.id === site.id).roleId, role.id);
  });
});

test("a holder's own access level: of the duty's rights in the group, only theirs; unknown rights refused; cleared, all of the duty's again", async () => {
  await as(async () => {
    const ali1 = async () => (await rp.workflowOf(db, { projectId: P, workflowId: flow.id }))[0].groups[0].members.find((m) => m.userId === ali.id);
    await throws(() => wfs.setDutyMember(db, { projectId: P, dutyId: site.id, userId: ali.id, permissions: ["fly"] }), "ناشناخته");
    await throws(() => wfs.setDutyMember(db, { projectId: P, dutyId: site.id, userId: outsider.id }), "عضو پروژه");
    await wfs.setDutyMember(db, { projectId: P, dutyId: site.id, userId: ali.id, permissions: ["view", "sign"] });
    equal((await ali1()).permissions.sort(), ["sign", "view"], "the duty may approve and create; Ali, only view and sign");
    equal((await wfs.duties(db, { projectId: P })).find((x) => x.id === site.id).members[0].permissions, ["view", "sign"]);
    await wfs.setDutyMember(db, { projectId: P, dutyId: site.id, userId: ali.id, permissions: null });
    assert((await ali1()).permissions.includes("approve"), "no level of his own: the duty's rights");
  });
});

test("temporary access: both days required, the last not before the first; it counts only between them", async () => {
  await as(async () => {
    const sara1 = async () => (await rp.workflowOf(db, { projectId: P, workflowId: flow.id }))[0].groups[0].members.some((m) => m.userId === sara.id);
    await throws(() => wfs.setDutyMember(db, { projectId: P, dutyId: clerk.id, userId: sara.id, temporary: true, startsOn: day(3) }), "تاریخ شروع و پایان");
    await throws(() => wfs.setDutyMember(db, { projectId: P, dutyId: clerk.id, userId: sara.id, temporary: true, startsOn: day(1), endsOn: day(3) }), "پیش از شروع");
    await wfs.setDutyMember(db, { projectId: P, dutyId: clerk.id, userId: sara.id, temporary: true, startsOn: day(10), endsOn: day(5) });
    equal(await sara1(), false, "a holding that ended five days ago does not count");
    await wfs.setDutyMember(db, { projectId: P, dutyId: clerk.id, userId: sara.id, temporary: true, startsOn: day(1), endsOn: day(-1) });
    equal(await sara1(), true, "from yesterday to tomorrow: she holds it today");
    const m = (await wfs.duties(db, { projectId: P })).find((x) => x.id === clerk.id).members[0];
    equal([m.temporary, m.startsOn, m.endsOn], [true, day(1), day(-1)]);
  });
});

test("the final approver and deputy named by a duty: its holders approve, no one else; a person or a duty, not both; the duty must sign at the stage", async () => {
  await as(async () => {
    const st1 = (await rp.workflowOf(db, { projectId: P, workflowId: flow.id }))[0];
    await throws(() => rp.setStageApprover(db, { projectId: P, stageId: st1.id, approverId: ali.id, approverDutyId: site.id }), "نه هر دو");
    await throws(() => rp.setStageApprover(db, { projectId: P, stageId: st1.id, deputyDutyId: clerk.id }), "جانشین بدون");
    const other = await wfs.saveDuty(db, { projectId: P, code: "OT", name: "دیگر", permissions: ["view", "sign"] });
    await throws(() => rp.setStageApprover(db, { projectId: P, stageId: st1.id, approverDutyId: other.id }), "با حق امضا");
    await rp.setStageApprover(db, { projectId: P, stageId: st1.id, approverDutyId: site.id });
    const r = await rp.createReport(db, { projectId: P, reportTypeId: A.id, reportDate: day(1), content: { a: 1 }, userId: reza.id });
    let snap = (await rp.snapshotOf(db, { projectId: P, reportId: r.id })).snapshot;
    equal(snap.stages[0].approverIds, [ali.id], "whoever holds the duty today");
    assert(/تأییدکنندهٔ نهایی تعیین‌شده/.test(wf.checkApprove(snap, reza.id).reason), "Reza may sign but not approve");
    await rp.signReport(db, { projectId: P, reportId: r.id, userId: ali.id });
    snap = (await rp.snapshotOf(db, { projectId: P, reportId: r.id })).snapshot;
    equal(wf.checkApprove(snap, ali.id).ok, true, "Ali, holding the duty, approves after signing");
    equal((await rp.approveStage(db, { projectId: P, reportId: r.id, userId: ali.id })).stage_seq, 2);
  });
});

test("a stage's deadline: days and text, both or neither; when they run out the stage is approved then, by no one, its text in place of the signature", async () => {
  await as(async () => {
    const [st1, st2] = await rp.workflowOf(db, { projectId: P, workflowId: flow.id });
    await throws(() => rp.setStageDeadline(db, { projectId: P, stageId: st1.id, days: 2 }), "متنی که به جای امضا");
    await throws(() => rp.setStageDeadline(db, { projectId: P, stageId: st1.id, days: 0, text: "x" }), "۱ تا ۳۶۵");
    await rp.setStageDeadline(db, { projectId: P, stageId: st1.id, days: 2, text: "بررسی نشد؛ با گذشت مهلت تأییدشده" });
    const r = await rp.createReport(db, { projectId: P, reportTypeId: A.id, reportDate: day(3), content: { d: 1 }, userId: reza.id });
    let snap = (await rp.snapshotOf(db, { projectId: P, reportId: r.id })).snapshot;
    equal([snap.stageSeq, wf.deadlinesPassed(snap, BigInt(Date.now()) * 1000n)], [1, []], "a fresh report has its two days");
    await db.query("UPDATE report SET created_at = now() - interval '3 days' WHERE id = $1", [r.id]);
    const v = await rp.reportView(db, { projectId: P, reportId: r.id, userId: reza.id });
    equal([v.report.stage_seq, v.report.status], [2, "open"], "three days in, the first stage's two days ran out: on to the second");
    const auto = v.decisions.find((d) => d.auto);
    equal([auto.stageSeq, auto.by, auto.autoText], [1, null, "بررسی نشد؛ با گذشت مهلت تأییدشده"]);
    assert(Math.abs(Date.parse(auto.at) - (Date.parse(v.report.created_at) + 2 * 86_400_000)) < 2000, `approved when the days ran out (${auto.at})`);
    equal(v.signatureBoxes[0].auto.text, "بررسی نشد؛ با گذشت مهلت تأییدشده", "the text stands where the stage's signature would be");
    equal(v.signatureBoxes[1].deadlineAt, null, "the second stage has no days");
    // the last stage's days too: the report becomes the record, as it stood
    await rp.setStageDeadline(db, { projectId: P, stageId: st2.id, days: 1, text: "نظارت بررسی نکرد" });
    const r2 = await rp.createReport(db, { projectId: P, reportTypeId: A.id, reportDate: day(5), content: { d: 2 }, userId: reza.id });
    await db.query("UPDATE report SET created_at = now() - interval '5 days' WHERE id = $1", [r2.id]);
    const list = await rp.listReports(db, { projectId: P, reportTypeId: A.id, userId: reza.id });
    equal(list.find((x) => x.id === r2.id).status, "approved", "listed: both stages' days ran out, the report is the record");
    snap = (await rp.snapshotOf(db, { projectId: P, reportId: r2.id })).snapshot;
    equal(snap.decisions.filter((d) => d.auto).map((d) => d.stageSeq), [1, 2]);
    await rp.setStageDeadline(db, { projectId: P, stageId: st1.id, days: null, text: null });
    await rp.setStageDeadline(db, { projectId: P, stageId: st2.id, days: null });
    equal((await rp.workflowOf(db, { projectId: P, workflowId: flow.id })).map((x) => x.deadlineDays), [null, null], "no days, no limit");
  });
});

test("per-workflow access level on duty and user attachments stays isolated to that workflow without mutating global duty settings", async () => {
  await as(async () => {
    const wf1 = await wfs.saveWorkflow(db, { projectId: P, contractId: K.id, code: "WF-ACC-1", name: "گردش دسترسی ۱" });
    const wf2 = await wfs.saveWorkflow(db, { projectId: P, contractId: K.id, code: "WF-ACC-2", name: "گردش دسترسی ۲" });
    const s1 = await rp.upsertStage(db, { projectId: P, workflowId: wf1.id, seq: 1, name: "بررسی ۱" });
    const s2 = await rp.upsertStage(db, { projectId: P, workflowId: wf2.id, seq: 1, name: "بررسی ۲" });
    const g1 = await rp.upsertGroup(db, { projectId: P, stageId: s1.id, seq: 1, name: "گروه ۱" });
    const g2 = await rp.upsertGroup(db, { projectId: P, stageId: s2.id, seq: 1, name: "گروه ۲" });
    const f1 = await rp.upsertReportType(db, { projectId: P, code: "F-ACC-1", name: "فرم ۱" });
    const f2 = await rp.upsertReportType(db, { projectId: P, code: "F-ACC-2", name: "فرم ۲" });
    await wfs.attachWorkflow(db, { projectId: P, reportTypeId: f1.id, workflowId: wf1.id });
    await wfs.attachWorkflow(db, { projectId: P, reportTypeId: f2.id, workflowId: wf1.id });

    const scopedDuty = await wfs.saveDuty(db, { projectId: P, code: "SCD", name: "وظیفهٔ پایه", permissions: ["view", "edit"], tiles: [] });
    await wfs.setDutyMembers(db, { projectId: P, dutyId: scopedDuty.id, userIds: [sara.id] });

    // Attach scopedDuty to wf1 with workflow-specific tiles and formRules (only F-ACC-1)
    await wfs.setGroupDuty(db, {
      projectId: P, groupId: g1.id, dutyId: scopedDuty.id,
      permissions: ["view", "edit"], tiles: ["/piping"], formRules: [{ formId: f1.id, rows: [] }],
    });
    // Attach the same scopedDuty to wf2 without overrides: it keeps global duty settings (empty tiles & empty formRules)
    await wfs.setGroupDuty(db, { projectId: P, groupId: g2.id, dutyId: scopedDuty.id });

    const globalDuty = (await wfs.duties(db, { projectId: P })).find((d) => d.id === scopedDuty.id);
    equal(globalDuty.tiles, [], "global duty tiles untouched");
    equal(globalDuty.formRules, [], "global duty formRules untouched");

    const wf2Duty = (await rp.workflowOf(db, { projectId: P, workflowId: wf2.id }))[0].groups[0].duties[0];
    equal([wf2Duty.tiles, wf2Duty.formRules], [[], []], "second workflow unaffected by first workflow's access rules");

    // In wf1, Sara reaches f1 but not f2
    const f1Members = (await rp.workflowOf(db, { projectId: P, reportTypeId: f1.id }))[0].groups[0].members.map((m) => m.userId);
    const f2Members = (await rp.workflowOf(db, { projectId: P, reportTypeId: f2.id }))[0].groups[0].members.map((m) => m.userId);
    assert(f1Members.includes(sara.id), "Sara reaches F-ACC-1 in wf1");
    assert(!f2Members.includes(sara.id), "Sara excluded from F-ACC-2 by wf1's per-workflow formRules");

    // Effective tiles for Sara include /piping from wf1's group_duty
    const saraTiles = await projects.effectiveTiles(db, { projectId: P, userId: sara.id, role: "viewer", tiles: [] });
    assert(saraTiles.includes("/piping"), "workflow group_duty tiles granted to holder");

    // Direct user attachment with per-workflow tiles & formRules
    const users = await import("../../lib/db/repos/users.mjs");
    const org = await import("../../lib/db/repos/org.mjs");
    const accCo = await org.upsertCompany(db, { projectId: P, code: "WFACCO", name: "WF Acc Co" });
    await org.addContractStakeholder(db, { projectId: P, contractId: K.id, companyId: accCo.id, role: "contractor" });
    await users.updateProfile(db, { userId: reza.id, companyId: accCo.id });
    await users.setContractMember(db, { projectId: P, contractId: K.id, userId: reza.id, position: "کارشناس", access: "view", status: "active", decree: "WF-ACC-R" });
    await rp.setGroupMember(db, {
      projectId: P, groupId: g1.id, userId: reza.id, permissions: ["view", "sign"],
      tiles: ["/civil"], formRules: [{ formId: f2.id, rows: [] }],
    });
    const f1After = (await rp.workflowOf(db, { projectId: P, reportTypeId: f1.id }))[0].groups[0].members.map((m) => m.userId);
    const f2After = (await rp.workflowOf(db, { projectId: P, reportTypeId: f2.id }))[0].groups[0].members.map((m) => m.userId);
    assert(!f1After.includes(reza.id), "direct member formRules exclude F-ACC-1");
    assert(f2After.includes(reza.id), "direct member formRules allow F-ACC-2");
    const rezaTiles = await projects.effectiveTiles(db, { projectId: P, userId: reza.id, role: "viewer", tiles: [] });
    assert(rezaTiles.includes("/civil"), "direct workflow member tiles granted");
  });
});

test("contract-registered workflows, hybrid tree with locked shared workflows, and isolated per-contract additions", async () => {
  const ctr = await import("../../lib/db/repos/contracts.mjs");
  const org = await import("../../lib/db/repos/org.mjs");
  const sharing = await import("../../lib/db/repos/structure-sharing.mjs");
  const setup = await import("../../app/api/report-setup/route.js");
  const req = (url, body) => new Request(`http://x${url}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: "Bearer kc|wf-pm", "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = async (res) => ({ status: res.status, body: await res.json() });

  await as(async () => {
    const co = await org.upsertCompany(db, { projectId: P, code: "SHCO", name: "SharedCo" });
    const cBase = await ctr.upsertContract(db, { projectId: P, contractNo: "SH-BASE", title: "Base Contract", kind: "main", counterparty: "SharedCo", currency: "IRR", userId: pm.id });
    const cDest = await ctr.upsertContract(db, { projectId: P, contractNo: "SH-DEST", title: "Dest Contract", kind: "main", counterparty: "SharedCo", currency: "IRR", userId: pm.id });
    const cOther = await ctr.upsertContract(db, { projectId: P, contractNo: "SH-OTHER", title: "Other Contract", kind: "main", counterparty: "SharedCo", currency: "IRR", userId: pm.id });
    const sBase = await org.addContractStakeholder(db, { projectId: P, contractId: cBase.id, companyId: co.id, role: "contractor" });
    const sDest = await org.addContractStakeholder(db, { projectId: P, contractId: cDest.id, companyId: co.id, role: "contractor" });
    const users = await import("../../lib/db/repos/users.mjs");
    await users.updateProfile(db, { userId: reza.id, companyId: co.id });
    await users.updateProfile(db, { userId: ali.id, companyId: co.id });
    await users.setContractMember(db, { projectId: P, contractId: cDest.id, userId: reza.id, position: "کارشناس", access: "view", status: "active", decree: "SH-DEST-R" });
    await users.setContractMember(db, { projectId: P, contractId: cDest.id, userId: ali.id, position: "ناظر", access: "view", status: "active", decree: "SH-DEST-A" });

    // Create a contract-bound workflow in cBase via POST /api/report-setup
    const createdWf = (await out(await setup.POST(req("/api/report-setup", {
      projectId: P, contractId: cBase.id, kind: "workflow", code: "SH-WF1", name: "گردش مشترک پایه", description: "شرح گردش مشترک",
    })))).body.row;
    equal(createdWf.contract_id, cBase.id, "new workflow registered under current contract");
    const baseSt = (await out(await setup.POST(req("/api/report-setup", {
      projectId: P, contractId: cBase.id, kind: "stage", workflowId: createdWf.id, seq: 1, name: "مرحلهٔ پایه",
    })))).body.row;
    const baseGrp = (await out(await setup.POST(req("/api/report-setup", {
      projectId: P, contractId: cBase.id, kind: "group", stageId: baseSt.id, seq: 1, name: "گروه پایه",
    })))).body.row;

    // Foreign contract cannot edit cBase's workflow directly
    equal((await setup.POST(req("/api/report-setup", {
      projectId: P, contractId: cDest.id, kind: "workflow", id: createdWf.id, name: "دستکاری",
    }))).status, 403, "foreign contract cannot edit base contract's workflow");

    // Mark cBase stakeholder as structure source and subscribe cDest to SH-WF1
    await sharing.saveShare(db, { projectId: P, contractId: cBase.id, stakeholderId: sBase.id, kind: "share-base", enabled: true });
    const state0 = await sharing.shareState(db, { projectId: P, contractId: cDest.id, stakeholderId: sDest.id });
    const sourceId = state0.sources[0].id;
    await sharing.saveShare(db, {
      projectId: P, contractId: cDest.id, stakeholderId: sDest.id, kind: "share-selection", sourceId,
      selection: { workflows: [createdWf.id, baseSt.id, baseGrp.id] },
    });

    // Also create a local workflow in cDest
    const localDestWf = (await out(await setup.POST(req("/api/report-setup", {
      projectId: P, contractId: cDest.id, kind: "workflow", code: "DEST-LOCAL", name: "گردش محلی مقصد",
    })))).body.row;

    // Hybrid tree in cDest includes localDestWf (editable) and SH-WF1 (inherited/shared), and NOT cBase workflows as local
    let destData = (await out(await setup.GET(req(`/api/report-setup?projectId=${P}&contractId=${cDest.id}`)))).body;
    assert(destData.workflows.some((w) => w.id === localDestWf.id), "local workflow of current contract present");
    assert(!destData.workflows.some((w) => w.id === createdWf.id), "base contract workflow not listed as local in destination");
    const sharedWf = destData.inheritedWorkflows.find((w) => w.workflowKey === createdWf.id);
    assert(sharedWf && sharedWf.inherited === true, "shared workflow present in inheritedWorkflows");
    equal([sharedWf.code, sharedWf.description, sharedWf.sourceContractNo], ["SH-WF1", "شرح گردش مشترک", "SH-BASE"], "full shared workflow details loaded");

    // Shared workflow itself and its pages are locked
    equal((await setup.POST(req("/api/report-setup", {
      projectId: P, contractId: cDest.id, shared: true, kind: "page", workflowId: createdWf.id, pageNo: 1, name: "قفل",
    }))).status, 403, "shared workflow pages are locked");

    // Add isolated subgroup, duty (with tiles), and user onto inherited stage/group in cDest, plus a new isolated stage & group
    const subCtx = { projectId: P, contractId: cDest.id, shared: true, stakeholderId: sDest.id, sourceWorkflowId: createdWf.id };
    equal((await setup.POST(req("/api/report-setup", { ...subCtx, kind: "group", sourceStageId: baseSt.id, seq: 2, name: "زیرگروه محلی روی مرحلهٔ اشتراکی" }))).status, 200);
    equal((await setup.POST(req("/api/report-setup", { ...subCtx, kind: "group-duty", sourceGroupId: baseGrp.id, dutyId: clerk.id, permissions: ["view", "edit"], tiles: ["/electrical"] }))).status, 200);
    equal((await setup.POST(req("/api/report-setup", { ...subCtx, kind: "member", sourceGroupId: baseGrp.id, userId: reza.id, permissions: ["view", "sign"], tiles: ["/hse"] }))).status, 200);
    const addedStage = (await out(await setup.POST(req("/api/report-setup", { ...subCtx, kind: "stage", seq: 2, name: "مرحلهٔ ایزولهٔ مقصد" })))).body.row;
    const addedGroup = (await out(await setup.POST(req("/api/report-setup", { ...subCtx, kind: "group", localStageId: addedStage.id, seq: 1, name: "گروه مرحلهٔ ایزوله" })))).body.row;
    equal((await setup.POST(req("/api/report-setup", { ...subCtx, kind: "member", localGroupId: addedGroup.id, userId: ali.id, permissions: ["view", "approve"] }))).status, 200);

    // Reload cDest: merged structure contains both inherited (locked) and local (editable) items
    destData = (await out(await setup.GET(req(`/api/report-setup?projectId=${P}&contractId=${cDest.id}`)))).body;
    const merged = destData.inheritedWorkflows.find((w) => w.workflowKey === createdWf.id);
    equal(merged.stageList.map((s) => [s.name, s.inherited]), [["مرحلهٔ پایه", true], ["مرحلهٔ ایزولهٔ مقصد", false]]);
    equal(merged.stageList[0].groups.map((g) => [g.name, g.inherited]), [["گروه پایه", true], ["زیرگروه محلی روی مرحلهٔ اشتراکی", false]]);
    equal(merged.stageList[0].groups[0].duties.map((d) => [d.code, d.inherited, d.tiles]), [["RC", false, ["/electrical"]]]);
    assert(merged.stageList[0].groups[0].members.some((m) => m.userId === reza.id && m.directLocal === true));

    // Source workflow in cBase and other contracts (cOther) remain 100% untouched!
    const baseData = (await out(await setup.GET(req(`/api/report-setup?projectId=${P}&contractId=${cBase.id}`)))).body;
    const baseOrig = baseData.workflows.find((w) => w.id === createdWf.id);
    equal(baseOrig.stageList.length, 1, "source workflow still has only 1 stage");
    equal(baseOrig.stageList[0].groups.length, 1, "source stage still has only 1 group");
    equal(baseOrig.stageList[0].groups[0].duties.length, 0, "source group still has 0 duties");
    equal(baseOrig.stageList[0].groups[0].members.length, 0, "source group still has 0 members");

    const otherData = (await out(await setup.GET(req(`/api/report-setup?projectId=${P}&contractId=${cOther.id}`)))).body;
    equal(otherData.inheritedWorkflows, [], "unsubscribed third contract sees no shared workflows or additions");
  });
});

test("GET /api/report-setup attaches created requests with live flow status, decisions, and version history to each workflow", async () => {
  const setup = await import("../../app/api/report-setup/route.js");
  const req = (url) => new Request(`http://x${url}`, { headers: { authorization: "Bearer kc|wf-pm" } });

  let wfReq, rOpen, rCancelled;
  await as(async () => {
    wfReq = await wfs.saveWorkflow(db, { projectId: P, code: "WF-REQS", name: "گردش تاریخچه درخواست‌ها" });
    const s1 = await rp.upsertStage(db, { projectId: P, workflowId: wfReq.id, seq: 1, name: "ثبت اولیه" });
    const s2 = await rp.upsertStage(db, { projectId: P, workflowId: wfReq.id, seq: 2, name: "بررسی نهایی" });
    const g1 = await rp.upsertGroup(db, { projectId: P, stageId: s1.id, seq: 1, name: "ثبت‌کنندگان" });
    const g2 = await rp.upsertGroup(db, { projectId: P, stageId: s2.id, seq: 1, name: "بازبین‌ها" });
    await rp.setGroupMember(db, { projectId: P, groupId: g1.id, userId: reza.id, permissions: ["view", "create", "edit", "delete", "sign", "approve"] });
    await rp.setGroupMember(db, { projectId: P, groupId: g2.id, userId: ali.id, permissions: ["view", "sign", "approve"] });
    const rt = await rp.upsertReportType(db, { projectId: P, code: "F-WFR", name: "فرم تست گردش" });
    await wfs.attachWorkflow(db, { projectId: P, reportTypeId: rt.id, workflowId: wfReq.id });

    rOpen = await rp.createReport(db, { projectId: P, reportTypeId: rt.id, reportDate: day(1), title: "درخواست در جریان", content: { v: 1 }, userId: reza.id });
    await rp.editReport(db, { projectId: P, reportId: rOpen.id, content: { v: 2 }, userId: reza.id });
    await rp.signReport(db, { projectId: P, reportId: rOpen.id, userId: reza.id });
    await rp.approveStage(db, { projectId: P, reportId: rOpen.id, comment: "تأیید مرحله اول", userId: reza.id });

    rCancelled = await rp.createReport(db, { projectId: P, reportTypeId: rt.id, reportDate: day(0), title: "درخواست لغوشده", content: { v: 1 }, userId: reza.id });
    await rp.cancelReport(db, { projectId: P, reportId: rCancelled.id, comment: "تکراری بود", userId: reza.id });
  });

  const body = await (await setup.GET(req(`/api/report-setup?projectId=${P}`))).json();
  const target = body.workflows.find((w) => w.id === wfReq.id);
  assert(target && Array.isArray(target.requests), "workflow carries requests array");
  equal(target.requests.length, 2);

  const openEntry = target.requests.find((r) => r.id === rOpen.id);
  equal([openEntry.status, openEntry.stageSeq, openEntry.stageName, openEntry.versionNo], ["open", 2, "بررسی نهایی", 2]);
  equal(openEntry.versions.length, 2);
  equal([openEntry.decisions.length, openEntry.decisions[0].action, openEntry.decisions[0].comment], [1, "approved", "تأیید مرحله اول"]);

  const cancelEntry = target.requests.find((r) => r.id === rCancelled.id);
  equal([cancelEntry.status, cancelEntry.decisions[0].action, cancelEntry.decisions[0].comment], ["cancelled", "cancelled", "تکراری بود"]);
});

test("Phase 02: workflow active flag, details summary, shared stage collision/delete guards, and active contract member validation", async () => {
  const ctr = await import("../../lib/db/repos/contracts.mjs");
  const org = await import("../../lib/db/repos/org.mjs");
  const users = await import("../../lib/db/repos/users.mjs");
  const sh = await import("../../lib/db/repos/structure-sharing.mjs");
  const swfs = await import("../../lib/db/repos/shared-workflows.mjs");
  const setup = await import("../../app/api/report-setup/route.js");

  const outsider = await projects.ensureUser(db, { subject: "kc|p2-out", email: "p2-out@x.test", displayName: "P2 Outsider" });
  const activeU = await projects.ensureUser(db, { subject: "kc|p2-act", email: "p2-act@x.test", displayName: "P2 Active" });
  await projects.addMember(db, { projectId: P, userId: outsider.id, role: "engineer" });
  await projects.addMember(db, { projectId: P, userId: activeU.id, role: "engineer" });

  let cBase, cSub, sBase, sSub, wfBase, wfLocal;
  await as(async () => {
    const co = await org.upsertCompany(db, { projectId: P, code: "P2CO", name: "Phase 2 Co" });
    await users.updateProfile(db, { userId: pm.id, companyId: co.id });
    await users.updateProfile(db, { userId: activeU.id, companyId: co.id });
    await users.updateProfile(db, { userId: outsider.id, companyId: co.id });

    cBase = await ctr.upsertContract(db, { projectId: P, contractNo: "P2-BASE", title: "Base P2", kind: "main", counterparty: "X", currency: "IRR", userId: pm.id });
    cSub = await ctr.upsertContract(db, { projectId: P, contractNo: "P2-SUB", title: "Sub P2", kind: "main", counterparty: "X", currency: "IRR", userId: pm.id });
    sBase = await org.addContractStakeholder(db, { projectId: P, contractId: cBase.id, companyId: co.id, role: "contractor" });
    sSub = await org.addContractStakeholder(db, { projectId: P, contractId: cSub.id, companyId: co.id, role: "contractor" });

    await users.setContractMember(db, { projectId: P, contractId: cBase.id, userId: pm.id, position: "مدیر", access: "manage", status: "active", decree: "P2-M0" });
    await users.setContractMember(db, { projectId: P, contractId: cSub.id, userId: pm.id, position: "مدیر", access: "manage", status: "active", decree: "P2-M1" });
    await users.setContractMember(db, { projectId: P, contractId: cSub.id, userId: activeU.id, position: "کارشناس", access: "view", status: "active", decree: "P2-A1" });

    // Local contract workflow: active flag toggle + activeContractMember enforcement in setGroupMember
    wfLocal = await wfs.saveWorkflow(db, { projectId: P, contractId: cSub.id, code: "P2-LOC", name: "گردش محلی فاز ۲" });
    equal(wfLocal.active, true);
    const toggled = await wfs.saveWorkflow(db, { projectId: P, contractId: cSub.id, id: wfLocal.id, code: "P2-LOC", name: "گردش محلی فاز ۲", active: false });
    equal(toggled.active, false);
    await wfs.saveWorkflow(db, { projectId: P, contractId: cSub.id, id: wfLocal.id, code: "P2-LOC", name: "گردش محلی فاز ۲", active: true });

    const stLoc = await rp.upsertStage(db, { projectId: P, workflowId: wfLocal.id, seq: 1, name: "مرحله ۱ محلی" });
    const gLoc = await rp.upsertGroup(db, { projectId: P, stageId: stLoc.id, seq: 1, name: "گروه محلی" });
    await throws(() => rp.setGroupMember(db, { projectId: P, groupId: gLoc.id, userId: outsider.id, permissions: ["view"] }), "عضو قرارداد جاری");
    await rp.setGroupMember(db, { projectId: P, groupId: gLoc.id, userId: activeU.id, permissions: ["view", "create"], tiles: ["/desk"] });

    // Base workflow shared to cSub
    wfBase = await wfs.saveWorkflow(db, { projectId: P, contractId: cBase.id, code: "P2-BASE-WF", name: "گردش مبنا فاز ۲" });
    const stBase1 = await rp.upsertStage(db, { projectId: P, workflowId: wfBase.id, seq: 1, name: "مرحله مبنا ۱" });
    const gBase1 = await rp.upsertGroup(db, { projectId: P, stageId: stBase1.id, seq: 1, name: "گروه مبنا ۱" });
    await sh.saveShare(db, { projectId: P, contractId: cBase.id, stakeholderId: sBase.id, kind: "share-base", enabled: true });
    const { rows: [src] } = await db.query("SELECT id FROM structure_source WHERE stakeholder_id = $1", [sBase.id]);
    await sh.saveShare(db, { projectId: P, contractId: cSub.id, stakeholderId: sSub.id, kind: "share-selection", sourceId: src.id, selection: { workflows: [wfBase.id, stBase1.id, gBase1.id] } });

    // saveSharedStage rejects seq colliding with base stage seq=1
    await throws(() => swfs.saveSharedStage(db, {
      projectId: P, contractId: cSub.id, stakeholderId: sSub.id, sourceWorkflowId: wfBase.id, seq: 1, name: "تداخل",
    }), "تداخل");

    // saveSharedStage succeeds on non-colliding seq=2, and setSharedGroupMember enforces activeContractMember
    const localSt2 = await swfs.saveSharedStage(db, {
      projectId: P, contractId: cSub.id, stakeholderId: sSub.id, sourceWorkflowId: wfBase.id, seq: 2, name: "مرحله محلی ۲",
    });
    const localG2 = await swfs.saveSharedGroup(db, {
      projectId: P, contractId: cSub.id, stakeholderId: sSub.id, sourceWorkflowId: wfBase.id, localStageId: localSt2.id, seq: 1, name: "گروه محلی ۲",
    });
    await throws(() => swfs.setSharedGroupMember(db, {
      projectId: P, contractId: cSub.id, stakeholderId: sSub.id, sourceWorkflowId: wfBase.id, localGroupId: localG2.id, userId: outsider.id, permissions: ["view"],
    }), "عضو قرارداد جاری");
    await swfs.setSharedGroupMember(db, {
      projectId: P, contractId: cSub.id, stakeholderId: sSub.id, sourceWorkflowId: wfBase.id, localGroupId: localG2.id, userId: activeU.id, permissions: ["view", "sign"],
    });

    // removeSharedStage refuses deletion when a report in cSub references stage seq=2
    const rtShared = await rp.upsertReportType(db, { projectId: P, code: "P2-SH", name: "فرم اشتراکی فاز ۲" });
    await wfs.attachWorkflow(db, { projectId: P, reportTypeId: rtShared.id, workflowId: wfBase.id });
    await db.query("UPDATE report_type SET form_contract_id = $2 WHERE id = $1", [rtShared.id, cSub.id]);
    await db.query(
      "INSERT INTO report (project_id, report_type_id, contract_id, report_no, report_date, title, status, stage_seq, created_by) VALUES ($1,$2,$3,'P2-R1',$4,'تست مرحله','open',2,$5)",
      [P, rtShared.id, cSub.id, day(0), activeU.id]);
    await throws(() => swfs.removeSharedStage(db, { projectId: P, stageId: localSt2.id }), "حذف نمی‌شود");
  });

  // GET /api/report-setup returns active, relatedTiles, and accessSummary
  const body = await (await setup.GET(new Request(`http://x/api/report-setup?projectId=${P}&contractId=${cSub.id}`, {
    headers: { authorization: "Bearer kc|wf-pm" },
  }))).json();
  const loc = body.workflows.find((w) => w.id === wfLocal.id);
  equal(loc.active, true);
  assert(loc.relatedTiles.includes("/desk"), "relatedTiles aggregates member tiles");
  assert(loc.accessSummary.permissions.includes("create"), "accessSummary aggregates permissions");
  equal([loc.accessSummary.stages, loc.accessSummary.groups, loc.accessSummary.directMembers], [1, 1, 1]);
});

await run();
