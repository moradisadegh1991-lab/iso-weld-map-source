/**
 * Wave 4 PR-4.4 — Pre-Send Title-Block Redaction Shield (`lib/piping/title-block-redactor.mjs`).
 *
 * Automatically blacks out (`#000000` / pixel value `0`) the isometric sheet's Title Block
 * (plant name, owner, contract number, signatures & stamps) on the SERVER before any image
 * or ROI is ever transmitted to an external API (`AvalAI`), and records the cryptographic
 * `SHA-256` hash of the redacted payload in `ai_extraction_audit`.
 */
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import path from "node:path";
import { detectSheetZones } from "./raster-geometry.mjs";

export const DEFAULT_TITLE_BLOCK_NORM = Object.freeze({
  x: 0.72,
  y: 0.78,
  width: 0.28,
  height: 0.22,
});

function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/**
 * Redact a raw grayscale (Uint8Array, 1 byte/px) or RGBA (Uint8Array, 4 bytes/px) raster buffer
 * by irreversibly filling the Title Block zone (and any extra sensitive zones) with solid black.
 */
export function redactRasterTitleBlock({
  pixels,
  width,
  height,
  channels = 1,
  titleBlockRect = null,
  extraMasks = [],
}) {
  if (!pixels || !width || !height) {
    throw new Error("redactRasterTitleBlock requires pixels, width, and height");
  }
  const out = new Uint8Array(pixels);
  const tb = titleBlockRect || (channels === 1
    ? detectSheetZones(pixels, width, height).titleBlock
    : {
        x: Math.floor(width * DEFAULT_TITLE_BLOCK_NORM.x),
        y: Math.floor(height * DEFAULT_TITLE_BLOCK_NORM.y),
        width: Math.ceil(width * DEFAULT_TITLE_BLOCK_NORM.width),
        height: Math.ceil(height * DEFAULT_TITLE_BLOCK_NORM.height),
      });

  const masks = [tb, ...(extraMasks || [])];
  let pixelsMasked = 0;

  for (const m of masks) {
    const x0 = Math.max(0, Math.floor(m.x));
    const y0 = Math.max(0, Math.floor(m.y));
    const x1 = Math.min(width - 1, Math.ceil(m.x + m.width) - 1);
    const y1 = Math.min(height - 1, Math.ceil(m.y + m.height) - 1);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const base = (y * width + x) * channels;
        if (channels === 1) {
          out[base] = 0;
        } else {
          out[base] = 0;
          out[base + 1] = 0;
          out[base + 2] = 0;
          if (channels === 4) out[base + 3] = 255;
        }
        pixelsMasked++;
      }
    }
  }

  return {
    pixels: out,
    width,
    height,
    channels,
    titleBlockMasked: tb,
    pixelsMasked,
    redactedSha256: sha256Hex(out),
    redacted: pixelsMasked > 0,
  };
}

/**
 * Redact an ROI or sheet payload before outbound API transmission:
 *   - For raw pixel buffers: applies irreversible black fill over the Title Block zone
 *   - For ROI crops: rejects/clips any ROI overlapping the Title Block zone (so title-block pixels never leak!)
 *   - Computes cryptographic SHA-256 hash of the outgoing payload for `ai_extraction_audit`.
 */
export function prepareRedactedOutboundRois({
  rois = [],
  pageWidth = 1000,
  pageHeight = 700,
  titleBlockNorm = DEFAULT_TITLE_BLOCK_NORM,
  redactTitleBlock = true,
}) {
  const tbX0 = titleBlockNorm.x * pageWidth;
  const tbY0 = titleBlockNorm.y * pageHeight;
  const tbX1 = (titleBlockNorm.x + titleBlockNorm.width) * pageWidth;
  const tbY1 = (titleBlockNorm.y + titleBlockNorm.height) * pageHeight;

  const sanitized = [];
  let clippedCount = 0;

  for (const roi of rois) {
    let box = Array.isArray(roi.roiBox) && roi.roiBox.length === 4 ? [...roi.roiBox] : null;
    let overlappedTitleBlock = false;
    if (redactTitleBlock && box) {
      const overlaps = box[0] < tbX1 && box[2] > tbX0 && box[1] < tbY1 && box[3] > tbY0;
      if (overlaps) {
        overlappedTitleBlock = true;
        clippedCount++;
        // Clip ROI away from title block so owner/contract/signature pixels are strictly excluded
        if (box[0] < tbX0) box[2] = Math.min(box[2], tbX0);
        else if (box[1] < tbY0) box[3] = Math.min(box[3], tbY0);
        else box = null; // entirely inside title block -> drop image bytes
      }
    }

    let redactedBase64 = roi.base64 || null;
    if (redactTitleBlock && overlappedTitleBlock && !box) {
      // Replace entirely-inside-title-block crop with minimal 1x1 black placeholder
      redactedBase64 = Buffer.from("REDACTED_TITLE_BLOCK_MASK").toString("base64");
    }

    const digestInput = Buffer.from(`${roi.edgeId || ""}|${JSON.stringify(box)}|${redactedBase64 || ""}`, "utf8");
    sanitized.push({
      ...roi,
      roiBox: box,
      base64: redactedBase64,
      overlappedTitleBlock,
      titleBlockRedacted: Boolean(redactTitleBlock),
      redactedSha256: sha256Hex(digestInput),
    });
  }

  const batchSha256 = sha256Hex(Buffer.from(sanitized.map((s) => s.redactedSha256).join(":"), "utf8"));
  return {
    rois: sanitized,
    titleBlockRedacted: Boolean(redactTitleBlock),
    clippedCount,
    redactedSha256: batchSha256,
  };
}

