#!/usr/bin/env node
/**
 * Hotfix Verification Suite:
 *   1. AvalAI Router internal SSE streaming (`stream: true`) with simulated chunk delays
 *      (no Abort when chunks flow within idle timeout), automatic fallback to `stream: false`,
 *      per-stage reasoning/token budget (`stage1_bom` low/4096 vs `stage2_geometry`/`stage3_repair`
 *      medium/12288), >=240s MAX_ACCURACY timeout (+ DB persistence in `/project#piping-ai`),
 *      and Circuit Breaker protection against false OPEN on heavy MAX_ACCURACY timeouts + cooldown recovery.
 *   2. `POST /api/extract` live SSE progress stream (`streamProgress=1` / `Accept: text/event-stream`)
 *      emitting stage1_start -> heartbeat -> stage1_done -> stage2_start -> stage2_done ->
 *      reconcile_done -> repair_round_1 -> final_result (with `reconciliationReport`), while
 *      preserving backwards-compatible JSON mode.
 *   3. Petrochemical A3 semantic cropping (`BOM AREA` 58%..100% x 0%..82%, upper-right zoom
 *      62%..100% x 0%..45%, full bottom `TITLE BLOCK` 0%..100% x 76%..100% or two bottom halves)
 *      and strict `redact_logo_only` leaving the bottom technical strip & bottom-left tile untouched.
 */
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getDb } from "../../lib/server/db.mjs";
import { withProject } from "../../lib/db/scope.mjs";
import * as projects from "../../lib/db/repos/projects.mjs";
import { upsertAiRoutingProfile, resolveRuntimeAiRouterConfig } from "../../lib/db/repos/ai-routing.mjs";
import {
  createIranDualRouter,
  ROUTING_MODES,
  DEFAULT_MAX_ACCURACY_TIMEOUT_MS,
  DEFAULT_NORMAL_TIMEOUT_MS,
} from "../../lib/llm/iran-router.mjs";
import { computeSemanticCropDefs } from "../../lib/client/image-prep.mjs";
import { redactOutboundImagesForExternalApi } from "../../lib/piping/title-block-redactor.mjs";
import { test, run, assert, equal, scratchDir } from "./harness.mjs";

const execFileAsync = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

process.env.AUTH_MODE = "dev";
process.env.SESSION_SECRET = "hotfix-avalai-sse-timeout-crop-secret";
process.env.PGLITE_DIR = await scratchDir("hotfix-sse-db-");
process.env.STORAGE_ROOT = await scratchDir("hotfix-sse-store-");
delete process.env.ANTHROPIC_API_KEY;
delete process.env.GEMINI_API_KEY;

const extractRoute = await import("../../app/api/extract/route.js");
const db = await getDb();
const admin = await projects.ensureUser(db, { subject: "hf|admin", displayName: "Piping Lead" });
const proj = await projects.createProject(db, { code: "HFSSE", name: "AvalAI SSE Hotfix Plant", ownerUserId: admin.id });
const projectId = proj.id;

function startHttpMock(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (d) => chunks.push(d));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        handler(req, res, raw ? JSON.parse(raw) : {});
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      resolve({ url: `http://127.0.0.1:${port}/v1`, close: () => new Promise((r) => srv.close(r)) });
    });
  });
}

