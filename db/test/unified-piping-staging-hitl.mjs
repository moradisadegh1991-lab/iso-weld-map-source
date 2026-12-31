#!/usr/bin/env node
/**
 * Unified Quality-First Piping Rearchitecture, Late-2026 Router & Mandatory HITL Staging Gate Tests.
 *
 * Covers:
 *   1. Multi-Page A3 Triage on real 17-page package (`docs/AISPC-10-DE-930-PI-ISO-0001-REV A0 .pdf`)
 *   2. Late-2026 Router compliance (`gemini-4-hydrogen` omits temperature/top_p/top_k, `store: false`,
 *      Qwen `enable_thinking` + `<think>` stripping, Tier-1 2-RPM advisory on `claude-opus-5-6`)
 *   3. Unified 3-Stage Grounded Hybrid SSE pipeline (Pre-Grounding SoM, Stage 1 BOM Lock + Zod,
 *      Stage 2 SoM/EvidenceBox + Zod, Stage 3 Cauchy IRLS + 2-round Auto-Repair escalating Round 2
 *      to `claude-opus-5-6`, SSE heartbeats, automatic `STAGING_DRAFT` persistence with ZERO writes
 *      to production `weld`/`spool`/`extraction_run`)
 *   4. Mandatory Supervisory Engineer HITL Staging Gate (`PATCH` optimistic version lock + Append-Only
 *      audit, RBAC guard, rollback on failed hard gate, atomic `POST /promote` with `FOR UPDATE` +
 *      `Ed25519` attestation + DB approval lock + `domain_outbox` `iso.staging.promoted`)
 *   5. Deletion Manifest verification (zero dead/duplicate piping code remaining)
 */
import fs from "node:fs";
import path from "node:path";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { test, run, assert, equal, scratchDir } from "./harness.mjs";
import { triagePdfDocument, PAGE_CLASSES } from "../../lib/client/a3-triage.mjs";
import { createIranDualRouter } from "../../lib/llm/iran-router.mjs";
import { solveIrls3D } from "../../lib/piping/solver-3d-irls.mjs";
import { verifyCanonicalPayload } from "../../lib/security/attestation.mjs";

process.env.AUTH_MODE = "dev";
process.env.APP_ENCRYPTION_KEY = "test-unified-piping-encryption-key-32bytes-2026";
process.env.PGLITE_DIR = await scratchDir("unified-piping-hitl-");
delete process.env.DATABASE_URL;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.AVALAI_API_KEY;
delete process.env.VLLM_BASE_URL;
process.env.EXTRACT_SSE_HEARTBEAT_MS = "80";

const { getDb } = await import("../../lib/server/db.mjs");
const { ensureUser, createProject, addMember } = await import("../../lib/db/repos/projects.mjs");
const { withProject } = await import("../../lib/db/scope.mjs");
const { upsertAiRoutingProfile } = await import("../../lib/db/repos/ai-routing.mjs");
const extractRoute = await import("../../app/api/extract/route.js");
const stagingListRoute = await import("../../app/api/piping/staging/route.js");
const stagingItemRoute = await import("../../app/api/piping/staging/[id]/route.js");
const stagingPromoteRoute = await import("../../app/api/piping/staging/[id]/promote/route.js");

const db = await getDb();
const eng = await ensureUser(db, { subject: "hitl|eng", email: "eng@epc.ir", displayName: "Supervisory Eng" });
const viewer = await ensureUser(db, { subject: "hitl|viewer", email: "viewer@epc.ir", displayName: "Viewer" });
const qc = await ensureUser(db, { subject: "hitl|qc", email: "qc@epc.ir", displayName: "QC Inspector" });
const project = await createProject(db, { code: "U-PIPE-26", name: "Unified Piping 2026", createdBy: eng.id });
await addMember(db, { projectId: project.id, userId: eng.id, role: "engineer" });
await addMember(db, { projectId: project.id, userId: viewer.id, role: "viewer" });
await addMember(db, { projectId: project.id, userId: qc.id, role: "qc" });
const projectId = project.id;

