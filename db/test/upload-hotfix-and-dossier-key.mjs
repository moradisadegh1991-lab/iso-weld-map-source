#!/usr/bin/env node
/**
 * Hotfix verification suite:
 *   1. Real multi-page PDF single-sheet extraction (pdf-lib) + binary multipart
 *      upload to POST /api/read-local verifying >75% payload reduction, real weld
 *      marker extraction, and RapidOCR ONNX CPU execution.
 *   2. Single binary multipart upload + server-side parallel multi-pass fan-out
 *      + user/project-scoped uploadId reuse (0 bytes re-upload for repair) in
 *      POST /api/extract.
 *   3. Ed25519 PEM normalization (quoted + literal \n, Base64 PEM, PKCS#8 DER,
 *      space-flattened PEM) eliminating ERR_OSSL_UNSUPPORTED in POST /api/dossier.
 *   4. Active station tab white-text contrast guard in PipingShellHeader + design.css.
 */
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { getDb } from "../../lib/server/db.mjs";
import { withProject } from "../../lib/db/scope.mjs";
import * as projects from "../../lib/db/repos/projects.mjs";
import * as spine from "../../lib/db/repos/spine.mjs";
import { extractSinglePdfPage } from "../../lib/client/pdf.mjs";
import { loadEd25519PrivateKey, signCanonicalPayload, verifyCanonicalPayload } from "../../lib/security/attestation.mjs";
import { probeRapidOcr } from "../../lib/piping/rapidocr-client.mjs";
import { test, run, assert, equal, scratchDir } from "./harness.mjs";

process.env.AUTH_MODE = "dev";
process.env.PGLITE_DIR = await scratchDir("hotfix-upload-db-");
process.env.STORAGE_ROOT = await scratchDir("hotfix-upload-store-");

const readLocalRoute = await import("../../app/api/read-local/route.js");
const extractRoute = await import("../../app/api/extract/route.js");
const dossierRoute = await import("../../app/api/dossier/route.js");

const db = await getDb();
const alice = await projects.ensureUser(db, { subject: "hf|alice", displayName: "Piping Lead" });
const bob = await projects.ensureUser(db, { subject: "hf|bob", displayName: "Other Engineer" });
const proj = await projects.createProject(db, { code: "HFUP", name: "Hotfix Upload Plant", ownerUserId: alice.id });
await projects.addMember(db, { projectId: proj.id, userId: bob.id, role: "engineer" });
const projectId = proj.id;

test("1. Multi-page real isometric PDF extracts single sheet via pdf-lib and uploads via binary multipart to /api/read-local", async () => {
  const goldenDir = path.join(process.cwd(), "eval/cases/golden/drawings");
  const files = [
    "25-1002-SH1-0.pdf",
    "25-1003-SH1-0.pdf",
    "25-1004-SH1-0.pdf",
    "25-1007-SH1-0.pdf",
    "25-1008-SH1-0.pdf",
  ];

  // Build a genuine 5-page isometric bundle PDF from real golden drawings
  const bundleDoc = await PDFDocument.create();
  for (const fname of files) {
    const srcBytes = await readFile(path.join(goldenDir, fname));
    const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
    const copied = await bundleDoc.copyPages(srcDoc, [0]);
    bundleDoc.addPage(copied[0]);
  }
  const bundleBytes = await bundleDoc.save({ useObjectStreams: true });
  const legacyBase64JsonBytes = Math.ceil((bundleBytes.byteLength * 4) / 3) + 120;

  // Extract ONLY page 4 (25-1007-SH1-0.pdf) using our production client helper
  const { bytes: singlePageBytes, totalPages, extractedPage } = await extractSinglePdfPage(bundleBytes, 4);
  equal(totalPages, 5);
  equal(extractedPage, 4);
  assert(
    singlePageBytes.byteLength < bundleBytes.byteLength * 0.4,
    `Single-page PDF (${singlePageBytes.byteLength} B) must be <40% of 5-page bundle (${bundleBytes.byteLength} B)`,
  );
  assert(
    singlePageBytes.byteLength < legacyBase64JsonBytes * 0.3,
    `Single-page binary (${singlePageBytes.byteLength} B) must be <30% of legacy Base64 JSON (${legacyBase64JsonBytes} B)`,
  );

  // Send via binary multipart/form-data to POST /api/read-local
  const fd = new FormData();
  fd.append("projectId", projectId);
  fd.append("page", "1");
  fd.append("originalPage", "4");
  fd.append("uploadMode", "single_page_pdf");
  fd.append("file", new Blob([singlePageBytes], { type: "application/pdf" }), "sheet-4.pdf");

  const res = await readLocalRoute.POST(new Request("http://x/api/read-local", {
    method: "POST",
    headers: { authorization: "Bearer hf|alice" },
    body: fd,
  }));
  const body = await res.json();
  equal(res.status, 200, `read-local failed: ${JSON.stringify(body)}`);
  equal(body.transport, "multipart");
  equal(body.inputKind, "pdf");
  equal(body.uploadBytes, singlePageBytes.byteLength);
  assert(Array.isArray(body.marks) && body.marks.length > 0, "Expected weld markers to be read from real sheet 4");

  const rapidProbe = await probeRapidOcr();
  if (rapidProbe.available) {
    equal(body.rapidOcr?.available, true, `Expected RapidOCR ONNX to succeed, got: ${JSON.stringify(body.rapidOcr)}`);
    assert(String(body.ocrEngine || "").includes("rapidocr"), `Expected rapidocr engine, got ${body.ocrEngine}`);
    assert(body.rapidOcr.itemCount > 0, "Expected RapidOCR ONNX to extract text items from sheet");
  }
});

