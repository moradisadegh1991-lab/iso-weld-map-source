#!/usr/bin/env node
/**
 * Wave 4 PR-4.6 & PR-4.7 E2E — Project Piping & AI Settings Center (AES-256-GCM Vault, SSRF Guard,
 * Zero Secret Leakage, RBAC, Append-Only Audit, Live Diagnostics) & Unified Piping Workbench i18n/Routing.
 */
import http from "node:http";
import { test, run, assert, equal, throws, scratchDir } from "./harness.mjs";
import { encryptSecret, decryptSecret, maskSecret, validateServiceUrl } from "../../lib/security/secret-vault.mjs";
import { createIranDualRouter } from "../../lib/llm/iran-router.mjs";
import { translate } from "../../lib/i18n/index.mjs";

const TEST_VAULT_KEY = "epc-test-vault-master-key-32-chars-minimum-2026";
process.env.AUTH_MODE = "dev";
process.env.APP_ENCRYPTION_KEY = TEST_VAULT_KEY;
process.env.PGLITE_DIR = await scratchDir("pr46-e2e-db-");

const { getDb } = await import("../../lib/server/db.mjs");
const { withProject } = await import("../../lib/db/scope.mjs");
const projects = await import("../../lib/db/repos/projects.mjs");
const aiRepo = await import("../../lib/db/repos/ai-routing.mjs");
const settingsRoute = await import("../../app/api/settings/piping-ai/route.js");
const testRoute = await import("../../app/api/settings/piping-ai/test/route.js");

function startMockOpenAiServer(models = ["Qwen/Qwen3-VL-8B-Instruct", "Qwen/Qwen3-VL-32B-Instruct"]) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      if (req.url?.endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ data: models.map((id) => ({ id })) }));
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        model: models[0],
        choices: [{
          finish_reason: "stop",
          message: { content: JSON.stringify({ readings: [{ edgeId: "SEG-1", valueMm: 2000, rawText: "2000", confidence: 0.96 }], notes: ["ok"] }) },
        }],
        usage: { prompt_tokens: 120, completion_tokens: 30 },
      }));
    });
    srv.listen(0, "127.0.0.1", () => {
      resolve({ url: `http://127.0.0.1:${srv.address().port}/v1`, close: () => new Promise((r) => srv.close(r)) });
    });
  });
}

const mkReq = (url, { method = "GET", as = "kc|pr46-admin", body } = {}) => new Request(url, {
  method,
  headers: { authorization: `Bearer ${as}`, "content-type": "application/json" },
  body: body !== undefined ? JSON.stringify(body) : undefined,
});

test("PR-4.6 Security: AES-256-GCM vault seals with row-bound AAD, masks safely & SSRF guard blocks metadata IPs", () => {
  const secret = "aa-live-SUPER-SECRET-TOKEN-a9f2";
  const sealed = encryptSecret(secret, { aad: "proj1:avalai" });
  assert(sealed.startsWith("v1.") && !sealed.includes("SUPER-SECRET"), "ciphertext does not leak plaintext");
  equal(decryptSecret(sealed, { aad: "proj1:avalai" }), secret);
  equal(maskSecret(secret), "••••••a9f2");
  // Row-bound AAD mismatch must fail closed
  let errCode = null;
  try { decryptSecret(sealed, { aad: "proj2:avalai" }); } catch (e) { errCode = e.code; }
  equal(errCode, "SECRET_UNREADABLE", "cross-project AAD tamper rejected");

  // SSRF validation
  assert(validateServiceUrl("http://169.254.169.254/latest/meta-data", { allowInternal: true }).error, "blocks AWS metadata IP");
  assert(validateServiceUrl("http://metadata.google.internal/computeMetadata/v1", { allowInternal: true }).error, "blocks GCP metadata");
  assert(validateServiceUrl("ftp://evil.example/v1", { allowInternal: false }).error, "blocks non-http scheme");
  assert(validateServiceUrl("https://user:pass@api.avalai.ir/v1", { allowInternal: false }).error, "blocks credentials in URL");
  assert(validateServiceUrl("http://api.avalai.ir/v1", { allowInternal: false }).error, "external URL requires https");
  equal(validateServiceUrl("https://api.avalai.ir/v1/", { allowInternal: false }).url, "https://api.avalai.ir/v1");
  equal(validateServiceUrl("http://10.0.0.20:8000/v1/", { allowInternal: true }).url, "http://10.0.0.20:8000/v1", "allows internal LAN vLLM");
});

