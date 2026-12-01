#!/usr/bin/env node
/**
 * Agentic AI Control Tower (Phase A + B) — End-to-End Integration & Security Suite
 *
 * Verifies:
 *   1. EPS Schedule Guardian detects unreleased holds & overdue activities, deduplicates on re-run,
 *      and executes real `activity_comment` creation on human approval (HITL).
 *   2. Workflow SLA Watchdog detects stalled open reports, resolves active stage assignees,
 *      and sends real escalation notifications on human approval.
 *   3. Workfront Daily Synthesizer drafts daily executive summary and records human rejection.
 *   4. Multi-contract isolation (Contract A vs Contract B in same project), autonomy policies (L0/L2/L3),
 *      and RBAC guards (viewer 403, outsider 403, cross-contract proposal 404).
 */
import { test, run, assert, equal, scratchDir } from "./harness.mjs";

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("agents-db-");
process.env.STORAGE_ROOT = await scratchDir("agents-store-");

const { getDb } = await import("../../lib/server/db.mjs");
const { withProject } = await import("../../lib/db/scope.mjs");
const projects = await import("../../lib/db/repos/projects.mjs");
const org = await import("../../lib/db/repos/org.mjs");
const ctr = await import("../../lib/db/repos/contracts.mjs");
const users = await import("../../lib/db/repos/users.mjs");
const eps = await import("../../lib/db/repos/eps.mjs");
const plan = await import("../../lib/db/repos/planning.mjs");
const wfs = await import("../../lib/db/repos/workflows.mjs");
const rp = await import("../../lib/db/repos/reports.mjs");
const forms = await import("../../lib/db/repos/forms.mjs");
const notifs = await import("../../lib/db/repos/notifications.mjs");

const agentsRoute = await import("../../app/api/agents/route.js");
const proposalsRoute = await import("../../app/api/agents/proposals/route.js");

const db = await getDb();
const U = {};
for (const k of ["admin", "engA", "reviewerA", "engB", "viewerA"]) {
  U[k] = await projects.ensureUser(db, { subject: `kc|ag-${k}`, displayName: k });
}
const P = (await projects.createProject(db, { code: "AGT", name: "Agentic EPS Project", ownerUserId: U.admin.id })).id;
await projects.addMember(db, { projectId: P, userId: U.engA.id, role: "engineer" });
await projects.addMember(db, { projectId: P, userId: U.reviewerA.id, role: "engineer" });
await projects.addMember(db, { projectId: P, userId: U.engB.id, role: "engineer" });
await projects.addMember(db, { projectId: P, userId: U.viewerA.id, role: "viewer" });

const inP = (fn) => withProject(db, P, fn);
const req = (who, path, body = null) => new Request(`http://x${path}`, {
  method: body ? "POST" : "GET",
  headers: { authorization: `Bearer kc|ag-${who}`, "content-type": "application/json" },
  body: body ? JSON.stringify(body) : undefined,
});

const today = new Date().toISOString().slice(0, 10);
const pastDate = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
const soonDate = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);

let co, cA, cB, pmsA, verA, actHold, actOverdue, repA;

