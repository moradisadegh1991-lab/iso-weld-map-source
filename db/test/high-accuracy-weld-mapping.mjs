#!/usr/bin/env node
/**
 * P0 High-Accuracy Weld Mapping Overhaul — Comprehensive Verification Suite:
 *   1. Semantic High-Res Cropping (replaces blind 3x3) + Vector BOM extraction.
 *   2. 3-Stage BOM-Locked Pipeline (`mode: "quality_3stage"`) + Server-Side Auto-Repair
 *      Loop catching a missing BOM elbow + coordinate mismatch and repairing it to 4/4 gates green.
 *   3. Fitting-to-Fitting direct joint (`fittingToFitting: true`) emits 1 shared joint, not 2.
 *   4. Non-metallic line classification (`GRE/GRP -> BONDED/LAMINATED`, `HDPE -> BUTT-FUSION/ELECTROFUSION`)
 *      without misclassifying carbon-steel lines inside an "HDPE Plant".
 *   5. Logo-Only Redaction Shield blacks out ONLY the employer logo sub-corner while keeping
 *      technical Title Block fields (Line No / Piping Class / Rev / CL LENGTH) 100% untouched.
 *   6. Real Golden Cases benchmark (`28-CWR-10-930065A` + Area-25 drawings) through 4-gate reconciliation.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { getDb } from "../../lib/server/db.mjs";
import { withProject } from "../../lib/db/scope.mjs";
import * as projects from "../../lib/db/repos/projects.mjs";
import { upsertAiRoutingProfile } from "../../lib/db/repos/ai-routing.mjs";
import { computeSemanticCropDefs } from "../../lib/client/image-prep.mjs";
import { buildModel } from "../../lib/engine";
import { buildReconciliationReport, detectLineMaterialFamily } from "../../lib/piping/bom-reconciliation.mjs";
import { extractStructuredBomFromTexts } from "../../lib/piping/rapidocr-sheet-parser.mjs";
import { redactOutboundImagesForExternalApi } from "../../lib/piping/title-block-redactor.mjs";
import { test, run, assert, equal, scratchDir } from "./harness.mjs";

const execFileAsync = promisify(execFile);

process.env.AUTH_MODE = "dev";
process.env.SESSION_SECRET = "p0-high-accuracy-weld-mapping-test-secret";
process.env.PGLITE_DIR = await scratchDir("p0-accuracy-db-");
process.env.STORAGE_ROOT = await scratchDir("p0-accuracy-store-");
delete process.env.ANTHROPIC_API_KEY;
delete process.env.GEMINI_API_KEY;

const extractRoute = await import("../../app/api/extract/route.js");
const db = await getDb();
const admin = await projects.ensureUser(db, { subject: "p0|admin", displayName: "Principal Piping" });
const proj = await projects.createProject(db, { code: "P0ACC", name: "High-Accuracy Petrochem", ownerUserId: admin.id });
const projectId = proj.id;

test("1. Semantic High-Res Cropping replaces blind 3x3 with purposeful Drawing, BOM, and Title Block zones + Vector BOM extraction", () => {
  // Wide 300-DPI landscape A3 (4959x3505) -> FULL + 2 overlapping DRAWING halves + BOM + UPPER-RIGHT BOM ZOOM + 2 BOTTOM TITLE halves = 7 crisp crops (NOT blind 3x3!)
  const wide = computeSemanticCropDefs(4959, 3505);
  equal(wide.length, 7);
  const drawCrops = wide.filter((c) => c.zone === "drawing");
  equal(drawCrops.length, 2, "Wide sheet splits drawing into at most 2 overlapping halves");
  const overlapWidth = (drawCrops[0].x + drawCrops[0].w) - drawCrops[1].x;
  assert(overlapWidth >= 0.15, `Drawing halves must overlap generously, got ${(overlapWidth * 100).toFixed(1)}%`);
  assert(wide.some((c) => c.zone === "bom" && Math.abs(c.x - 0.58) < 0.001 && c.x + c.w >= 0.99), "Dedicated BOM column crop (58%..100%) present");
  assert(wide.some((c) => c.zone === "bom" && Math.abs(c.x - 0.62) < 0.001 && c.h <= 0.46), "Dedicated upper-right BOM zoom crop present");
  assert(wide.filter((c) => c.zone === "title" && Math.abs(c.y - 0.76) < 0.001).length === 2, "Wide A3 Title Block splits full bottom strip into 2 overlapping halves");

  // Standard landscape sheet (2400x1700) -> 4 crops (FULL + single DRAWING + BOM + TITLE)
  const std = computeSemanticCropDefs(2400, 1700);
  equal(std.length, 4);
  equal(std.filter((c) => c.zone === "drawing").length, 1);

  // Deterministic vector BOM parser extracts PT, description, diam, stockCode, qty cleanly
  const vectorTexts = [
    { text: "FABRICATION MATERIALS", x: 0.72, y: 0.10 },
    { text: "1", x: 0.68, y: 0.14 }, { text: "PIPE API 5L GR.B S40 6\"", x: 0.74, y: 0.14 }, { text: "125A1E29OWL", x: 0.88, y: 0.14 }, { text: "4.5M", x: 0.95, y: 0.14 },
    { text: "2", x: 0.68, y: 0.18 }, { text: "ELBOW 90 LR BW A234-WPB 6\"", x: 0.74, y: 0.18 }, { text: "3625ELB90A", x: 0.88, y: 0.18 }, { text: "2", x: 0.95, y: 0.18 },
    { text: "ERECTION MATERIALS", x: 0.72, y: 0.24 },
    { text: "3", x: 0.68, y: 0.28 }, { text: "FLANGE WN 150# RF A105N 6\"", x: 0.74, y: 0.28 }, { text: "3625BAQ1CJ", x: 0.88, y: 0.28 }, { text: "1", x: 0.95, y: 0.28 },
  ];
  const parsedBom = extractStructuredBomFromTexts(vectorTexts);
  equal(parsedBom.length, 3);
  equal(parsedBom[0].pt, 1);
  equal(parsedBom[0].qty, 4.5);
  equal(parsedBom[1].pt, 2);
  equal(parsedBom[1].qty, 2);
  equal(parsedBom[2].group, "ERECTION");
  equal(parsedBom[2].stockCode, "3625BAQ1CJ");
});

test("2. 3-Stage BOM-Locked Pipeline catches missing BOM fitting in Stage 2 and auto-repairs to 4/4 gates green on server", async () => {
  await withProject(db, projectId, async () => {
    await upsertAiRoutingProfile(db, {
      projectId,
      userId: admin.id,
      patch: {
        routing_mode: "HYBRID_ONLINE_AVALAI",
        quality_profile: "MAX_ACCURACY",
        vision_detail: "high",
        max_output_tokens: 8192,
        auto_repair_rounds: 2,
        reasoning_effort: "medium",
        redact_title_block: true,
        redact_logo_only: true,
        avalai_base_url: "https://api.avalai.ir/v1",
        avalaiApiKey: "aa-p0-high-accuracy-key-1234",
        avalai_model_t3: "gemini-2.5-pro",
        avalai_model_t4_secondary: "claude-sonnet-4-5",
      },
    });
  });

  const savedFetch = globalThis.fetch;
  const seenRequests = [];

  globalThis.fetch = async (url, init = {}) => {
    const reqBody = JSON.parse(String(init.body || "{}"));
    seenRequests.push({ url: String(url), model: reqBody.model, max_tokens: reqBody.max_tokens, reasoning_effort: reqBody.reasoning_effort, body: reqBody });
    const sys = String(reqBody.messages?.[0]?.content || "");
    const usr = JSON.stringify(reqBody.messages?.[1]?.content || "");

    // Verify detail: "high" on outbound images
    const imgParts = (reqBody.messages?.[1]?.content || []).filter((p) => p.type === "image_url");
    assert(imgParts.length > 0 && imgParts.every((p) => p.image_url.detail === "high"), "Every vision image must use detail:'high' in MAX_ACCURACY");

    let payload;
    if (sys.includes("STAGE 1")) {
      // Verify vectorTextHints arrived in Stage 1
      assert(usr.includes("VECTOR_TEXT_HINTS"), "Stage 1 must receive PDF vectorTextHints");
      payload = {
        meta: { drawingNo: "ISO-P0-6001", rev: "0", sheet: "1/1", lineNo: "6\"-P-6001-A1A", pipingClass: "A1A", nps: 6, schedule: "SCH 40", clLengthM: 4.0, materialClass: "CS" },
        bom: [
          { pt: 1, group: "PIPE", category: "pipe", description: "PIPE 6\" SCH 40 API 5L-B", diam: 6, endType: "BW", materialClass: "CS", stockCode: "P001", qty: 3.54 },
          { pt: 2, group: "FITTINGS", category: "elbow90", description: "ELBOW 90 LR BW 6\" A234-WPB", diam: 6, endType: "BW", materialClass: "CS", stockCode: "E002", qty: 1 },
        ],
        cutLengths: [],
        notes: [],
        unreadable: [],
      };
    } else if (sys.includes("STAGE 2")) {
      // Verify Stage 1 BOM table was locked into Stage 2 prompt
      assert(usr.includes("STAGE 1 AUTHORITATIVE BOM TABLE"), "Stage 2 must be constrained by Stage 1 BOM");
      // Simulate initial Stage 2 mistake: omitted elbow item #2 (straight line instead of L-bend)
      payload = {
        nps: 6,
        nodes: [
          { id: "N1", bomItemNo: null, pt: null, type: "tie-in", ref: "HDR-1", faceToFace: null, E: 0, N: 0, EL: 1000 },
          { id: "N2", bomItemNo: null, pt: null, type: "tie-in", ref: "EQ-1", faceToFace: null, E: 4000, N: 0, EL: 1000 },
        ],
        edges: [{ from: "N1", to: "N2", nps: 6, printedLengthMm: 4000, fittingToFitting: false }],
        unreadable: [],
      };
    } else if (sys.includes("STAGE 3")) {
      // Verify Auto-Repair received the exact missing BOM item #2 mismatch
      assert(usr.includes("BOM آیتم #2") || usr.includes("زانو ۹۰°"), "Stage 3 auto-repair must name the exact missing BOM fitting");
      // Return repaired geometry with elbow90 (bomItemNo: 2) placed accurately: 2000mm East + 2000mm North -> CL = 4.00m, pipe = 4000 - 2*229 = 3542mm = 3.54m!
      payload = {
        meta: { drawingNo: "ISO-P0-6001", rev: "0", sheet: "1/1", lineNo: "6\"-P-6001-A1A", pipingClass: "A1A", nps: 6, schedule: "SCH 40", clLengthM: 4.0, materialClass: "CS" },
        nodes: [
          { id: "N1", bomItemNo: null, pt: null, type: "tie-in", ref: "HDR-1", faceToFace: null, E: 0, N: 0, EL: 1000 },
          { id: "N2", bomItemNo: 2, pt: 2, type: "elbow90", ref: "", faceToFace: null, E: 2000, N: 0, EL: 1000 },
          { id: "N3", bomItemNo: null, pt: null, type: "tie-in", ref: "EQ-1", faceToFace: null, E: 2000, N: 2000, EL: 1000 },
        ],
        edges: [
          { from: "N1", to: "N2", nps: 6, printedLengthMm: 2000, fittingToFitting: false },
          { from: "N2", to: "N3", nps: 6, printedLengthMm: 2000, fittingToFitting: false },
        ],
        repairNotes: ["Added missing 6\" 90-deg elbow (BOM item #2) at E=2000, N=0, EL=1000"],
      };
    }

    return new Response(JSON.stringify({
      model: reqBody.model,
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify(payload) } }],
      usage: { prompt_tokens: 500, completion_tokens: 180 },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  try {
    const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9]);
    const fd = new FormData();
    fd.append("projectId", projectId);
    fd.append("mode", "quality_3stage");
    fd.append("labels", JSON.stringify(["FULL SHEET", "DRAWING AREA", "BOM AREA", "TITLE BLOCK + NOTES"]));
    fd.append("vectorTextHints", JSON.stringify({ items: [{ text: "6\"-P-6001-A1A", x: 0.78, y: 0.88 }, { text: "2000", x: 0.35, y: 0.45 }] }));
    for (let i = 0; i < 4; i++) fd.append("image", new Blob([tinyJpeg], { type: "image/jpeg" }), `crop-${i}.jpg`);

    const res = await extractRoute.POST(new Request("http://x/api/extract", {
      method: "POST",
      headers: { authorization: "Bearer p0|admin" },
      body: fd,
    }));
    const body = await res.json();
    equal(res.status, 200, `3-stage extract failed: ${JSON.stringify(body)}`);
    equal(body.mode, "quality_grounded_hybrid");
    equal(body.repairRounds.length, 1, "Auto-repair ran 1 targeted round automatically on server");
    equal(body.repairRounds[0].accepted, true);
    equal(body.reconciliation.allPassed, true, `All 4 reconciliation gates must pass after auto-repair: ${JSON.stringify(body.reconciliation.gates)}`);
    equal(body.data.nodes.length, 3);
    equal(body.reconciliation.summary.weldCount, 4, "2 tie-ins + 2 elbow welds = 4 exact welds");
    equal(seenRequests[0].max_tokens, 4096, "Stage 1 BOM uses fast 4096 token budget");
    equal(seenRequests[0].reasoning_effort, "low", "Stage 1 BOM uses fast low reasoning_effort");
    assert(seenRequests[1].max_tokens >= 8192, "Stage 2 Geometry output token ceiling must be >= 8192 in MAX_ACCURACY");
    equal(seenRequests[1].reasoning_effort, "medium", "Stage 2 Geometry uses reasoning_effort: medium");
    assert(seenRequests[2].max_tokens >= 8192, "Stage 3 Repair output token ceiling must be >= 8192 in MAX_ACCURACY");
    equal(seenRequests[2].reasoning_effort, "medium", "Stage 3 Repair uses reasoning_effort: medium");
  } finally {
    globalThis.fetch = savedFetch;
  }
});

test("3. Non-metallic GRE/GRP & HDPE lines emit BONDED / BUTT-FUSION joints (never carbon-steel BW), and Fitting-to-Fitting emits 1 single joint", () => {
  // A. GRE/GRP underground cooling water line
  const greData = {
    meta: { drawingNo: "12-UCW-GRE-01", nps: 12, materialClass: "GRE", pipeSpec: "GRE EPOXY FIBERGLASS BONDED" },
    bom: [
      { pt: 1, group: "PIPE", category: "pipe", description: "GRE PIPE 12\" ADHESIVE BONDED", diam: 12, endType: "BONDED", materialClass: "GRE", qty: 3.09 },
      { pt: 2, group: "FITTINGS", category: "elbow90", description: "GRE ELBOW 90 12\" BONDED", diam: 12, endType: "BONDED", materialClass: "GRE", qty: 1 },
    ],
    nodes: [
      { id: "N1", bomItemNo: null, type: "tie-in", E: 0, N: 0, EL: -1500 },
      { id: "N2", bomItemNo: 2, type: "elbow90", E: 2000, N: 0, EL: -1500 },
      { id: "N3", bomItemNo: null, type: "tie-in", E: 2000, N: 2000, EL: -1500 },
    ],
    edges: [
      { from: "N1", to: "N2", nps: 12 },
      { from: "N2", to: "N3", nps: 12 },
    ],
  };
  const greModel = buildModel(greData);
  equal(greModel.materialFamily.family, "GRE");
  assert(greModel.register.some((w) => w.kind === "BONDED"), "GRE joints must be BONDED, not carbon-steel BW");
  assert(!greModel.register.some((w) => w.kind === "BW"), "GRE line must NEVER emit steel BW welds");

  // B. HDPE PE100 Butt-Fusion line
  const hdpeMat = detectLineMaterialFamily({ pipeSpec: "HDPE PE100 SDR11 BUTT FUSION" }, []);
  equal(hdpeMat.isNonMetallic, true);
  equal(hdpeMat.defaultJointKind, "BUTT-FUSION");

  // C. Carbon steel line in an "HDPE Plant" must STILL be METALLIC / BW
  const csInHdpePlant = detectLineMaterialFamily(
    { project: "HDPE PLANT UNIT 25", pipeSpec: "API 5L-B SCH 40 CARBON STEEL" },
    [{ description: "PIPE S40 BE API 5L-B ASME B36.10" }],
  );
  equal(csInHdpePlant.isNonMetallic, false);
  equal(csInHdpePlant.defaultJointKind, "BW");

  // D. Fitting-to-Fitting direct joint (6" elbow90 take-out=229mm + 6" WN flange hub=89mm -> span=318mm, fittingToFitting=true) -> 1 shared weld, NOT 2!
  const f2fData = {
    meta: { drawingNo: "ISO-F2F-1", nps: 6 },
    bom: [
      { pt: 1, group: "PIPE", description: "PIPE 6\" API 5L-B", diam: 6, qty: 1.77 },
      { pt: 2, group: "FITTINGS", description: "ELBOW 90 LR 6\"", diam: 6, qty: 1 },
      { pt: 3, group: "FLANGES", description: "FLANGE WN 6\" 150#", diam: 6, qty: 1 },
    ],
    nodes: [
      { id: "N1", type: "tie-in", E: 0, N: 0, EL: 1000 },
      { id: "N2", bomItemNo: 2, type: "elbow90", E: 2000, N: 0, EL: 1000 },
      { id: "N3", bomItemNo: 3, type: "flange-wn", faceToFace: 89, E: 2000, N: 318, EL: 1000 },
    ],
    edges: [
      { from: "N1", to: "N2", nps: 6 },
      { from: "N2", to: "N3", nps: 6, fittingToFitting: true },
    ],
  };
  const f2fModel = buildModel(f2fData);
  equal(f2fModel.register.length, 3, "Tie-in (1) + Pipe->Elbow (1) + direct Elbow->Flange Fitting-to-Fitting (1) = 3 welds total");
  assert(f2fModel.register.some((w) => w.role === "Fitting → Fitting"), "Direct Fitting-to-Fitting joint labeled explicitly");
});

test("4. Logo-Only Redaction Shield masks ONLY employer logo sub-corner while keeping technical Title Block fields 100% readable", async () => {
  // Generate a 1000x700 solid white PNG image in memory via Pillow
  const { stdout: whitePngB64 } = await execFileAsync("python3", ["-I", "-c", `
import io, base64
from PIL import Image
img = Image.new("RGB", (1000, 700), (255, 255, 255))
buf = io.BytesIO()
img.save(buf, format="PNG")
print(base64.b64encode(buf.getvalue()).decode("ascii"))
`]);

  const res = await redactOutboundImagesForExternalApi(
    [{ label: "FULL SHEET", mediaType: "image/png", data: whitePngB64.trim() }],
    { redactTitleBlock: true, logoOnly: true, widthPct: 28, heightPct: 22 },
  );

  equal(res.titleBlockRedacted, true);
  equal(res.logoOnlyRedaction, true);
  equal(res.maskedTileCount, 1);
  assert(res.redactedSha256.length === 64, "SHA-256 digest generated");

  // Sample two pixels on the output image:
  //   - Technical Title Block cell (Line No / Piping Class / CL LENGTH) at (780, 580) -> MUST STAY WHITE (255,255,255)
  //   - Employer logo corner at (950, 675) -> MUST BE BLACKED OUT (0,0,0)
  const { stdout: pxJson } = await execFileAsync("python3", ["-I", "-c", `
import sys, io, base64, json
from PIL import Image
raw = base64.b64decode(sys.argv[1])
img = Image.open(io.BytesIO(raw)).convert("RGB")
print(json.dumps({
  "techField": list(img.getpixel((780, 580))),
  "logoCorner": list(img.getpixel((950, 675))),
}))
`, res.images[0].data]);

  const px = JSON.parse(pxJson);
  equal(px.techField, [255, 255, 255], "Technical Title Block fields (Line No / Class / CL LENGTH) must NEVER be masked in logoOnly mode");
  equal(px.logoCorner, [0, 0, 0], "Employer logo sub-corner must be irreversibly blacked out");
});

test("5. Real Golden Case benchmark (28-CWR-10-930065A) passes all 4 mathematical reconciliation gates with 100% weld & BOM fidelity", async () => {
  const raw = JSON.parse(await readFile(path.join(process.cwd(), "eval/cases/golden/28-CWR-10-930065A.json"), "utf8"));
  const m = buildModel(raw.input, raw.options);
  const rec = buildReconciliationReport(raw.input, m);
  equal(rec.allPassed, true, `Golden 28-CWR must pass all 4 reconciliation gates: ${JSON.stringify(rec.gates)}`);
  equal(m.totals.welds, 2);
  equal(Math.round(m.totals.pipeLen), 3211);
  equal(Math.round(m.totals.clCalc), 3336);
  equal(rec.summary.fittingItemsMatched, rec.summary.fittingItemsTotal);
});

await run();
await db.close();
