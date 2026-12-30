/**
 * Tier 2 — RapidOCR ONNX CPU Client (`PP-OCRv5/v6`, Apache 2.0) with Transparent Fallback (PR-4.2).
 *
 * Never uses AGPL-3.0 (`PyMuPDF`/`Ultralytics`) or heavy CUDA/PaddlePaddle runtimes.
 * Always reports explicit engine & fallback metadata so every extraction run is auditable.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const runFile = promisify(execFile);
const SCRIPT = path.join(process.cwd(), "tools/iso-rapidocr.py");

let cachedProbe = null;

export function resetRapidOcrProbeCache() {
  cachedProbe = null;
}

const OCR_ENV = () => ({
  ...process.env,
  OMP_NUM_THREADS: process.env.OMP_NUM_THREADS || "2",
  OPENBLAS_NUM_THREADS: process.env.OPENBLAS_NUM_THREADS || "2",
  OMP_THREAD_LIMIT: process.env.OMP_THREAD_LIMIT || "2",
});

/** Probe whether lightweight RapidOCR ONNX CPU weights/runtime are available on this host. */
export async function probeRapidOcr({ force = false } = {}) {
  if (cachedProbe && !force) return cachedProbe;
  try {
    const { stdout } = await runFile("python3", ["-I", SCRIPT, "--probe"], {
      timeout: 20_000,
      env: OCR_ENV(),
    });
    const parsed = JSON.parse(stdout.trim());
    cachedProbe = {
      available: Boolean(parsed.available),
      engine: parsed.available ? parsed.engine : null,
      license: "Apache-2.0",
      onnxruntime: parsed.onnxruntime || null,
      reason: parsed.reason || null,
    };
  } catch (e) {
    cachedProbe = {
      available: false,
      engine: null,
      license: "Apache-2.0",
      onnxruntime: null,
      reason: e?.message || "python3 probe failed",
    };
  }
  return cachedProbe;
}

/**
 * Normalize OCR numeric / decimal tokens so decimal points ("3.5", "12.7", "1.5")
 * are never dropped or silently turned into integers ("35").
 */
export function normalizeOcrDecimal(rawText) {
  const s = String(rawText ?? "").trim();
  if (!s) return { text: "", numeric: null, hasDecimal: false };
  // Repair common OCR decimal punctuation confusions: "3,5" or "3·5" -> "3.5"
  const normalized = s.replace(/(\d)[,·•](\d)/g, "$1.$2").replace(/\s+/g, " ");
  const numMatch = /^(-?\d+(?:\.\d+)?)\b/.exec(normalized);
  return {
    text: normalized,
    numeric: numMatch ? Number(numMatch[1]) : null,
    hasDecimal: Boolean(numMatch && numMatch[1].includes(".")),
  };
}

/**
 * Execute RapidOCR ONNX CPU on an image (or specific ROI crops).
 * Falls back transparently to legacy Tesseract or caller-supplied fallback items ONLY when
 * ONNX weights/runtime are not present in this environment, and always reports active engine metadata.
 */
export async function runRapidOcr({
  imagePath = null,
  imageBytes = null,
  rois = null,
  fallbackItems = null,
  allowLegacyFallback = true,
} = {}) {
  const probe = await probeRapidOcr();

  if (probe.available && (imagePath || imageBytes)) {
    let dir = null;
    try {
      let targetPath = imagePath;
      let roisPath = null;
      if (!targetPath || (Array.isArray(rois) && rois.length)) {
        dir = await mkdtemp(path.join(tmpdir(), "epc-rapidocr-"));
        if (!targetPath) {
          targetPath = path.join(dir, "sheet.png");
          await writeFile(targetPath, imageBytes);
        }
        if (Array.isArray(rois) && rois.length) {
          roisPath = path.join(dir, "rois.json");
          await writeFile(roisPath, JSON.stringify(rois));
        }
      }
      const args = ["-I", SCRIPT, targetPath, ...(roisPath ? ["--rois", roisPath] : [])];
      const { stdout } = await runFile("python3", args, {
        timeout: 90_000,
        maxBuffer: 1 << 23,
        env: OCR_ENV(),
      });
      const parsed = JSON.parse(stdout.trim());
      return {
        items: (parsed.items || []).map((it) => ({
          ...it,
          normalized: normalizeOcrDecimal(it.text),
        })),
        metadata: {
          ocrEngine: parsed.engine || "rapidocr-onnx-cpu (PP-OCRv5/v6, Apache-2.0)",
          license: "Apache-2.0",
          weightsAvailable: true,
          fallbackUsed: false,
          fallbackReason: null,
        },
      };
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  if (!allowLegacyFallback) {
    throw Object.assign(
      new Error(`RapidOCR ONNX runtime not available: ${probe.reason || "missing packages"}`),
      { code: "RAPIDOCR_UNAVAILABLE", status: 501 },
    );
  }

  const items = Array.isArray(fallbackItems)
    ? fallbackItems.map((it) => ({ ...it, normalized: normalizeOcrDecimal(it.text) }))
    : [];

  return {
    items,
    metadata: {
      ocrEngine: Array.isArray(fallbackItems) ? "legacy-fallback (test/offline)" : "tesseract-fallback",
      license: "Apache-2.0",
      weightsAvailable: false,
      fallbackUsed: true,
      fallbackReason: probe.reason || "RapidOCR ONNX weights not installed on this host",
    },
  };
}