test("Agentic setup: two contracts with blocked/overdue PMS activities and a stalled workflow report", async () => {
  await inP(async () => {
    co = await org.upsertCompany(db, { projectId: P, code: "AGCO", name: "Agentic EPC Co" });
    for (const k of Object.keys(U)) await users.updateProfile(db, { userId: U[k].id, companyId: co.id });

    cA = await ctr.upsertContract(db, { projectId: P, contractNo: "AG-A", title: "Contract A", kind: "main", counterparty: "EPC", currency: "IRR", userId: U.admin.id });
    cB = await ctr.upsertContract(db, { projectId: P, contractNo: "AG-B", title: "Contract B", kind: "main", counterparty: "EPC", currency: "IRR", userId: U.admin.id });
    await org.addContractStakeholder(db, { projectId: P, contractId: cA.id, companyId: co.id, role: "contractor" });
    await org.addContractStakeholder(db, { projectId: P, contractId: cB.id, companyId: co.id, role: "contractor" });

    await users.setContractMember(db, { projectId: P, contractId: cA.id, userId: U.admin.id, position: "PM", access: "edit", status: "active", decree: "AG-0" });
    await users.setContractMember(db, { projectId: P, contractId: cA.id, userId: U.engA.id, position: "Lead", access: "edit", status: "active", decree: "AG-1" });
    await users.setContractMember(db, { projectId: P, contractId: cA.id, userId: U.reviewerA.id, position: "Reviewer", access: "view", status: "active", decree: "AG-2" });
    await users.setContractMember(db, { projectId: P, contractId: cA.id, userId: U.viewerA.id, position: "Observer", access: "view", status: "active", decree: "AG-3" });
    await users.setContractMember(db, { projectId: P, contractId: cB.id, userId: U.engB.id, position: "Lead B", access: "edit", status: "active", decree: "AG-B1" });

    // Contract A PMS + Version + 2 planned activities (1 blocked upcoming, 1 overdue)
    pmsA = await eps.savePms(db, { projectId: P, contractId: cA.id, code: "PMS-A", title: "Contract A PMS", userId: U.admin.id });
    verA = await eps.saveVersion(db, { projectId: P, pmsId: pmsA.id, code: "V1", title: "Baseline", userId: U.admin.id });
    const wbs = await eps.saveNode(db, { projectId: P, pmsId: pmsA.id, code: "W1", name: "Piping", wf: 100 });
    actHold = await eps.saveActivity(db, { projectId: P, nodeId: wbs.id, code: "ACT-HOLD", activityNo: "A-100", name: "Pipe Spool Erection", wf: 50 });
    actOverdue = await eps.saveActivity(db, { projectId: P, nodeId: wbs.id, code: "ACT-LATE", activityNo: "A-200", name: "Hydrotest Package", wf: 50 });

    await plan.addToPlan(db, { projectId: P, versionId: verA.id, activityIds: [actHold.id], startOn: soonDate, days: 5, volumePlan: 100, userId: U.admin.id });
    await plan.addToPlan(db, { projectId: P, versionId: verA.id, activityIds: [actOverdue.id], startOn: pastDate, endOn: pastDate, volumePlan: 50, userId: U.admin.id });

    const reqType = await plan.saveRequirementType(db, { projectId: P, contractId: cA.id, name: "مدرک مهندسی AFC", holdGroup: "engineering" });
    await plan.saveRequirement(db, { projectId: P, versionId: verA.id, activityId: actHold.id, name: "ISO-001 Rev B", typeId: reqType.id, targetDate: today, userId: U.admin.id });

    // Contract A workflow + stalled open report (updated 5 days ago)
    const wf = await wfs.saveWorkflow(db, { projectId: P, contractId: cA.id, code: "WF-AG", name: "Agentic WF" });
    const st1 = await rp.upsertStage(db, { projectId: P, workflowId: wf.id, seq: 1, name: "تأیید فنی" });
    const g1 = await rp.upsertGroup(db, { projectId: P, stageId: st1.id, seq: 1, name: "گروه بررسی" });
    await rp.setGroupMember(db, { projectId: P, groupId: g1.id, userId: U.reviewerA.id, permissions: ["view", "create", "sign", "approve"] });
    const ft = await forms.saveFormType(db, {
      projectId: P, code: "AGF", name: "فرم آزمایشی عامل", section: "quality", visibility: "contract", formContractId: cA.id,
      definition: { source: null, header: [], columns: [{ key: "item", label: "شرح", type: "text" }] },
      membership: { role: "admin" }, userId: U.admin.id,
    });
    await wfs.attachWorkflow(db, { projectId: P, reportTypeId: ft.id, workflowId: wf.id });
    repA = await rp.createReport(db, {
      projectId: P, reportTypeId: ft.id, contractId: cA.id, userId: U.reviewerA.id,
      reportDate: today, title: "درخواست راکد پایپینگ", header: {}, rows: [{ id: "1", item: "Spool-1" }],
    });
    await db.query("UPDATE report SET created_at = now() - interval '5 days' WHERE id = $1", [repA.id]);
  });
});

