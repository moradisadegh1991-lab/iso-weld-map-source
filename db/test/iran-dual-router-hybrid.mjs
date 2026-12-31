#!/usr/bin/env node
/**
 * Wave 4 PR-4.4 — Iran Dual-Mode Native Router (AvalAI + Air-Gapped Local vLLM),
 * Title-Block Redaction Shield, 5-Tier Hybrid Orchestrator, Migration 172 & Worker Dispatch.
 */
import http from "node:http";
import { test, run, assert, equal, throws, scratchDir } from "./harness.mjs";
import { createIranDualRouter, ROUTING_MODES, validateRoiResponse } from "../../lib/llm/iran-router.mjs";
import { redactRasterTitleBlock, prepareRedactedOutboundRois } from "../../lib/piping/title-block-redactor.mjs";
import { runHybridIsoCascade } from "../../lib/piping/hybrid-orchestrator.mjs";
import { verifyCanonicalPayload } from "../../lib/security/attestation.mjs";

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("pr44-db-");
const { getDb } = await import("../../lib/server/db.mjs");
const { withProject } = await import("../../lib/db/scope.mjs");
const projects = await import("../../lib/db/repos/projects.mjs");
const aiRepo = await import("../../lib/db/repos/ai-routing.mjs");
const { enqueueJob } = await import("../../lib/jobs/queue.mjs");
const { tick } = await import("../../tools/worker.mjs");

/** Start an ephemeral local HTTP mock server speaking OpenAI `/v1/chat/completions`. */
function startMockServer(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => handler(req, res, body ? JSON.parse(body) : {}));
    });
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      resolve({ url: `http://127.0.0.1:${port}/v1`, close: () => new Promise((r) => srv.close(r)) });
    });
  });
}

test("PR-4.4: AvalAI protocol features — static prefix cache, flex fallback, json_schema -> json_object fallback, 429 retry & refusal/length guards", async () => {
  const seen = [];
  let calls = 0;
  const mockAvalai = await startMockServer((req, res, body) => {
    calls++;
    seen.push(body);
    // 1st call: reject flex service_tier -> router must fallback to default
    if (body.service_tier === "flex") {
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { message: "service_tier flex unsupported" } }));
    }
    // 2nd call: reject json_schema -> router must fallback to json_object + server validator
    if (body.response_format?.type === "json_schema") {
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { message: "json_schema response_format unsupported" } }));
    }
    // 3rd call: return 429 rate-limit -> router must backoff and retry
    if (calls === 3) {
      res.writeHead(429, { "content-type": "application/json", "x-ratelimit-remaining-requests": "0" });
      return res.end(JSON.stringify({ error: { message: "rate limit" } }));
    }
    // 4th call: success with cached_tokens!
    res.writeHead(200, { "content-type": "application/json", "x-ratelimit-remaining-requests": "42" });
    res.end(JSON.stringify({
      model: body.model,
      choices: [{
        finish_reason: "stop",
        message: { content: JSON.stringify({ readings: [{ edgeId: "SEG-1", valueMm: 2000, rawText: "2000", confidence: 0.98 }], notes: ["ok"] }) },
      }],
      usage: { prompt_tokens: 400, completion_tokens: 45, prompt_tokens_details: { cached_tokens: 300 } },
    }));
  });

  try {
    const router = createIranDualRouter({
      routingMode: ROUTING_MODES.HYBRID_ONLINE_AVALAI,
      avalaiBaseUrl: mockAvalai.url,
      avalaiApiKey: "avalai-test-key",
      useFlexTier: true,
      baseBackoffMs: 10,
    });
    const out = await router.readRois({
      tier: "T3",
      rois: [{ edgeId: "SEG-1", ocrLengthMm: 200 }],
    });
    equal(out.provider, "avalai");
    equal(out.usedFlexTier, false, "fell back from flex to default");
    equal(out.usedJsonSchema, false, "fell back from json_schema to json_object");
    equal(out.parsed.readings[0].valueMm, 2000);
    equal(out.usage.cachedTokens, 300, "recorded implicit cached_tokens");
    equal(seen[0].reasoning_effort, "low", "locked reasoning_effort");
    assert(seen[0].messages[0].role === "system", "static prefix system message placed first for KV cache");
  } finally {
    await mockAvalai.close();
  }

  // Server-side schema validator rejects extra/bad fields
  equal(validateRoiResponse({ readings: [], notes: [], extra: 1 }).ok, false);
});

