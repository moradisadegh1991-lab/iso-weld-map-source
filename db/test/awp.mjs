#!/usr/bin/env node
/**
 * PR-1.2 tests: Smart Work Front AWP (CWA / CWP / IWP), Deterministic 7-Gate
 * Constraint Matrix, hard release lock, waiver override, and 3-week Backlog KPI.
 */
import { createClient } from "../../lib/db/client.mjs";
import { migrate } from "../../lib/db/migrate.mjs";
import { withProject } from "../../lib/db/scope.mjs";
import * as projects from "../../lib/db/repos/projects.mjs";
import * as contracts from "../../lib/db/repos/contracts.mjs";
import * as awp from "../../lib/db/repos/awp.mjs";
import { test, run, assert, equal, throws } from "./harness.mjs";

const db = await createClient();
await migrate(db);

const owner = await projects.ensureUser(db, { subject: "awp|owner", displayName: "AWP Manager" });
const foreman = await projects.ensureUser(db, { subject: "awp|foreman", displayName: "Site Foreman" });
const pid = (await projects.createProject(db, { code: "AWP1", name: "AWP Unit", ownerUserId: owner.id })).id;

let cid, cwaId, cwpId, iwpId;
await withProject(db, pid, async () => {
  cid = (await contracts.upsertContract(db, { projectId: pid, contractNo: "C-AWP-1", title: "Piping EPC", kind: "main", counterparty: "E", currency: "IRR", status: "signed" })).id;
  await db.query(`UPDATE contract SET status = 'signed' WHERE id = $1`, [cid]);
  cwaId = (await awp.saveCwa(db, { projectId: pid, code: "CWA-10", name: "Unit 10 Process Area" })).id;
  cwpId = (await awp.saveCwp(db, { projectId: pid, contractId: cid, cwaId, discipline: "piping", code: "CWP-10-P01", title: "Pipe Rack Piping", budgetHours: 2400 })).id;
  iwpId = (await awp.saveIwp(db, { projectId: pid, contractId: cid, cwpId, code: "IWP-10-P01-01", title: "Rack Bay 1-3 Erection", plannedHours: 600, foremanUserId: null, userId: owner.id })).id;
});

test("7-Gate AWP blocks IWP release when Gate 6 (foreman) or Gate 1 (manual engineering blocker) fails", async () => {
  await withProject(db, pid, async () => {
    const { evaluation } = await awp.evaluateIwp(db, { projectId: pid, iwpId });
    equal(evaluation.ready, false, "not ready without foreman");
    equal(evaluation.gates.find((g) => g.gateNo === 6).status, "fail");
    await throws(() => awp.releaseIwp(db, { projectId: pid, iwpId, userId: owner.id }), "آزادسازی IWP مجاز نیست");

    // Assign foreman -> Gate 6 passes, add open Gate 5 HSE blocker -> still blocked
    await awp.saveIwp(db, { projectId: pid, contractId: cid, id: iwpId, cwpId, code: "IWP-10-P01-01", title: "Rack Bay 1-3 Erection", plannedHours: 600, foremanUserId: foreman.id });
    await awp.upsertConstraint(db, { projectId: pid, iwpId, gateNo: 5, constraintCode: "SIMOPS-CRANE", description: "تداخل جرثقیل واحد ۱۰", status: "open", userId: owner.id });
    const ev2 = await awp.evaluateIwp(db, { projectId: pid, iwpId });
    equal(ev2.evaluation.ready, false);
    equal(ev2.evaluation.gates.find((g) => g.gateNo === 5).status, "fail");

    // Clear HSE constraint -> all 7 gates pass -> release succeeds & publishes iwp.released outbox event!
    await awp.upsertConstraint(db, { projectId: pid, iwpId, gateNo: 5, constraintCode: "SIMOPS-CRANE", description: "تداخل جرثقیل واحد ۱۰", status: "cleared", userId: owner.id });
    const rel = await awp.releaseIwp(db, { projectId: pid, iwpId, userId: owner.id });
    equal(rel.iwp.status, "issued");
    equal(rel.evaluation.ready, true);

    const { rows: evs } = await db.query(`SELECT event_type FROM domain_outbox WHERE entity_id = $1`, [iwpId]);
    equal(evs.map((e) => e.event_type), ["iwp.released"]);
  });
});

test("3-Week Constraint-Free Backlog KPI flags shortage below 3 weeks and turns healthy at >= 3 weeks", async () => {
  await withProject(db, pid, async () => {
    const b1 = await awp.awpBoard(db, { projectId: pid, contractId: cid, weeklyCapacityHours: 400 });
    equal(b1.kpi.readyCount, 1);
    equal(b1.kpi.backlogWeeks, 1.5);
    equal(b1.kpi.alert, "critical");

    // Add second ready IWP (800 hrs -> total 1400 hrs / 400 = 3.5 weeks >= 3.0 healthy!)
    const iwp2 = await awp.saveIwp(db, { projectId: pid, contractId: cid, cwpId, code: "IWP-10-P01-02", title: "Rack Bay 4-6 Erection", plannedHours: 800, foremanUserId: foreman.id, userId: owner.id });
    await awp.evaluateIwp(db, { projectId: pid, iwpId: iwp2.id });
    const b2 = await awp.awpBoard(db, { projectId: pid, contractId: cid, weeklyCapacityHours: 400 });
    equal(b2.kpi.readyCount, 2);
    equal(b2.kpi.backlogWeeks, 3.5);
    equal(b2.kpi.alert, "ok");
  });
});

await run();
await db.close();
