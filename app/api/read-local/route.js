export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { assertCan, ACTIONS } from "../../../lib/authz.mjs";
import { readerMissing, readerMissingText } from "../../../lib/server/reader-deps.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { listStyles, forReader } from "../../../lib/db/repos/drawing-styles.mjs";
import { extractVectorPdf } from "../../../lib/piping/pdf-vector-extractor.mjs";
import { probeRapidOcr, runRapidOcr } from "../../../lib/piping/rapidocr-client.mjs";
import { extractEmbeddedImageFromPdf, parseRapidOcrSheet } from "../../../lib/piping/rapidocr-sheet-parser.mjs";

const run = promisify(execFile);

const MAX_UPLOAD_BYTES = 40 * 1024 * 1024;

function detectFileKind(bytes) {
  if (!bytes || bytes.length < 4) return null;
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString("ascii") === "%PDF-") {
    return { kind: "pdf", ext: ".pdf" };
  }
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { kind: "image", ext: ".png" };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { kind: "image", ext: ".jpg" };
  }
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") {
    return { kind: "image", ext: ".webp" };
  }
  return null;
}

async function parseReadLocalInput(request) {
  const ct = String(request.headers.get("content-type") || "").toLowerCase();
  if (ct.includes("multipart/form-data")) {
    const fd = await request.formData();
    const projectId = String(fd.get("projectId") || "").trim();
    const page = Math.max(1, Math.floor(Number(fd.get("page")) || 1));
    const uploadMode = String(fd.get("uploadMode") || "multipart");
    const file = fd.get("file");
    const auxImage = fd.get("image");
    const bytes = file && typeof file !== "string" && typeof file.arrayBuffer === "function"
      ? Buffer.from(await file.arrayBuffer())
      : null;
    const auxImageBytes = auxImage && typeof auxImage !== "string" && typeof auxImage.arrayBuffer === "function"
      ? Buffer.from(await auxImage.arrayBuffer())
      : null;
    return {
      projectId,
      page,
      bytes,
      auxImageBytes,
      transport: "multipart",
      uploadMode,
    };
  }

  // Legacy JSON fallback kept strictly for backwards compatibility with existing callers/tests.
  const body = await request.json().catch(() => ({}));
  const projectId = String(body.projectId || "").trim();
  const page = Math.max(1, Math.floor(Number(body.page) || 1));
  if (body.pdfBase64) {
    return {
      projectId,
      page,
      bytes: Buffer.from(String(body.pdfBase64), "base64"),
      auxImageBytes: null,
      transport: "json_legacy",
      uploadMode: "json_pdf_base64",
    };
  }
  if (body.imageBase64) {
    return {
      projectId,
      page: 1,
      bytes: Buffer.from(String(body.imageBase64), "base64"),
      auxImageBytes: null,
      transport: "json_legacy",
      uploadMode: "json_image_base64",
    };
  }
  return { projectId, page, bytes: null, auxImageBytes: null, transport: "json_legacy", uploadMode: "missing" };
}

function summarizeVector(v) {
  if (!v) return null;
  const pipeSegments = v.pipeSegments?.length || 0;
  const circles = v.circles?.length || 0;
  const pdfShxTexts = v.pdfShxTexts?.length || 0;
  const shxClusters = v.shxTextClusters?.length || 0;
  return {
    isVectorCad: pipeSegments > 0 || circles > 0 || pdfShxTexts > 0,
    tier: v.tierDecision?.recommendedTier || "T1_VECTOR",
    pipeSegments,
    circles,
    pdfShxTexts,
    shxClusters,
  };
}

/**
 * POST /api/read-local
 *
 * Preferred: `multipart/form-data` carrying `projectId`, `page` (default 1), and
 * `file` (a single extracted PDF page via pdf-lib OR an optimized binary JPEG/PNG,
 * plus optional `image` raster helper). Backwards-compatible with legacy JSON.
 *
 * Execution strategy (100% Apache 2.0 / MIT, zero AGPL / zero PyMuPDF):
 *   1. Tier 1 CAD Vector-First inspection (`extractVectorPdf` via PDF.js) on PDFs.
 *   2. Deterministic OpenCV + Tesseract (`tools/iso-read.py`) when installed, OR
 *      seamless native **RapidOCR ONNX CPU** (`tools/iso-rapidocr.py`, `OMP_NUM_THREADS=2`,
 *      `OPENBLAS_NUM_THREADS=2`) when RapidOCR ONNX is present on the server (including
 *      hosts without `tesseract-ocr` / `poppler-utils`).
 */
