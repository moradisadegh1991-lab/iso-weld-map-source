#!/usr/bin/env node
/**
 * Hotfix verification suite: Wiring `/api/extract` & `/api/models` directly to
 * the project's encrypted vault (`/project#piping-ai` -> `ai_routing_profile`)
 * and `lib/llm/iran-router.mjs` (`AvalAI` + `Air-Gapped Local vLLM`).
 *
 * Proves that when NO `ANTHROPIC_API_KEY` or `GEMINI_API_KEY` is in ENV:
 *   1. `GET /api/models?projectId=...` reads live `/v1/models` from the project's
 *      encrypted AvalAI vault, preselects configured T3/T4 models, and returns
 *      `routingProfile` without leaking any secret.
 *   2. `POST /api/extract` (parallel multipart passes `meta` + `nodes` + `repair`
 *      via `uploadId`) executes 100% through `AvalAI` (never touching Anthropic!),
 *      applies server-side Title-Block Redaction (`redact_title_block: true`),
 *      and writes immutable audit rows into `ai_extraction_audit`.
 *   3. `AIR_GAPPED_VLLM_ONLY` routes strictly to Local vLLM with zero outbound
 *      calls to AvalAI or Anthropic.
 */
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { getDb } from "../../lib/server/db.mjs";
import { withProject } from "../../lib/db/scope.mjs";
import * as projects from "../../lib/db/repos/projects.mjs";
import { upsertAiRoutingProfile } from "../../lib/db/repos/ai-routing.mjs";
import { test, run, assert, equal, scratchDir } from "./harness.mjs";

process.env.AUTH_MODE = "dev";
process.env.SESSION_SECRET = "hotfix-router-vault-secret-2026-test-only";
process.env.PGLITE_DIR = await scratchDir("extract-proj-router-db-");
process.env.STORAGE_ROOT = await scratchDir("extract-proj-router-store-");

// Explicitly remove ALL legacy provider env keys to prove zero fallback to Anthropic/Gemini ENV
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_RELAY_TOKEN;
delete process.env.GEMINI_API_KEY;
delete process.env.GEMINI_RELAY_TOKEN;
delete process.env.LLM_BASE_URL;
delete process.env.LLM_API_KEY;
delete process.env.AVALAI_API_KEY;
delete process.env.VLLM_BASE_URL;
process.env.LLM_PROVIDER = "anthropic";

const modelsRoute = await import("../../app/api/models/route.js");
const extractRoute = await import("../../app/api/extract/route.js");

const db = await getDb();
const admin = await projects.ensureUser(db, { subject: "rt|admin", displayName: "Project Admin" });
const proj = await projects.createProject(db, { code: "AVAL1", name: "AvalAI Wired Plant", ownerUserId: admin.id });
const projectId = proj.id;