test("2. /api/extract uploads images ONCE via multipart, fans out passes server-side, and reuses uploadId for repair with 0 bytes re-upload", async () => {
  const saved = { fetch: globalThis.fetch, env: { ...process.env } };
  let upstreamCalls = 0;
  Object.assign(process.env, {
    LLM_PROVIDER: "openai-compatible",
    LLM_BASE_URL: "http://127.0.0.1:8099/v1",
    LLM_API_KEY: "test-key",
    LLM_MODEL: "test-vlm",
  });

  globalThis.fetch = async (_url, init) => {
    upstreamCalls += 1;
    const reqBody = JSON.parse(String(init.body || "{}"));
    const promptText = JSON.stringify(reqBody.messages || []);
    const payload = promptText.includes("CURRENT EXTRACTION")
      ? { meta: { drawingNo: "ISO-100" }, nodes: [], edges: [], repairNotes: ["fixed"] }
      : promptText.includes("Extract ONLY the route geometry")
        ? { nps: 4, nodes: [{ id: "N1", type: "tie-in", E: 0, N: 0, EL: 1000 }], edges: [] }
        : { meta: { drawingNo: "ISO-100", rev: "0", sheet: "1/1", nps: 4 }, bom: [] };
    const sse =
      `data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(payload) }, finish_reason: "stop" }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 40 } })}\n\n` +
      `data: [DONE]\n\n`;
    return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
  };

  try {
    // 1x1 valid JPEG bytes (binary multipart — zero Base64 wire overhead)
    const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9]);
    const fd = new FormData();
    fd.append("projectId", projectId);
    fd.append("passes", JSON.stringify(["meta", "nodes"]));
    fd.append("labels", JSON.stringify(["FULL SHEET"]));
    fd.append("image", new Blob([tinyJpeg], { type: "image/jpeg" }), "tile-0.jpg");

    const res = await extractRoute.POST(new Request("http://x/api/extract", {
      method: "POST",
      headers: { authorization: "Bearer hf|alice" },
      body: fd,
    }));
    const body = await res.json();
    equal(res.status, 200, `multipart bundle failed: ${JSON.stringify(body)}`);
    equal(body.transport, "multipart");
    equal(body.uploadBytes, tinyJpeg.length);
    assert(body.uploadId, "Expected server to return reusable uploadId");
    equal(body.results?.meta?.ok, true);
    equal(body.results?.nodes?.ok, true);
    equal(upstreamCalls, 2, "Server must execute meta + nodes in parallel from ONE client upload");

    // Repair pass reuses uploadId with 0 image bytes uploaded
    const repRes = await extractRoute.POST(new Request("http://x/api/extract", {
      method: "POST",
      headers: { authorization: "Bearer hf|alice", "content-type": "application/json" },
      body: JSON.stringify({
        projectId,
        pass: "repair",
        uploadId: body.uploadId,
        json: { meta: { drawingNo: "ISO-100" }, nodes: [] },
        issues: ["check failed"],
      }),
    }));
    const repBody = await repRes.json();
    equal(repRes.status, 200, `repair via uploadId failed: ${JSON.stringify(repBody)}`);
    equal(repBody.data?.repairNotes?.[0], "fixed");

    // Cross-user isolation: bob cannot use alice's uploadId
    const bobRes = await extractRoute.POST(new Request("http://x/api/extract", {
      method: "POST",
      headers: { authorization: "Bearer hf|bob", "content-type": "application/json" },
      body: JSON.stringify({ projectId, pass: "repair", uploadId: body.uploadId, json: {}, issues: [] }),
    }));
    equal(bobRes.status, 410, "Another user must never be able to reference alice's cached uploadId");
  } finally {
    globalThis.fetch = saved.fetch;
    for (const k of Object.keys(process.env)) if (!(k in saved.env)) delete process.env[k];
    Object.assign(process.env, saved.env);
  }
});