test("1A. AvalAI router streams SSE chunks with simulated delays without Abort & aggregates exact JSON + usage", async () => {
  const seenBodies = [];
  const sseChunks = [
    '{"meta":{"drawingNo":"AISPC-10-DE-930-PI-ISO-0001",',
    '"lineNo":"6\\"-P-93001-A1A","nps":6},',
    '"bom":[{"pt":1,"description":"PIPE 6\\" SCH40","qty":5.2}],',
    '"notes":["streamed ok"]}',
  ];

  const mock = await startHttpMock(async (req, res, body) => {
    seenBodies.push(body);
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
    });
    // Send SSE comment keep-alive + 4 delayed chunks (~260ms total > 150ms idle window, each gap 65ms < 150ms)
    res.write(": keep-alive\n\n");
    for (const part of sseChunks) {
      await sleep(65);
      res.write(`data: ${JSON.stringify({
        model: body.model,
        choices: [{ index: 0, delta: { content: part }, finish_reason: null }],
      })}\n\n`);
    }
    await sleep(40);
    res.write(`data: ${JSON.stringify({
      model: body.model,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 1200, completion_tokens: 240, prompt_tokens_details: { cached_tokens: 400 } },
    })}\n\n`);
    res.write("data: [DONE]\n\n");
    res.end();
  });

  try {
    const router = createIranDualRouter({
      routingMode: ROUTING_MODES.HYBRID_ONLINE_AVALAI,
      avalaiBaseUrl: mock.url,
      avalaiApiKey: "aa-stream-test-key",
      qualityProfile: "MAX_ACCURACY",
      reasoningEffort: "medium",
      // Total header timeout would have expired if non-streaming, yet idle timeout (160ms) resets on every chunk!
      timeoutMs: 240_000,
      streamIdleTimeoutMs: 160,
      useStreaming: true,
    });

    const out = await router.completeVision({
      model: "gemini-2.5-pro",
      passName: "stage2_geometry",
      maxTokens: 12288,
      images: [{ label: "FULL SHEET", mediaType: "image/jpeg", data: "YQ==" }],
      prompt: "Extract JSON",
    });

    equal(out.streamed, true, "Response consumed via internal SSE streaming");
    equal(out.provider, "avalai");
    equal(out.stopReason, "stop");
    equal(out.usage.input_tokens, 1200);
    equal(out.usage.output_tokens, 240);
    equal(out.usage.cached_tokens, 400);
    equal(seenBodies[0].stream, true);
    equal(seenBodies[0].reasoning_effort, "medium");
    assert(seenBodies[0].max_tokens >= 12288, "stage2_geometry receives >= 12288 tokens");
    assert(out.timeoutMsUsed >= DEFAULT_MAX_ACCURACY_TIMEOUT_MS, "MAX_ACCURACY timeout >= 240000 ms");

    const parsed = JSON.parse(out.text);
    equal(parsed.meta.drawingNo, "AISPC-10-DE-930-PI-ISO-0001");
    equal(parsed.bom[0].qty, 5.2);
  } finally {
    await mock.close();
  }
});

test("1B. AvalAI router falls back cleanly from stream:true to stream:false when upstream rejects streaming, and respects per-stage budget & timeout defaults", async () => {
  const seen = [];
  const mock = await startHttpMock((req, res, body) => {
    seen.push(body);
    if (body.stream === true) {
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { message: "stream is not supported for this model" } }));
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      model: body.model,
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ meta: { drawingNo: "FALLBACK-OK" }, bom: [] }) } }],
      usage: { prompt_tokens: 300, completion_tokens: 60 },
    }));
  });

  try {
    const maxAccRouter = createIranDualRouter({
      routingMode: ROUTING_MODES.HYBRID_ONLINE_AVALAI,
      avalaiBaseUrl: mock.url,
      avalaiApiKey: "aa-fallback-key",
      qualityProfile: "MAX_ACCURACY",
      reasoningEffort: "medium",
    });
    equal(maxAccRouter.getState().timeoutMs, DEFAULT_MAX_ACCURACY_TIMEOUT_MS, "MAX_ACCURACY defaults to 240000ms");

    const balancedRouter = createIranDualRouter({
      routingMode: ROUTING_MODES.HYBRID_ONLINE_AVALAI,
      avalaiBaseUrl: mock.url,
      avalaiApiKey: "aa-fallback-key",
      qualityProfile: "BALANCED",
      reasoningEffort: "low",
    });
    equal(balancedRouter.getState().timeoutMs, DEFAULT_NORMAL_TIMEOUT_MS, "BALANCED defaults to 90000ms");

    const out = await maxAccRouter.completeVision({
      model: "gemini-2.5-pro",
      passName: "stage1_bom",
      maxTokens: 4096,
      images: [{ label: "BOM AREA", mediaType: "image/jpeg", data: "YQ==" }],
      prompt: "Stage 1 BOM",
    });

    equal(seen.length, 2, "First attempted stream:true, then automatically fell back to stream:false");
    equal(seen[0].stream, true);
    equal(seen[1].stream, undefined, "Fallback request omits stream:true");
    equal(seen[1].reasoning_effort, "low", "stage1_bom locks fast low reasoning_effort");
    equal(seen[1].max_tokens, 4096, "stage1_bom locks fast 4096 max_tokens");
    equal(out.streamed, false);
    equal(JSON.parse(out.text).meta.drawingNo, "FALLBACK-OK");
  } finally {
    await mock.close();
  }
});

