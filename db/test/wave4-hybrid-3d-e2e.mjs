#!/usr/bin/env node
/**
 * Wave 4 Complete End-to-End Integration Test (PR-4.1 .. PR-4.5):
 *
 * Proves all 3 input paths + IRLS localization + Title-Block Redaction +
 * AvalAI -> Circuit Breaker Failover -> Air-Gapped Local vLLM +
 * Three.js BatchedMesh/InstancedMesh/BVH/LOD (<= 100 Draw Calls) +
 * PCF / GLB (Meshopt) / IFC 4.3 (CFIHOS 1.5) exports + HTTP /api/piping/export.
 */
import http from "node:http";
import { test, run, assert, equal, scratchDir } from "./harness.mjs";
import { parsePcf } from "../../lib/piping/pcf-parser.mjs";
import { runHybridIsoCascade } from "../../lib/piping/hybrid-orchestrator.mjs";
import { createIranDualRouter, ROUTING_MODES } from "../../lib/llm/iran-router.mjs";
import { buildPipingSceneGraph, MAX_DRAW_CALL_BUDGET } from "../../lib/piping/scene-3d-builder.mjs";
import { exportToPcf, exportToGlbMeshopt, exportToIfc43 } from "../../lib/piping/exporters-3d.mjs";
import { verifyCanonicalPayload } from "../../lib/security/attestation.mjs";

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("w4-e2e-db-");
const { getDb } = await import("../../lib/server/db.mjs");
const { withProject } = await import("../../lib/db/scope.mjs");
const projects = await import("../../lib/db/repos/projects.mjs");
const aiRepo = await import("../../lib/db/repos/ai-routing.mjs");
const exportRoute = await import("../../app/api/piping/export/route.js");

function startMockServer(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => handler(req, res, body ? JSON.parse(body) : {}));
    });
    srv.listen(0, "127.0.0.1", () => {
      resolve({ url: `http://127.0.0.1:${srv.address().port}/v1`, close: () => new Promise((r) => srv.close(r)) });
    });
  });
}

function makeVectorPdfWithShx() {
  const stream = "q 1 1 1 rg 0 0 600 400 re f 0 0 0 RG 2.4 w 80 120 m 280 120 l S Q";
  const objects = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 600 400] /Contents 4 0 R /Annots [5 0 R] >> endobj",
    `4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj`,
    "5 0 obj << /Type /Annot /Subtype /Text /Rect [120 125 180 140] /T (AutoCAD SHX Text) /Subj (PDFSHX) /Contents (2000) >> endobj",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const o of objects) { offsets.push(pdf.length); pdf += o + "\n"; }
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) pdf += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf, "utf8");
}