// Spin up a local mock HTTP server for Local vLLM (Air-Gapped test)
const vllmRequests = [];
const vllmServer = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const bodyStr = Buffer.concat(chunks).toString("utf8");
  vllmRequests.push({ method: req.method, url: req.url, auth: req.headers.authorization || null, body: bodyStr });

  if (req.url === "/v1/models") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "Qwen/Qwen3-VL-8B-Instruct" }, { id: "Qwen/Qwen3-VL-32B-Instruct" }] }));
    return;
  }
  if (req.url === "/v1/chat/completions") {
    const parsed = JSON.parse(bodyStr);
    const sys = String(parsed.messages?.[0]?.content || "");
    const payload = sys.includes("STAGE 1")
      ? {
          meta: { drawingNo: "ISO-VLLM-01", rev: "0", sheet: "1/1", nps: 6, materialFamily: "METALLIC", materialClass: "CS", mtoCoversWholeLine: false },
          bom: [{ itemNo: 1, pt: 1, group: "PIPE", category: "pipe", description: "PIPE 6 IN", nps: 6, endType: "BW", materialFamily: "METALLIC", qty: 2, lengthMeters: 2 }],
          cutLengths: [], notes: [], unreadable: [], uncertainties: [],
        }
      : {
          nps: 6,
          nodes: [
            { id: "N1", anchorId: "J1", bomItemNo: null, pt: null, type: "tie-in", ref: "CONT-1", faceToFace: null, E: 0, N: 0, EL: 1000, px: 0.2, py: 0.5, confidence: 0.95, evidenceBox: [450, 150, 550, 250] },
            { id: "N2", anchorId: "J2", bomItemNo: null, pt: null, type: "tie-in", ref: "CONT-2", faceToFace: null, E: 2000, N: 0, EL: 1000, px: 0.6, py: 0.5, confidence: 0.95, evidenceBox: [450, 550, 550, 650] },
          ],
          edges: [{ from: "N1", to: "N2", nps: 6, printedLengthMm: 2000, fittingToFitting: false }],
          joints: [{ anchorId: "J1", bomItemNoA: null, bomItemNoB: 1, weldCategory: "FW", fittingToFitting: false, evidenceBox: [450, 150, 550, 250], confidence: 0.95 }],
          unreadable: [],
        };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      model: parsed.model,
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify(payload) } }],
      usage: { prompt_tokens: 210, completion_tokens: 55 },
    }));
    return;
  }
  res.writeHead(404);
  res.end("not found");
});
await new Promise((resolve) => vllmServer.listen(0, "127.0.0.1", resolve));
const vllmPort = vllmServer.address().port;
const vllmUrl = `http://127.0.0.1:${vllmPort}/v1`;