test("1C. Circuit Breaker does NOT lock OPEN on heavy MAX_ACCURACY timeout, and auto-recovers after short cooldown on 5xx", async () => {
  // Timeout mock: never answers before 200ms idle/header timeout
  const slowMock = await startHttpMock(async (req, res) => {
    await sleep(400);
    if (!res.writableEnded) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    }
  });

  // Flaky 503 -> 200 mock to verify short cooldown recovery
  let flakyHits = 0;
  const flakyMock = await startHttpMock((req, res, body) => {
    flakyHits++;
    if (flakyHits <= 2) {
      res.writeHead(503, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "temporary 503" }));
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      model: body.model,
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ ok: true }) } }],
      usage: { prompt_tokens: 100, completion_tokens: 20 },
    }));
  });

  try {
    const timeoutRouter = createIranDualRouter({
      routingMode: ROUTING_MODES.HYBRID_ONLINE_AVALAI,
      avalaiBaseUrl: slowMock.url,
      avalaiApiKey: "aa-timeout-key",
      qualityProfile: "MAX_ACCURACY",
      circuitBreakerThreshold: 2,
      timeoutMs: 80,
      streamIdleTimeoutMs: 80,
      enforceMinMaxAccuracyTimeout: false,
    });

    // Two consecutive heavy MAX_ACCURACY timeouts must NOT trip breaker OPEN
    for (let i = 0; i < 2; i++) {
      let threw = false;
      try {
        await timeoutRouter.completeVision({
          model: "gemini-2.5-pro",
          passName: "stage2_geometry",
          images: [{ label: "FULL SHEET", mediaType: "image/jpeg", data: "YQ==" }],
          prompt: "test",
        });
      } catch (e) {
        threw = true;
        equal(e.code, "UPSTREAM_TIMEOUT");
      }
      equal(threw, true);
    }
    equal(timeoutRouter.getState().breakerOpen, false, "Heavy MAX_ACCURACY timeouts must NEVER lock AvalAI breaker OPEN");
    equal(timeoutRouter.getState().consecutiveFailures, 0);

    // Consecutive 503s DO open breaker, and short cooldown (1s) lets it auto-recover to CLOSED!
    const flakyRouter = createIranDualRouter({
      routingMode: ROUTING_MODES.HYBRID_ONLINE_AVALAI,
      avalaiBaseUrl: flakyMock.url,
      avalaiApiKey: "aa-flaky-key",
      qualityProfile: "MAX_ACCURACY",
      circuitBreakerThreshold: 2,
      circuitCooldownSec: 1,
    });
    for (let i = 0; i < 2; i++) {
      try {
        await flakyRouter.completeVision({ model: "gemini-2.5-pro", images: [{ label: "FULL", mediaType: "image/jpeg", data: "YQ==" }], prompt: "t" });
      } catch { /* expected 503 */ }
    }
    equal(flakyRouter.getState().breakerOpen, true, "2 consecutive 503s trip breaker OPEN");
    await sleep(1050);
    // After 1s cooldown, breaker enters HALF_OPEN and recovers to CLOSED on success
    const recovered = await flakyRouter.completeVision({ model: "gemini-2.5-pro", images: [{ label: "FULL", mediaType: "image/jpeg", data: "YQ==" }], prompt: "t" });
    equal(JSON.parse(recovered.text).ok, true);
    equal(flakyRouter.getState().breakerOpen, false, "Breaker recovered cleanly to CLOSED after short cooldown");
    equal(flakyRouter.getState().state, "CLOSED");
  } finally {
    await slowMock.close();
    await flakyMock.close();
  }
});

