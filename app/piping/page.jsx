"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { buildModel } from "../../lib/engine";
import { sanitize } from "../../lib/extraction/sanitize.mjs";
import { fromReaderTags, fromEngine, normalize as normalizeMarks } from "../../lib/sheet/markup.mjs";
import { suggestFromDots } from "../../lib/sheet/weld-dots.mjs";
import { weldListFromMarks } from "../../lib/register/weld-marks.mjs";
import { StageRail } from "../../components/PlatformShell";
import { STAGES } from "../../lib/platform/workflow.mjs";
import WeldListEntry from "../../components/WeldListEntry";
import StyleTemplate from "../../components/StyleTemplate";
import TruthBar from "../../components/TruthBar";
import PipingIntakeWorkbench from "../../components/piping/PipingIntakeWorkbench";
import SupervisoryReviewWorkbench from "../../components/piping/SupervisoryReviewWorkbench";
import { useSession } from "../../lib/client/session.mjs";
import { useProjectData } from "../../lib/client/platform.mjs";
import { loadImage } from "../../lib/client/image-prep.mjs";
import { prepareMaskedSource } from "../../lib/client/image-redaction.mjs";
import { isPdf, openPdf, renderPage, prepareSingleSheetUpload, extractVectorTextHints, extractSinglePdfPage } from "../../lib/client/pdf.mjs";
import { base64ToBlob, formatKb, uploadMultipartWithProgress, uploadMultipartStream } from "../../lib/client/upload.mjs";
import { buildReconciliationReport } from "../../lib/piping/bom-reconciliation.mjs";

/**
 * Unified Piping Isometric Workbench (`/piping`).
 *
 * Architecture:
 *   - Single active-profile status pill in the header linking to `/project#piping-ai`
 *     (ZERO duplicate piping navbar, ZERO inline API-key accordion).
 *   - Two clear engineering tracks (+ scoped contractor balloon OCR sub-mode) in `PipingIntakeWorkbench`.
 *   - Mandatory Supervisory Engineer Review & Staging Gate (`SupervisoryReviewWorkbench`) —
 *     raw AI/OCR outputs persist exclusively to `piping_extraction_staging` (`STAGING_DRAFT`)
 *     and NEVER write directly to production weld/spool/BOM register tables.
 */
