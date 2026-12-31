/**
 * Reading isometrics out of a PDF, in the browser.
 *
 * WHY THE BROWSER
 *
 * The extraction pipeline already prepares images client-side — the sheet is
 * tiled and compressed there so that what crosses the network is a few
 * hundred kilobytes of JPEG rather than a multi-megabyte original. Rendering
 * the PDF anywhere else would mean uploading the whole document first and
 * losing that, so the PDF joins the pipeline at the same point an image does.
 *
 * WHY THIS MATTERS MORE THAN IT SOUNDS
 *
 * A CAD-exported isometric is VECTOR. Rendering it at 300 DPI produces a
 * cleaner image than any scan of the same drawing, and the resolution is a
 * choice rather than something inherited from whoever operated the scanner.
 * A 420 x 297 mm sheet at 300 DPI is 4959 x 3505 px — twice the 2500 px the
 * BOM text needs to read reliably.
 *
 * The text in such a PDF is usually converted to outlines, so there is no
 * text layer to shortcut with. The vision model still has to read it; it just
 * gets a much better picture to read.
 */

let pdfjs = null;

async function lib() {
  if (pdfjs) return pdfjs;
  // Loaded on demand: a session that never opens a PDF never pays for it.
  //
  // The LEGACY build, deliberately. pdf.js 6's default build calls
  // Map.prototype.getOrInsertComputed, which was dropped from the TC39 upsert
  // proposal and ships in no browser: on Chromium 141 every page.render()
  // throws "getOrInsertComputed is not a function" while getDocument() still
  // succeeds, so the document opens and only the drawing comes back blank.
  // Plant workstations run older, locked-down browsers than that, so the
  // transpiled build is the floor, not a concession.
  pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";  // legacy worker
  return pdfjs;
}

export const isPdf = (file) =>
  file?.type === "application/pdf" || /\.pdf$/i.test(file?.name || "");

/**
 * Open a PDF and describe its pages.
 *
 * @returns {Promise<{doc, pages: Array<{index, widthMm, heightMm, label}>}>}
 */
export async function openPdf(file) {
  const { getDocument } = await lib();
  const buf = await file.arrayBuffer();
  const doc = await getDocument({
    data: buf,
    // pdf.js fetches these at run time and degrades quietly without them.
    // wasmUrl carries the JBIG2 and JPEG2000 decoders: a scanned isometric is
    // normally bitonal JBIG2, so the sheet that most needs reading is exactly
    // the one that fails to decode when this is missing.
    wasmUrl: "/pdfjs/wasm/",
    // The base-14 fonts, for a PDF that names Helvetica without embedding it.
    standardFontDataUrl: "/pdfjs/standard_fonts/",
  }).promise;

  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const [, , w, h] = page.view;                    // PDF points, 72 per inch
    pages.push({
      index: i,
      widthMm: Math.round((w / 72) * 25.4),
      heightMm: Math.round((h / 72) * 25.4),
      label: sheetLabel(w, h),
    });
  }
  return { doc, pages };
}

/**
 * Make a canvas the browser will actually back with memory.
 *
 * A browser that will not allocate a canvas this large does not throw. It
 * hands back a context that draws nothing, so the page renders "successfully"
 * into an image that is entirely blank — and the model is then asked to read
 * a drawing that is not there. Desktop Chrome allows a very large area;
 * phones are commonly capped near 16.7 Mpx (2^24), which an A3 sheet at
 * 300 DPI (4958 x 3505 = 17.4 Mpx) sits just the wrong side of.
 *
 * So the size is not assumed, it is tested: draw a sentinel pixel in the far
 * corner and read it back. If it does not survive, the canvas is a ghost and
 * we step down and try again.
 *
 * @param create injectable for testing; defaults to a real DOM canvas.
 */
export function fitCanvas(w, h, { create = domCanvas, minScale = 0.25 } = {}) {
  for (let shrink = 1; shrink >= minScale; shrink *= 0.8) {
    const cw = Math.max(1, Math.floor(w * shrink));
    const ch = Math.max(1, Math.floor(h * shrink));
    const made = create(cw, ch);
    if (made) return { ...made, width: cw, height: ch, shrink };
  }
  return null;
}

function domCanvas(w, h) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return null;
  try {
    // The far corner, because a partially allocated canvas loses its tail end.
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(w - 1, h - 1, 1, 1);
    const [r, g, b] = ctx.getImageData(w - 1, h - 1, 1, 1).data;
    if (r !== 255 || g !== 0 || b !== 0) return null;
  } catch {
    return null;                     // some browsers throw instead
  }
  return { canvas, ctx };
}

/**
 * Render one page to a canvas at a target DPI.
 *
 * `maxPixels` is the ceiling we ask for; what we get is whatever the device
 * will really allocate, so the caller is told the DPI it actually received
 * rather than the one it asked for.
 */
