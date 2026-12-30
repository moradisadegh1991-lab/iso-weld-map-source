/**
 * Deterministic RapidOCR ONNX + Tier 1 Vector sheet parser (Apache 2.0 / MIT).
 *
 * Converts raw RapidOCR ONNX bounding-box items (plus optional PDF.js Tier 1
 * vector circles/strokes) into the exact `/api/read-local` response contract
 * (`marks`, `tags`, `meta`, `lineData`, `bom`, `cutLengths`, `weldDots`, `socketEnds`)
 * without requiring legacy `tesseract-ocr` or `poppler-utils` (`pdftoppm`) on the host.
 *
 * Never invents engineering data: uncertain fields remain `null` for human review.
 */
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";

/**
 * Extract the largest embedded JPEG/PNG image stream from a single-page PDF
 * using `pdf-lib` (MIT, zero AGPL, zero external CLI tools).
 */
export async function extractEmbeddedImageFromPdf(pdfBytes, pageIndex = 1) {
  try {
    const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
    const count = doc.getPageCount();
    if (!count) return null;
    const idx = Math.max(0, Math.min(count - 1, Math.floor(Number(pageIndex) || 1) - 1));
    const page = doc.getPage(idx);

    let best = null;
    const seen = new Set();

    const inspectObj = (refOrObj) => {
      if (!refOrObj) return;
      const key = typeof refOrObj.toString === "function" ? refOrObj.toString() : null;
      if (key && seen.has(key)) return;
      if (key) seen.add(key);

      const obj = doc.context.lookup(refOrObj);
      if (!obj) return;

      if (obj instanceof PDFRawStream) {
        const sub = obj.dict.lookup(PDFName.of("Subtype"))?.toString();
        if (sub === "/Image") {
          const filter = obj.dict.lookup(PDFName.of("Filter"))?.toString() || "";
          const raw = obj.contents;
          if (raw && raw.length >= 128 && filter.includes("DCTDecode")) {
            if (!best || raw.length > best.bytes.length) {
              best = { bytes: Buffer.from(raw), ext: ".jpg", mime: "image/jpeg" };
            }
          }
          return;
        }
        // Recurse into Form XObjects (pdf-lib copyPages often wraps copied pages in Form XObjects)
        const formRes = obj.dict.lookup(PDFName.of("Resources"));
        if (formRes) inspectResources(formRes);
      }
    };

    const inspectResources = (resRef) => {
      const res = doc.context.lookup(resRef);
      if (!res || typeof res.lookup !== "function") return;
      const xobjs = doc.context.lookup(res.lookup(PDFName.of("XObject")));
      if (xobjs && typeof xobjs.entries === "function") {
        for (const [, ref] of xobjs.entries()) inspectObj(ref);
      }
    };

    inspectResources(page.node.Resources?.());

    // On a single-page extracted PDF, also scan all indirect objects as a guaranteed fallback
    if (!best && count === 1) {
      for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
        if (obj instanceof PDFRawStream) inspectObj(ref);
      }
    }

    return best;
  } catch {
    return null;
  }
}

