"use client";
import { useEffect, useMemo, useState } from "react";
import { renderThumbnail } from "../lib/client/pdf.mjs";
import { PAGE_CLASSES, triagePdfDocument } from "../lib/client/a3-triage.mjs";

const CLASS_META = {
  [PAGE_CLASSES.ISOMETRIC_SHEET]: { label: "ایزومتریک", tone: "ok" },
  [PAGE_CLASSES.COVER]: { label: "جلد (Cover)", tone: "" },
  [PAGE_CLASSES.INDEX]: { label: "فهرست (Index)", tone: "warn" },
  [PAGE_CLASSES.MTO_SUMMARY]: { label: "خلاصه MTO", tone: "warn" },
};

/**
 * Multi-Page A3 Package Triage & Sheet Picker.
 *
 * Classifies every page of a multi-page package (COVER / INDEX / MTO_SUMMARY / ISOMETRIC_SHEET),
 * pre-selects ONLY real isometric sheets, and renders thumbnails lazily for the visible list.
 */
export default function PdfSheetPicker({ doc, pages, onPick, busy }) {
  const [triage, setTriage] = useState(null);
  const [isoOnly, setIsoOnly] = useState(true);
  const [thumbs, setThumbs] = useState({});

  useEffect(() => {
    let cancelled = false;
    setTriage(null);
    setThumbs({});
    (async () => {
      try {
        const res = await triagePdfDocument(doc, pages);
        if (!cancelled) {
          setTriage(res);
          setIsoOnly(res.isometricPages.length > 0 && res.isometricPages.length < pages.length);
        }
      } catch {
        if (!cancelled) {
          setTriage({
            pages: pages.map((p) => ({ ...p, pageClass: PAGE_CLASSES.ISOMETRIC_SHEET, selectedByDefault: true, reason: "" })),
            counts: { COVER: 0, INDEX: 0, MTO_SUMMARY: 0, ISOMETRIC_SHEET: pages.length },
            isometricPages: pages.map((p) => p.index),
          });
          setIsoOnly(false);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [doc, pages]);

  const enrichedPages = useMemo(
    () => triage?.pages || pages.map((p) => ({ ...p, pageClass: PAGE_CLASSES.ISOMETRIC_SHEET, selectedByDefault: true })),
    [triage, pages],
  );

  const visiblePages = useMemo(
    () => (isoOnly ? enrichedPages.filter((p) => p.pageClass === PAGE_CLASSES.ISOMETRIC_SHEET) : enrichedPages),
    [isoOnly, enrichedPages],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (const p of visiblePages) {
        if (cancelled) return;
        if (thumbs[p.index]) continue;
        try {
          const url = await renderThumbnail(doc, p.index);
          if (!cancelled) setThumbs((t) => ({ ...t, [p.index]: url }));
        } catch (e) {
          console.warn(`thumbnail for page ${p.index} failed to render:`, e);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [doc, visiblePages]); // eslint-disable-line react-hooks/exhaustive-deps

  const counts = triage?.counts || null;

  return (
    <div className="sheetpicker" data-a3-triage>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
        <div className="ask-q" style={{ margin: 0 }}>
          انتخاب برگ ایزومتریک <span className="muted sm">({pages.length} صفحه در پکیج)</span>
        </div>
        {counts && (
          <div className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center" }} data-triage-summary>
            <span className="pill ok mono">ایزومتریک: {counts.ISOMETRIC_SHEET}</span>
            {counts.COVER > 0 && <span className="pill mono">جلد: {counts.COVER}</span>}
            {counts.INDEX > 0 && <span className="pill warn mono">فهرست: {counts.INDEX}</span>}
            {counts.MTO_SUMMARY > 0 && <span className="pill warn mono">خلاصه MTO: {counts.MTO_SUMMARY}</span>}
            {counts.ISOMETRIC_SHEET > 0 && counts.ISOMETRIC_SHEET < pages.length && (
              <button
                type="button"
                className="btn ghost sm"
                data-triage-filter
                onClick={() => setIsoOnly((v) => !v)}
              >
                {isoOnly ? `نمایش همه صفحات (${pages.length})` : `فقط برگ‌های ایزومتریک (${counts.ISOMETRIC_SHEET})`}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="sheets">
        {visiblePages.map((p) => {
          const meta = CLASS_META[p.pageClass] || CLASS_META[PAGE_CLASSES.ISOMETRIC_SHEET];
          return (
            <button
              key={p.index}
              type="button"
              className="sheet"
              data-sheet-page={p.index}
              data-page-class={p.pageClass}
              disabled={busy}
              title={p.reason || undefined}
              onClick={() => onPick(p.index, p)}
              style={p.pageClass === PAGE_CLASSES.ISOMETRIC_SHEET ? { borderColor: "var(--ok)" } : { opacity: 0.72 }}
            >
              {thumbs[p.index]
                ? <img src={thumbs[p.index]} alt={`صفحه ${p.index}`} />
                : <div className="sheet-blank">…</div>}
              <div className="row" style={{ justifyContent: "space-between", width: "100%", alignItems: "center", gap: 4 }}>
                <b className="mono">برگ {p.index}</b>
                <span className={`pill mono ${meta.tone}`} style={{ fontSize: 10, padding: "0 5px" }}>{meta.label}</span>
              </div>
              <span className="mono sm muted">{p.label}</span>
            </button>
          );
        })}
      </div>
      <p className="muted sm">
        تریاژ خودکار پکیج A3 صفحات جلد، فهرست و خلاصه MTO را جدا می‌کند و فقط برگ‌های واقعی ایزومتریک را پیش‌انتخاب می‌نماید. هر برگ انتخابی با رزولوشن ۳۰۰ DPI و برش‌های معنایی باکیفیت پردازش می‌شود.
      </p>
    </div>
  );
}