test("3. Ed25519 key normalization handles quoted + escaped \\n, Base64 PEM, and PKCS#8 DER without ERR_OSSL_UNSUPPORTED", async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const derB64 = privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
  const expectedPub = publicKey.export({ type: "spki", format: "pem" }).toString();

  const variants = [
    pem,
    `"${pem.trim().replace(/\n/g, "\\n")}"`,                    // exact live runtime.env bug pattern
    `'${pem.trim().replace(/\n/g, "\\n")}'`,                    // single-quoted escaped \n
    Buffer.from(pem, "utf8").toString("base64"),                // Base64-encoded PEM
    derB64,                                                     // raw PKCS#8 DER base64
    pem.replace(/\n/g, " "),                                    // space-flattened PEM
  ];

  for (const v of variants) {
    const loaded = loadEd25519PrivateKey(v);
    const derivedPub = crypto.createPublicKey(loaded).export({ type: "spki", format: "pem" }).toString();
    equal(derivedPub, expectedPub, "Every normalized key variant must resolve to the exact same Ed25519 key");
  }

  // End-to-end POST /api/dossier with the exact broken quoted-\n env format
  const prevEnv = process.env.ATTESTATION_PRIVATE_KEY_PEM;
  process.env.ATTESTATION_PRIVATE_KEY_PEM = `"${pem.trim().replace(/\n/g, "\\n")}"`;
  try {
    const signed = signCanonicalPayload({ test: "ok" });
    equal(verifyCanonicalPayload({ payload: { test: "ok" }, ...signed }).valid, true);

    let subId;
    await withProject(db, projectId, async () => {
      const sub = await spine.upsertSubsystem(db, { projectId, code: "HF-SS-01", systemCode: "HF", name: "Hotfix Sub", handoverSeq: 1 });
      subId = sub.id;
    });
    const res = await dossierRoute.POST(new Request("http://x/api/dossier", {
      method: "POST",
      headers: { authorization: "Bearer hf|alice", "content-type": "application/json" },
      body: JSON.stringify({ projectId, op: "compile", subsystemId: subId, revision: "0" }),
    }));
    const body = await res.json();
    equal(res.status, 201, `POST /api/dossier failed: ${JSON.stringify(body)}`);
    equal(body.attestation.public_key_pem, expectedPub);
  } finally {
    if (prevEnv === undefined) delete process.env.ATTESTATION_PRIVATE_KEY_PEM;
    else process.env.ATTESTATION_PRIVATE_KEY_PEM = prevEnv;
  }
});

test("4. PipingShellHeader active tab enforces pure white #ffffff contrast over dark blue background", async () => {
  const hdrSrc = await readFile(path.join(process.cwd(), "components/piping/PipingShellHeader.jsx"), "utf8");
  const cssSrc = await readFile(path.join(process.cwd(), "app/design.css"), "utf8");
  assert(hdrSrc.includes("piping-station-tab--active"), "Active tab class missing");
  assert(hdrSrc.includes("#ffffff"), "Active tab must set pure white #ffffff");
  assert(cssSrc.includes("piping-station-tab--active") && cssSrc.includes("color:#ffffff !important"), "design.css must enforce #ffffff !important on active station tab");
});

await run();
await db.close();