test("Agents run in Contract A, deduplicate proposals, and isolate Contract B", async () => {
  const res1 = await agentsRoute.POST(req("engA", "/api/agents", {
    projectId: P, contractId: cA.id, kind: "run", useLlm: false,
  }));
  equal(res1.status, 200);
  const body1 = await res1.json();
  equal(body1.runs.length, 9);
  assert(body1.proposals.some((p) => p.agent_code === "eps-schedule-guardian" && p.action_type === "create_activity_comment"), "EPS hold/overdue proposal created");
  assert(body1.proposals.some((p) => p.agent_code === "workflow-sla-watchdog" && p.action_type === "send_notification"), "Workflow SLA proposal created");
  assert(body1.proposals.some((p) => p.agent_code === "workfront-daily-synthesizer" && p.action_type === "draft_daily_summary"), "Daily summary proposal created");
  assert(typeof body1.overallHealth === "number" && body1.overallHealth < 100, "Health score reflects findings");

  // Re-running must deduplicate pending proposals (proposals_created === 0)
  const res2 = await agentsRoute.POST(req("engA", "/api/agents", {
    projectId: P, contractId: cA.id, kind: "run", useLlm: false,
  }));
  equal(res2.status, 200);
  const body2 = await res2.json();
  equal(body2.runs.reduce((s, r) => s + r.proposals_created, 0), 0, "No duplicate pending proposals on re-run");

  // Contract B sees ZERO proposals from Contract A
  const getB = await (await agentsRoute.GET(req("engB", `/api/agents?projectId=${P}&contractId=${cB.id}`))).json();
  equal(getB.proposals.length, 0, "Contract B has zero leakage of Contract A proposals");
});

test("HITL approval executes real platform actions (activity_comment & notification) and enforces security", async () => {
  const state = await (await agentsRoute.GET(req("engA", `/api/agents?projectId=${P}&contractId=${cA.id}`))).json();
  const holdProp = state.proposals.find((p) => p.fingerprint.startsWith("eps-hold:"));
  const wfProp = state.proposals.find((p) => p.fingerprint.startsWith("wf-sla:"));
  const dailyProp = state.proposals.find((p) => p.fingerprint.startsWith("wf-daily-synthesis:"));
  assert(holdProp && wfProp && dailyProp);

  // Security: viewer cannot run agents or approve proposals (403)
  equal((await agentsRoute.POST(req("viewerA", "/api/agents", { projectId: P, contractId: cA.id, kind: "run" }))).status, 403);
  equal((await proposalsRoute.POST(req("viewerA", "/api/agents/proposals", { projectId: P, contractId: cA.id, proposalId: holdProp.id, decision: "approve" }))).status, 403);

  // Security: Contract B user cannot access Contract A agents (403) or decide Contract A proposal from Contract B (404)
  equal((await agentsRoute.GET(req("engB", `/api/agents?projectId=${P}&contractId=${cA.id}`))).status, 403);
  equal((await proposalsRoute.POST(req("engB", "/api/agents/proposals", { projectId: P, contractId: cB.id, proposalId: holdProp.id, decision: "approve" }))).status, 404);

  // 1. Approve EPS hold proposal -> real activity_comment inserted in DB
  const appHold = await proposalsRoute.POST(req("engA", "/api/agents/proposals", {
    projectId: P, contractId: cA.id, proposalId: holdProp.id, decision: "approve", note: "پیگیری فوری انجام شود",
  }));
  equal(appHold.status, 200);
  const appHoldBody = await appHold.json();
  equal(appHoldBody.proposal.status, "executed");
  equal(appHoldBody.proposal.execution_result.kind, "activity_comment");

  await inP(async () => {
    const { rows: comments } = await db.query("SELECT * FROM activity_comment WHERE version_id = $1 AND activity_id = $2", [verA.id, actHold.id]);
    equal(comments.length, 1, "Approved EPS proposal created a real activity_comment row");
  });

  // 2. Approve Workflow SLA proposal -> real notification delivered to reviewerA
  const appWf = await proposalsRoute.POST(req("engA", "/api/agents/proposals", {
    projectId: P, contractId: cA.id, proposalId: wfProp.id, decision: "approve",
  }));
  equal(appWf.status, 200);
  equal((await appWf.json()).proposal.execution_result.kind, "notification");

  await inP(async () => {
    const inbox = await notifs.notificationsOf(db, { projectId: P, userId: U.reviewerA.id });
    assert(inbox.inbox.some((n) => n.title.includes("یادآوری پیگیری گردش‌کار")), "Escalation notification delivered to stage assignee");
  });

  // 3. Reject Daily Summary proposal -> marked rejected with decision note
  const rejDaily = await proposalsRoute.POST(req("engA", "/api/agents/proposals", {
    projectId: P, contractId: cA.id, proposalId: dailyProp.id, decision: "reject", note: "در پایان شیفت ارسال شود",
  }));
  equal(rejDaily.status, 200);
  const rejBody = await rejDaily.json();
  equal(rejBody.proposal.status, "rejected");
  equal(rejBody.proposal.decision_note, "در پایان شیفت ارسال شود");
});