export default function Page() {
  const session = useSession();
  const currentProject = useRef(session.projectId);
  currentProject.current = session.projectId;

  const [track, setTrack] = useState("pdf"); // "pcf" | "pdf"
  const [balloonSubMode, setBalloonSubMode] = useState(false);
  const [strictBom, setStrictBom] = useState(true);

  const [data, setData] = useState(null);
  const [staging, setStaging] = useState(null);
  const [stagingItems, setStagingItems] = useState([]);
  const [openRun, setOpenRun] = useState(null);
  const [somAnchors, setSomAnchors] = useState([]);
  const [reconciliation, setReconciliation] = useState(null);
  const [irlsReport, setIrlsReport] = useState(null);
  const [repairRounds, setRepairRounds] = useState([]);
  const [advisories, setAdvisories] = useState([]);
  const [revisionDelta, setRevisionDelta] = useState(null);
  const [localNoBalloons, setLocalNoBalloons] = useState(false);
  const [styleRead, setStyleRead] = useState(null);

  const [preview, setPreview] = useState(null);
  const [pendingCloud, setPendingCloud] = useState(null);
  const [sourceProject, setSourceProject] = useState(null);
  const [sourceFile, setSourceFile] = useState(null);
  const [pdf, setPdf] = useState(null);
  const [pdfPage, setPdfPage] = useState(null);

  const [busy, setBusy] = useState("");
  const [uploadState, setUploadState] = useState(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [err, setErr] = useState(null);
  const [note, setNote] = useState(null);
  const [aiStatus, setAiStatus] = useState(null);
  const [runSheet, setRunSheet] = useState(null);

  useEffect(() => {
    if (!uploadState?.startedAt) { setElapsedSec(0); return; }
    setElapsedSec(Math.max(0, Math.floor((Date.now() - uploadState.startedAt) / 1000)));
    const id = setInterval(() => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - uploadState.startedAt) / 1000)));
    }, 1000);
    return () => clearInterval(id);
  }, [uploadState?.startedAt]);

  useEffect(() => {
    setPendingCloud(null);
    if (!session.projectId) { setAiStatus(null); setStagingItems([]); return; }
    let gone = false;
    session.call(`/api/settings/piping-ai?projectId=${session.projectId}`)
      .then((r) => { if (!gone) setAiStatus(r); })
      .catch(() => {});
    session.call(`/api/piping/staging?projectId=${session.projectId}`)
      .then((r) => { if (!gone) setStagingItems(r.items || []); })
      .catch(() => {});
    return () => { gone = true; };
  }, [session.projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshStagingQueue = async () => {
    if (!session.projectId) return;
    try {
      const r = await session.call(`/api/piping/staging?projectId=${session.projectId}`);
      setStagingItems(r.items || []);
    } catch { /* non-blocking */ }
  };

  useEffect(() => {
    setRunSheet(null);
    const r = openRun?.run;
    if (!r?.hasFile || !r.documentId || !session.projectId) return;
    let gone = false, url = null;
    (async () => {
      try {
        const res = await fetch(`/api/documents?projectId=${session.projectId}&file=${r.documentId}`, { credentials: "same-origin" });
        if (!res.ok) return;
        const blob = await res.blob();
        const page = openRun.payload?.weldMarkup?.page || 1;
        let src;
        if ((r.fileType || blob.type) === "application/pdf") {
          const { doc } = await openPdf(blob);
          const { canvas } = await renderPage(doc, page, { dpi: 150 });
          src = canvas.toDataURL("image/jpeg", 0.85);
        } else src = url = URL.createObjectURL(blob);
        if (!gone) setRunSheet({ src, page });
      } catch { /* sheet optional */ }
    })();
    return () => { gone = true; if (url) URL.revokeObjectURL(url); };
  }, [openRun, session.projectId]);

  const profile = useProjectData((id) => `/api/project?projectId=${id}`, []);
  const units = useProjectData((id) => `/api/units?projectId=${id}`, []);
  const printedUnit = data?.meta?.unit ? String(data.meta.unit).trim() : null;
  const unitGrade = units.data?.units?.find((u) => u.code === printedUnit)?.grade_elevation_mm ?? null;
  const gradeElevationMm = unitGrade ?? profile.data?.project?.grade_elevation_mm ?? null;
  const gradeSource = unitGrade !== null ? `گرید واحد ${printedUnit}` : "گرید پروژه";

  const listed = Array.isArray(data?.weldList);
  const progress = useMemo(
    () => (openRun?.register?.length
      ? Object.fromEntries(openRun.register.map((w) => [String(w.weld_no).trim(), w.is_accepted ? "done" : w.is_welded ? "inspection" : "open"]))
      : null),
    [openRun],
  );

  async function openStagingForReview(stagingId) {
    setErr(null);
    setBusy("بارگذاری پیش‌نویس بازبینی…");
    try {
      const res = await session.call(`/api/piping/staging/${stagingId}?projectId=${session.projectId}`);
      setStaging(res.staging);
      setOpenRun(null);
      setData(res.staging.payload);
      setSomAnchors(Array.isArray(res.staging.som_anchors) ? res.staging.som_anchors : []);
      setReconciliation(res.reconciliationReport || res.staging.reconciliation_report || null);
      setIrlsReport(res.irlsReport || res.staging.irls_report || null);
      setRepairRounds(res.staging.extraction_meta?.repairRounds || []);
      setAdvisories(res.staging.extraction_meta?.rateLimitAdvisories || []);
      setRevisionDelta(res.revisionDelta || null);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  async function openRunForReview(runId) {
    setErr(null);
    setBusy("خواندن رجیستر تولید…");
    try {
      const body = await session.call(`/api/runs/${runId}?projectId=${session.projectId}`);
      setOpenRun(body);
      setStaging(null);
      setData(body.payload);
      setSourceFile(null);
      if (body.run.engineError) setErr(body.run.engineError);
      refreshStagingQueue();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  async function onFile(f) {
    if (!f) return;
    setErr(null); setNote(null); setPendingCloud(null); setSourceProject(session.projectId);

    if (isPdf(f)) {
      try {
        setBusy("تریاژ پکیج PDF A3…");
        const { doc, pages } = await openPdf(f);
        setSourceFile(f);
        setPdf({ doc, pages, file: f });
        setBusy("");
        if (pages.length === 1) await onPdfPage(1, { doc, pages, file: f });
      } catch (e) {
        setErr("PDF باز نشد: " + e.message);
        setBusy("");
      }
      return;
    }

    if (balloonSubMode) {
      setErr("زیرحالت خوانش بالون محلی برای فایل PDF است؛ برای تصویر، حالت اصلی Grounded AI را استفاده کنید.");
      return;
    }
    try {
      setBusy("آماده‌سازی تصویر باکیفیت…");
      setSourceFile(f);
      setPreview(URL.createObjectURL(f));
      setPdf(null);
      setPdfPage(null);
      const image = await loadImage(f);
      setPendingCloud({ image, page: null, projectId: session.projectId });
      setBusy("");
    } catch (e) {
      setErr(e.message);
      setBusy("");
    }
  }

  async function onPdfPage(index, source = pdf, forceGroundedAi = false) {
    if (!source) return;
    setErr(null); setNote(null); setLocalNoBalloons(false);
    if (balloonSubMode && !forceGroundedAi) return readLocalBalloons(index, source);

    try {
      setBusy(`رندر باکیفیت برگ ${index} در ۳۰۰ DPI + استخراج متن برداری PDF…`);
      const [{ canvas, effectiveDpi }, vectorTextHints] = await Promise.all([
        renderPage(source.doc, index, { dpi: 300 }),
        extractVectorTextHints(source.doc, index),
      ]);
      let singlePagePdfBytes = null;
      if (source.file) {
        try {
          const ext = await extractSinglePdfPage(source.file, index);
          if (ext.bytes.byteLength <= 1_400_000) singlePagePdfBytes = ext.bytes;
        } catch { /* non-fatal */ }
      }
      setPreview(canvas.toDataURL("image/jpeg", 0.78));
      setPdfPage(index);
      setPendingCloud({
        image: canvas,
        page: index,
        projectId: session.projectId,
        vectorTextHints,
        singlePagePdfBytes,
        prefix: `برگ ${index} · ${effectiveDpi} DPI · `,
      });
      setBusy("");
    } catch (e) {
      setErr(e.message);
      setBusy("");
    }
  }

  async function runGroundedHybridExtraction({ images, w, h, long }, { prefix = "", page = null, vectorTextHints = null, singlePagePdfBytes = null } = {}) {
    try {
      setReconciliation(null); setIrlsReport(null); setRepairRounds([]); setAdvisories([]); setSomAnchors([]); setLocalNoBalloons(false);

      const fd = new FormData();
      fd.append("projectId", String(session.projectId || ""));
      fd.append("streamProgress", "1");
      fd.append("autoStage", "1");
      fd.append("page", String(page || 1));
      if (vectorTextHints?.items?.length) fd.append("vectorTextHints", JSON.stringify(vectorTextHints));
      if (singlePagePdfBytes) {
        fd.append("pdfFile", new Blob([singlePagePdfBytes], { type: "application/pdf" }), `sheet-${page || 1}.pdf`);
      }

      const labels = [];
      const cropRects = [];
      let wireBytes = singlePagePdfBytes?.byteLength || 0;
      images.forEach((img, idx) => {
        const mediaType = img.mediaType || "image/jpeg";
        const blob = base64ToBlob(img.data, mediaType);
        wireBytes += blob.size;
        labels.push(img.label || (idx === 0 ? "FULL SHEET" : `CROP ${idx}`));
        cropRects.push(img.cropRect || null);
        fd.append("image", blob, `crop-${idx}.${mediaType.includes("png") ? "png" : "jpg"}`);
      });
      fd.append("labels", JSON.stringify(labels));
      fd.append("cropRects", JSON.stringify(cropRects));

      const startedAt = Date.now();
      setUploadState({ stage: "upload", pct: 0, bytes: wireBytes, startedAt, label: `در حال آپلود برش‌های معنایی باکیفیت (${formatKb(wireBytes)})…` });
      setBusy(`در حال آپلود برش‌های باکیفیت (${formatKb(wireBytes)})…`);

      const bundle = await uploadMultipartStream("/api/extract", fd, {
        totalTimeoutMs: 480_000,
        idleTimeoutMs: 120_000,
        onUploadProgress: ({ pct }) => {
          const lbl = `در حال آپلود برش‌های باکیفیت (${formatKb(wireBytes)}${pct != null ? ` — ${pct}%` : ""})…`;
          setBusy(lbl);
          setUploadState((prev) => ({ ...(prev || {}), stage: "upload", pct: pct != null ? Math.round(pct * 0.12) : 8, uploadPct: pct, bytes: wireBytes, startedAt, label: lbl }));
        },
        onUploadComplete: () => {
          const lbl = `آپلود کامل شد (${formatKb(wireBytes)}) — شروع پیش‌زمینه قطعی و استریم مراحل…`;
          setBusy(lbl);
          setUploadState((prev) => ({ ...(prev || {}), stage: "preground", pct: 15, bytes: wireBytes, startedAt, label: lbl }));
        },
        onEvent: (ev) => {
          if (!ev?.type) return;
          if (ev.type === "heartbeat") {
            setUploadState((prev) => prev ? { ...prev, heartbeats: (prev.heartbeats || 0) + 1 } : prev);
            return;
          }
          if (ev.type === "preground_done") {
            const lbl = `گام ۰ انجام شد: ${ev.somCount ?? 0} لنگر SoM · ${ev.hintsCount ?? 0} متن مرجع`;
            setBusy(lbl);
            setUploadState((prev) => ({ ...(prev || {}), stage: "preground_done", pct: 22, startedAt, label: lbl }));
          } else if (ev.type === "stage1_start") {
            const lbl = ev.message || "مرحله ۱/۳: قفل‌کردن BOM و تایتل‌بلاک…";
            setBusy(lbl);
            setUploadState((prev) => ({ ...(prev || {}), stage: "stage1_start", pct: 28, startedAt, label: lbl }));
          } else if (ev.type === "stage1_done") {
            const lbl = `مرحله ۱ انجام شد (${ev.model || "Stage1"}): ${ev.bomCount ?? 0} قلم BOM · خط ${ev.lineNo || "—"}`;
            setBusy(lbl);
            setUploadState((prev) => ({ ...(prev || {}), stage: "stage1_done", pct: 46, bomCount: ev.bomCount, lineNo: ev.lineNo, startedAt, label: lbl }));
          } else if (ev.type === "stage2_start") {
            const lbl = ev.message || "مرحله ۲/۳: هندسه و سرجوش‌گذاری SoM…";
            setBusy(lbl);
            setUploadState((prev) => ({ ...(prev || {}), stage: "stage2_start", pct: 56, startedAt, label: lbl }));
          } else if (ev.type === "stage2_done") {
            const lbl = `مرحله ۲ انجام شد (${ev.model || "Stage2"}): ${ev.nodeCount ?? 0} گره · ${ev.weldCount ?? 0} سرجوش`;
            setBusy(lbl);
            setUploadState((prev) => ({ ...(prev || {}), stage: "stage2_done", pct: 76, nodeCount: ev.nodeCount, edgeCount: ev.edgeCount, weldCount: ev.weldCount, startedAt, label: lbl }));
          } else if (ev.type === "reconcile_done") {
            const lbl = ev.allPassed ? "قاضی ریاضی ۴ دروازه + IRLS: همه سبز ✓" : `بررسی ریاضی: ${ev.mismatchCount ?? 0} مغایرت — اصلاح خودکار…`;
            setBusy(lbl);
            setUploadState((prev) => ({ ...(prev || {}), stage: "reconcile_done", pct: ev.needsAutoRepair ? 82 : 95, startedAt, label: lbl }));
          } else if (ev.type.startsWith("repair_round_")) {
            const rnd = ev.round || 1;
            const lbl = ev.phase === "done"
              ? `اصلاح خودکار دور ${rnd} (${ev.model || ""}): ${ev.accepted ? "پذیرفته شد ✓" : "پایان یافت"}`
              : `مرحله ۳/۳: اصلاح هدفمند ROI دور ${rnd} (${ev.model || ""})…`;
            setBusy(lbl);
            setUploadState((prev) => ({ ...(prev || {}), stage: ev.type, pct: Math.min(96, 84 + rnd * 5), repairText: `دور ${rnd}/${ev.maxRounds || 2}`, startedAt, label: lbl }));
          }
        },
      });

      let final = bundle.data || {};
      sanitize(final);
      const eng = fromEngine(buildModel(final, { strictBom, gradeElevationMm }), final.nodes, w / h, final.bom);
      if (!final.sheetMarkup?.items?.length && eng.items.length) {
        final = { ...final, sheetMarkup: { page: page || 1, items: normalizeMarks(eng.items) } };
      }

      setData(final);
      setOpenRun(null);
      setSomAnchors(bundle.somAnchors || []);
      setReconciliation(bundle.reconciliationReport || buildReconciliationReport(final, buildModel(final, { strictBom, gradeElevationMm })));
      setIrlsReport(bundle.irlsReport || null);
      setRepairRounds(bundle.repairRounds || []);
      setAdvisories(bundle.rateLimitAdvisories || []);
      setRevisionDelta(null);

      if (bundle.stagingId) {
        setStaging({
          id: bundle.stagingId,
          status: bundle.stagingStatus || "STAGING_DRAFT",
          version: bundle.stagingVersion || 1,
          payload: final,
        });
        refreshStagingQueue();
      }

      setNote(
        `${prefix}${w}×${h} px · ${images.length} برش معنایی (${formatKb(wireBytes)}) · ` +
        `${bundle.stages?.bom?.model || ""} → ${bundle.stages?.geometry?.model || ""} · ` +
        `${((bundle.ms || 0) / 1000).toFixed(1)}s · ذخیره در Staging Gate برای بازبینی مهندس ناظر`,
      );
      if (long < 2200) {
        setErr(`رزولوشن منبع ${w}×${h} px است؛ برای حداکثر دقت BOM حداقل ۲۵۰۰ px (۳۰۰ DPI) توصیه می‌شود.`);
      }
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
      setUploadState(null);
    }
  }

  async function sendMaskedToModel(boxes, pending = null) {
    try {
      setErr(null); setBusy("آماده‌سازی برش‌های باکیفیت…");
      if (!sourceProject || sourceProject !== currentProject.current || (pending && pending.projectId !== currentProject.current)) {
        throw new Error("پروژه تغییر کرده است؛ نقشه را دوباره انتخاب کنید.");
      }
      const rendered = pending?.image || (await renderPage(pdf.doc, pdfPage, { dpi: 300 })).canvas;
      const prepared = prepareMaskedSource(rendered, boxes);
      const vectorTextHints = pending?.vectorTextHints || (pdf?.doc && pdfPage ? await extractVectorTextHints(pdf.doc, pdfPage) : null);
      setPendingCloud(null);
      await runGroundedHybridExtraction(prepared, {
        prefix: pending?.prefix || `برگ ${pdfPage} · `,
        page: pending?.page ?? pdfPage,
        vectorTextHints,
        singlePagePdfBytes: pending?.singlePagePdfBytes || null,
      });
    } catch (e) {
      setErr(e.message);
      setBusy("");
    }
  }

  /** Scoped Track B2 sub-mode: contractor sheets with pre-printed weld balloons (Local RapidOCR -> Staging). */
  async function readLocalBalloons(index, source) {
    try {
      setBusy(`آماده‌سازی تک‌برگ ${index} (استخراج با pdf-lib)…`);
      const { canvas } = await renderPage(source.doc, index, { dpi: 150 });
      setPreview(canvas.toDataURL("image/jpeg", 0.82));
      setPdfPage(index);

      const prepared = await prepareSingleSheetUpload(source, index, { maxPdfBytes: 600_000 });
      const sizeStr = formatKb(prepared.bytes);
      const fd = new FormData();
      fd.append("projectId", String(session.projectId || ""));
      fd.append("page", String(prepared.pageOnServer || 1));
      fd.append("uploadMode", prepared.mode);
      fd.append("file", prepared.blob, prepared.filename);
      if (prepared.imageBlob) fd.append("image", prepared.imageBlob, `sheet-${index}.jpg`);

      setUploadState({ stage: "upload", pct: 0, bytes: prepared.bytes, startedAt: Date.now(), label: `آپلود برگ ${index} (${sizeStr})…` });
      const r = await uploadMultipartWithProgress("/api/read-local", fd, {
        timeoutMs: 140_000,
        onUploadProgress: ({ pct }) => setUploadState((p) => ({ ...(p || {}), stage: "upload", pct, bytes: prepared.bytes, label: `آپلود برگ ${index} (${sizeStr} — ${pct ?? 0}%)…` })),
        onUploadComplete: () => setUploadState((p) => ({ ...(p || {}), stage: "ocr", pct: 100, bytes: prepared.bytes, label: `پردازش RapidOCR ONNX روی سرور…` })),
      });

      const title = r.meta || {};
      const line = r.lineData || {};
      const meta = { drawingNo: title.drawingNo || "", rev: title.rev || "", sheet: title.sheet || "", lineNo: line.lineNo || "", unit: "", pipingClass: line.lineClass || "", nps: null, schedule: "" };
      const bom = Array.isArray(r.bom) ? r.bom : [];
      const cutLengths = Array.isArray(r.cutLengths) ? r.cutLengths : [];
      const weldMarks = { marks: r.marks.map(({ at, weldAt, weldDot, ...m }) => m), reader: "local", readerVersion: r.reader, titleRead: title };
      const placed = Object.fromEntries(
        r.marks
          .filter((m) => Array.isArray(m.at) && String(m.outline || "").toLowerCase() !== "dashed")
          .map((m) => [String(m.no).trim(), { x: m.at[0], y: m.at[1], ...(Array.isArray(m.weldAt) ? { ax: m.weldAt[0], ay: m.weldAt[1] } : {}), src: "reader" }]),
      );
      const conv = weldListFromMarks(
        { meta, bom, weldMarks },
        { shop: profile.data?.project?.weld_symbol_shop, field: profile.data?.project?.weld_symbol_field, thdLabelled: Boolean(profile.data?.project?.weld_thd_labelled) },
      );
      const printedWelds = r.marks.some((m) => String(m.outline || "").toLowerCase() !== "dashed");
      setLocalNoBalloons(!printedWelds);
      const sockets = Array.isArray(r.socketEnds) ? r.socketEnds : [];
      const dots = !printedWelds && ((Array.isArray(r.weldDots) && r.weldDots.length) || sockets.length)
        ? suggestFromDots(r.weldDots || [], canvas.width / canvas.height, sockets)
        : null;
      if (dots) { Object.assign(conv, { weldList: dots.rows, fromDots: true, problems: [], notes: [] }); Object.assign(placed, dots.marks); }
      const tags = fromReaderTags(r.tags);
      const hasLine = Object.values(line).some(Boolean);
      const final = {
        meta, bom, nodes: [], edges: [], notes: [], weldMarks, weldList: conv.weldList,
        ...(hasLine ? { lineData: line } : {}),
        ...(cutLengths.length ? { cutLengths } : {}),
        ...(Object.keys(placed).length ? { weldMarkup: { page: index, marks: placed } } : {}),
        ...(tags.length ? { sheetMarkup: { page: index, items: tags } } : {}),
      };
      setStyleRead({ style: r.style, fingerprint: r.fingerprint || null, template: r.template || null, page: index });
      setData(final);
      setOpenRun(null);
      setStaging(null);
      setNote(`برگ ${index} · خوانش بالون محلی (${sizeStr}) · ${(r.ms / 1000).toFixed(1)}s · ${r.marks.length} نشانگر · BOM ${bom.length} ردیف`);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
      setUploadState(null);
    }
  }

  const uploadStatusCard = uploadState && (
    <div className="card" data-upload-status={uploadState.stage} style={{ padding: "10px 14px", gap: 6, borderColor: "var(--cy)" }}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <span className="b sm" style={{ color: "var(--ink)" }}>{uploadState.label}</span>
        <div className="row" style={{ gap: 6, alignItems: "center" }}>
          {uploadState.startedAt && <span className="pill mono" data-upload-elapsed>{elapsedSec}s</span>}
          <span className="pill ok mono">{uploadState.stage}</span>
        </div>
      </div>
      <div style={{ height: 6, width: "100%", borderRadius: 999, background: "var(--rule)", overflow: "hidden" }}>
        <div style={{ height: "100%", width: `${Math.max(8, Math.min(100, uploadState.pct ?? 50))}%`, background: uploadState.stage === "upload" ? "var(--cy)" : "var(--ok)", transition: "width .25s ease" }} />
      </div>
    </div>
  );

  // Compact single-line Active Profile Status Pill linking directly to /project#piping-ai
  const stdCode = aiStatus?.standards?.profile_code || "IPS_NACE";
  const rMode = aiStatus?.profile?.routing_mode || "HYBRID_ONLINE_AVALAI";
  const stage2Lbl = rMode === "AIR_GAPPED_VLLM_ONLY"
    ? (aiStatus?.profile?.vllm_model_t3 || "Qwen3-VL-32B")
    : (aiStatus?.profile?.avalai_model_stage2 || aiStatus?.profile?.avalai_model_t3 || "gpt-6.2-sol");

  return (
    <main dir="rtl" className="page">
      <div className="pagehead" style={{ flexWrap: "wrap", gap: 8 }}>
        <h1>ایزومتریک و سرجوش‌گذاری</h1>
        <span className="sub">ورود قطعی CAD / خط لوله هیبرید SoM ← بازبینی مهندس ناظر (Staging Gate)</span>
        <span className="grow" />
        <a
          href="/project#piping-ai"
          className="pill ok mono no-print"
          data-active-profile-pill
          style={{ textDecoration: "none" }}
          title="تنظیمات کلیدهای API، مدل‌ها و استانداردهای پایپینگ پروژه"
        >
          {stdCode} · {rMode === "AIR_GAPPED_VLLM_ONLY" ? "Air-Gapped vLLM" : "AvalAI"} ({stage2Lbl}) · تنظیمات پایپینگ و AI ⚙
        </a>
      </div>

      <StageRail
        stage={
          openRun?.run?.status === "approved" || staging?.status === "PROMOTED" ? STAGES.APPROVED
            : staging || openRun ? STAGES.IN_REVIEW
              : data ? STAGES.EXTRACTED
                : STAGES.DRAFT
        }
      />

      {!data && (
        <PipingIntakeWorkbench
          session={session}
          track={track}
          setTrack={setTrack}
          balloonSubMode={balloonSubMode}
          setBalloonSubMode={setBalloonSubMode}
          strictBom={strictBom}
          setStrictBom={setStrictBom}
          busy={busy}
          onFile={onFile}
          pdf={pdf}
          onPdfPage={(i) => onPdfPage(i)}
          pendingCloud={pendingCloud}
          preview={preview}
          onSendMasked={sendMaskedToModel}
          uploadStatusCard={uploadStatusCard}
          note={note}
          err={err}
          stagingItems={stagingItems}
          onOpenStaging={openStagingForReview}
          onOpenRun={openRunForReview}
          currentRunId={openRun?.run?.id}
        />
      )}

      {data && listed && (
        <section className="stage listed">
          {!openRun && localNoBalloons && data.weldMarks?.reader === "local" && (
            <div className="card" data-local-no-balloons style={{ margin: "0 12px 10px", padding: "12px 14px", borderColor: "var(--warn)", background: "var(--warn-bg)", gap: 8 }}>
              <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <div>
                  <b className="sm" style={{ color: "var(--ink)" }}>روی این برگ بالون شماره جوش چاپ‌شده پیمانکار یافت نشد — این فایل یک نقشه طراحی است.</b>
                  <div className="muted sm">برای سرجوش‌گذاری خودکار با برچسب‌گذاری SoM و قفل BOM، مسیر اصلی Grounded AI را اجرا کنید.</div>
                </div>
                {pdf && pdfPage && (
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => {
                      setBalloonSubMode(false);
                      setData(null);
                      setLocalNoBalloons(false);
                      onPdfPage(pdfPage, pdf, true);
                    }}
                  >
                    اجرای سرجوش‌گذاری هوشمند Grounded AI (مسیر B)
                  </button>
                )}
              </div>
            </div>
          )}
          <div className="pane">
            <WeldListEntry
              key={`${openRun?.run?.id || "new"}:${openRun?.run?.payloadHash || ""}`}
              session={session}
              initial={data}
              run={openRun}
              sheet={openRun ? runSheet : preview ? { src: preview, page: pdfPage || 1, file: sourceFile } : null}
              progress={openRun ? progress : null}
              sheets={!openRun && pdf && pdf.pages.length > 1 ? { pages: pdf.pages, current: pdfPage || 1, onPick: (i) => { if (window.confirm("برگ دیگر خوانده شود؟")) onPdfPage(i); } } : null}
              onSaved={openRunForReview}
              onClose={() => { setData(null); setOpenRun(null); setStaging(null); }}
              styleTab={data.weldMarks?.reader === "local" && styleRead?.style === "generic" && preview ? (
                <StyleTemplate session={session} preview={preview} read={styleRead} open sample={`${sourceFile?.name || ""} · برگ ${styleRead.page}`.slice(0, 200)} />
              ) : null}
            />
          </div>
          {data.weldMarks && (
            <details className="pane">
              <summary>مقایسه با رجیستر پیمانکار (حقیقت مرجع)</summary>
              <TruthBar data={data} computed={data.weldList.map((r) => ({ no: r.no, loc: r.loc || null, kind: r.kind || null, nps: Number(r.nps) || null }))} />
            </details>
          )}
        </section>
      )}

      {data && !listed && (
        <SupervisoryReviewWorkbench
          session={session}
          data={data}
          setData={setData}
          staging={staging}
          setStaging={setStaging}
          openRun={openRun}
          onOpenRun={openRunForReview}
          preview={preview}
          runSheet={runSheet}
          pdf={pdf}
          pdfPage={pdfPage}
          onPickPdfPage={(i) => onPdfPage(i)}
          somAnchors={somAnchors}
          reconciliation={reconciliation}
          irlsReport={irlsReport}
          repairRounds={repairRounds}
          advisories={advisories}
          revisionDelta={revisionDelta}
          strictBom={strictBom}
          gradeElevationMm={gradeElevationMm}
          gradeSource={gradeSource}
          uploadStatusCard={uploadStatusCard}
          note={note}
          err={err}
          onCloseWorkspace={() => { setData(null); setOpenRun(null); setStaging(null); refreshStagingQueue(); }}
          onRefreshStaging={(res) => {
            if (res?.reconciliationReport) setReconciliation(res.reconciliationReport);
            if (res?.irlsReport) setIrlsReport(res.irlsReport);
            refreshStagingQueue();
          }}
        />
      )}
    </main>
  );
}