test("1D. Project settings (/project#piping-ai) persist configurable request_timeout_sec (default 240s MAX_ACCURACY, 90s BALANCED)", async () => {
  await withProject(db, projectId, async () => {
    await upsertAiRoutingProfile(db, {
      projectId,
      userId: admin.id,
      patch: {
        routing_mode: "HYBRID_ONLINE_AVALAI",
        quality_profile: "MAX_ACCURACY",
        request_timeout_sec: 300,
        avalaiApiKey: "aa-settings-timeout-key",
      },
    });
    const resolvedMax = await resolveRuntimeAiRouterConfig(db, { projectId });
    equal(resolvedMax.profile.request_timeout_sec, 300);
    equal(resolvedMax.runtime.timeoutMs, 300_000);

    // Switching to BALANCED without explicit timeout switches default cleanly to 90s
    await upsertAiRoutingProfile(db, {
      projectId,
      userId: admin.id,
      patch: { quality_profile: "BALANCED" },
    });
    const resolvedBal = await resolveRuntimeAiRouterConfig(db, { projectId });
    equal(resolvedBal.profile.request_timeout_sec, 90);
    equal(resolvedBal.runtime.timeoutMs, 90_000);

    // Restore MAX_ACCURACY -> defaults back to 240s
    await upsertAiRoutingProfile(db, {
      projectId,
      userId: admin.id,
      patch: {
        quality_profile: "MAX_ACCURACY",
        vision_detail: "high",
        reasoning_effort: "medium",
        auto_repair_rounds: 2,
      },
    });
    const resolvedRestored = await resolveRuntimeAiRouterConfig(db, { projectId });
    equal(resolvedRestored.profile.request_timeout_sec, 240);
    equal(resolvedRestored.runtime.timeoutMs, 240_000);
  });
});

