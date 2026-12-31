"use client";
import { useRef } from "react";
import PcfImportPanel from "./PcfImportPanel";
import PdfSheetPicker from "../PdfSheetPicker";
import RedactionPreview from "../RedactionPreview";
import ReviewQueue from "../ReviewQueue";
import WeldListEntry from "../WeldListEntry";
import EquipmentBar from "../EquipmentBar";

/**
 * Clean Unified Piping Intake Workbench:
 *   - Track A: Native CAD (Tier 0 PCF / IDF — 100% deterministic, zero AI)
 *   - Track B: Quality-First Grounded AI (Multi-Page A3 PDF / Scanned Sheet)
 *     + clearly scoped sub-mode toggle for contractor sheets with pre-printed weld balloons (Local RapidOCR)
 *   - Staging Queue (`STAGING_DRAFT` / `IN_REVIEW`) + Approved Production Runs Queue
 *
 * ZERO legacy inline API-key accordion, ZERO Demo button, ZERO raw JSON bypass.
 */
export default function PipingIntakeWorkbench({
  session,
  track,
  setTrack,
  balloonSubMode,
  setBalloonSubMode,
  strictBom,
  setStrictBom,
  busy,
  onFile,
  pdf,
  onPdfPage,
  pendingCloud,
  preview,
  onSendMasked,
  uploadStatusCard,
  note,
  err,
  stagingItems = [],
  onOpenStaging,
  onOpenRun,
  currentRunId = null,
}) {
  const fileRef = useRef(null);

  return (
    <section className="intake" data-piping-intake>
      {/* Two Clear Engineering Tracks */}
      <div className="iso-reader" data-reader={track === "pcf" ? "pcf" : balloonSubMode ? "local" : "model"} style={{ display: "grid", gap: 10 }}>
        <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))" }}>
          <label
            className="card"
            data-track="pcf"
            style={{
              padding: "12px 14px",
              cursor: "pointer",
              borderColor: track === "pcf" ? "var(--cy)" : "var(--rule)",
            }}
          >
            <div className="row" style={{ gap: 8, alignItems: "center" }}>
              <input
                type="radio"
                name="iso-track"
                value="pcf"
                checked={track === "pcf"}
                onChange={() => setTrack("pcf")}
              />
              <b className="sm">مسیر A — ورود مستقیم CAD (Native PCF / IDF)</b>
              <span className="pill ok mono" style={{ marginInlineStart: "auto" }}>Tier 0</span>
            </div>
            <span className="muted sm">
              دقت ۱۰۰٪ قطعی بدون AI و بدون OCR (SKEY، رکورد -55، FABRICATION-ITEM و UCI) مستقیم از SP3D / PDMS / ISOGEN.
            </span>
          </label>

          <label
            className="card"
            data-track="grounded_ai"
            style={{
              padding: "12px 14px",
              cursor: "pointer",
              borderColor: track === "pdf" ? "var(--cy)" : "var(--rule)",
            }}
          >
            <div className="row" style={{ gap: 8, alignItems: "center" }}>
              <input
                type="radio"
                name="iso-track"
                value="pdf"
                checked={track === "pdf"}
                onChange={() => setTrack("pdf")}
              />
              <b className="sm">مسیر B — خط لوله هیبرید با حداکثر دقت (PDF A3 / تصویر)</b>
              <span className="pill ok mono" style={{ marginInlineStart: "auto" }}>SoM + BOM Lock</span>
            </div>
            <span className="muted sm">
              تریاژ پکیج چندصفحه‌ای A3 ← برداری/RapidOCR + برچسب SoM ← قفل BOM + Zod ← قاضی IRLS + خوداصلاحی ← میز بازبینی مهندس ناظر (Staging Gate).
            </span>
          </label>
        </div>

        {track === "pdf" && (
          <div className="row" style={{ gap: 16, flexWrap: "wrap", alignItems: "center" }}>
            <label className="chk" style={{ margin: 0 }}>
              <input
                type="checkbox"
                data-balloon-submode
                checked={balloonSubMode}
                onChange={(e) => setBalloonSubMode(e.target.checked)}
              />
              <span>
                زیرحالت نقشه‌های پیمانکار دارای بالون شماره جوش چاپ‌شده (خوانش سریع محلی RapidOCR بدون توکن)
              </span>
            </label>
            <label className="chk" style={{ margin: 0 }}>
              <input
                type="checkbox"
                checked={strictBom}
                onChange={(e) => setStrictBom(e.target.checked)}
              />
              <span>فقط اقلام موجود در BOM روی مدل لحاظ شوند</span>
            </label>
          </div>
        )}
      </div>

      {/* Track A: Native PCF / IDF */}
      {track === "pcf" ? (
        <PcfImportPanel projectId={session.projectId} />
      ) : (
        <div
          className="drop"
          data-piping-dropzone
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files?.[0];
            if (f && /\.(pcf|idf)$/i.test(f.name)) {
              setTrack("pcf");
              return;
            }
            onFile(f);
          }}
          onClick={() => !busy && fileRef.current?.click()}
        >
          <div className="big">
            {busy || "فایل PDF پکیج A3 ایزومتریک یا تصویر نقشه را اینجا رها کنید"}
          </div>
          <div className="muted sm">
            پشتیبانی از پکیج چندصفحه‌ای A3 با تریاژ خودکار جلد/فهرست/ایزومتریک — همه خروجی‌ها ابتدا در صف بازبینی مهندس ناظر (Staging) ذخیره می‌شوند.
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="application/pdf,image/png,image/jpeg,image/webp,.pcf,.idf"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f && /\.(pcf|idf)$/i.test(f.name)) {
                setTrack("pcf");
                return;
              }
              onFile(f);
            }}
          />
        </div>
      )}

      {pendingCloud && preview && (
        <RedactionPreview
          src={preview}
          onSend={(boxes) => onSendMasked(boxes, pendingCloud)}
          busy={!!busy}
        />
      )}

      {uploadStatusCard}
      {note && <div className="note mono">{note}</div>}
      {err && <div className="err" role="alert">{err}</div>}

      {/* Multi-Page A3 Triage Picker */}
      {pdf && pdf.pages.length > 1 && (
        <div className="queuebox">
          <PdfSheetPicker
            doc={pdf.doc}
            pages={pdf.pages}
            busy={!!busy}
            onPick={(i) => onPdfPage(i)}
          />
        </div>
      )}

      {/* Mandatory HITL Staging Queue */}
      {session.projectId && stagingItems.length > 0 && (
        <div className="queuebox card" data-staging-queue style={{ padding: "12px 14px", gap: 8 }}>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
            <b className="sm">صف پیش‌نویس در انتظار تأیید مهندس ناظر (Staging Gate — پیش از دیتابیس تولید)</b>
            <span className="pill warn mono">{stagingItems.filter((s) => s.status !== "PROMOTED" && s.status !== "REJECTED").length} در انتظار</span>
          </div>
          <div style={{ overflowX: "auto" }}>
            <table className="dtable">
              <thead>
                <tr>
                  <th>شماره نقشه</th>
                  <th>برگ / رویژن</th>
                  <th>مسیر</th>
                  <th>دروازه‌ها</th>
                  <th>جوش / اسپول</th>
                  <th>ویرایش‌ها</th>
                  <th>وضعیت</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {stagingItems.slice(0, 15).map((s) => (
                  <tr key={s.id} data-staging-row={s.id}>
                    <td className="mono b" dir="ltr">{s.doc_no || s.line_no || "بدون شماره"}</td>
                    <td className="mono sm" dir="ltr">{s.sheet_no} · R{s.revision || "?"}</td>
                    <td className="mono sm">{s.source_track}</td>
                    <td>
                      <span className={`pill mono ${s.all_gates_passed ? "ok" : "warn"}`}>
                        {s.all_gates_passed ? "۴/۴ سبز ✓" : `${s.mismatch_count} مغایرت`}
                      </span>
                    </td>
                    <td className="mono sm">{s.weld_count} / {s.spool_count}</td>
                    <td className="mono sm">{s.edit_count}</td>
                    <td>
                      <span className={`pill mono ${s.status === "PROMOTED" ? "ok" : s.status === "REJECTED" ? "bad" : "warn"}`}>
                        {s.status} v{s.version}
                      </span>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn ghost sm"
                        data-open-staging={s.id}
                        onClick={() => onOpenStaging(s.id)}
                      >
                        بازبینی
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Existing Production Runs Queue */}
      {session.projectId && (
        <div className="queuebox">
          <div className="ask-q">رجیسترهای ثبت‌شده در سامانه</div>
          <ReviewQueue session={session} onOpen={onOpenRun} currentRunId={currentRunId} />
        </div>
      )}

      {/* Secondary Engineering Intake Utilities */}
      <details className="intake-more" id="weld-list-entry">
        <summary>ورود فهرست جوش از Excel / فرم ساختاریافته</summary>
        <WeldListEntry session={session} onSaved={onOpenRun} />
      </details>

      <details className="intake-more">
        <summary>لیست تجهیزات پروژه (تگ‌ها و زیرسیستم‌ها)</summary>
        <EquipmentBar />
      </details>
    </section>
  );
}