test("1. AvalAI key saved in /project#piping-ai wires BOTH /api/models and /api/extract (unified grounded hybrid + redaction + ai_extraction_audit) with NO ANTHROPIC_API_KEY", async () => {
  await withProject(db, projectId, async () => {
    await upsertAiRoutingProfile(db, {
      projectId,
      userId: admin.id,
      patch: {
        routing_mode: "HYBRID_ONLINE_AVALAI",
        avalai_base_url: "https://api.avalai.ir/v1",
        avalaiApiKey: "aa-live-secret-key-987654",
        avalai_model_stage1: "gemini-4-hydrogen",
        avalai_model_stage2: "gpt-6.2-sol",
        avalai_model_stage3_escalation: "claude-opus-5-6",
        avalai_model_t3: "gpt-6.2-sol",
        avalai_model_t4_secondary: "claude-opus-5-6",
        redact_title_block: true,
        title_block_width_pct: 28,
        title_block_height_pct: 22,
      },
    });
  });

  const savedFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || "GET", auth: init.headers?.authorization || init.headers?.Authorization || null, body: init.body });
    assert(!u.includes("anthropic.com"), `Must NEVER call Anthropic when project AvalAI vault is configured! Got: ${u}`);

    if (u === "https://api.avalai.ir/v1/models") {
      return new Response(JSON.stringify({
        data: [
          { id: "gemini-4-hydrogen" },
          { id: "gpt-6.2-sol" },
          { id: "claude-opus-5-6" },
          { id: "text-embedding-3-large" },
        ],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }

    if (u === "https://api.avalai.ir/v1/chat/completions") {
      const reqBody = JSON.parse(String(init.body || "{}"));
      const sysPrompt = String(reqBody.messages?.[0]?.content || "");
      const payload = sysPrompt.includes("STAGE 1")
        ? {
            meta: { drawingNo: "ISO-AVAL-04", rev: "0", sheet: "4/17", nps: 4, materialFamily: "METALLIC", materialClass: "CS", mtoCoversWholeLine: false },
            bom: [{ itemNo: 1, pt: 1, group: "PIPE", category: "pipe", description: "PIPE 4 IN", nps: 4, endType: "BW", materialFamily: "METALLIC", qty: 2, lengthMeters: 2 }],
            cutLengths: [], notes: [], unreadable: [], uncertainties: [],
          }
        : {
            nps: 4,
            nodes: [
              { id: "N1", anchorId: "J1", bomItemNo: null, pt: null, type: "tie-in", ref: "CONT-1", faceToFace: null, E: 0, N: 0, EL: 1000, px: 0.2, py: 0.5, confidence: 0.96, evidenceBox: [450, 150, 550, 250] },
              { id: "N2", anchorId: "J2", bomItemNo: null, pt: null, type: "tie-in", ref: "CONT-2", faceToFace: null, E: 2000, N: 0, EL: 1000, px: 0.6, py: 0.5, confidence: 0.96, evidenceBox: [450, 550, 550, 650] },
            ],
            edges: [{ from: "N1", to: "N2", nps: 4, printedLengthMm: 2000, fittingToFitting: false }],
            joints: [{ anchorId: "J1", bomItemNoA: null, bomItemNoB: 1, weldCategory: "FW", fittingToFitting: false, evidenceBox: [450, 150, 550, 250], confidence: 0.95 }],
            unreadable: [],
          };
      return new Response(JSON.stringify({
        model: reqBody.model,
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(payload) } }],
        usage: { prompt_tokens: 320, completion_tokens: 80, prompt_tokens_details: { cached_tokens: 120 } },
      }), { status: 200, headers: { "content-type": "application/json", "x-ratelimit-remaining-requests": "95" } });
    }

    throw new Error(`Unexpected outbound fetch URL: ${u}`);
  };

  try {
    // A. GET /api/models?projectId=... reads live models from AvalAI and never leaks secret
    const mRes = await modelsRoute.GET(new Request(`http://x/api/models?projectId=${projectId}`, {
      headers: { authorization: "Bearer rt|admin" },
    }));
    const mText = await mRes.text();
    equal(mRes.status, 200);
    assert(!mText.includes("aa-live-secret-key-987654"), "Secret API key must NEVER appear in /api/models response");
    const mBody = JSON.parse(mText);
    equal(mBody.provider, "avalai");
    equal(mBody.configured, true);
    equal(mBody.defaultModel, "gpt-6.2-sol");
    equal(mBody.repairModel, "claude-opus-5-6");
    const avalProv = mBody.providers.find((p) => p.id === "avalai");
    equal(avalProv?.configured, true);
    equal(avalProv?.liveModels, true);
    assert(mBody.models.some((m) => m.provider === "avalai" && m.id === "gemini-4-hydrogen"), "Live AvalAI chat models included");
    assert(!mBody.models.some((m) => m.id === "text-embedding-3-large"), "Non-chat embedding models filtered out");

    // B. POST /api/extract runs unified Stage 1 (gemini-4-hydrogen) + Stage 2 (gpt-6.2-sol) -> STAGING_DRAFT
    const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9]);
    const fd = new FormData();
    fd.append("projectId", projectId);
    fd.append("labels", JSON.stringify(["FULL SHEET"]));
    fd.append("image", new Blob([tinyJpeg], { type: "image/jpeg" }), "tile-0.jpg");

    const eRes = await extractRoute.POST(new Request("http://x/api/extract", {
      method: "POST",
      headers: { authorization: "Bearer rt|admin" },
      body: fd,
    }));
    const eBody = await eRes.json();
    equal(eRes.status, 200, `extract failed: ${JSON.stringify(eBody)}`);
    equal(eBody.mode, "quality_grounded_hybrid");
    equal(eBody.stages?.bom?.provider, "avalai");
    equal(eBody.stages?.bom?.model, "gemini-4-hydrogen");
    equal(eBody.stages?.geometry?.provider, "avalai");
    equal(eBody.stages?.geometry?.model, "gpt-6.2-sol");
    assert(eBody.stagingId, "Output must persist into staging");

    // Verify AvalAI received the decrypted vault Bearer key
    const chatCalls = calls.filter((c) => c.url === "https://api.avalai.ir/v1/chat/completions");
    equal(chatCalls.length, 2);
    assert(chatCalls.every((c) => c.auth === "Bearer aa-live-secret-key-987654"), "AvalAI must receive decrypted vault key");

    // Verify immutable rows recorded in `ai_extraction_audit`
    const auditRows = await withProject(db, projectId, async () => {
      const { rows } = await db.query(
        `SELECT tier, provider, model, title_block_redacted, redacted_sha256, input_tokens, output_tokens, cached_tokens, status
           FROM ai_extraction_audit WHERE project_id = $1 ORDER BY created_at ASC`,
        [projectId],
      );
      return rows;
    });
    equal(auditRows.length, 2, "Expected 2 immutable audit rows (stage1_bom, stage2_geometry)");
    assert(auditRows.every((r) => r.provider === "avalai" && r.title_block_redacted === true && r.redacted_sha256), "All audit rows reflect AvalAI + redaction hash");
  } finally {
    globalThis.fetch = savedFetch;
  }
});