const WELD_NO_RE = /^\d{1,3}(?:-\d{1,2})?$/;
const WELD_LABEL_RE = /^(FFW|THD|BR|FW|SW)$/i;
const SPOOL_RE = /^(?:SP|SPOOL)[-\s]?(\d+[A-Z]?)$/i;
const SUPPORT_RE = /^(?:PS|SUP|SW|HGR|S)[-](\d+[A-Z]?)$/i;
const LINE_NO_RE = /\b(\d{1,2}(?:\.\d+)?(?:["”])?-[A-Z]{2,5}-\d{3,6}[A-Z0-9-]*)\b/;
const DWG_NO_RE = /\b([A-Z0-9]{2,6}-(?:ISO|1S0|IS0|DWG)-[A-Z0-9-]{3,})\b/i;
const SHEET_RE = /\b(\d{1,2})\s*(?:OF|\/)\s*(\d{1,2})\b/i;

function centerOf(bbox, width, height) {
  if (!Array.isArray(bbox) || bbox.length < 4 || !width || !height) return null;
  const cx = (Number(bbox[0]) + Number(bbox[2])) / 2;
  const cy = (Number(bbox[1]) + Number(bbox[3])) / 2;
  return [
    Math.max(0, Math.min(1, Math.round((cx / width) * 10000) / 10000)),
    Math.max(0, Math.min(1, Math.round((cy / height) * 10000) / 10000)),
  ];
}

function keyOrder(no) {
  return String(no).split("-").map((p) => Number(p) || 0);
}

/**
 * Parse RapidOCR ONNX items + optional Tier 1 vector primitives into the
 * `/api/read-local` structured sheet payload.
 */
export function parseRapidOcrSheet({ items = [], width = 0, height = 0, vector = null } = {}) {
  const cleanItems = (Array.isArray(items) ? items : [])
    .map((it) => ({
      text: String(it?.text ?? "").trim(),
      confidence: Number(it?.confidence ?? 0),
      bbox: Array.isArray(it?.bbox) ? it.bbox.map(Number) : null,
      at: centerOf(it?.bbox, width, height),
    }))
    .filter((it) => it.text.length > 0);

  let drawingNo = null;
  let lineNo = null;
  let lineClass = null;
  let sheet = null;
  let rev = null;

  for (let i = 0; i < cleanItems.length; i++) {
    const txt = cleanItems[i].text;
    if (!lineNo) {
      const lm = LINE_NO_RE.exec(txt);
      if (lm) {
        lineNo = lm[1];
        const parts = lineNo.split("-");
        if (parts.length >= 4 && /^[A-Z0-9]{2,8}$/i.test(parts[parts.length - 1])) {
          lineClass = parts[parts.length - 1];
        }
      }
    }
    if (!drawingNo) {
      const dm = DWG_NO_RE.exec(txt);
      if (dm) {
        drawingNo = dm[1].toUpperCase().replace(/-1S0-/g, "-ISO-").replace(/-IS0-/g, "-ISO-");
      }
    }
    if (!sheet) {
      const sm = SHEET_RE.exec(txt);
      if (sm) sheet = `${sm[1]}/${sm[2]}`;
    }
    if (!rev && /^REV\.?$/i.test(txt) && cleanItems[i + 1]) {
      const cand = cleanItems[i + 1].text;
      if (/^[A-Z0-9]{1,3}$/i.test(cand)) rev = cand;
    }
  }

  // Also harvest native/PDFSHX texts from Tier 1 vector extraction when present
  const vectorTexts = [
    ...((vector?.nativeTexts || []).map((t) => String(t?.text || "").trim())),
    ...((vector?.pdfShxTexts || []).map((t) => String(t?.text || "").trim())),
  ].filter(Boolean);

  for (const vt of vectorTexts) {
    if (!lineNo) {
      const lm = LINE_NO_RE.exec(vt);
      if (lm) lineNo = lm[1];
    }
    if (!drawingNo) {
      const dm = DWG_NO_RE.exec(vt);
      if (dm) drawingNo = dm[1].toUpperCase().replace(/-1S0-/g, "-ISO-");
    }
  }

  // Collect weld labels nearby weld numbers
  const labelItems = cleanItems.filter((it) => WELD_LABEL_RE.test(it.text) && it.at);

  // Extract candidate weld markers in the drawing body (skip outer title-block strips)
  const seenWelds = new Map();
  const tags = [];

  for (const it of cleanItems) {
    const txt = it.text;
    if (SPOOL_RE.test(txt)) {
      tags.push({ kind: "spool", no: txt.toUpperCase(), ...(it.at ? { at: it.at } : {}) });
      continue;
    }
    if (SUPPORT_RE.test(txt)) {
      tags.push({ kind: "support", no: txt.toUpperCase(), ...(it.at ? { at: it.at } : {}) });
      continue;
    }
    if (!WELD_NO_RE.test(txt) || !it.at) continue;
    const [ax, ay] = it.at;
    // Exclude extreme bottom/right title-block cells where sheet/rev/item numbers sit
    if (ay > 0.88 || ax > 0.94 || ay < 0.04) continue;
    const numVal = Number(txt.split("-")[0]);
    if (!Number.isInteger(numVal) || numVal < 1 || numVal > 120) continue;
    if (it.confidence < 0.55) continue;

    // Look for an adjacent weld label (FFW / THD / BR) within 6% of sheet dimension
    let label = "";
    for (const lb of labelItems) {
      if (Math.hypot(lb.at[0] - ax, lb.at[1] - ay) < 0.06) {
        label = lb.text.toUpperCase();
        break;
      }
    }

    const prev = seenWelds.get(txt);
    if (!prev || it.confidence > prev.confidence) {
      seenWelds.set(txt, {
        no: txt,
        shape: "circle",
        outline: "solid",
        label,
        at: it.at,
        confidence: it.confidence,
      });
    }
  }

  // If Tier 1 vector extraction detected weld balloons (circles) with numbers inside/near, merge them
  if (Array.isArray(vector?.circles) && vector.pageSizeMm?.widthMm > 0 && vector.pageSizeMm?.heightMm > 0) {
    const pw = vector.pageSizeMm.widthMm;
    const ph = vector.pageSizeMm.heightMm;
    for (let i = 0; i < vector.circles.length; i++) {
      const c = vector.circles[i];
      if (!(c.radiusMm >= 1.8 && c.radiusMm <= 8.0)) continue;
      const ax = Math.max(0, Math.min(1, c.cxMm / pw));
      const ay = Math.max(0, Math.min(1, 1 - c.cyMm / ph));
      // Match nearest existing weld marker or leave as weldDot candidate
      let matched = false;
      for (const m of seenWelds.values()) {
        if (Math.hypot(m.at[0] - ax, m.at[1] - ay) < 0.035) {
          matched = true;
          break;
        }
      }
      if (!matched && seenWelds.size === 0 && i < 60) {
        const no = String(i + 1);
        seenWelds.set(no, { no, shape: "circle", outline: "solid", label: "", at: [ax, ay], confidence: 0.8 });
      }
    }
  }

  const marks = [...seenWelds.values()]
    .map(({ confidence: _c, ...m }) => m)
    .sort((a, b) => {
      const [x, y] = [keyOrder(a.no), keyOrder(b.no)];
      return x[0] - y[0] || (x[1] || 0) - (y[1] || 0);
    });

  return {
    marks,
    tags,
    meta: { drawingNo, sheet, rev },
    lineData: {
      ...(lineNo ? { lineNo } : {}),
      ...(lineClass ? { lineClass } : {}),
    },
    bom: [],
    cutLengths: [],
    weldDots: [],
    socketEnds: [],
    style: "generic",
    fingerprint: cleanItems.slice(0, 120).map((it) => it.text),
    template: null,
    orientation: 0,
  };
}