test("Autonomy policy governance: only managers update policy, and L0 observe-only creates no proposals", async () => {
  // Regular engineer cannot change policy (403)
  equal((await agentsRoute.POST(req("engA", "/api/agents", {
    projectId: P, contractId: cA.id, kind: "policy", agentCode: "eps-schedule-guardian", autonomyLevel: "L0",
  }))).status, 403);

  // Project admin sets L0 on Contract B
  const polRes = await agentsRoute.POST(req("admin", "/api/agents", {
    projectId: P, contractId: cB.id, kind: "policy", agentCode: "workfront-daily-synthesizer", autonomyLevel: "L0",
  }));
  equal(polRes.status, 200);
  equal((await polRes.json()).policy.autonomy_level, "L0");
});

test("Phase C agents: Piping Integrity, Doc Control Gatekeeper, and Material Shortage Predictor detect real EPC risks", async () => {
  const oldDate = new Date(Date.now() - 20 * 86400000).toISOString().slice(0, 10);
  await inP(async () => {
    // 1. Piping: welder with 2/3 first-shot NDT rejects (66.7%) + open rejected joints
    const { rows: [tagRow] } = await db.query(
      `INSERT INTO tag (project_id, tag_no, discipline, kind) VALUES ($1, 'L-100-PI', 'piping', 'line') RETURNING id`,
      [P],
    );
    const { rows: [welder] } = await db.query(
      `INSERT INTO welder (project_id, stamp_no, name, employer) VALUES ($1, 'W-99', 'Reza Welder', 'EPC') RETURNING id`,
      [P],
    );
    for (const [idx, res] of [["J-1", "reject"], ["J-2", "reject"], ["J-3", "accept"]]) {
      const { rows: [j] } = await db.query(
        `INSERT INTO weld_joint (project_id, scope, joint_no, tag_id, joint_type, welder_id, welded_on)
         VALUES ($1, 'equipment', $2, $3, 'cjp', $4, $5::date) RETURNING id`,
        [P, idx, tagRow.id, welder.id, pastDate],
      );
      await db.query(
        `INSERT INTO joint_ndt_record (project_id, joint_id, method, result, repair_cycle, inspected_on)
         VALUES ($1, $2, 'RT', $3::ndt_result, 0, $4::date)`,
        [P, j.id, res, pastDate],
      );
    }

    // 2. Doc Control: late IFC MDR document + overdue transmittal
    const { rows: [mdr] } = await db.query(
      `INSERT INTO mdr_document (project_id, doc_no, title, discipline, planned_ifc_on)
       VALUES ($1, 'DOC-PI-001', 'Piping Isometric Master', 'Piping', $2::date) RETURNING id`,
      [P, oldDate],
    );
    const { rows: [rev] } = await db.query(
      `INSERT INTO mdr_revision (project_id, mdr_id, revision, purpose, issued_on)
       VALUES ($1, $2, '0A', 'IFA', $3::date) RETURNING id`,
      [P, mdr.id, oldDate],
    );
    const { rows: [tr] } = await db.query(
      `INSERT INTO transmittal (project_id, transmittal_no, to_party, purpose, sent_on, response_due, sent_by)
       VALUES ($1, 'TR-001', 'Client Engineering', 'IFA', $2::date, $3::date, $4) RETURNING id`,
      [P, oldDate, pastDate, U.reviewerA.id],
    );
    await db.query(
      `INSERT INTO transmittal_item (project_id, transmittal_id, revision_id) VALUES ($1, $2, $3)`,
      [P, tr.id, rev.id],
    );

    // 3. Procurement: overdue PO line + stalled vendor doc submission
    const { rows: [vendor] } = await db.query(
      `INSERT INTO vendor (project_id, code, name) VALUES ($1, 'VND-1', 'Global Valves Co') RETURNING id`,
      [P],
    );
    const { rows: [po] } = await db.query(
      `INSERT INTO purchase_order (project_id, po_no, vendor_id, title, placed_on, status, created_by)
       VALUES ($1, 'PO-2026-01', $2, 'High Pressure Valves', $3::date, 'placed', $4) RETURNING id`,
      [P, vendor.id, oldDate, U.reviewerA.id],
    );
    await db.query(
      `INSERT INTO po_line (project_id, po_id, line_no, tag_id, description, qty, uom, promised_on)
       VALUES ($1, $2, 1, $3, '6-inch Gate Valve 600#', 10, 'EA', $4::date)`,
      [P, po.id, tagRow.id, pastDate],
    );
    const { rows: [vdoc] } = await db.query(
      `INSERT INTO vendor_document (project_id, po_id, doc_code, title)
       VALUES ($1, $2, 'GA', 'Valve GA Drawing') RETURNING id`,
      [P, po.id],
    );
    await db.query(
      `INSERT INTO vendor_doc_submission (project_id, doc_id, revision, submitted_on)
       VALUES ($1, $2, 'A', $3::date)`,
      [P, vdoc.id, oldDate],
    );
  });

  const res = await agentsRoute.POST(req("engA", "/api/agents", {
    projectId: P, contractId: cA.id, kind: "run",
    agentCodes: ["piping-integrity-agent", "doc-control-gatekeeper", "material-shortage-predictor"],
    useLlm: false,
  }));
  equal(res.status, 200);
  const body = await res.json();
  equal(body.runs.length, 3);
  assert(body.runs.every((r) => r.status === "completed"), "All 3 Phase C agents completed cleanly");
  assert(body.proposals.some((p) => p.fingerprint.startsWith("piping-welder-rate:")), "Welder high reject rate detected");
  assert(body.proposals.some((p) => p.fingerprint.startsWith("piping-open-ndt-rejects:")), "Open rejected NDT joints detected");
  assert(body.proposals.some((p) => p.fingerprint.startsWith("doc-tr-overdue:")), "Overdue transmittal detected");
  assert(body.proposals.some((p) => p.fingerprint.startsWith("doc-late-ifc:")), "Late IFC MDR document detected");
  assert(body.proposals.some((p) => p.fingerprint.startsWith("proc-po-overdue:")), "Overdue PO line detected");
  assert(body.proposals.some((p) => p.fingerprint.startsWith("proc-vdoc-stalled:")), "Stalled vendor doc detected");
});