test("2. POST /api/extract streams live SSE stage progress + heartbeats (streamProgress=1) and preserves backwards-compatible JSON mode", async () => {
  const savedFetch = globalThis.fetch;
  const savedHb = process.env.EXTRACT_SSE_HEARTBEAT_MS;
  process.env.EXTRACT_SSE_HEARTBEAT_MS = "60";

  globalThis.fetch = async (url, init = {}) => {
    const reqBody = JSON.parse(String(init.body || "{}"));
    const sys = String(reqBody.messages?.[0]?.content || "");
    // Simulate a brief delay so heartbeat fires at least once during stage processing
    await sleep(110);

    let payload;
    if (sys.includes("STAGE 1")) {
      payload = {
        meta: { drawingNo: "AISPC-10-DE-930-PI-ISO-0001", lineNo: "6\"-P-93001-A1A", rev: "0", sheet: "1/1", pipingClass: "A1A", nps: 6, schedule: "SCH 40", clLengthM: 4.0, materialClass: "CS" },
        bom: [
          { pt: 1, group: "PIPE", category: "pipe", description: "PIPE 6\" SCH 40 API 5L-B", diam: 6, endType: "BW", materialClass: "CS", stockCode: "P001", qty: 3.54 },
          { pt: 2, group: "FITTINGS", category: "elbow90", description: "ELBOW 90 LR BW 6\" A234-WPB", diam: 6, endType: "BW", materialClass: "CS", stockCode: "E002", qty: 1 },
        ],
        cutLengths: [],
        notes: [],
        unreadable: [],
      };
    } else if (sys.includes("STAGE 2")) {
      // Omit elbow #2 on purpose so Stage 3 repair_round_1 fires in SSE stream
      payload = {
        nps: 6,
        nodes: [
          { id: "N1", bomItemNo: null, pt: null, type: "tie-in", ref: "HDR-1", faceToFace: null, E: 0, N: 0, EL: 1000 },
          { id: "N2", bomItemNo: null, pt: null, type: "tie-in", ref: "EQ-1", faceToFace: null, E: 4000, N: 0, EL: 1000 },
        ],
        edges: [{ from: "N1", to: "N2", nps: 6, printedLengthMm: 4000, fittingToFitting: false }],
        unreadable: [],
      };
    } else {
      payload = {
        meta: { drawingNo: "AISPC-10-DE-930-PI-ISO-0001", lineNo: "6\"-P-93001-A1A", rev: "0", sheet: "1/1", pipingClass: "A1A", nps: 6, schedule: "SCH 40", clLengthM: 4.0, materialClass: "CS" },
        nodes: [
          { id: "N1", bomItemNo: null, pt: null, type: "tie-in", ref: "HDR-1", faceToFace: null, E: 0, N: 0, EL: 1000 },
          { id: "N2", bomItemNo: 2, pt: 2, type: "elbow90", ref: "", faceToFace: null, E: 2000, N: 0, EL: 1000 },
          { id: "N3", bomItemNo: null, pt: null, type: "tie-in", ref: "EQ-1", faceToFace: null, E: 2000, N: 2000, EL: 1000 },
        ],
        edges: [
          { from: "N1", to: "N2", nps: 6, printedLengthMm: 2000, fittingToFitting: false },
          { from: "N2", to: "N3", nps: 6, printedLengthMm: 2000, fittingToFitting: false },
        ],
        repairNotes: ["Restored missing 6\" elbow #2"],
      };
    }

    return new Response(JSON.stringify({
      model: reqBody.model,
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify(payload) } }],
      usage: { prompt_tokens: 400, completion_tokens: 150 },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  try {
    const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9]);

    // A. Streaming progress mode (`streamProgress=1` + `Accept: text/event-stream`)
    const fd = new FormData();
    fd.append("projectId", projectId);
    fd.append("mode", "quality_3stage");
    fd.append("streamProgress", "1");
    fd.append("labels", JSON.stringify(["FULL SHEET", "DRAWING AREA", "BOM AREA", "TITLE BLOCK + NOTES"]));
    for (let i = 0; i < 4; i++) fd.append("image", new Blob([tinyJpeg], { type: "image/jpeg" }), `crop-${i}.jpg`);

    const sseRes = await extractRoute.POST(new Request("http://x/api/extract", {
      method: "POST",
      headers: { authorization: "Bearer hf|admin", accept: "text/event-stream" },
      body: fd,
    }));

    equal(sseRes.status, 200);
    assert(String(sseRes.headers.get("content-type") || "").includes("text/event-stream"), "SSE response must have text/event-stream content-type");
    equal(sseRes.headers.get("x-accel-buffering"), "no", "Proxy buffering disabled for live SSE");

    const rawStream = await sseRes.text();
    const events = rawStream
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => JSON.parse(l.slice(5).trim()));

    const types = events.map((e) => e.type);
    assert(types.includes("stage1_start"), "Emits stage1_start");
    assert(types.includes("stage1_done"), "Emits stage1_done");
    assert(types.includes("stage2_start"), "Emits stage2_start");
    assert(types.includes("stage2_done"), "Emits stage2_done");
    assert(types.includes("reconcile_done"), "Emits reconcile_done");
    assert(types.includes("repair_round_1"), "Emits repair_round_1");
    assert(types.includes("heartbeat"), "Emits live heartbeat events to keep browser & Caddy alive");
    assert(types.includes("final_result"), "Emits final_result");

    const s1 = events.find((e) => e.type === "stage1_done");
    equal(s1.bomCount, 2);
    equal(s1.lineNo, "6\"-P-93001-A1A");

    const s2 = events.find((e) => e.type === "stage2_done");
    equal(s2.nodeCount, 2);
    equal(s2.edgeCount, 1);

    const fin = events.find((e) => e.type === "final_result");
    assert(fin.reconciliationReport?.allPassed === true, "final_result includes passing reconciliationReport");
    equal(fin.result.data.nodes.length, 3);
    equal(fin.result.repairRounds.length, 1);

    // B. Backwards-compatible non-streaming JSON mode (no streamProgress, default Accept)
    const fdJson = new FormData();
    fdJson.append("projectId", projectId);
    fdJson.append("mode", "quality_3stage");
    fdJson.append("labels", JSON.stringify(["FULL SHEET", "DRAWING AREA", "BOM AREA", "TITLE BLOCK + NOTES"]));
    for (let i = 0; i < 4; i++) fdJson.append("image", new Blob([tinyJpeg], { type: "image/jpeg" }), `crop-${i}.jpg`);

    const jsonRes = await extractRoute.POST(new Request("http://x/api/extract", {
      method: "POST",
      headers: { authorization: "Bearer hf|admin" },
      body: fdJson,
    }));
    equal(jsonRes.status, 200);
    assert(String(jsonRes.headers.get("content-type") || "").includes("application/json"), "Non-stream request returns standard JSON");
    const jsonBody = await jsonRes.json();
    equal(jsonBody.mode, "quality_grounded_hybrid");
    equal(jsonBody.reconciliationReport.allPassed, true);
  } finally {
    globalThis.fetch = savedFetch;
    if (savedHb === undefined) delete process.env.EXTRACT_SSE_HEARTBEAT_MS;
    else process.env.EXTRACT_SSE_HEARTBEAT_MS = savedHb;
  }
});

