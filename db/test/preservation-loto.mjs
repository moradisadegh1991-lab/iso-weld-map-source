#!/usr/bin/env node
/**
 * PR-2.4 tests: PO Expediting Milestones, FAT Fail -> Auto Category A Punch,
 * Equipment Preservation overdue blocking MC & unblocking on record,
 * and LOTO verification blocking energized e-PTW activation.
 */
import { createClient } from "../../lib/db/client.mjs";
import { migrate } from "../../lib/db/migrate.mjs";
import { withProject } from "../../lib/db/scope.mjs";
import * as projects from "../../lib/db/repos/projects.mjs";
import * as spine from "../../lib/db/repos/spine.mjs";
import * as proc from "../../lib/db/repos/procurement.mjs";
import * as comp from "../../lib/db/repos/completions.mjs";
import * as hse from "../../lib/db/repos/hse.mjs";
import * as pres from "../../lib/db/repos/preservation-loto.mjs";
import { test, run, assert, equal, throws, scratchDir } from "./harness.mjs";

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("pres-e2e-db-");
process.env.STORAGE_ROOT = await scratchDir("pres-e2e-store-");

const db = await createClient();
await migrate(db);

const owner = await projects.ensureUser(db, { subject: "pr24|owner", displayName: "Pre-Comm Lead" });
const verifier = await projects.ensureUser(db, { subject: "pr24|verifier", displayName: "HSE Verifier" });
const pid = (await projects.createProject(db, { code: "PR24", name: "DM Water Unit", ownerUserId: owner.id })).id;

test("Preservation overdue blocks MC certificate and unblocks immediately after recording preservation check", async () => {
  await withProject(db, pid, async () => {
    const sub = await spine.upsertSubsystem(db, { projectId: pid, code: "10-SS-DM", systemCode: "10", name: "DM Water Pump", handoverSeq: 1 });
    const { rows: [tag] } = await db.query(
      `INSERT INTO tag (project_id, subsystem_id, tag_no, discipline, kind, description) VALUES ($1,$2,'P-101A','equipment','static','DM Pump') RETURNING id`,
      [pid, sub.id],
    );

    // Register overdue monthly shaft rotation preservation plan
    const plan = await pres.savePreservationPlan(db, {
      projectId: pid, tagId: tag.id, subsystemId: sub.id, activityCode: "SHAFT-ROT",
      title: "چرخش ماهانه شفت پمپ", intervalDays: 30, nextDueOn: "2020-01-01", userId: owner.id,
    });

    const mcBefore = await comp.subsystemMc(db, { projectId: pid, subsystemId: sub.id });
    equal(mcBefore.ready, false);
    equal(mcBefore.blockers.some((b) => b.kind === "preservation_overdue"), true);
    await throws(() => comp.signMc(db, { projectId: pid, subsystemId: sub.id, userId: owner.id }), "preservation_overdue");

    // Record preservation check today -> nextDueOn jumps 30 days ahead -> preservation blocker clears!
    const today = new Date().toISOString().slice(0, 10);
    await pres.recordPreservationCheck(db, { projectId: pid, planId: plan.id, performedOn: today, conditionOk: true, note: "چرخش انجام شد", userId: owner.id });

    const mcAfter = await comp.subsystemMc(db, { projectId: pid, subsystemId: sub.id });
    equal(mcAfter.blockers.some((b) => b.kind === "preservation_overdue"), false, "Preservation blocker cleared");
  });
});

test("FAT fail automatically creates Category A Punch; unverified LOTO blocks e-PTW activation", async () => {
  await withProject(db, pid, async () => {
    const sub = await spine.upsertSubsystem(db, { projectId: pid, code: "10-SS-FAT", systemCode: "10", name: "Compressor", handoverSeq: 2 });
    const { rows: [tag] } = await db.query(
      `INSERT INTO tag (project_id, subsystem_id, tag_no, discipline, kind, description) VALUES ($1,$2,'K-201','equipment','rotating','Compressor') RETURNING id`,
      [pid, sub.id],
    );

    const v = await proc.upsertVendor(db, { projectId: pid, code: "V-COMP", name: "Turbo Comp Co" });
    const po = await proc.createPo(db, { projectId: pid, poNo: "PO-K201", vendorId: v.id, title: "Compressor", placedOn: "2026-04-01", userId: owner.id });
    const ms = await pres.savePoMilestone(db, { projectId: pid, poId: po.id, milestoneCode: "FAT", title: "Factory Acceptance Test", weightPct: 20, plannedOn: "2026-05-01", userId: owner.id });
    equal(ms.milestone_code, "FAT");

    const line = await proc.addPoLine(db, { projectId: pid, poId: po.id, tagId: tag.id, qty: 1, fatRequired: true });
    await proc.recordFat(db, { projectId: pid, poLineId: line.id, inspectedOn: "2026-05-02", result: "fail", note: "لرزش یاتاقان بیش از حد مجاز", userId: owner.id });

    const { rows: punches } = await db.query(`SELECT category, description FROM punch_item WHERE project_id = $1 AND tag_id = $2`, [pid, tag.id]);
    equal(punches.length, 1);
    equal(punches[0].category, "A");

    // LOTO gate on e-PTW activation
    const loto = await pres.saveLotoCertificate(db, {
      projectId: pid, certNo: "LOTO-201", subsystemId: sub.id, tagId: tag.id,
      isolationType: "electrical", status: "isolated", points: [{ pointTag: "MCC-B12", lockNo: "LK-99" }], userId: owner.id,
    });

    await db.query(`UPDATE project SET hse_permit_max_hours = 12 WHERE id = $1`, [pid]);
    const ptw = await hse.requestPermit(db, {
      projectId: pid, permitNo: "PTW-201", type: "electrical_isolation", area: "Unit 10", description: "کار روی کمپرسور",
      requesterName: "Ali", validFrom: "2026-05-03T08:00:00Z", validTo: "2026-05-03T16:00:00Z",
      isolationRef: "LOTO-201", userId: owner.id,
    });

    // Activation blocked until LOTO is isolated_verified by a second person
    await throws(() => hse.activatePermit(db, { projectId: pid, permitId: ptw.id, userId: verifier.id, now: "2026-05-03T08:30:00Z" }), "LOTO-201");

    await pres.verifyLotoCertificate(db, { projectId: pid, certId: loto.id, userId: verifier.id });
    const activePtw = await hse.activatePermit(db, { projectId: pid, permitId: ptw.id, userId: verifier.id, now: "2026-05-03T08:30:00Z" });
    equal(activePtw.status, "active");

    const tie = await pres.saveTieInPackage(db, { projectId: pid, tieInNo: "TI-201", subsystemId: sub.id, lotoCertId: loto.id, status: "ready", userId: owner.id });
    equal(tie.status, "ready");
  });
});