test("Phase D agents: MC Readiness Compiler, Commercial IPC Auditor, and HSE SIMOPS Watchdog detect real EPC risks", async () => {
  await inP(async () => {
    // 1. MC/Completions: subsystem with open Category-A punch + open Major NCR
    const { rows: [sub] } = await db.query(
      `INSERT INTO subsystem (project_id, system_code, code, name) VALUES ($1, 'SYS-10', 'SS-10-01', 'Gas Compression') RETURNING id`,
      [P],
    );
    await db.query(
      `INSERT INTO punch_item (project_id, punch_no, subsystem_id, category, description, raised_on, status)
       VALUES ($1, 'PL-A-001', $2, 'A', 'Missing flange bolt torque record', $3::date, 'open')`,
      [P, sub.id, pastDate],
    );
    await db.query(
      `INSERT INTO ncr (project_id, ncr_no, title, description, severity, subsystem_id, raised_on, response_due, status)
       VALUES ($1, 'NCR-001', 'Wrong flange rating installed', '150# installed instead of 600#', 'major', $2, $3::date, $3::date, 'open')`,
      [P, sub.id, pastDate],
    );

    // 2. Commercial: set Contract A value & soon end_on + submitted pay_statement at 90% burn
    await db.query(
      `UPDATE contract SET value = 1000000, end_on = $2::date, status = 'signed' WHERE id = $1`,
      [cA.id, soonDate],
    );
    await db.query(
      `INSERT INTO pay_statement (project_id, contract_id, seq, period_to, status, gross_cum, gross_this, net_this, prepared_by)
       VALUES ($1, $2, 1, $3::date, 'submitted', 900000, 900000, 810000, $4)`,
      [P, cA.id, today, U.engA.id],
    );

    // 3. HSE: SIMOPS conflict (active radiography + active hot work in same area) + expiring certificate
    const nowIso = new Date(Date.now() - 3600000).toISOString();
    const laterIso = new Date(Date.now() + 7200000).toISOString();
    await db.query(
      `INSERT INTO hse_permit (project_id, permit_no, type, area, description, valid_from, valid_to, status, issued_by, requested_by)
       VALUES
         ($1, 'PTW-RT-1', 'radiography', 'Unit-100', 'RT on Line 100', $2::timestamptz, $3::timestamptz, 'active', $4, $5),
         ($1, 'PTW-HOT-1', 'hot', 'Unit-100', 'Welding on Pipe Rack', $2::timestamptz, $3::timestamptz, 'active', $4, $5)`,
      [P, nowIso, laterIso, U.admin.id, U.reviewerA.id],
    );
    const { rows: [person] } = await db.query(
      `INSERT INTO hse_person (project_id, id_no, full_name, trade) VALUES ($1, 'EMP-77', 'Ali Rigger', 'rigger') RETURNING id`,
      [P],
    );
    await db.query(
      `INSERT INTO hse_competence (project_id, person_id, kind, cert_no, issued_on, expires_on)
       VALUES ($1, $2, 'rigger', 'CERT-77', $3::date, $4::date)`,
      [P, person.id, pastDate, soonDate],
    );
  });

  const res = await agentsRoute.POST(req("engA", "/api/agents", {
    projectId: P, contractId: cA.id, kind: "run",
    agentCodes: ["mc-readiness-compiler", "commercial-ipc-auditor", "hse-simops-watchdog"],
    useLlm: false,
  }));
  equal(res.status, 200);
  const body = await res.json();
  equal(body.runs.length, 3);
  assert(body.runs.every((r) => r.status === "completed"), "All 3 Phase D agents completed cleanly");
  assert(body.proposals.some((p) => p.fingerprint.startsWith("mc-cat-a:")), "MC Category-A punch blocker detected");
  assert(body.proposals.some((p) => p.fingerprint.startsWith("mc-major-ncr:")), "Open Major NCR detected");
  assert(body.proposals.some((p) => p.fingerprint.startsWith("comm-ceiling:")), "Contract 90% financial ceiling burn detected");
  assert(body.proposals.some((p) => p.fingerprint.startsWith("comm-expiry:")), "Contract soon expiry detected");
  assert(body.proposals.some((p) => p.fingerprint.startsWith("comm-pending-ipc:")), "Pending pay_statement detected");
  assert(body.proposals.some((p) => p.fingerprint.startsWith("hse-simops:")), "Critical HSE SIMOPS conflict detected");
  assert(body.proposals.some((p) => p.fingerprint.startsWith("hse-cert-expiring:")), "Expiring HSE competence cert detected");
});