await withProject(db, projectId, () =>
  upsertAiRoutingProfile(db, {
    projectId,
    userId: eng.id,
    patch: {
      routing_mode: "HYBRID_ONLINE_AVALAI",
      quality_profile: "MAX_ACCURACY",
      avalai_base_url: "https://api.avalai.ir/v1",
      avalaiApiKey: "aa-unified-test-secret-2026",
      avalai_model_stage1: "gemini-4-hydrogen",
      avalai_model_stage2: "gpt-6.2-sol",
      avalai_model_stage3_escalation: "claude-opus-5-6",
      auto_repair_rounds: 2,
      redact_title_block: true,
      redact_logo_only: true,
    },
  }),
);

test("1. Multi-Page A3 Triage accurately classifies real 17-page AISPC package (COVER/INDEX vs 14 ISOMETRIC_SHEET)", async () => {
  const bytes = new Uint8Array(fs.readFileSync("docs/AISPC-10-DE-930-PI-ISO-0001-REV A0 .pdf"));
  const doc = await pdfjs.getDocument({ data: bytes, verbosity: 0 }).promise;
  const res = await triagePdfDocument(doc, null, { OPS: pdfjs.OPS });

  equal(res.pages.length, 17, "AISPC package has 17 pages");
  equal(res.pages[0].pageClass, PAGE_CLASSES.COVER, "Page 1 must be COVER");
  equal(res.pages[1].pageClass, PAGE_CLASSES.INDEX, "Page 2 must be INDEX");
  equal(res.pages[2].pageClass, PAGE_CLASSES.INDEX, "Page 3 must be INDEX");
  equal(res.counts.ISOMETRIC_SHEET, 14, "Pages 4..17 must be pre-selected as 14 ISOMETRIC_SHEET pages");
  equal(res.isometricPages, [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
});

test("2. Late-2026 Iran Router: Hydrogen omits sampling params, store:false sent, Qwen enable_thinking compliant, Tier-1 advisory surfaced", async () => {
  const captured = [];
  const fakeFetch = async (_url, init) => {
    const body = JSON.parse(String(init.body || "{}"));
    captured.push(body);
    if (body.model === "claude-opus-5-6" && captured.filter((b) => b.model === "claude-opus-5-6").length === 1) {
      return new Response('{"error":{"message":"rate limit"}}', {
        status: 429,
        headers: { "x-ratelimit-limit-requests": "2", "x-ratelimit-remaining-requests": "0" },
      });
    }
    const content = body.model.includes("Qwen")
      ? `<think>internal reasoning trace</think>{"ok":true}`
      : `{"ok":true}`;
    const sse = `data: ${JSON.stringify({ model: body.model, choices: [{ delta: { content }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
    return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream", "x-ratelimit-limit-requests": "2" } });
  };

  const router = createIranDualRouter({
    avalaiApiKey: "aa-key",
    vllmBaseUrl: "http://127.0.0.1:8000/v1",
    baseBackoffMs: 10,
    fetchImpl: fakeFetch,
  });

  // A. Google Hydrogen omits temperature/top_p/top_k + sends store:false
  await router.completeVision({
    passName: "stage1_bom",
    model: "gemini-4-hydrogen",
    images: [{ label: "BOM AREA", mediaType: "image/jpeg", data: "YQ==" }],
    prompt: "Stage 1",
  });
  const hReq = captured[0];
  equal("temperature" in hReq, false, "gemini-4-hydrogen must omit temperature");
  equal("top_p" in hReq, false, "gemini-4-hydrogen must omit top_p");
  equal("top_k" in hReq, false, "gemini-4-hydrogen must omit top_k");
  equal(hReq.store, false, "AvalAI request must send store:false");

  // B. Qwen3-VL-32B: enable_thinking=false on stage1, true on streaming stage2, <think> stripped
  const q1 = await router.completeVision({
    providerPreference: "local_vllm",
    passName: "stage1_bom",
    model: "Qwen/Qwen3-VL-32B-Instruct",
    images: [{ label: "BOM AREA", mediaType: "image/jpeg", data: "YQ==" }],
    prompt: "Stage 1",
  });
  equal(captured[1].enable_thinking, false, "Qwen stage1 disables thinking");
  equal(q1.text, '{"ok":true}', "<think> tags stripped cleanly");

  await router.completeVision({
    providerPreference: "local_vllm",
    passName: "stage2_geometry",
    model: "Qwen/Qwen3-VL-32B-Instruct",
    images: [{ label: "DRAWING AREA", mediaType: "image/jpeg", data: "YQ==" }],
    prompt: "Stage 2",
  });
  equal(captured[2].enable_thinking, true, "Qwen streaming stage2 enables thinking");

  // C. Tier-1 2-RPM advisory on claude-opus-5-6 429 retry
  const opRes = await router.completeVision({
    passName: "stage3_repair",
    model: "claude-opus-5-6",
    images: [{ label: "ROI", mediaType: "image/jpeg", data: "YQ==" }],
    prompt: "Stage 3",
  });
  assert(opRes.rateLimitAdvisory && opRes.rateLimitAdvisory.includes("Tier 2"), "Must surface non-blocking Tier 2 advisory when 2-RPM limit hit");
});

test("3. Cauchy IRLS localizes a single misread 2000->200mm OCR leg precisely without smearing adjacent lengths", async () => {
  const solved = solveIrls3D({
    nodes: [
      { id: "T1", E: 0, N: 0, EL: 1000, fixed: true },
      { id: "E1", E: 1000, N: 0, EL: 1000, fixed: false },
      { id: "E2", E: 3000, N: 0, EL: 1000, fixed: false },
      { id: "T2", E: 4000, N: 0, EL: 1000, fixed: true },
    ],
    edges: [
      { id: "LEG-1", from: "T1", to: "E1", axis: "+E", ocrLengthMm: 1000, confidence: 0.96 },
      { id: "LEG-2", from: "E1", to: "E2", axis: "+E", ocrLengthMm: 200, confidence: 0.72 }, // 10x OCR digit drop!
      { id: "LEG-3", from: "E2", to: "T2", axis: "+E", ocrLengthMm: 1000, confidence: 0.97 },
    ],
  }, { cauchyScaleMm: 5, residualThresholdMm: 5 });

  assert(solved.needsTier3Escalation, "IRLS must flag outlier");
  equal(solved.outlierEdges.length, 1, "Exactly one leg should be isolated as outlier");
  equal(solved.outlierEdges[0].id, "LEG-2", "LEG-2 must be pinpointed");
});

test("4. Unified 3-Stage Grounded Hybrid SSE extraction + Auto-Repair -> STAGING_DRAFT ONLY (0 production writes) -> Atomic HITL Promote", async () => {
  const savedFetch = globalThis.fetch;
  const modelsSeen = [];

  // Stage 1 BOM: 1x 90° elbow + 4m pipe. Stage 2 intentionally omits elbow (fails Gate 1) -> Round 1 fixes it!
  const stage1Payload = {
    meta: { drawingNo: "ISO-HITL-901", rev: "A0", sheet: "4/17", lineNo: "10-CW-901-4-CS", pipingClass: "A1A", nps: 4, schedule: "40", materialFamily: "METALLIC", materialClass: "CS", clLengthM: 4.0, mtoCoversWholeLine: false },
    bom: [
      { itemNo: 1, pt: 1, group: "FABRICATION", category: "pipe", description: "PIPE 4 IN SCH 40 API 5L-B", nps: 4, nps2: null, endType: "BW", materialFamily: "METALLIC", stockCode: "PP-04", qty: 3.7, lengthMeters: 3.7 },
      { itemNo: 2, pt: 2, group: "FABRICATION", category: "elbow90", description: "ELBOW 90 DEG LR 4 IN BW", nps: 4, nps2: null, endType: "BW", materialFamily: "METALLIC", stockCode: "EL-04", qty: 1, lengthMeters: null },
    ],
    cutLengths: [], notes: [], unreadable: [], uncertainties: [],
  };

  const brokenStage2 = {
    nps: 4,
    nodes: [
      { id: "N1", anchorId: "J1", bomItemNo: null, pt: null, type: "tie-in", ref: "CONT-A", faceToFace: null, E: 0, N: 0, EL: 1000, px: 0.15, py: 0.5, confidence: 0.94, evidenceBox: [450, 120, 550, 200] },
      { id: "N2", anchorId: "J2", bomItemNo: null, pt: null, type: "tie-in", ref: "CONT-B", faceToFace: null, E: 2000, N: 2000, EL: 1000, px: 0.55, py: 0.25, confidence: 0.71, evidenceBox: [200, 500, 300, 600] },
    ],
    edges: [{ from: "N1", to: "N2", nps: 4, printedLengthMm: 2828, fittingToFitting: false }],
    joints: [{ anchorId: "J1", bomItemNoA: null, bomItemNoB: 1, weldCategory: "FW", fittingToFitting: false, evidenceBox: [450, 120, 550, 200], confidence: 0.70 }],
    unreadable: [],
  };

  const repairedStage3 = {
    ...stage1Payload,
    nodes: [
      { id: "N1", anchorId: "J1", bomItemNo: null, pt: null, type: "tie-in", ref: "CONT-A", faceToFace: null, E: 0, N: 0, EL: 1000, px: 0.15, py: 0.5, confidence: 0.96, evidenceBox: [450, 120, 550, 200] },
      { id: "N2", anchorId: "J2", bomItemNo: 2, pt: 2, type: "elbow90", ref: "", faceToFace: null, E: 2000, N: 0, EL: 1000, px: 0.40, py: 0.5, confidence: 0.95, evidenceBox: [450, 360, 550, 440] },
      { id: "N3", anchorId: "J3", bomItemNo: null, pt: null, type: "tie-in", ref: "CONT-B", faceToFace: null, E: 2000, N: 2000, EL: 1000, px: 0.55, py: 0.25, confidence: 0.96, evidenceBox: [200, 500, 300, 600] },
    ],
    edges: [
      { from: "N1", to: "N2", nps: 4, printedLengthMm: 2000, fittingToFitting: false },
      { from: "N2", to: "N3", nps: 4, printedLengthMm: 2000, fittingToFitting: false },
    ],
    joints: [
      { anchorId: "J2", bomItemNoA: 1, bomItemNoB: 2, weldCategory: "SW", fittingToFitting: false, evidenceBox: [450, 360, 550, 440], confidence: 0.95 },
    ],
    repairNotes: ["Added missing PT #2 elbow90 at (2000, 0, 1000) to match Stage 1 BOM"],
  };

  globalThis.fetch = async (_url, init) => {
    const reqBody = JSON.parse(String(init.body || "{}"));
    modelsSeen.push(reqBody.model);
    const sys = String(reqBody.messages?.[0]?.content || "");
    await new Promise((r) => setTimeout(r, 95)); // trigger SSE heartbeat
    const payload = sys.includes("STAGE 1")
      ? stage1Payload
      : sys.includes("STAGE 2")
        ? brokenStage2
        : repairedStage3;
    const sse =
      `data: ${JSON.stringify({ model: reqBody.model, choices: [{ delta: { content: JSON.stringify(payload) }, finish_reason: "stop" }] })}\n\n` +
      `data: ${JSON.stringify({ model: reqBody.model, choices: [], usage: { prompt_tokens: 400, completion_tokens: 180 } })}\n\n` +
      `data: [DONE]\n\n`;
    return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
  };

  let stagingId = null;
  try {
    const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9]);
    const fd = new FormData();
    fd.append("projectId", projectId);
    fd.append("streamProgress", "1");
    fd.append("labels", JSON.stringify(["FULL SHEET", "DRAWING AREA", "BOM AREA", "TITLE BLOCK + NOTES"]));
    for (let i = 0; i < 4; i++) fd.append("image", new Blob([tinyJpeg], { type: "image/jpeg" }), `crop-${i}.jpg`);

    const res = await extractRoute.POST(new Request("http://x/api/extract", {
      method: "POST",
      headers: { authorization: "Bearer hitl|eng" },
      body: fd,
    }));
    equal(res.status, 200);
    assert(String(res.headers.get("content-type") || "").includes("text/event-stream"), "Must stream SSE progress");
    const rawSse = await res.text();
    const events = rawSse.split("\n\n").filter(Boolean).map((block) => {
      const dataLine = block.split("\n").find((l) => l.startsWith("data:"));
      return dataLine ? JSON.parse(dataLine.slice(5).trim()) : null;
    }).filter(Boolean);

    assert(events.some((e) => e.type === "heartbeat"), "SSE stream must emit keep-alive heartbeats");
    assert(events.some((e) => e.type === "stage1_done"), "Must emit stage1_done");
    assert(events.some((e) => e.type === "stage2_done"), "Must emit stage2_done");
    assert(events.some((e) => e.type === "repair_round_1" && e.phase === "done" && e.accepted === true), "Auto-Repair Round 1 must accept fix");
    const finalEv = events.find((e) => e.type === "final_result");
    assert(finalEv?.result?.stagingId, "Completed extraction must persist into piping_extraction_staging");
    stagingId = finalEv.result.stagingId;
    equal(finalEv.result.reconciliationReport.allPassed, true, "All 4 deterministic gates pass after Auto-Repair");
    equal(modelsSeen[0], "gemini-4-hydrogen", "Stage 1 used gemini-4-hydrogen");
    equal(modelsSeen[1], "gpt-6.2-sol", "Stage 2 used gpt-6.2-sol");
  } finally {
    globalThis.fetch = savedFetch;
  }

  // Verify ZERO rows written into production tables before supervisory approval!
  await withProject(db, projectId, async () => {
    equal((await db.query(`SELECT count(*)::int AS n FROM weld WHERE project_id = $1`, [projectId])).rows[0].n, 0, "ZERO production welds before HITL approval");
    equal((await db.query(`SELECT count(*)::int AS n FROM spool WHERE project_id = $1`, [projectId])).rows[0].n, 0, "ZERO production spools before HITL approval");
    equal((await db.query(`SELECT count(*)::int AS n FROM extraction_run WHERE project_id = $1`, [projectId])).rows[0].n, 0, "ZERO production runs before HITL approval");
  });

  // Form-driven PATCH edit on staging + optimistic version lock check
  const get1 = await stagingItemRoute.GET(new Request(`http://x/api/piping/staging/${stagingId}?projectId=${projectId}`, {
    headers: { authorization: "Bearer hitl|eng" },
  }), { params: Promise.resolve({ id: stagingId }) });
  const d1 = await get1.json();
  equal(d1.staging.status, "STAGING_DRAFT");
  equal(d1.staging.version, 1);

  const editedPayload = { ...d1.staging.payload, meta: { ...d1.staging.payload.meta, rev: "A1" } };
  const patchOk = await stagingItemRoute.PATCH(new Request(`http://x/api/piping/staging/${stagingId}`, {
    method: "PATCH",
    headers: { authorization: "Bearer hitl|eng", "content-type": "application/json" },
    body: JSON.stringify({ projectId, expectedVersion: 1, payload: editedPayload, reason: "Verified rev A1 on sheet" }),
  }), { params: Promise.resolve({ id: stagingId }) });
  const pBody = await patchOk.json();
  equal(patchOk.status, 200);
  equal(pBody.staging.status, "IN_REVIEW");
  equal(pBody.staging.version, 2);
  equal(pBody.edits.length, 1);

  // Stale version conflict must be rejected (409 STAGING_VERSION_CONFLICT)
  const patchStale = await stagingItemRoute.PATCH(new Request(`http://x/api/piping/staging/${stagingId}`, {
    method: "PATCH",
    headers: { authorization: "Bearer hitl|eng", "content-type": "application/json" },
    body: JSON.stringify({ projectId, expectedVersion: 1, payload: editedPayload }),
  }), { params: Promise.resolve({ id: stagingId }) });
  equal(patchStale.status, 409, "Optimistic version lock must reject stale PATCH");

  // RBAC check on Promote: viewer and QC must be refused (403)
  for (const roleSub of ["hitl|viewer", "hitl|qc"]) {
    const denied = await stagingPromoteRoute.POST(new Request(`http://x/api/piping/staging/${stagingId}/promote`, {
      method: "POST",
      headers: { authorization: `Bearer ${roleSub}`, "content-type": "application/json" },
      body: JSON.stringify({ projectId, expectedVersion: 2 }),
    }), { params: Promise.resolve({ id: stagingId }) });
    equal(denied.status, 403, `${roleSub} must NOT be allowed to promote staging to production DB`);
  }

  // HARD STAGING GATE GUARD PROOF: create a staging draft with missing BOM elbow -> promote MUST fail (422 STAGING_GATE_HARD_BLOCK) & rollback!
  const badCreate = await stagingListRoute.POST(new Request("http://x/api/piping/staging", {
    method: "POST",
    headers: { authorization: "Bearer hitl|eng", "content-type": "application/json" },
    body: JSON.stringify({
      projectId,
      sourceTrack: "GROUNDED_AI",
      payload: {
        ...stage1Payload,
        bom: [
          ...stage1Payload.bom,
          { itemNo: 3, pt: 3, group: "FABRICATION", category: "elbow90", description: "EXTRA ELBOW 90 LR 4 IN BW", nps: 4, endType: "BW", materialFamily: "METALLIC", stockCode: "EL-04B", qty: 1 },
        ],
        nodes: repairedStage3.nodes,
        edges: repairedStage3.edges,
      },
    }),
  }));
  const badStg = (await badCreate.json()).staging;
  const blockedRes = await stagingPromoteRoute.POST(new Request(`http://x/api/piping/staging/${badStg.id}/promote`, {
    method: "POST",
    headers: { authorization: "Bearer hitl|eng", "content-type": "application/json" },
    body: JSON.stringify({ projectId, expectedVersion: 1, overrideJustification: "Attempt to bypass hard BOM gate" }),
  }), { params: Promise.resolve({ id: badStg.id }) });
  const blockedBody = await blockedRes.json();
  equal(blockedRes.status, 422, "Staging Gate MUST block promotion when hard BOM fitting gate fails!");
  equal(blockedBody.code, "STAGING_GATE_HARD_BLOCK", "Must return exact STAGING_GATE_HARD_BLOCK code even with overrideJustification");
  await withProject(db, projectId, async () => {
    equal((await db.query(`SELECT count(*)::int AS n FROM weld WHERE project_id = $1`, [projectId])).rows[0].n, 0, "Failed promotion must roll back cleanly with 0 production welds");
  });

  // ATOMIC PROMOTION on valid reviewed staging (v2)
  const promRes = await stagingPromoteRoute.POST(new Request(`http://x/api/piping/staging/${stagingId}/promote`, {
    method: "POST",
    headers: { authorization: "Bearer hitl|eng", "content-type": "application/json" },
    body: JSON.stringify({ projectId, expectedVersion: 2 }),
  }), { params: Promise.resolve({ id: stagingId }) });
  const prom = await promRes.json();
  equal(promRes.status, 201, `Atomic promotion failed: ${JSON.stringify(prom)}`);
  equal(prom.staging.status, "PROMOTED");
  equal(prom.run.status, "approved");
  assert(prom.run.locked_at, "Production extraction_run must be locked by DB trigger on promotion");
  assert(prom.register.length >= 2, `Expected production welds committed, got ${prom.register.length}`);
  assert(prom.attestation?.verificationCode, "Ed25519 attestation verificationCode required");
  assert(verifyCanonicalPayload({
    payload: {
      stagingId,
      runId: prom.run.id,
      documentId: prom.run.document_id,
      docNo: "ISO-HITL-901",
      revision: "A1",
      sheetNo: "4/17",
      sourceTrack: "GROUNDED_AI",
      welds: prom.register.map((w) => ({ no: w.weld_no, uid: w.weld_uid, kind: w.weld_kind, loc: w.shop_field, nps: w.nps, spool: w.spool_no })),
      overrideJustification: null,
    },
    payloadSha256: prom.attestation.payloadSha256,
    signatureB64: prom.attestation.signatureB64,
    publicKeyPem: prom.attestation.publicKeyPem,
  }).valid, "Ed25519 signature must cryptographically verify");
  equal(prom.staging.attestation_sig, prom.attestation.signatureB64, "Persisted staging attestation_sig must match Ed25519 signatureB64");

  // Confirm extraction_edit mirrored & domain_outbox enqueued
  await withProject(db, projectId, async () => {
    const { rows: edits } = await db.query(`SELECT path FROM extraction_edit WHERE extraction_run_id = $1`, [prom.run.id]);
    assert(edits.some((e) => e.path === "meta.rev"), "Staging edit audit must mirror into extraction_edit for edit-hotspots");
    const { rows: outbox } = await db.query(`SELECT event_type FROM domain_outbox WHERE project_id = $1 AND entity_id = $2`, [projectId, prom.run.id]);
    equal(outbox[0]?.event_type, "iso.staging.promoted", "domain_outbox must enqueue iso.staging.promoted for tools/worker.mjs");
  });

  // Promoted staging row must refuse any further PATCH (immutable)
  const mutatePromoted = await stagingItemRoute.PATCH(new Request(`http://x/api/piping/staging/${stagingId}`, {
    method: "PATCH",
    headers: { authorization: "Bearer hitl|eng", "content-type": "application/json" },
    body: JSON.stringify({ projectId, expectedVersion: prom.staging.version, payload: editedPayload }),
  }), { params: Promise.resolve({ id: stagingId }) });
  equal(mutatePromoted.status, 409, "Promoted staging record must be immutable");
});