test("Wave 4 E2E Path A+B+C: PCF + Vector PDF + Injected IRLS Error -> Redacted -> AvalAI Failover -> Local vLLM -> 3D Twin (<=100 Draw Calls) -> PCF/GLB/IFC 4.3", async () => {
  const db = await getDb();
  const u = await projects.ensureUser(db, { subject: "kc|w4-e2e-eng", displayName: "Wave4 Eng" });
  const proj = await projects.createProject(db, { code: "W4E2E", name: "Wave 4 Megaproject", ownerUserId: u.id });

  // ── PATH A: Tier 0 Native PCF ────────────────────────────────────────────
  const samplePcf = `
PIPELINE-REFERENCE 8"-HC-5001-A1A
  PIPING-SPEC A1A
  REVISION 1
PIPE
  END-POINT 0 0 3000 8
  END-POINT 3000 0 3000 8
  SPOOL-IDENTIFIER SP-01
  FABRICATION-ITEM
  ITEM-CODE PIPE-8-S40
  UNIQUE-COMPONENT-IDENTIFIER UCI-P1
ELBOW
  END-POINT 3000 0 3000 8
  END-POINT 3305 305 3000 8
  SKEY ELBW
  SPOOL-IDENTIFIER SP-01
  FABRICATION-ITEM
-55 3000 0 3000 8 WS SP-01 W1 UCI:W-101
-55 3305 305 3000 8 WF SP-02 W2 UCI:W-102
`;
  const resA = await withProject(db, proj.id, () => runHybridIsoCascade({
    pcfText: samplePcf,
    onAuditEvent: (ev) => aiRepo.recordAiExtractionAudit(db, { projectId: proj.id, ...ev, userId: u.id }),
  }));
  equal(resA.resolvedAtTier, "T0");
  equal(resA.parsed.welds.length, 2);

  // ── PATH B: Tier 1 Vector PDF with AutoCAD PDFSHX ────────────────────────
  const resB = await withProject(db, proj.id, () => runHybridIsoCascade({
    pdfBytes: makeVectorPdfWithShx(),
    onAuditEvent: (ev) => aiRepo.recordAiExtractionAudit(db, { projectId: proj.id, ...ev, userId: u.id }),
  }));
  equal(resB.resolvedAtTier, "T1");
  equal(resB.vectorResult.pdfShxTexts[0].text, "2000");

  // ── PATH C: Injected OCR Error (2000->200mm) -> Cauchy IRLS -> Redactor -> AvalAI Failover -> Local vLLM -> 3D + Exports ──
  const mockAvalaiDown = await startMockServer((req, res) => {
    res.writeHead(503, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "link down" }));
  });
  const mockVllm = await startMockServer((req, res, body) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      model: body.model,
      choices: [{
        finish_reason: "stop",
        message: { content: JSON.stringify({ readings: [{ edgeId: "SEG-1", valueMm: 2000, rawText: "2000", confidence: 0.97 }], notes: ["vllm-recovered"] }) },
      }],
      usage: { prompt_tokens: 280, completion_tokens: 42 },
    }));
  });

  let resC;
  try {
    const router = createIranDualRouter({
      routingMode: ROUTING_MODES.HYBRID_ONLINE_AVALAI,
      avalaiBaseUrl: mockAvalaiDown.url,
      avalaiApiKey: "avalai-test-key",
      vllmBaseUrl: mockVllm.url,
      circuitBreakerThreshold: 1, // trip on first link-down failure
      baseBackoffMs: 5,
    });

    const rasterGraph = {
      nodes: [
        { id: "N0", fixed: true, E: 0, N: 0, EL: 3000 },
        { id: "N1" },
        { id: "N2" },
        { id: "N3" },
        { id: "N4", fixed: true, E: 7100, N: 800, EL: 3970 },
      ],
      edges: [
        { id: "SEG-1", from: "N0", to: "N1", axis: "+E", ocrLengthMm: 200, confidence: 0.72, roiBox: [120, 340, 210, 375], spoolNo: "SP-01" },
        { id: "SEG-2", from: "N1", to: "N2", axis: "+E", slope: "1:100", slopeDirection: "DOWN", ocrLengthMm: 3000, confidence: 0.96, spoolNo: "SP-01" },
        { id: "SEG-3", from: "N2", to: "N3", rollingOffset: { rollMm: 600, setMm: 800, runMm: 1000 }, ocrLengthMm: 1414.214, confidence: 0.95, spoolNo: "SP-02" },
        { id: "SEG-4", from: "N3", to: "N4", axis: "+E", ocrLengthMm: 1500, confidence: 0.97, spoolNo: "SP-02" },
      ],
    };

    resC = await withProject(db, proj.id, () => runHybridIsoCascade({
      rasterGraph,
      router,
      profile: { redact_title_block: true, irls_cauchy_scale_mm: 5.0, irls_residual_threshold_mm: 5.0 },
      onAuditEvent: (ev) => aiRepo.recordAiExtractionAudit(db, { projectId: proj.id, ...ev, userId: u.id }),
    }));
  } finally {
    await mockAvalaiDown.close();
    await mockVllm.close();
  }

  equal(resC.resolvedAtTier, "T3", "IRLS localized error, Tier 3 failed over to Local vLLM and resolved cleanly without Tier 4");
  equal(resC.tier3Result.status, "failover");
  equal(resC.tier3Result.provider, "local_vllm");
  equal(resC.irls.needsTier3Escalation, false, "post-recovery IRLS has zero remaining outliers");
  equal(resC.irls.edges[0].solvedLengthMm, 2000, "SEG-1 mathematically recovered to 2000 mm");
  assert(resC.auditEvents.some((e) => e.tier === "T3" && e.titleBlockRedacted && /^[0-9a-f]{64}$/.test(e.redactedSha256)), "T3 audit logged redacted SHA-256");
  assert(verifyCanonicalPayload({
    payloadSha256: resC.attestation.payloadSha256,
    signatureB64: resC.attestation.signatureB64,
    publicKeyPem: resC.attestation.publicKeyPem,
  }).valid, "Tier 5 Ed25519 signature valid");

  // ── 3D DIGITAL TWIN SCENE + <= 100 DRAW CALLS BUDGET (Stress Test: 120 parts + 60 welds + 20 flanges) ──
  const stressModel = {
    lineNo: "TP-MEGA-001",
    pipingSpec: "A1A",
    nps: 8,
    spoolIds: ["SP-01", "SP-02", "SP-03", "SP-04"],
    elements: Array.from({ length: 120 }, (_, i) => ({
      id: `P-${i + 1}`,
      kind: i % 5 === 0 ? "fitting" : "pipe",
      spool: `SP-0${(i % 4) + 1}`,
      nps: 8,
      a: { x: i * 500, y: 3000, z: 0 },
      b: { x: (i + 1) * 500, y: 3000, z: 0 },
    })),
    register: Array.from({ length: 60 }, (_, i) => ({
      no: `W${i + 1}`,
      spool: `SP-0${(i % 4) + 1}`,
      loc: i % 4 === 0 ? "Field" : "Shop",
      kind: "BW",
      nps: 8,
      at: { x: i * 1000, y: 3000, z: 0 },
    })),
    flanges: Array.from({ length: 20 }, (_, i) => ({
      flangeTag: `FL-${i + 1}`,
      spoolNo: `SP-0${(i % 4) + 1}`,
      nps: 8,
      posE: i * 3000,
      posN: 0,
      posEl: 3000,
      isBlind: i === 0,
    })),
  };
  const scene = buildPipingSceneGraph(stressModel, { colorMode: "ndt" });
  assert(scene.metrics.drawCalls <= MAX_DRAW_CALL_BUDGET, `drawCalls (${scene.metrics.drawCalls}) must be <= 100`);
  equal(scene.metrics.drawCalls, 4, "120 parts + 60 welds + 20 flanges consolidate to exactly 4 draw calls");
  equal(scene.metrics.lodLevels, 3, "3-level LOD active");
  equal(scene.metrics.bvhEnabled, true, "three-mesh-bvh accelerated raycast active");
  scene.dispose();

  // ── INTEROPERABILITY EXPORTS: Reverse PCF, Meshopt GLB, IFC 4.3 (CFIHOS 1.5) ──
  const solvedModel = { lineNo: "6\"-BRN-901-A1A", pipingSpec: "A1A", nodes: resC.irls.nodes, edges: resC.irls.edges };

  // 1) Reverse PCF round-trip
  const pcfOut = exportToPcf(solvedModel);
  assert(pcfOut.includes('PIPELINE-REFERENCE 6"-BRN-901-A1A'));
  const reparsed = parsePcf(pcfOut);
  equal(reparsed.components.filter((c) => c.type === "PIPE").length, 4, "reverse PCF round-trips all 4 solved pipe runs");

  // 2) Meshopt GLB binary check
  const { glb, stats } = await exportToGlbMeshopt(solvedModel);
  equal(glb.readUInt32LE(0), 0x46546c67, "valid glTF binary magic header");
  equal(glb.readUInt32LE(4), 2, "glTF version 2");
  assert(glb.toString("utf8").includes("EXT_meshopt_compression"), "Meshopt compression extension embedded");
  assert(stats.vertexCount > 0 && stats.compressedBytes > 0);

  // 3) IFC 4.3 STEP-21 + CFIHOS 1.5 check
  const ifcOut = exportToIfc43(solvedModel, { subsystemCode: "SUB-HC-01" });
  assert(ifcOut.includes("ISO-10303-21;") && ifcOut.includes("IFC4X3_ADD2"));
  assert(ifcOut.includes("IFCPIPESEGMENT") && ifcOut.includes("IFCDISTRIBUTIONPORT") && ifcOut.includes("IFCRELCONNECTSPORTS"));
  assert(ifcOut.includes("Pset_CFIHOS_1_5_PipingTag"));

  // 4) HTTP POST /api/piping/export verification for all 3 formats
  for (const [format, headerMark] of [["pcf", "PCF-ISOGEN"], ["glb", "GLB-MESHOPT"], ["ifc43", "IFC4X3-CFIHOS15"]]) {
    const req = new Request("http://x/api/piping/export", {
      method: "POST",
      headers: { authorization: "Bearer kc|w4-e2e-eng", "content-type": "application/json" },
      body: JSON.stringify({ projectId: proj.id, format, model: solvedModel, lineNo: solvedModel.lineNo }),
    });
    const r = await exportRoute.POST(req);
    equal(r.status, 200, `HTTP /api/piping/export format=${format}`);
    equal(r.headers.get("x-export-format"), headerMark);
  }
});

await run();