test("PR-4.6 API + RBAC + Zero Leakage + Audit Log + Live Diagnostics + Router DB->ENV Precedence", async () => {
  const db = await getDb();
  const admin = await projects.ensureUser(db, { subject: "kc|pr46-admin", displayName: "Admin User" });
  const viewer = await projects.ensureUser(db, { subject: "kc|pr46-viewer", displayName: "Viewer User" });
  const proj = await projects.createProject(db, { code: "PR46", name: "Settings Center", ownerUserId: admin.id });
  await projects.addMember(db, { projectId: proj.id, userId: viewer.id, role: "viewer" });

  const mockAvalai = await startMockOpenAiServer(["gemini-2.5-flash", "gpt-4.1-mini"]);
  const mockVllm = await startMockOpenAiServer(["Qwen/Qwen3-VL-8B-Instruct", "Qwen/Qwen3-VL-32B-Instruct"]);
  const AVALAI_SECRET = "avalai-secret-live-key-9988a9f2";
  const VLLM_SECRET = "vllm-internal-token-7766b3c1";

  try {
    // 1. Viewer MUST be refused PUT (403) and POST /test (403)
    const rViewPut = await settingsRoute.PUT(mkReq("http://x/api/settings/piping-ai", {
      method: "PUT",
      as: "kc|pr46-viewer",
      body: { projectId: proj.id, patch: { avalaiApiKey: "hack" } },
    }));
    equal(rViewPut.status, 403, "viewer cannot modify settings/keys");

    const rViewTest = await testRoute.POST(mkReq("http://x/api/settings/piping-ai/test", {
      method: "POST",
      as: "kc|pr46-viewer",
      body: { projectId: proj.id },
    }));
    equal(rViewTest.status, 403, "viewer cannot invoke live diagnostics");

    // 2. Admin saves full 6-card configuration with encrypted AvalAI + Local vLLM keys & piping standards
    const rPut = await settingsRoute.PUT(mkReq("http://x/api/settings/piping-ai", {
      method: "PUT",
      as: "kc|pr46-admin",
      body: {
        projectId: proj.id,
        patch: {
          routing_mode: "HYBRID_ONLINE_AVALAI",
          avalai_base_url: mockAvalai.url,
          avalaiApiKey: AVALAI_SECRET,
          vllm_base_url: mockVllm.url,
          vllmApiKey: VLLM_SECRET,
          reasoning_effort: "none",
          title_block_width_pct: 30,
          ocr_bypass_confidence: 0.9,
          max_t3_rois: 2,
          spool_envelope_length_m: 11.5,
          renderer_mode: "auto_webgpu",
          default_export_format: "ifc43",
          standards: { profile_code: "CUSTOM", hydro_hold_min: 60, austenitic_chloride_max_ppm: 30 },
        },
      },
    }));
    equal(rPut.status, 200);
    const putBody = await rPut.json();
    const putStr = JSON.stringify(putBody);
    assert(!putStr.includes(AVALAI_SECRET) && !putStr.includes(VLLM_SECRET), "PUT response leaks ZERO raw API keys");

    // 3. GET returns masked hints ONLY + zero plaintext secret leakage
    const rGet = await settingsRoute.GET(mkReq(`http://x/api/settings/piping-ai?projectId=${proj.id}`, { as: "kc|pr46-admin" }));
    equal(rGet.status, 200);
    const getBody = await rGet.json();
    const getStr = JSON.stringify(getBody);
    assert(!getStr.includes(AVALAI_SECRET) && !getStr.includes(VLLM_SECRET), "GET response leaks ZERO raw API keys");
    equal(getBody.secrets.avalaiApiKey, { hasKey: true, maskedKey: "••••••a9f2", source: "db" });
    equal(getBody.secrets.vllmApiKey, { hasKey: true, maskedKey: "••••••b3c1", source: "db" });
    equal(getBody.standards.austenitic_chloride_max_ppm, 30);
    equal(getBody.profile.default_export_format, "ifc43");

    // 4. Audit log recorded changed fields WITHOUT secret values & is Append-Only
    assert(getBody.settingsAudit.length >= 1, "audit row recorded");
    const auditStr = JSON.stringify(getBody.settingsAudit);
    assert(!auditStr.includes(AVALAI_SECRET) && !auditStr.includes(VLLM_SECRET), "audit log NEVER stores raw keys");
    assert(getBody.settingsAudit[0].changed_fields.includes("avalai_api_key (rotated)"));
    await withProject(db, proj.id, async () => {
      await throws(() => db.query(`DELETE FROM project_ai_settings_audit`), "permission denied");
    });

    // 5. Runtime router resolves encrypted DB settings live (no restart) and completes ROI call
    const resolved = await withProject(db, proj.id, () => aiRepo.resolveRuntimeAiRouterConfig(db, { projectId: proj.id }));
    equal(resolved.runtime.avalaiApiKey, AVALAI_SECRET);
    equal(resolved.runtime.vllmBaseUrl, mockVllm.url);
    const router = createIranDualRouter(resolved.runtime);
    const roiOut = await router.readRois({ tier: "T3", rois: [{ edgeId: "SEG-1", ocrLengthMm: 200 }] });
    equal(roiOut.provider, "avalai");
    equal(roiOut.parsed.readings[0].valueMm, 2000);

    // 6. Live Diagnostics endpoint checks AvalAI, Local vLLM, RapidOCR, Worker & Storage cleanly
    const rDiag = await testRoute.POST(mkReq("http://x/api/settings/piping-ai/test", {
      method: "POST",
      as: "kc|pr46-admin",
      body: { projectId: proj.id },
    }));
    equal(rDiag.status, 200);
    const diag = await rDiag.json();
    equal(diag.checks.avalai.status, "ok", "AvalAI live probe ok");
    equal(diag.checks.vllm.status, "ok", "Local vLLM live probe ok");
    assert(diag.checks.rapidocr.license === "Apache-2.0", "RapidOCR diagnostic reports Apache-2.0 status");
    equal(diag.checks.worker.status, "ok", "Worker/job_queue health ok");
    assert(["ok", "warn"].includes(diag.checks.storage.status), "Storage health ok/warn");

    // 7. Clearing stored AvalAI key falls back cleanly to ENV (or none)
    const rClear = await settingsRoute.PUT(mkReq("http://x/api/settings/piping-ai", {
      method: "PUT",
      as: "kc|pr46-admin",
      body: { projectId: proj.id, patch: { clearAvalaiApiKey: true } },
    }));
    equal(rClear.status, 200);
    const cleared = await rClear.json();
    equal(cleared.secrets.avalaiApiKey.source, process.env.AVALAI_API_KEY ? "env" : "none");
  } finally {
    await mockAvalai.close();
    await mockVllm.close();
  }
});

test("PR-4.6 & PR-4.7 Tri-Lingual i18n (fa/en/ar) covers Settings Center & Unified Piping Workbench", () => {
  for (const key of ["w4.set.tabTitle", "w4.set.card1", "w4.set.card6", "w4.wb.view2d", "w4.wb.view3d", "w4.wb.viewSplit", "w4.wb.qcTabFlange"]) {
    assert(translate("fa", key) !== key && translate("en", key) !== key && translate("ar", key) !== key, `key ${key} translated in fa/en/ar`);
  }
});

await run();