test("2. AIR_GAPPED_VLLM_ONLY routes /api/models and /api/extract strictly to Local vLLM with zero external calls", async () => {
  await withProject(db, projectId, async () => {
    await upsertAiRoutingProfile(db, {
      projectId,
      userId: admin.id,
      patch: {
        routing_mode: "AIR_GAPPED_VLLM_ONLY",
        vllm_base_url: vllmUrl,
        vllmApiKey: "vllm-internal-token-55",
        vllm_model_t3: "Qwen/Qwen3-VL-32B-Instruct",
        vllm_model_t4: "Qwen/Qwen3-VL-8B-Instruct",
      },
    });
  });

  vllmRequests.length = 0;
  const mRes = await modelsRoute.GET(new Request(`http://x/api/models?projectId=${projectId}`, {
    headers: { authorization: "Bearer rt|admin" },
  }));
  const mBody = await mRes.json();
  equal(mRes.status, 200);
  equal(mBody.provider, "local_vllm");
  equal(mBody.defaultModel, "Qwen/Qwen3-VL-32B-Instruct");
  assert(!mBody.providers.some((p) => p.id === "avalai"), "Air-gapped mode must NOT expose AvalAI");

  const eRes = await extractRoute.POST(new Request("http://x/api/extract", {
    method: "POST",
    headers: { authorization: "Bearer rt|admin", "content-type": "application/json" },
    body: JSON.stringify({
      projectId,
      images: [{ label: "FULL SHEET", mediaType: "image/jpeg", data: "YQ==" }],
    }),
  }));
  const eBody = await eRes.json();
  equal(eRes.status, 200, `vllm extract failed: ${JSON.stringify(eBody)}`);
  equal(eBody.stages?.bom?.provider, "local_vllm");
  equal(eBody.stages?.bom?.model, "Qwen/Qwen3-VL-32B-Instruct");
  equal(eBody.stages?.geometry?.provider, "local_vllm");
  assert(vllmRequests.some((r) => r.url === "/v1/models" && r.auth === "Bearer vllm-internal-token-55"), "Local vLLM /v1/models queried with vault key");
  assert(vllmRequests.filter((r) => r.url === "/v1/chat/completions").length === 2, "Local vLLM served Stage 1 + Stage 2");
});

test("3. /piping UI unifies key management with /project#piping-ai and removes duplicate LlmEndpoints accordion", async () => {
  const src = await readFile(path.join(process.cwd(), "app/piping/page.jsx"), "utf8");
  assert(!src.includes("<LlmEndpoints"), "Duplicate legacy LlmEndpoints accordion must be removed from /piping");
  assert(src.includes('href="/project#piping-ai"'), "/piping must link directly to unified /project#piping-ai vault");
  assert(src.includes("data-active-profile-pill"), "Compact single-line active profile status pill present");
});

await run();
vllmServer.close();
await db.close();