export async function renderPage(doc, index, { dpi = 300, maxPixels = 40e6 } = {}) {
  const page = await doc.getPage(index);
  let scale = dpi / 72;
  let viewport = page.getViewport({ scale });

  if (viewport.width * viewport.height > maxPixels) {
    scale *= Math.sqrt(maxPixels / (viewport.width * viewport.height));
    viewport = page.getViewport({ scale });
  }

  const fitted = fitCanvas(Math.floor(viewport.width), Math.floor(viewport.height));
  if (!fitted) {
    throw new Error(
      "مرورگر نتوانست بوم لازم برای این برگ را بسازد. برگ کوچک‌تری را " +
      "امتحان کنید یا روی دستگاهی با حافظهٔ بیشتر باز کنید.");
  }
  const { canvas, ctx, shrink } = fitted;
  if (shrink < 1) {
    // The device refused the size we asked for. Re-derive the viewport at what
    // it gave us, so the drawing fills the canvas instead of occupying a
    // corner of it, and report the DPI that actually came out.
    scale *= shrink;
    viewport = page.getViewport({ scale });
  }

  // Line art on transparent background renders as black-on-black without this.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport, background: "#ffffff" }).promise;
  return { canvas, effectiveDpi: Math.round(scale * 72) };
}

/** Small preview, for choosing which sheet to work on. */
export async function renderThumbnail(doc, index, { width = 220 } = {}) {
  const page = await doc.getPage(index);
  const base = page.getViewport({ scale: 1 });
  const { canvas } = await renderPage(doc, index, { dpi: (width / base.width) * 72 });
  return canvas.toDataURL("image/jpeg", 0.7);
}

/**
 * Extract ONLY a single page (1-indexed) from a multi-page PDF into a fresh
 * lightweight 1-page PDF buffer using `pdf-lib` (MIT, zero AGPL).
 *
 * Cuts a 17-page 3.7 MB isometric bundle down to ~150-300 KB before upload
 * while preserving 100% of CAD vector paths for Tier 1 (PDF.js Vector-First)
 * and server-side OCR.
 */
export async function extractSinglePdfPage(fileOrBytes, pageIndex = 1) {
  const { PDFDocument } = await import("pdf-lib");
  const raw = fileOrBytes instanceof Uint8Array
    ? fileOrBytes
    : new Uint8Array(fileOrBytes?.arrayBuffer ? await fileOrBytes.arrayBuffer() : fileOrBytes);
  const src = await PDFDocument.load(raw, { ignoreEncryption: true });
  const total = src.getPageCount();
  const idx = Math.max(0, Math.min(total - 1, Math.floor(Number(pageIndex) || 1) - 1));
  const out = await PDFDocument.create();
  const [copied] = await out.copyPages(src, [idx]);
  out.addPage(copied);
  const bytes = await out.save({ useObjectStreams: true });
  return { bytes, totalPages: total, extractedPage: idx + 1 };
}

/**
 * Lightweight browser-side check for whether a PDF page carries CAD vector
 * drawing operators (lines/paths) vs pure raster scan.
 */
export async function probePageVectorCad(doc, pageIndex = 1) {
  try {
    const { OPS } = await lib();
    const page = await doc.getPage(pageIndex);
    const opList = await page.getOperatorList();
    let pathOps = 0;
    let imageOps = 0;
    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      if (fn === OPS.constructPath || fn === OPS.stroke || fn === OPS.closeStroke) pathOps++;
      else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) imageOps++;
    }
    return { isVectorCad: pathOps >= 20, pathOps, imageOps };
  } catch {
    return { isVectorCad: false, pathOps: 0, imageOps: 0 };
  }
}

/**
 * Extract exact PDF vector text items with normalized (x, y) sheet coordinates
 * via `PDF.js page.getTextContent()` (plus PDFSHX annotations if present).
 *
 * Sent alongside high-res semantic crops to `/api/extract` as a lightweight
 * numerical reference (`vectorTextHints`) so dimensions, coordinates, line numbers,
 * and BOM item codes from CAD-exported PDFs are read with 100% digit fidelity.
 */
export async function extractVectorTextHints(doc, pageIndex = 1, { maxItems = 700 } = {}) {
  try {
    const page = await doc.getPage(pageIndex);
    const vp = page.getViewport({ scale: 1 });
    const w = vp.width || 1;
    const h = vp.height || 1;
    const items = [];

    const tc = await page.getTextContent().catch(() => ({ items: [] }));
    for (const it of tc?.items || []) {
      const text = String(it?.str || "").trim();
      if (!text) continue;
      const tr = Array.isArray(it.transform) ? it.transform : [1, 0, 0, 1, 0, 0];
      const [vx, vy] = vp.convertToViewportPoint(tr[4], tr[5]);
      const x = Math.max(0, Math.min(1, Math.round((vx / w) * 1000) / 1000));
      const y = Math.max(0, Math.min(1, Math.round((vy / h) * 1000) / 1000));
      items.push({ text, x, y });
      if (items.length >= maxItems) break;
    }

    if (items.length < maxItems) {
      const anns = await page.getAnnotations().catch(() => []);
      for (const ann of anns || []) {
        const text = String(ann?.contentsObj?.str ?? ann?.contents ?? "").trim();
        if (!text) continue;
        const rect = Array.isArray(ann.rect) && ann.rect.length === 4 ? ann.rect : null;
        let x = 0, y = 0;
        if (rect) {
          const [vx, vy] = vp.convertToViewportPoint((rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2);
          x = Math.max(0, Math.min(1, Math.round((vx / w) * 1000) / 1000));
          y = Math.max(0, Math.min(1, Math.round((vy / h) * 1000) / 1000));
        }
        items.push({ text, x, y, shx: true });
        if (items.length >= maxItems) break;
      }
    }

    items.sort((a, b) => Math.round(a.y * 100) - Math.round(b.y * 100) || a.x - b.x);
    return { pageIndex, widthPt: Math.round(w), heightPt: Math.round(h), count: items.length, items };
  } catch {
    return { pageIndex, count: 0, items: [] };
  }
}

function canvasToBlob(canvas, type = "image/jpeg", quality = 0.78) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("تبدیل صفحه به تصویر فشرده ناموفق بود."));
    }, type, quality);
  });
}