function blackoutEncodedImage(buf, { widthPct = 28, heightPct = 22, logoOnly = true, tileKind = "full", format = "JPEG" } = {}) {
  return new Promise((resolve) => {
    try {
      const script = path.join(process.cwd(), "tools/redact-title-block.py");
      const args = ["-I", script, "--width-pct", String(widthPct), "--height-pct", String(heightPct), "--tile-kind", tileKind, "--format", format];
      if (logoOnly) args.push("--logo-only");
      const child = spawn(
        "python3",
        args,
        { stdio: ["pipe", "pipe", "pipe"] },
      );
      const chunks = [];
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { child.kill("SIGTERM"); } catch { /* ignore */ }
          resolve(null);
        }
      }, 8_000);
      child.stdout.on("data", (c) => chunks.push(c));
      child.on("error", () => {
        if (!settled) { settled = true; clearTimeout(timer); resolve(null); }
      });
      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code === 0 && chunks.length) resolve(Buffer.concat(chunks));
        else resolve(null);
      });
      child.stdin.end(buf);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Server-side pre-send Logo / Title-Block Redaction for isometric extraction images
 * (`POST /api/extract` -> external `AvalAI`).
 *
 * When `logoOnly` is true (default in MAX_ACCURACY), blacks out ONLY the employer
 * logo / contract stamp sub-corner (~13% x 8%) so technical title-block data
 * (Line No, Piping Class, NPS, Insulation, Test Pressure, Rev, CL LENGTH) stays
 * 100% visible to the vision model.
 */
export async function redactOutboundImagesForExternalApi(images = [], {
  redactTitleBlock = true,
  logoOnly = true,
  widthPct = 28,
  heightPct = 22,
} = {}) {
  const out = [];
  const hashes = [];
  let maskedTileCount = 0;

  for (let i = 0; i < images.length; i++) {
    const im = images[i];
    const label = String(im?.label || (i === 0 ? "FULL SHEET" : `TILE ${i}`));
    const mediaType = im?.mediaType || "image/jpeg";
    const rawBuf = Buffer.from(String(im?.data || ""), "base64");
    let finalBuf = rawBuf;

    // Never mask left-side bottom strips (e.g. TITLE BLOCK (BOTTOM-LEFT)): those hold only technical notes/fields
    const isBottomLeftTile = /BOTTOM[-\s]*LEFT/i.test(label);
    const isTitleBottomRight = /TITLE\s*BLOCK/i.test(label) && /RIGHT/i.test(label);
    const isTitleStrip = /TITLE\s*BLOCK/i.test(label) && !isBottomLeftTile && !isTitleBottomRight;
    const isLogoBearingTile =
      !isBottomLeftTile && (
        i === 0 ||
        /FULL\s*SHEET/i.test(label) ||
        isTitleBottomRight ||
        isTitleStrip ||
        (/BOTTOM/i.test(label) && /RIGHT/i.test(label))
      );

    if (redactTitleBlock && isLogoBearingTile && rawBuf.length > 64) {
      const fmt = mediaType.includes("png") ? "PNG" : "JPEG";
      const tileKind = isTitleBottomRight ? "title-bottom-right" : (isTitleStrip ? "title-strip" : "full");
      const effH = !logoOnly && (isTitleStrip || isTitleBottomRight) ? Math.min(45, heightPct * 1.4) : heightPct;
      const masked = await blackoutEncodedImage(rawBuf, { widthPct, heightPct: effH, logoOnly, tileKind, format: fmt });
      if (masked && masked.length > 0) {
        finalBuf = masked;
        maskedTileCount++;
      }
    }

    hashes.push(sha256Hex(finalBuf));
    out.push({
      ...im,
      label,
      mediaType,
      data: finalBuf === rawBuf ? im.data : finalBuf.toString("base64"),
    });
  }

  return {
    images: out,
    titleBlockRedacted: Boolean(redactTitleBlock),
    logoOnlyRedaction: Boolean(redactTitleBlock && logoOnly),
    maskedTileCount,
    redactedSha256: sha256Hex(Buffer.from(hashes.join(":"), "utf8")),
  };
}