export async function POST(request) {
  let dir = null;
  try {
    const input = await parseReadLocalInput(request);
    const { projectId, page, bytes, auxImageBytes, transport, uploadMode } = input;
    if (!projectId || !bytes || bytes.length === 0) {
      return Response.json(
        { error: "projectId و فایل نقشه (file یا pdfBase64) الزامی است.", stage: "upload" },
        { status: 400 },
      );
    }

    const { db, membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.RUN_EXTRACTION);

    const totalUploadBytes = bytes.length + (auxImageBytes?.length || 0);
    if (totalUploadBytes > MAX_UPLOAD_BYTES) {
      return Response.json(
        { error: "فایل ارسالی بزرگ‌تر از ۴۰ مگابایت است.", stage: "upload" },
        { status: 413 },
      );
    }

    const detected = detectFileKind(bytes);
    if (!detected) {
      return Response.json(
        { error: "قالب فایل پشتیبانی نمی‌شود؛ فایل PDF یا تصویر PNG/JPG ارسال کنید.", stage: "upload" },
        { status: 400 },
      );
    }

    dir = await mkdtemp(path.join(tmpdir(), "isoread-"));
    const file = path.join(dir, `sheet${detected.ext}`);
    await writeFile(file, bytes);

    const styles = forReader(await withProject(db, projectId, () => listStyles(db, { projectId })));
    const tplFile = path.join(dir, "templates.json");
    await writeFile(tplFile, JSON.stringify(styles));

    const ocrEnv = {
      ...process.env,
      OMP_NUM_THREADS: process.env.OMP_NUM_THREADS || "2",
      OPENBLAS_NUM_THREADS: process.env.OPENBLAS_NUM_THREADS || "2",
      OMP_THREAD_LIMIT: process.env.OMP_THREAD_LIMIT || "2",
    };

    const t0 = Date.now();

    // Tier 1: Direct PDF.js CAD vector inspection (non-fatal on raster PDFs)
    const vectorRaw = detected.kind === "pdf"
      ? await extractVectorPdf(bytes, { pageNumber: page }).catch(() => null)
      : null;
    const vectorSummary = summarizeVector(vectorRaw);

    // Check which local OCR engines are installed on this host
    const [rapidProbe, legacyMissing] = await Promise.all([
      probeRapidOcr(),
      readerMissing().catch(() => []),
    ]);

    const legacyCanRun = legacyMissing.length === 0 || (detected.kind === "image" && !legacyMissing.some((m) => m.pkg === "tesseract-ocr" || m.pkg === "python3-opencv"));

    // Resolve an OCR-ready image path for RapidOCR ONNX (no pdftoppm required when image or embedded JPEG exists)
    async function resolveImageForRapidOcr() {
      if (detected.kind === "image") return file;
      if (auxImageBytes && detectFileKind(auxImageBytes)?.kind === "image") {
        const auxPath = path.join(dir, "aux-sheet.jpg");
        await writeFile(auxPath, auxImageBytes);
        return auxPath;
      }
      // Fast MIT pdf-lib embedded JPEG extraction (handles scanned isometric PDFs in ~5ms without poppler)
      const embedded = await extractEmbeddedImageFromPdf(bytes, page);
      if (embedded) {
        const embPath = path.join(dir, `embedded${embedded.ext}`);
        await writeFile(embPath, embedded.bytes);
        return embPath;
      }
      // Fallback to pdftoppm ONLY if installed on host
      if (!legacyMissing.some((m) => m.pkg === "poppler-utils")) {
        const pngPrefix = path.join(dir, "rapid");
        await run(
          "pdftoppm",
          ["-r", "150", "-gray", "-png", "-singlefile", "-f", String(page), "-l", String(page), file, pngPrefix],
          { timeout: 30_000, env: ocrEnv },
        );
        return `${pngPrefix}.png`;
      }
      return null;
    }

    let r = null;
    let rapidInfo = {
      available: Boolean(rapidProbe.available),
      engine: rapidProbe.available ? rapidProbe.engine : "tesseract-fallback",
      license: "Apache-2.0",
      itemCount: 0,
      ms: 0,
      reason: rapidProbe.reason || null,
    };

    if (legacyCanRun) {
      let out;
      try {
        ({ stdout: out } = await run(
          "python3",
          ["-I", path.join(process.cwd(), "tools/iso-read.py"), file, "--page", String(page), "--templates", tplFile],
          { timeout: 110_000, maxBuffer: 1 << 24, env: ocrEnv },
        ));
        r = JSON.parse(out);
      } catch (e) {
        if (!rapidProbe.available) {
          const detail = String(e.stderr || e.message || "").trim().split("\n").filter(Boolean).slice(-3).join(" | ");
          const isTimeout = Boolean(e.killed || e.signal === "SIGTERM" || /timed out/i.test(String(e.message || "")));
          return Response.json(
            {
              error: isTimeout
                ? "پردازش OCR روی سرور از سقف زمانی عبور کرد. لطفاً تک‌برگ سبک‌تر امتحان کنید."
                : `خواندن بدون مدل ناموفق بود: ${detail || "خطای اجرای موتور پایتون"}`,
              detail: detail || null,
              stage: "ocr",
            },
            { status: isTimeout ? 504 : 500 },
          );
        }
      }
    }

    // Run RapidOCR ONNX CPU (primary on hosts without tesseract/poppler, enrichment otherwise)
    if (rapidProbe.available) {
      const rt0 = Date.now();
      try {
        const imgPath = await resolveImageForRapidOcr();
        if (imgPath) {
          const ocrRes = await runRapidOcr({ imagePath: imgPath, allowLegacyFallback: false });
          rapidInfo = {
            available: true,
            engine: ocrRes.metadata.ocrEngine,
            license: ocrRes.metadata.license,
            itemCount: ocrRes.items.length,
            ms: Date.now() - rt0,
            reason: null,
          };
          if (!r) {
            // Read image dimensions for normalized overlay coordinates
            let imgW = 0, imgH = 0;
            for (const it of ocrRes.items) {
              if (Array.isArray(it.bbox) && it.bbox.length >= 4) {
                imgW = Math.max(imgW, Number(it.bbox[2]) || 0);
                imgH = Math.max(imgH, Number(it.bbox[3]) || 0);
              }
            }
            r = parseRapidOcrSheet({
              items: ocrRes.items,
              width: imgW || 2400,
              height: imgH || 3400,
              vector: vectorRaw,
            });
          }
        } else if (!r && vectorSummary?.isVectorCad) {
          // Pure vector CAD PDF with no raster image and no pdftoppm: return Tier 1 vector extraction directly
          r = parseRapidOcrSheet({ items: [], width: 1000, height: 1000, vector: vectorRaw });
          rapidInfo = {
            available: true,
            engine: "pdfjs-vector-first + rapidocr-onnx-cpu",
            license: "Apache-2.0",
            itemCount: (vectorRaw?.nativeTexts?.length || 0) + (vectorRaw?.pdfShxTexts?.length || 0),
            ms: Date.now() - rt0,
            reason: null,
          };
        }
      } catch (e) {
        const detail = String(e.stderr || e.message || "").trim().split("\n").filter(Boolean).slice(-3).join(" | ");
        rapidInfo = {
          available: false,
          engine: "tesseract-fallback",
          license: "Apache-2.0",
          itemCount: 0,
          ms: Date.now() - rt0,
          reason: detail || "RapidOCR error",
        };
        if (!r) {
          const isTimeout = Boolean(e.killed || e.signal === "SIGTERM" || /timed out/i.test(String(e.message || "")));
          return Response.json(
            {
              error: isTimeout
                ? "پردازش RapidOCR ONNX روی سرور از سقف زمانی عبور کرد."
                : `خطای موتور RapidOCR ONNX: ${detail || "خطای اجرای پایتون"}`,
              detail: detail || null,
              stage: "ocr",
            },
            { status: isTimeout ? 504 : 500 },
          );
        }
      }
    }

    if (!r) {
      if (legacyMissing.length) {
        return Response.json(
          { error: readerMissingText(legacyMissing), missing: legacyMissing.map((m) => m.pkg), stage: "ocr" },
          { status: 501 },
        );
      }
      return Response.json(
        { error: "هیچ موتور OCR فعالی برای پردازش این فایل در دسترس نبود.", stage: "ocr" },
        { status: 500 },
      );
    }

    const key = (no) => String(no).split("-").map(Number);
    const marks = (Array.isArray(r.marks) ? r.marks : [])
      .map(({ no, shape, outline, label, at, weldAt, weldDot }) => ({
        no,
        shape,
        outline,
        label,
        ...(Array.isArray(at) ? { at } : {}),
        ...(Array.isArray(weldAt) ? { weldAt, weldDot: Boolean(weldDot) } : {}),
      }))
      .sort((a, b) => {
        const [x, y] = [key(a.no), key(b.no)];
        return x[0] - y[0] || (x[1] || 0) - (y[1] || 0);
      });

    const meta = { drawingNo: r.meta?.drawingNo ?? null, sheet: r.meta?.sheet ?? null, rev: r.meta?.rev ?? null };
    const tags = (r.tags || []).map(({ kind, no, at }) => ({ kind, no, ...(Array.isArray(at) ? { at } : {}) }));
    const lineData = Object.fromEntries(
      Object.entries(r.lineData || {}).map(([k, v]) => [k, typeof v === "string" && v.trim() ? v.trim() : null]),
    );
    const bom = (Array.isArray(r.bom) ? r.bom : [])
      .filter((b) => Number.isInteger(b?.pt))
      .map((b) => ({
        pt: b.pt,
        group: b.group || null,
        description: String(b.description || "").slice(0, 200),
        diam: b.diam ?? null,
        stockCode: b.stockCode || null,
        qty: Number.isFinite(b.qty) ? b.qty : null,
        qtyUnit: b.qtyUnit || null,
      }));
    const cutLengths = (Array.isArray(r.cutLengths) ? r.cutLengths : [])
      .filter((c) => Number.isInteger(c?.piece) && Number.isFinite(c?.lengthMm))
      .map((c) => ({ piece: c.piece, lengthMm: c.lengthMm, nps: Number.isFinite(c.nps) ? c.nps : null, ns: c.ns || null }));
    const weldDots = (Array.isArray(r.weldDots) ? r.weldDots : []).filter((d) => Array.isArray(d) && d.length === 2 && d.every(Number.isFinite));
    const socketEnds = (Array.isArray(r.socketEnds) ? r.socketEnds : []).filter((d) => Array.isArray(d) && d.length === 2 && d.every(Number.isFinite));
    const style = r.style === "generic" ? "generic" : "golden";
    const fingerprint = Array.isArray(r.fingerprint) ? r.fingerprint.filter((w) => typeof w === "string").slice(0, 600) : null;
    const template = r.template && typeof r.template === "object"
      ? {
          id: r.template.id ?? null,
          name: String(r.template.name || ""),
          score: Number(r.template.score) || 0,
          read: r.template.read || {},
          conflicts: Array.isArray(r.template.conflicts) ? r.template.conflicts : [],
        }
      : null;

    return Response.json({
      marks,
      tags,
      meta,
      lineData,
      bom,
      cutLengths,
      weldDots,
      socketEnds,
      style,
      fingerprint,
      template,
      orientation: r.orientation ?? 0,
      ms: Date.now() - t0,
      uploadBytes: totalUploadBytes,
      inputKind: detected.kind,
      transport,
      uploadMode,
      vector: vectorSummary,
      ocrEngine: rapidInfo.engine,
      rapidOcr: rapidInfo,
      reader: rapidInfo.available
        ? "RapidOCR ONNX (Apache-2.0, CPU) + Tier 1 Vector"
        : "tools/iso-read.py (OpenCV + tesseract, no model)",
    });
  } catch (e) {
    return errorResponse(e);
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