test("HTTP E2E /api/preservation serves Preservation, LOTO (4-eyes + de-isolate), and PO Milestones with RBAC & Audit Log", async () => {
  const { getDb } = await import("../../lib/server/db.mjs");
  const projectsRoute = await import("../../app/api/projects/route.js");
  const presRoute = await import("../../app/api/preservation/route.js");
  const req = (url, { method = "GET", as = "kc|ops-admin", body } = {}) =>
    new Request(url, { method, headers: { authorization: `Bearer ${as}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = async (res) => ({ status: res.status, body: await res.json() });

  const sdb = await getDb();
  const pRes = await json(await projectsRoute.POST(req("http://x/api/projects", { method: "POST", body: { code: "OPSAPI", name: "Ops API" } })));
  const apiPid = pRes.body.project.id;
  const second = await projects.ensureUser(sdb, { subject: "kc|ops-verifier" });
  const viewer = await projects.ensureUser(sdb, { subject: "kc|ops-viewer" });
  await projects.addMember(sdb, { projectId: apiPid, userId: second.id, role: "engineer" });
  await projects.addMember(sdb, { projectId: apiPid, userId: viewer.id, role: "viewer" });

  let tagId, poId;
  await withProject(sdb, apiPid, async () => {
    const sub = await spine.upsertSubsystem(sdb, { projectId: apiPid, code: "20-SS-01", systemCode: "20", name: "Steam", handoverSeq: 1 });
    tagId = (await sdb.query(`INSERT INTO tag (project_id, subsystem_id, tag_no, discipline, kind) VALUES ($1,$2,'P-201','equipment','rotating') RETURNING id`, [apiPid, sub.id])).rows[0].id;
    const v = await proc.upsertVendor(sdb, { projectId: apiPid, code: "V-ST", name: "Steam Co" });
    poId = (await proc.createPo(sdb, { projectId: apiPid, poNo: "PO-201", vendorId: v.id, title: "Steam Pump", placedOn: "2026-01-01" })).id;
  });

  // Viewer cannot mutate LOTO or milestones (403)
  const deny = await json(await presRoute.POST(req("http://x/api/preservation", { method: "POST", as: "kc|ops-viewer", body: { projectId: apiPid, op: "save_loto", certNo: "L-NO" } })));
  equal(deny.status, 403);

  // Create preservation plan, PO milestone, and LOTO + 4-eyes verify + de-isolate
  const pSave = await json(await presRoute.POST(req("http://x/api/preservation", { method: "POST", body: { projectId: apiPid, op: "save_preservation_plan", tagId, activityCode: "GREASE", title: "Grease", intervalDays: 30, nextDueOn: "2020-01-01" } })));
  equal(pSave.status, 201);
  const mSave = await json(await presRoute.POST(req("http://x/api/preservation", { method: "POST", body: { projectId: apiPid, op: "save_milestone", poId, milestoneCode: "FAT", title: "FAT", weightPct: 25, plannedOn: "2026-05-01", forecastOn: "2026-05-15" } })));
  equal(mSave.status, 201);
  equal(mSave.body.milestone.status, "delayed");

  const lSave = await json(await presRoute.POST(req("http://x/api/preservation", { method: "POST", body: { projectId: apiPid, op: "save_loto", certNo: "LOTO-HTTP-1", tagId, isolationType: "electrical", status: "isolated", points: [{ pointTag: "SW-1", lockNo: "LK-1" }] } })));
  equal(lSave.status, 201);
  const lVer = await json(await presRoute.POST(req("http://x/api/preservation", { method: "POST", as: "kc|ops-verifier", body: { projectId: apiPid, op: "verify_loto", certId: lSave.body.loto.id } })));
  equal(lVer.status, 201);
  equal(lVer.body.loto.status, "isolated_verified");

  const lRel = await json(await presRoute.POST(req("http://x/api/preservation", { method: "POST", as: "kc|ops-verifier", body: { projectId: apiPid, op: "deisolate_loto", certId: lSave.body.loto.id, reason: "All PTWs closed" } })));
  equal(lRel.status, 201);
  equal(lRel.body.loto.status, "deisolated");

  const board = await json(await presRoute.GET(req(`http://x/api/preservation?projectId=${apiPid}`)));
  equal(board.status, 200);
  equal(board.body.plans[0].state, "overdue");
  equal(board.body.plans[0].blocksMc, true);
  assert(board.body.lotos[0].points.length === 1 && board.body.lotos[0].points[0].state === "removed");
  equal(board.body.milestones.length, 1);
});

await run();
await db.close();