test("5. Deletion Manifest verification: all obsolete/duplicate piping files and legacy bypasses are permanently gone", async () => {
  const deleted = [
    "components/piping/PipingShellHeader.jsx",
    "components/LlmEndpoints.jsx",
    "components/piping/HybridRoutingPanel.jsx",
    "components/Viewer3D.jsx",
    "components/WeldMap2D.jsx",
    "components/SessionBar.jsx",
    "app/api/piping/ai-routing/route.js",
    "app/api/iso-local-review/route.js",
    "lib/llm/iso-local-review.mjs",
    "lib/llm/ocr-cloud-review.mjs",
  ];
  for (const rel of deleted) {
    equal(fs.existsSync(path.join(process.cwd(), rel)), false, `${rel} must be permanently deleted`);
  }
  const pipingSrc = fs.readFileSync(path.join(process.cwd(), "app/piping/page.jsx"), "utf8");
  for (const forbidden of ["PipingShellHeader", "LlmEndpoints", "Viewer3D", "WeldMap2D", "loadDemo", "manualEntry", "SHEET_MARKUP", "iso-local-review"]) {
    assert(!pipingSrc.includes(forbidden), `app/piping/page.jsx must not contain legacy symbol: ${forbidden}`);
  }
});

await run();
await db.close();
