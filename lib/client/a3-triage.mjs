/**
 * Multi-Page A3 Petrochemical Isometric Package Triage (`lib/client/a3-triage.mjs`).
 *
 * Classifies every page of a multi-page PDF bundle (such as `AISPC-10-DE-930-PI-ISO-0001-REV A0`)
 * deterministically using `pdfjs-dist` text content, sheet aspect ratio, and vector operator
 * density into:
 *   - `COVER`           : Cover / transmittal / approval sheet (pre-selected: false)
 *   - `INDEX`           : Drawing list / revision matrix / index table (pre-selected: false)
 *   - `MTO_SUMMARY`     : Bulk MTO / BOM summary table without pipe graphics (pre-selected: false)
 *   - `ISOMETRIC_SHEET` : Actual piping isometric drawing sheet (pre-selected: true)
 */

export const PAGE_CLASSES = Object.freeze({
  COVER: "COVER",
  INDEX: "INDEX",
  MTO_SUMMARY: "MTO_SUMMARY",
  ISOMETRIC_SHEET: "ISOMETRIC_SHEET",
});

const COVER_RE = /\b(CONTRACT\s*NO\.?|OWNER\s*\/\s*MC|ISSUED\s+FOR\s+(APPROVAL|CONSTRUCTION|REVIEW|BID)|TRANSMITTAL|COVER\s+SHEET|DOCUMENT\s+TITLE|TABLE\s+OF\s+CONTENTS|PAGE\s+1\s+OF\s+\d+)\b/i;
const INDEX_RE = /\b(ISOMETRIC\s+SHEET\s+NO\.?|ISO\s+LIST|DRAWING\s+INDEX|DRAWING\s+LIST|LIST\s+OF\s+ISOMETRICS?|REVISION\s+INDEX|ISOMETRIC\s+STATUS|ISOMETRIC\s+REV)\b/i;
const REV_MATRIX_RE = /\bA0\b[\s\S]{0,40}\bA1\b[\s\S]{0,40}\bB0\b/i;
const MTO_SUMMARY_RE = /\b(MTO\s+SUMMARY|MATERIAL\s+TAKE[\s-]*OFF\s+SUMMARY|BULK\s+MTO|SUMMARY\s+OF\s+MATERIALS|TOTAL\s+MATERIAL\s+LIST)\b/i;
const ISO_TEXT_RE = /\b(NORTH|EL[\s.+-]*\d|N[\s.+-]*\d{4}|E[\s.+-]*\d{4}|FOR\s+CONT\.?\s+SEE|FABRICATION\s+MATERIALS|ERECTION\s+MATERIALS|CUT\s+PIPE\s+LENGTH|SPOOL\s*\d)\b/i;

/**
 * Pure deterministic page classifier (runs identically in browser and Node unit tests).
 */