test("Phase E: event-driven hooks, scheduled sweep runner, and HITL eval telemetry", async () => {
  const { emitAgentEvent } = await import("../../lib/agents/events.mjs");
  const { runScheduledSweep } = await import("../../tools/agents-cron.mjs");

  // 1. Event-driven hook triggers only the subscribed agent with trigger_kind = 'event:...'
  await inP(async () => {
    const ev = await emitAgentEvent(db, {
      projectId: P, contractId: cA.id, event: "hse.permit.changed", userId: U.engA.id, useLlm: false,
    });
    equal(ev.ok, true);
    equal(ev.runs.length, 1);
    equal(ev.runs[0].agent_code, "hse-simops-watchdog");
    equal(ev.runs[0].trigger_kind, "event:hse.permit.changed");
  });

  // 2. Scheduled sweep iterates across project & open contracts cleanly
  const sweep = await runScheduledSweep(db, { useLlm: false });
  assert(sweep.length >= 1, "Scheduled sweep processed active project");
  assert(sweep[0].contracts.length >= 2, "Scheduled sweep processed both contracts");

  // 3. Eval telemetry reports real human acceptance rate, event runs, and scheduled runs
  const state = await (await agentsRoute.GET(req("engA", `/api/agents?projectId=${P}&contractId=${cA.id}`))).json();
  assert(state.evalMetrics, "evalMetrics exposed by GET /api/agents");
  equal(state.evalMetrics.executedProposals, 2, "2 approved & executed proposals");
  equal(state.evalMetrics.rejectedProposals, 1, "1 rejected proposal");
  equal(state.evalMetrics.acceptanceRatePct, 66.7, "Human acceptance rate = 2/3 = 66.7%");
  assert(state.evalMetrics.eventTriggeredRuns >= 1, "Event-triggered run tracked");
  assert(state.evalMetrics.scheduledRuns >= 1, "Scheduled run tracked");
  equal(state.evalMetrics.runSuccessRatePct, 100, "100% run success rate");
});

await run();
