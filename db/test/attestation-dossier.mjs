#!/usr/bin/env node
/**
 * PR-3.1 tests: Ed25519 Cryptographic Attestation (1-byte tamper detection),
 * Append-Only DB trigger, Self-Service OOO Delegation, and Automated Final QC
 * Dossier compilation + QR verification lookup.
 */
import { createClient } from "../../lib/db/client.mjs";
import { migrate } from "../../lib/db/migrate.mjs";
import { withProject } from "../../lib/db/scope.mjs";
import {
  signCanonicalPayload, verifyCanonicalPayload, lookupAndVerifyCode,
  createDelegation, activeDelegationsForDelegate, revokeDelegation,
} from "../../lib/security/attestation.mjs";
import { compileSubsystemDossier, dossierReadiness, getDossierManifest } from "../../lib/dossier/compiler.mjs";
import * as projects from "../../lib/db/repos/projects.mjs";
import * as spine from "../../lib/db/repos/spine.mjs";
import { test, run, assert, equal, throws, scratchDir } from "./harness.mjs";

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("dos-e2e-db-");
process.env.STORAGE_ROOT = await scratchDir("dos-e2e-store-");

test("Ed25519 cryptographic attestation rejects any 1-byte mutation in payload or signature", () => {
  const payload = { docNo: "FQC-10-SS-01", rev: "0", welds: 142 };
  const signed = signCanonicalPayload(payload);
  equal(verifyCanonicalPayload({ payload, ...signed }).valid, true);

  // 1-byte mutation in payload -> rejected
  const tamperedPayload = { docNo: "FQC-10-SS-01", rev: "0", welds: 143 };
  equal(verifyCanonicalPayload({ payload: tamperedPayload, ...signed }).valid, false);

  // 1-byte mutation in signature -> rejected
  const badSig = signed.signatureB64.slice(0, -2) + (signed.signatureB64.endsWith("AA") ? "BB" : "AA");
  equal(verifyCanonicalPayload({ payload, ...signed, signatureB64: badSig }).valid, false);
});

const db = await createClient();
await migrate(db);

const mgr = await projects.ensureUser(db, { subject: "att|mgr", displayName: "QC Manager" });
const deputy = await projects.ensureUser(db, { subject: "att|deputy", displayName: "Deputy QC" });
const pid = (await projects.createProject(db, { code: "ATT1", name: "Paperless Plant", ownerUserId: mgr.id })).id;

test("OOO Delegation resolves active delegator on_behalf_of and expires/revokes cleanly", async () => {
  await withProject(db, pid, async () => {
    const dl = await createDelegation(db, {
      projectId: pid, delegatorUserId: mgr.id, delegateUserId: deputy.id,
      startsOn: "2026-06-01", endsOn: "2026-06-15", reason: "مرخصی سالانه",
    });
    const active = await activeDelegationsForDelegate(db, { projectId: pid, delegateUserId: deputy.id, onDate: "2026-06-10" });
    equal(active.length, 1);
    equal(active[0].delegator_user_id, mgr.id);

    const outside = await activeDelegationsForDelegate(db, { projectId: pid, delegateUserId: deputy.id, onDate: "2026-06-20" });
    equal(outside.length, 0);

    await revokeDelegation(db, { projectId: pid, delegationId: dl.id });
    const afterRevoke = await activeDelegationsForDelegate(db, { projectId: pid, delegateUserId: deputy.id, onDate: "2026-06-10" });
    equal(afterRevoke.length, 0);
  });
});