/**
 * Render one page to an OCR-ready compressed JPEG Blob targeting under
 * `targetBytes` (default 550 KB) — used when a single extracted PDF page is
 * itself an oversized raster scan (> 600 KB).
 */
export async function renderOptimizedOcrBlob(doc, pageIndex = 1, { targetBytes = 550_000 } = {}) {
  const attempts = [
    { dpi: 200, quality: 0.78 },
    { dpi: 180, quality: 0.72 },
    { dpi: 150, quality: 0.68 },
    { dpi: 130, quality: 0.62 },
  ];
  let best = null;
  for (const { dpi, quality } of attempts) {
    const { canvas, effectiveDpi } = await renderPage(doc, pageIndex, { dpi, maxPixels: 12e6 });
    const blob = await canvasToBlob(canvas, "image/jpeg", quality);
    best = { blob, effectiveDpi, width: canvas.width, height: canvas.height };
    if (blob.size <= targetBytes) return best;
  }
  return best;
}

/**
 * Prepare the smallest high-accuracy binary payload for a single PDF sheet:
 *   1. Extract only the selected sheet via `pdf-lib`.
 *   2. If the 1-page PDF is <= `maxPdfBytes` (default 600 KB), send the binary
 *      1-page PDF so server Tier 1 (PDF.js Vector-First) + OCR get full vectors.
 *   3. Otherwise (oversized scanned sheet), fall back to an optimized binary
 *      JPEG Blob targeting < 550 KB.
 */
export async function prepareSingleSheetUpload(source, pageIndex = 1, { maxPdfBytes = 600_000 } = {}) {
  const originalBytes = source?.file?.size || 0;
  const vectorHint = source?.doc ? await probePageVectorCad(source.doc, pageIndex) : { isVectorCad: false };

  if (source?.file) {
    try {
      const { bytes } = await extractSinglePdfPage(source.file, pageIndex);
      if (bytes.byteLength <= maxPdfBytes) {
        let imageBlob = null;
        // For vector CAD sheets that have no embedded raster stream, attach a compact
        // OCR JPEG when the combined upload stays <= 600 KB so RapidOCR ONNX works
        // even on hosts without poppler/pdftoppm.
        if (vectorHint.isVectorCad && source?.doc && bytes.byteLength <= 380_000) {
          try {
            const budget = Math.max(120_000, maxPdfBytes - bytes.byteLength);
            const aux = await renderOptimizedOcrBlob(source.doc, pageIndex, { targetBytes: budget });
            if (aux?.blob && bytes.byteLength + aux.blob.size <= maxPdfBytes) {
              imageBlob = aux.blob;
            }
          } catch { /* vector PDF alone is still valid */ }
        }
        return {
          blob: new Blob([bytes], { type: "application/pdf" }),
          imageBlob,
          filename: `sheet-${pageIndex}.pdf`,
          mode: vectorHint.isVectorCad ? "single_page_vector_pdf" : "single_page_pdf",
          bytes: bytes.byteLength + (imageBlob?.size || 0),
          originalBytes,
          vectorHint,
          pageOnServer: 1,
        };
      }
    } catch {
      // Malformed PDF structure: fall through to optimized raster JPEG
    }
  }

  const rendered = await renderOptimizedOcrBlob(source.doc, pageIndex, { targetBytes: 550_000 });
  return {
    blob: rendered.blob,
    filename: `sheet-${pageIndex}.jpg`,
    mode: "optimized_jpeg",
    bytes: rendered.blob.size,
    originalBytes,
    vectorHint,
    pageOnServer: 1,
    effectiveDpi: rendered.effectiveDpi,
  };
}

/** ISO sheet size, when the page is one — it is how drawing offices talk. */
function sheetLabel(wPt, hPt) {
  const mm = [wPt, hPt].map((v) => (v / 72) * 25.4).sort((a, b) => a - b);
  const sizes = { A4: [210, 297], A3: [297, 420], A2: [420, 594], A1: [594, 841], A0: [841, 1189] };
  for (const [name, [s, l]] of Object.entries(sizes)) {
    if (Math.abs(mm[0] - s) < 6 && Math.abs(mm[1] - l) < 6) return name;
  }
  return `${Math.round(mm[1])}×${Math.round(mm[0])} mm`;
}