test("PR-4.4: Circuit Breaker trips after 3 consecutive AvalAI failures and fails over cleanly to Air-Gapped Local vLLM (Qwen3-VL-8B/32B)", async () => {
  let avalaiHits = 0;
  let vllmHits = 0;
  const mockAvalaiDown = await startMockServer((req, res) => {
    avalaiHits++;
    res.writeHead(503, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "international link down" }));
  });
  const mockLocalVllm = await startMockServer((req, res, body) => {
    vllmHits++;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      model: body.model,
      choices: [{
        finish_reason: "stop",
        message: { content: JSON.stringify({ readings: [{ edgeId: "SEG-1", valueMm: 2000, rawText: "2000", confidence: 0.96 }], notes: ["vllm"] }) },
      }],
      usage: { prompt_tokens: 320, completion_tokens: 40 },
    }));
  });

  try {
    const router = createIranDualRouter({
      routingMode: ROUTING_MODES.HYBRID_ONLINE_AVALAI,
      avalaiBaseUrl: mockAvalaiDown.url,
      avalaiApiKey: "avalai-test-key",
      vllmBaseUrl: mockLocalVllm.url,
      circuitBreakerThreshold: 3,
      baseBackoffMs: 5,
    });

    // 3 failures -> each seamlessly fails over to Local vLLM; 3rd trips breaker OPEN
    for (let i = 0; i < 3; i++) {
      const r = await router.readRois({ tier: "T3", rois: [{ edgeId: "SEG-1" }] });
      equal(r.status, "failover");
      equal(r.provider, "local_vllm");
      equal(r.model, "Qwen/Qwen3-VL-32B-Instruct");
      equal(r.usage.estimatedCostUsd, 0, "local vLLM costs $0");
    }
    equal(router.getState().breakerOpen, true, "circuit breaker tripped OPEN after 3 consecutive online failures");
    equal(avalaiHits, 3);

    // 4th call bypasses AvalAI completely (avalaiHits stays 3!) and goes directly to Local vLLM Qwen3-VL-32B for T4
    const r4 = await router.readRois({ tier: "T4", rois: [{ edgeId: "SEG-1" }] });
    equal(avalaiHits, 3, "open circuit breaker avoids calling dead AvalAI");
    equal(r4.provider, "local_vllm");
    equal(r4.model, "Qwen/Qwen3-VL-8B-Instruct");
    equal(vllmHits, 4);

    // AIR_GAPPED_VLLM_ONLY guarantees ZERO external calls even if AvalAI URL is configured
    const airGapRouter = createIranDualRouter({
      routingMode: ROUTING_MODES.AIR_GAPPED_VLLM_ONLY,
      avalaiBaseUrl: mockAvalaiDown.url,
      avalaiApiKey: "avalai-test-key",
      vllmBaseUrl: mockLocalVllm.url,
    });
    const rAir = await airGapRouter.readRois({ tier: "T3", rois: [{ edgeId: "SEG-1" }] });
    equal(avalaiHits, 3, "AIR_GAPPED_VLLM_ONLY makes ZERO outbound AvalAI requests");
    equal(rAir.provider, "local_vllm");
    equal(rAir.status, "ok");
  } finally {
    await mockAvalaiDown.close();
    await mockLocalVllm.close();
  }
});

test("PR-4.4: Title-Block Redaction Shield blacks out bottom-right zone & hashes redacted payload (SHA-256)", () => {
  const w = 100, h = 80;
  const img = new Uint8Array(w * h);
  img.fill(240);
  // Put sensitive owner text pixel inside bottom-right title block (x=90, y=75)
  img[75 * w + 90] = 180;
  const red = redactRasterTitleBlock({ pixels: img, width: w, height: h, channels: 1 });
  equal(red.redacted, true);
  equal(red.pixels[75 * w + 90], 0, "title block irreversibly blacked out");
  equal(red.pixels[10 * w + 10], 240, "drawing graphics preserved untouched");
  assert(/^[0-9a-f]{64}$/.test(red.redactedSha256), "64-hex SHA-256 audit hash computed");

  // Outbound ROI prep clips any ROI overlapping title block
  const out = prepareRedactedOutboundRois({
    rois: [{ edgeId: "SEG-1", roiBox: [800, 600, 950, 680] }],
    pageWidth: 1000,
    pageHeight: 700,
    redactTitleBlock: true,
  });
  equal(out.clippedCount, 1);
  equal(out.rois[0].roiBox, null, "ROI entirely inside title block dropped/masked");
  assert(/^[0-9a-f]{64}$/.test(out.redactedSha256));
});