test("3. A3 Petrochemical semantic crops cover upper-right BOM + full bottom Title Block strip, and logo-only redaction preserves all technical strip fields", async () => {
  // A. Wide A3 petrochemical sheet (4959 x 3505, e.g. AISPC-10-DE-930-PI-ISO-0001)
  const a3 = computeSemanticCropDefs(4959, 3505);
  const bomMain = a3.find((c) => c.label === "BOM AREA");
  const bomZoom = a3.find((c) => c.label === "BOM AREA (UPPER-RIGHT)");
  const tbLeft = a3.find((c) => c.label === "TITLE BLOCK (BOTTOM-LEFT)");
  const tbRight = a3.find((c) => c.label === "TITLE BLOCK (BOTTOM-RIGHT)");

  assert(bomMain && bomMain.x === 0.58 && Math.abs(bomMain.x + bomMain.w - 1.0) < 1e-6 && bomMain.y === 0 && bomMain.h === 0.82,
    `BOM AREA must cover x: 58%..100%, y: 0%..82%, got ${JSON.stringify(bomMain)}`);
  assert(bomZoom && bomZoom.x === 0.62 && Math.abs(bomZoom.x + bomZoom.w - 1.0) < 1e-6 && bomZoom.y === 0 && bomZoom.h === 0.45,
    `BOM AREA (UPPER-RIGHT) zoom must cover x: 62%..100%, y: 0%..45%, got ${JSON.stringify(bomZoom)}`);
  assert(tbLeft && tbLeft.x === 0 && tbLeft.y === 0.76 && Math.abs(tbLeft.y + tbLeft.h - 1.0) < 1e-6,
    `TITLE BLOCK (BOTTOM-LEFT) must cover left half of y: 76%..100%, got ${JSON.stringify(tbLeft)}`);
  assert(tbRight && tbRight.y === 0.76 && Math.abs(tbRight.x + tbRight.w - 1.0) < 1e-6 && Math.abs(tbRight.y + tbRight.h - 1.0) < 1e-6,
    `TITLE BLOCK (BOTTOM-RIGHT) must cover right half of y: 76%..100%, got ${JSON.stringify(tbRight)}`);
  assert(tbLeft.x + tbLeft.w > tbRight.x, "Bottom-left and bottom-right title halves must overlap so center fields are never cut");

  // B. Standard landscape sheet with detected dense upper-right BOM includes both upper-right zoom and full bottom strip
  const stdDense = computeSemanticCropDefs(2400, 1700, { denseUpperRightBom: true });
  assert(stdDense.some((c) => c.label === "BOM AREA (UPPER-RIGHT)" && c.x === 0.62 && c.h === 0.45), "Dense upper-right BOM triggers crisp zoom");
  const fullStrip = stdDense.find((c) => c.label === "TITLE BLOCK + NOTES");
  assert(fullStrip && fullStrip.x === 0 && fullStrip.w === 1 && fullStrip.y === 0.76 && fullStrip.h === 0.24,
    "Standard landscape TITLE BLOCK covers full bottom strip x: 0%..100%, y: 76%..100%");

  // C. Verify logo-only redaction preserves TITLE BLOCK (BOTTOM-LEFT) 100% untouched and only masks extreme bottom-right logo corner
  const { stdout: whiteImgsJson } = await execFileAsync("python3", ["-I", "-c", `
import io, base64, json
from PIL import Image
def mk(w, h):
    buf = io.BytesIO()
    Image.new("RGB", (w, h), (255, 255, 255)).save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")
print(json.dumps({"full": mk(1000, 700), "stripHalf": mk(1000, 240)}))
`]);
  const imgs = JSON.parse(whiteImgsJson);

  const redacted = await redactOutboundImagesForExternalApi(
    [
      { label: "FULL SHEET", mediaType: "image/png", data: imgs.full },
      { label: "TITLE BLOCK (BOTTOM-LEFT)", mediaType: "image/png", data: imgs.stripHalf },
      { label: "TITLE BLOCK (BOTTOM-RIGHT)", mediaType: "image/png", data: imgs.stripHalf },
    ],
    { redactTitleBlock: true, logoOnly: true, widthPct: 28, heightPct: 22 },
  );

  // Only FULL SHEET and TITLE BLOCK (BOTTOM-RIGHT) are masked (2 tiles); TITLE BLOCK (BOTTOM-LEFT) MUST remain untouched!
  equal(redacted.maskedTileCount, 2, "TITLE BLOCK (BOTTOM-LEFT) must never be masked");
  equal(redacted.images[1].data, imgs.stripHalf, "TITLE BLOCK (BOTTOM-LEFT) bytes remain 100% untouched");

  const { stdout: pxJson } = await execFileAsync("python3", ["-I", "-c", `
import sys, io, base64, json
from PIL import Image
full = Image.open(io.BytesIO(base64.b64decode(sys.argv[1]))).convert("RGB")
tbR = Image.open(io.BytesIO(base64.b64decode(sys.argv[2]))).convert("RGB")
print(json.dumps({
  "fullBottomTechStrip": list(full.getpixel((500, 680))),
  "fullUpperTitleRow": list(full.getpixel((840, 610))),
  "fullLogoCorner": list(full.getpixel((960, 680))),
  "tbRightTechField": list(tbR.getpixel((200, 120))),
  "tbRightUpperRow": list(tbR.getpixel((880, 80))),
  "tbRightLogoCorner": list(tbR.getpixel((960, 220))),
}))
`, redacted.images[0].data, redacted.images[2].data]);

  const px = JSON.parse(pxJson);
  equal(px.fullBottomTechStrip, [255, 255, 255], "Full sheet bottom technical strip remains readable");
  equal(px.fullUpperTitleRow, [255, 255, 255], "Full sheet upper title-block row remains readable");
  equal(px.fullLogoCorner, [0, 0, 0], "Full sheet extreme logo corner is blacked out");
  equal(px.tbRightTechField, [255, 255, 255], "Bottom-right strip technical fields remain readable");
  equal(px.tbRightUpperRow, [255, 255, 255], "Bottom-right strip upper technical fields remain readable");
  equal(px.tbRightLogoCorner, [0, 0, 0], "Bottom-right strip extreme logo corner is blacked out");
});

await run();
await db.close();