export function classifyPdfPage({
  index = 1,
  widthMm = 420,
  heightMm = 297,
  textSample = "",
  textItemCount = 0,
  constructPathCount = 0,
  imageOpCount = 0,
} = {}) {
  const txt = String(textSample || "").replace(/\s+/g, " ").trim();
  const isLandscape = widthMm >= heightMm * 1.12;
  const isLargeSheet = Math.max(widthMm, heightMm) >= 380; // A3+
  const highVectorGraphics = constructPathCount >= 800;
  const hasIsoGraphics = highVectorGraphics || (imageOpCount >= 1 && isLandscape);

  // 1. High-density CAD vector graphics on landscape sheet (e.g. exploded .SHX A3 isometrics with 36k ops, 0 textItems)
  if (isLandscape && (constructPathCount >= 1200 || (hasIsoGraphics && !INDEX_RE.test(txt) && !MTO_SUMMARY_RE.test(txt)))) {
    return {
      index,
      pageClass: PAGE_CLASSES.ISOMETRIC_SHEET,
      selectedByDefault: true,
      confidence: constructPathCount >= 2000 ? 0.99 : 0.92,
      reason: constructPathCount >= 1200
        ? `برگ ایزومتریک A3 برداری (${constructPathCount.toLocaleString("en-US")} مسیر CAD)`
        : "برگ ایزومتریک افقی",
    };
  }

  // 2. Explicit Drawing Index / Revision Matrix (portrait or low-vector table)
  if ((INDEX_RE.test(txt) || REV_MATRIX_RE.test(txt)) && constructPathCount < 1200) {
    return {
      index,
      pageClass: PAGE_CLASSES.INDEX,
      selectedByDefault: false,
      confidence: 0.96,
      reason: REV_MATRIX_RE.test(txt) ? "ماتریس بازنگری / فهرست مدارک" : "جدول فهرست ایزومتریک‌ها (Index)",
    };
  }

  // 3. Bulk MTO Summary sheet (non-drawing table)
  if (MTO_SUMMARY_RE.test(txt) && constructPathCount < 1200) {
    return {
      index,
      pageClass: PAGE_CLASSES.MTO_SUMMARY,
      selectedByDefault: false,
      confidence: 0.94,
      reason: "خلاصه لیست متریال (MTO Summary)",
    };
  }

  // 4. Cover / Approval / Transmittal sheet (typically Page 1 or portrait with contract header & low ops)
  if ((COVER_RE.test(txt) || (index === 1 && !isLandscape && textItemCount > 15)) && constructPathCount < 1000) {
    return {
      index,
      pageClass: PAGE_CLASSES.COVER,
      selectedByDefault: false,
      confidence: 0.95,
      reason: "صفحه جلد / تأییدیه پکیج (Cover)",
    };
  }

  // 5. Text-bearing isometric sheet (native CAD text + coordinates/BOM/North arrow)
  if (ISO_TEXT_RE.test(txt) || (isLandscape && isLargeSheet) || imageOpCount >= 1) {
    return {
      index,
      pageClass: PAGE_CLASSES.ISOMETRIC_SHEET,
      selectedByDefault: true,
      confidence: ISO_TEXT_RE.test(txt) ? 0.95 : 0.85,
      reason: ISO_TEXT_RE.test(txt) ? "برگ ایزومتریک دارای مختصات/BOM" : "برگ نقشه ایزومتریک",
    };
  }

  // Fallback: portrait dense text page without graphics is an Index/Summary; otherwise treat conservatively as Isometric
  if (!isLandscape && textItemCount >= 80 && constructPathCount < 600) {
    return {
      index,
      pageClass: PAGE_CLASSES.INDEX,
      selectedByDefault: false,
      confidence: 0.78,
      reason: "جدول متنی عمودی (غیر ایزومتریک)",
    };
  }

  return {
    index,
    pageClass: PAGE_CLASSES.ISOMETRIC_SHEET,
    selectedByDefault: true,
    confidence: 0.75,
    reason: "برگ نقشه",
  };
}

/**
 * Inspect every page of a `pdfjs-dist` document and return triage metadata + counts.
 */
export async function triagePdfDocument(doc, pages = null, { OPS = null } = {}) {
  const numPages = doc?.numPages || pages?.length || 0;
  let opConsts = OPS;
  if (!opConsts) {
    try {
      const mod = await import("pdfjs-dist/legacy/build/pdf.mjs");
      opConsts = mod.OPS;
    } catch {
      opConsts = {};
    }
  }

  const results = [];
  for (let i = 1; i <= numPages; i++) {
    const page = await doc.getPage(i);
    const [, , wPt, hPt] = page.view;
    const widthMm = pages?.[i - 1]?.widthMm ?? Math.round((wPt / 72) * 25.4);
    const heightMm = pages?.[i - 1]?.heightMm ?? Math.round((hPt / 72) * 25.4);

    const [tc, opList] = await Promise.all([
      page.getTextContent().catch(() => ({ items: [] })),
      page.getOperatorList().catch(() => ({ fnArray: [] })),
    ]);

    const items = Array.isArray(tc?.items) ? tc.items : [];
    const textSample = items.map((it) => it?.str || "").filter(Boolean).slice(0, 120).join(" ");

    let constructPathCount = 0;
    let imageOpCount = 0;
    const fnArr = opList?.fnArray || [];
    for (let k = 0; k < fnArr.length; k++) {
      const fn = fnArr[k];
      if (fn === opConsts.constructPath || fn === opConsts.stroke || fn === opConsts.closeStroke) {
        constructPathCount++;
      } else if (
        fn === opConsts.paintImageXObject ||
        fn === opConsts.paintInlineImageXObject ||
        fn === opConsts.paintImageMaskXObject
      ) {
        imageOpCount++;
      }
    }

    const cls = classifyPdfPage({
      index: i,
      widthMm,
      heightMm,
      textSample,
      textItemCount: items.length,
      constructPathCount,
      imageOpCount,
    });

    results.push({
      ...(pages?.[i - 1] || { index: i, widthMm, heightMm }),
      ...cls,
      textItemCount: items.length,
      constructPathCount,
      imageOpCount,
    });
  }

  const counts = { COVER: 0, INDEX: 0, MTO_SUMMARY: 0, ISOMETRIC_SHEET: 0 };
  for (const r of results) counts[r.pageClass] = (counts[r.pageClass] || 0) + 1;

  return {
    pages: results,
    counts,
    isometricPages: results.filter((r) => r.pageClass === PAGE_CLASSES.ISOMETRIC_SHEET).map((r) => r.index),
  };
}