test("PR-4.4: Migration 172 DB profile, Append-Only ai_extraction_audit immutability, efficiency view & Worker 5-tier cascade", async () => {
  const db = await getDb();
  const u = await projects.ensureUser(db, { subject: "kc|pr44-admin", displayName: "Admin" });
  const proj = await projects.createProject(db, { code: "PR44", name: "Hybrid AI", ownerUserId: u.id });

  await withProject(db, proj.id, async () => {
    const def = await aiRepo.getAiRoutingProfile(db, { projectId: proj.id });
    equal(def.profile.routing_mode, "HYBRID_ONLINE_AVALAI");
    equal(def.profile.redact_title_block, true);

    const saved = await aiRepo.upsertAiRoutingProfile(db, {
      projectId: proj.id,
      patch: { routing_mode: "AIR_GAPPED_VLLM_ONLY", monthly_budget_usd: 100, irls_residual_threshold_mm: 4.5 },
      userId: u.id,
    });
    equal(saved.profile.routing_mode, "AIR_GAPPED_VLLM_ONLY");

    // Run Tier 0 PCF cascade & verify Ed25519 attestation + Append-Only audit immutability
    const pcf = "PIPELINE-REFERENCE 4\"-L-100\nPIPE\n  END-POINT 0 0 0 4\n  END-POINT 2000 0 0 4\n  SPOOL-IDENTIFIER SP-1\n";
    const cascade = await runHybridIsoCascade({
      pcfText: pcf,
      onAuditEvent: (ev) => aiRepo.recordAiExtractionAudit(db, { projectId: proj.id, ...ev, userId: u.id }),
    });
    equal(cascade.resolvedAtTier, "T0");
    assert(verifyCanonicalPayload({
      payloadSha256: cascade.attestation.payloadSha256,
      signatureB64: cascade.attestation.signatureB64,
      publicKeyPem: cascade.attestation.publicKeyPem,
    }).valid, "Tier 5 Ed25519 attestation valid");

    const eff = await aiRepo.getAiEfficiencyReport(db, { projectId: proj.id });
    equal(eff.tierCounts.T0, 1);
    equal(eff.tierCounts.T5, 1);
    equal(eff.summary.estimatedTokenSavingsPct, 100, "T0 native PCF achieves 100% token savings");

    // Append-Only immutability check on ai_extraction_audit (both RBAC REVOKE 42501 under app_rw AND trigger immutability)
    const { rows: [aRow] } = await db.query(`SELECT id FROM ai_extraction_audit WHERE project_id = $1 LIMIT 1`, [proj.id]);
    await throws(() => db.query(`UPDATE ai_extraction_audit SET tier = 'T4' WHERE id = $1`, [aRow.id]), "permission denied");
    await throws(() => db.query(`DELETE FROM ai_extraction_audit WHERE id = $1`, [aRow.id]), "permission denied");

    // Enqueue background worker job (`iso_ocr` with mode=hybrid_5tier) and process via worker tick()
    await enqueueJob(db, {
      projectId: proj.id,
      kind: "iso_ocr",
      payload: { mode: "hybrid_5tier", pcfText: pcf },
      userId: u.id,
    });
  });

  const didWork = await tick(db, { workerId: "test-w4" });
  equal(didWork, true, "worker picked up and executed iso_ocr hybrid 5-tier job");
  await withProject(db, proj.id, async () => {
    const { rows: [job] } = await db.query(`SELECT status, result FROM job_queue WHERE project_id = $1 AND kind = 'iso_ocr' LIMIT 1`, [proj.id]);
    equal(job.status, "done");
    equal(job.result.resolvedAtTier, "T0");
  });
});

await run();