test("Automated Final QC Dossier seals subsystem with Ed25519 QR verification and enforces Append-Only DB trigger", async () => {
  await withProject(db, pid, async () => {
    const sub = await spine.upsertSubsystem(db, { projectId: pid, code: "10-SS-DM", systemCode: "10", name: "DM Water", handoverSeq: 1 });
    await db.query(`INSERT INTO tag (project_id, subsystem_id, tag_no, discipline, kind, description) VALUES ($1,$2,'P-101A','equipment','static','DM Pump')`, [pid, sub.id]);

    const compiled = await compileSubsystemDossier(db, {
      projectId: pid, subsystemId: sub.id, revision: "0", userId: deputy.id, onBehalfOfUserId: mgr.id,
    });
    equal(compiled.package.status, "sealed");
    equal(compiled.sections.length, 6);
    equal(compiled.package.dossier_no, "FQC-10-SS-DM");

    // Verify via QR verification code
    const verified = await lookupAndVerifyCode(db, {
      verificationCode: compiled.package.verification_code,
      livePayload: compiled.manifest,
    });
    equal(verified.found, true);
    equal(verified.valid, true);
    equal(verified.attestation.onBehalfOfName, "QC Manager");

    // Append-Only DB trigger blocks UPDATE and DELETE on digital_attestation
    await throws(() => db.query(`UPDATE digital_attestation SET document_label = 'tampered' WHERE id = $1`, [compiled.attestation.id]), "append-only");
    await throws(() => db.query(`DELETE FROM digital_attestation WHERE id = $1`, [compiled.attestation.id]), "append-only");
  });
});

test("HTTP E2E /api/dossier serves Readiness Checklist, Compile & Seal, Async Queue (dossier_pdfa), and Signed Manifest Download", async () => {
  const { getDb } = await import("../../lib/server/db.mjs");
  const projectsRoute = await import("../../app/api/projects/route.js");
  const dosRoute = await import("../../app/api/dossier/route.js");
  const req = (url, { method = "GET", as = "kc|dos-admin", body } = {}) =>
    new Request(url, { method, headers: { authorization: `Bearer ${as}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = async (res) => ({ status: res.status, body: await res.json() });

  const sdb = await getDb();
  const pRes = await json(await projectsRoute.POST(req("http://x/api/projects", { method: "POST", body: { code: "DOSAPI", name: "Dossier API" } })));
  const apiPid = pRes.body.project.id;
  let subId;
  await withProject(sdb, apiPid, async () => {
    const sub = await spine.upsertSubsystem(sdb, { projectId: apiPid, code: "30-SS-01", systemCode: "30", name: "Cooling Water", handoverSeq: 1 });
    subId = sub.id;
  });

  // 1. Readiness checklist flags missing MC explicitly
  const rdy = await json(await dosRoute.GET(req(`http://x/api/dossier?projectId=${apiPid}&subsystemId=${subId}&readiness=1`)));
  equal(rdy.status, 200);
  equal(rdy.body.ready, false);
  assert(rdy.body.checks.length === 8 && rdy.body.blockers.some((b) => b.key === "mc_rfc"), "MC blocker named explicitly");

  // 2. Async queue uses valid job kind dossier_pdfa
  const qRes = await json(await dosRoute.POST(req("http://x/api/dossier", { method: "POST", body: { projectId: apiPid, op: "compile", subsystemId: subId, revision: "0", async: true } })));
  equal(qRes.status, 201);
  equal(qRes.body.queued, true);
  equal(qRes.body.job.job.kind, "dossier_pdfa");

  // 3. Synchronous Compile & Seal -> Ed25519 + QR + Download Signed Manifest
  const cRes = await json(await dosRoute.POST(req("http://x/api/dossier", { method: "POST", body: { projectId: apiPid, op: "compile", subsystemId: subId, revision: "1" } })));
  equal(cRes.status, 201);
  assert(cRes.body.package.verification_code, "QR verification code generated");

  const dlRes = await dosRoute.GET(req(`http://x/api/dossier?projectId=${apiPid}&download=${cRes.body.package.id}`));
  equal(dlRes.status, 200);
  const manifest = await dlRes.json();
  equal(manifest.package.dossier_no, "FQC-30-SS-01");
  equal(manifest.sections.length, 6);
});

await run();
await db.close();
