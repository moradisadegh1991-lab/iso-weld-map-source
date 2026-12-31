"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Viewer3D, { SPOOL_COLORS } from "../../components/Viewer3D";
import WeldMap2D from "../../components/WeldMap2D";
import { exportWorkbook } from "../../lib/excel";
import { buildModel, registerCsv } from "../../lib/engine";
import { DEMO } from "../../lib/demo";
import { TYPE_FA } from "../../lib/standards";
import { sanitize, score, acceptRepair } from "../../lib/extraction/sanitize.mjs";
import { mergePasses } from "../../lib/extraction/merge.mjs";
import { compareReads } from "../../lib/extraction/second-read.mjs";
import { seedFromPass, fromReaderTags, fromEngine, normalize as normalizeMarks, addMark, updateMark, placeAt, findMark } from "../../lib/sheet/markup.mjs";
import { suggestFromDots } from "../../lib/sheet/weld-dots.mjs";
import SheetMarkup from "../../components/SheetMarkup";
import MarkTables from "../../components/MarkTables";
import { weldListFromMarks } from "../../lib/register/weld-marks.mjs";
import SaveBar from "../../components/SaveBar";
import TabNav from "../../components/TabNav";
import TruthBar from "../../components/TruthBar";
import EquipmentBar from "../../components/EquipmentBar";
import WeldListEntry from "../../components/WeldListEntry";
import StyleTemplate from "../../components/StyleTemplate";
import WorkspaceFrame from "../../components/workspace/WorkspaceFrame";
import Explorer from "../../components/workspace/Explorer";
import TableKit from "../../components/ui/TableKit";
import MarkForm from "../../components/MarkForm";
import { useSavedProtection } from "../../lib/client/saved-protection.mjs";
import { useValueLists } from "../../components/ui/Pick";
import CutList from "../../components/CutList";
import { StageRail } from "../../components/PlatformShell";
import { STAGES } from "../../lib/platform/workflow.mjs";
import ReviewQueue from "../../components/ReviewQueue";
import EditPanel from "../../components/EditPanel";
import { useSession } from "../../lib/client/session.mjs";
import { useProjectData } from "../../lib/client/platform.mjs";
import { loadImage } from "../../lib/client/image-prep.mjs";
import { prepareMaskedSource } from "../../lib/client/image-redaction.mjs";
import RedactionPreview from "../../components/RedactionPreview";
import { isPdf, openPdf, renderPage, prepareSingleSheetUpload, extractVectorTextHints } from "../../lib/client/pdf.mjs";
import { base64ToBlob, formatKb, uploadMultipartWithProgress, uploadMultipartStream } from "../../lib/client/upload.mjs";
import { buildReconciliationReport } from "../../lib/piping/bom-reconciliation.mjs";
import PdfSheetPicker from "../../components/PdfSheetPicker";
import PcfImportPanel from "../../components/piping/PcfImportPanel";
import Iso3DViewer from "../../components/piping/Iso3DViewer";
import PipingShellHeader from "../../components/piping/PipingShellHeader";
import { usePrefs } from "../../lib/client/prefs.mjs";
import { DISCLAIMER_FA } from "../../lib/disclaimer.mjs";

/**
 * For now the isometric is shown as the SHEET with its welds, spools and
 * supports marked on it (components/SheetMarkup.jsx); the 2D weld map and the
 * 3D model are not built. Their code is kept: set this false to bring them back.
 */
const SHEET_MARKUP = true;

export default function Page() {
  const [data, setData] = useState(null);
  const [preview, setPreview] = useState(null);
  const [pendingCloud, setPendingCloud] = useState(null);
  const [sourceProject, setSourceProject] = useState(null);
  const [busy, setBusy] = useState("");
  const [uploadState, setUploadState] = useState(null); // { stage, pct, bytes, label, startedAt, bomCount, lineNo, nodeCount, edgeCount, weldCount, repairText, heartbeats }
  const [elapsedSec, setElapsedSec] = useState(0);
  useEffect(() => {
    if (!uploadState?.startedAt) { setElapsedSec(0); return; }
    setElapsedSec(Math.max(0, Math.floor((Date.now() - uploadState.startedAt) / 1000)));
    const id = setInterval(() => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - uploadState.startedAt) / 1000)));
    }, 1000);
    return () => clearInterval(id);
  }, [uploadState?.startedAt]);
  const [err, setErr] = useState(null);
  const [note, setNote] = useState(null);
  const [catalogue, setCatalogue] = useState(null);
  const [modelsBusy, setModelsBusy] = useState(false);
  const [modelName, setModelName] = useState("");
  const [repairModel, setRepairModel] = useState("");
  // a second, independent reading of the sheet; "" = off (it costs two more model calls)
  const [secondModel, setSecondModel] = useState("");
  // the mark picked, and the row of the table waiting for its weld point on the sheet: shared by the sheet and the table
  const [markSel, setMarkSel] = useState(null);
  const [attachId, setAttachId] = useState(null);
  const [tab, setTab] = useState("weld");
  // «edit» from the sheet's menu: the mark's row in the weld tab's table, in focus
  const [editFocus, setEditFocus] = useState(null);
  // the model route's marks: a mark is viewed, edited and added in its form (components/MarkForm.jsx); the sheet's layers
  // are toggled in the navigator
  const [markForm, setMarkForm] = useState(null);     // { mode, id, kind, point, aspect }
  const [hiddenLayers, setHiddenLayers] = useState(() => new Set());
  const toggleLayer = (k) => setHiddenLayers((h) => { const n = new Set(h); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const valueLists = useValueLists();
  const [selected, setSelected] = useState(null);
  const [exploded, setExploded] = useState(false);
  const [showTags, setShowTags] = useState(true);
  const [showDims, setShowDims] = useState(false);
  const [view, setView] = useState("iso");
  const [dim, setDim] = useState(SHEET_MARKUP ? "2d" : null);
  const [visualMode, setVisualMode] = useState("split"); // "split" | "2d" | "3d"
  const { t } = usePrefs();
  const [strictBom, setStrictBom] = useState(true);
  // What the rules said about a register read from the printed joint numbers.
  const [marksInfo, setMarksInfo] = useState(null);
  // what the no-model read said of the sheet's style: its title block's words and the template it was read by
  const [styleRead, setStyleRead] = useState(null);
  // Three honest, distinct intake paths:
  //   - "pcf"   : Native CAD PCF/IDF (100% deterministic, zero AI)
  //   - "model" : Quality-First Vector-Assisted Frontier AI + 3-Stage BOM Lock + Auto-Repair (design sheets without printed weld numbers)
  //   - "local" : Local RapidOCR Marker Reader (contractor sheets WITH printed weld balloons + vector BOM extraction)
  const [reader, setReader] = useState("model");
  const [reconciliation, setReconciliation] = useState(null);
  const [repairRounds, setRepairRounds] = useState([]);
  const [localNoBalloons, setLocalNoBalloons] = useState(false);
  const [localReviewInput, setLocalReviewInput] = useState(null);
  const [localReview, setLocalReview] = useState(null);
  const [reviewSource, setReviewSource] = useState("");
  const [localReviewError, setLocalReviewError] = useState("");
  const [localReviewBusy, setLocalReviewBusy] = useState(false);
  const localReviewEpoch = useRef(0);
  const clearLocalReview = () => {
    localReviewEpoch.current += 1;
    setLocalReviewInput(null); setLocalReview(null); setReviewSource(""); setLocalReviewError(""); setLocalReviewBusy(false);
  };
  const [renderMode, setRenderMode] = useState("solid");
  const [colorBy, setColorBy] = useState("spool");
  const [editing, setEditing] = useState("");
  const [sourceFile, setSourceFile] = useState(null);
  // The run currently open for review, loaded from the server. Null while the
  // page is holding a fresh extraction that has not been saved yet — and that
  // distinction is what decides between "save" and "apply a correction".
  const [openRun, setOpenRun] = useState(null);
  // An isometric PDF is a bundle of sheets, so opening one is two steps:
  // choose the drawing, then extract it.
  const [pdf, setPdf] = useState(null);
  const [pdfPage, setPdfPage] = useState(null);
  const fileRef = useRef(null);
  const session = useSession();
  const currentProject = useRef(session.projectId);
  currentProject.current = session.projectId;
  useEffect(() => { clearLocalReview(); setPendingCloud(null); }, [session.projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  // what the saved revision holds against deleting a mark (installed / tested equipment, installed allocation lines, an approved run): advice
  // before the confirm — the server decides on save
  const { protect, saved: savedState } = useSavedProtection({ session, documentId: openRun?.run?.documentId || null, items: data?.sheetMarkup?.items || [], status: openRun?.run?.status });
  // the sheet of a saved run, fetched from the server for the review beside it
  const [runSheet, setRunSheet] = useState(null);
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
          src = canvas.toDataURL("image/jpeg", 0.8);
        } else src = url = URL.createObjectURL(blob);
        if (!gone) setRunSheet({ src, page });
      } catch { /* no sheet to show: the rows are reviewed without it */ }
    })();
    return () => { gone = true; if (url) URL.revokeObjectURL(url); };
  }, [openRun, session.projectId]);
  // where each joint of a saved run stands on site: welded and its NDT accepted, welded, or not yet
  const progress = useMemo(() => openRun?.register?.length
    ? Object.fromEntries(openRun.register.map((w) => [String(w.weld_no).trim(), w.is_accepted ? "done" : w.is_welded ? "inspection" : "open"]))
    : null, [openRun]);


  /* Open a persisted run for review: its payload becomes what is on screen. */
  async function openRunForReview(runId) {
    clearLocalReview(); setErr(null);
    setBusy("خواندن اجرا…");
    try {
      const body = await session.call(`/api/runs/${runId}?projectId=${session.projectId}`);
      setOpenRun(body);
      setData(body.payload);
      setEditing(JSON.stringify(body.payload, null, 2));
      setSelected(null);
      setSourceFile(null);
      setTab("weld");
      if (body.run.engineError) setErr(body.run.engineError);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  /* What the server can actually run — wired to /project#piping-ai vault + live /v1/models (app/api/models/route.js). */
  async function loadModels({ resetSelection = false } = {}) {
    setModelsBusy(true);
    try {
      const res = await fetch(`/api/models${session.projectId ? `?projectId=${session.projectId}` : ""}`, { credentials: "same-origin" });
      const c = await res.json();
      if (!res.ok) throw new Error(c.error || `پاسخ ${res.status}`);
      setCatalogue(c);
      setModelName((m) => (resetSelection || !m || !c.models?.some((x) => x.id === m && x.configured)) ? (c.defaultModel || "") : m);
      setRepairModel((m) => (resetSelection || !m || !c.models?.some((x) => x.id === m && x.configured)) ? (c.repairModel || c.defaultModel || "") : m);
      setErr(null);
    } catch (e) {
      setCatalogue(null);
      setErr("فهرست مدل‌ها خوانده نشد: " + e.message);
    } finally {
      setModelsBusy(false);
    }
  }

  useEffect(() => {
    if (!session.projectId) return;
    loadModels({ resetSelection: true });
  }, [session.projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  const MODELS = catalogue?.models || [];
  const providerForModel = (id) => {
    if (!id) return catalogue?.provider || undefined;
    const hit = MODELS.find((m) => m.id === id && m.configured) || MODELS.find((m) => m.id === id);
    return hit?.provider || catalogue?.provider || undefined;
  };
  // Models grouped by provider (Project AvalAI / Local vLLM first, followed by any configured legacy providers)
  const PROVIDER_GROUPS = (catalogue?.providers || [{ id: catalogue?.provider, label: catalogue?.provider, configured: catalogue?.configured }])
    .map((p) => ({ ...p, models: MODELS.filter((m) => (m.provider || catalogue?.provider) === p.id) }))
    .filter((p) => p.models.length);
  const modelPicker = (value, set, withNote) => PROVIDER_GROUPS.map((p) => (
    <div key={p.id} className="model-group" data-provider={p.id}>
      <div className="muted sm">
        {p.label}
        {p.via === "iran-router" ? " · روتر دوحالته" : p.via === "air-gapped" ? " · آفلاین/محلی" : p.via === "relay" ? " · از رله" : ""}
        {p.own ? " · خزانه رمزنگاری‌شده پروژه" : ""}
        {p.liveModels ? ` · ${p.liveCount} مدل زنده` : ""}
        {p.configured ? "" : " — پیکربندی نشده"}
      </div>
      <div className="models">
        {p.models.map((m) => (
          <button key={`${p.id}:${m.id}`} className={value === m.id ? "on" : ""} disabled={!p.configured} data-model={m.id}
            title={p.configured ? undefined : "این ارائه‌دهنده پیکربندی نشده است"}
            onClick={() => set(m.id)}>
            <b className="mono">{m.label}</b>
            {withNote && m.note && <span>{m.note}</span>}
          </button>
        ))}
      </div>
    </div>
  ));

  // The project's grade elevation, so the preview can say which welds are
  // buried before anything is saved. Absent, the engine gives no verdict.
  //
  // The grade is chosen by the same rule the database uses: the unit printed
  // in the title block, matched EXACTLY to a declared unit, if that unit
  // overrides the grade; otherwise the project grade. A preview that chose
  // differently would promise one buried count and save another.
  const profile = useProjectData((id) => `/api/project?projectId=${id}`, []);
  const units = useProjectData((id) => `/api/units?projectId=${id}`, []);
  const printedUnit = data?.meta?.unit ? String(data.meta.unit).trim() : null;
  const unitGrade = units.data?.units?.find((u) => u.code === printedUnit)?.grade_elevation_mm ?? null;
  const gradeElevationMm = unitGrade ?? profile.data?.project?.grade_elevation_mm ?? null;
  const gradeSource = unitGrade !== null ? `گرید واحد ${printedUnit}` : "گرید پروژه";
  // A register typed from a weld list has no geometry for the engine to
  // draw: it opens in its own form (components/WeldListEntry.jsx).
  const listed = Array.isArray(data?.weldList);
  const model = useMemo(
    () => (data && !listed ? buildModel(data, { strictBom, gradeElevationMm }) : null),
    [data, listed, strictBom, gradeElevationMm]);
  const sel = model && !model.error ? model.register.find((w) => w.no === selected) : null;

  function buildExtractFormData({ images, mode, pass, passes, extra = {}, overrideModel, extraSecondModel, vectorTextHints = null, includeMarks = false }) {
    const fd = new FormData();
    const chosenModel = overrideModel || modelName || "";
    const chosenProvider = providerForModel(chosenModel);
    fd.append("projectId", String(session.projectId || ""));
    if (mode) fd.append("mode", mode);
    if (pass) fd.append("pass", pass);
    if (Array.isArray(passes) && passes.length) fd.append("passes", JSON.stringify(passes));
    if (chosenModel) fd.append("model", chosenModel);
    if (chosenProvider) fd.append("provider", chosenProvider);
    if (repairModel) {
      fd.append("repairModel", repairModel);
      const repProv = providerForModel(repairModel);
      if (repProv) fd.append("repairProvider", repProv);
    }
    if (extraSecondModel) {
      fd.append("secondModel", extraSecondModel);
      const secProv = providerForModel(extraSecondModel);
      if (secProv) fd.append("secondProvider", secProv);
    }
    if (includeMarks) fd.append("includeMarks", "true");
    if (vectorTextHints && Array.isArray(vectorTextHints.items) && vectorTextHints.items.length) {
      fd.append("vectorTextHints", JSON.stringify(vectorTextHints));
    }
    if (extra.json !== undefined) fd.append("json", JSON.stringify(extra.json));
    if (extra.issues !== undefined) fd.append("issues", JSON.stringify(extra.issues));
    if (extra.ocrContext !== undefined) fd.append("ocrContext", JSON.stringify(extra.ocrContext));
    if (Array.isArray(images) && images.length) {
      const labels = [];
      let wireBytes = 0;
      images.forEach((img, idx) => {
        const mediaType = img.mediaType || "image/jpeg";
        const blob = base64ToBlob(img.data, mediaType);
        wireBytes += blob.size;
        labels.push(img.label || (idx === 0 ? "FULL SHEET" : `TILE ${idx}`));
        fd.append("image", blob, `tile-${idx}.${mediaType.includes("png") ? "png" : "jpg"}`);
      });
      fd.append("labels", JSON.stringify(labels));
      return { fd, wireBytes };
    }
    return { fd, wireBytes: 0 };
  }

  /* Single extraction call: uses binary multipart/form-data (eliminating Base64 +33% bloat)
     OR references an existing server-side `uploadId` (0 bytes re-upload for repair passes). */
  async function callPass(pass, images, attempt = 0, extra = {}, overrideModel) {
    // Reuse server-side cached upload when `uploadId` is supplied (e.g. repair pass = ~3 KB JSON)
    if (extra.uploadId && (!images || !images.length)) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 140_000);
      try {
        const resp = await fetch("/api/extract", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          signal: ctrl.signal,
          body: JSON.stringify({
            pass,
            uploadId: extra.uploadId,
            json: extra.json,
            issues: extra.issues,
            ocrContext: extra.ocrContext,
            projectId: session.projectId,
            model: overrideModel || modelName || undefined,
            provider: providerForModel(overrideModel || modelName),
          }),
        });
        const raw = await resp.text();
        let j = null;
        try { j = JSON.parse(raw); } catch { /* non-JSON error */ }
        if (!resp.ok || !j) {
          const snippet = raw.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
          throw Object.assign(new Error((j && j.error) || `پاس «${pass}» — پاسخ ${resp.status}: ${snippet || "خالی"}`), { status: resp.status, code: j?.code });
        }
        return j;
      } catch (e) {
        if (e.name === "AbortError") throw new Error(`پاس «${pass}» بیش از ۱۴۰ ثانیه طول کشید و لغو شد.`);
        throw e;
      } finally {
        clearTimeout(timer);
      }
    }

    const { fd, wireBytes } = buildExtractFormData({ images, pass, extra, overrideModel });
    try {
      return await uploadMultipartWithProgress("/api/extract", fd, {
        timeoutMs: 145_000,
        onUploadProgress: ({ pct }) => {
          setUploadState({
            stage: "upload",
            pct,
            bytes: wireBytes,
            label: `در حال آپلود تصویر برای «${pass}» (${formatKb(wireBytes)}${pct != null ? ` — ${pct}%` : ""})…`,
          });
        },
        onUploadComplete: () => {
          setUploadState({
            stage: "model",
            pct: 100,
            bytes: wireBytes,
            label: `آپلود کامل شد (${formatKb(wireBytes)}) — در حال پردازش مدل روی سرور…`,
          });
        },
      });
    } catch (e) {
      if (pass !== "ocr_review" && (e.status === 504 || e.status === 502) && attempt === 0 && !(e.body && e.body.raw)) {
        return callPass(pass, images, 1, extra, overrideModel);
      }
      throw new Error(e.message + (e.body?.raw ? `\n\nخروجی خام مدل:\n${e.body.raw}` : ""));
    }
  }

  async function repair(base, images, uploadId = null) {
    const m = buildModel(base);
    const issues = m.error
      ? [m.error]
      : (m.checks || []).filter((c) => c.status === "warn").map((c) => `${c.label}: ${c.detail}`);
    if (!issues.length) return { data: base, ran: false };

    setBusy(`چک‌ها نخواندند — پاس اصلاح با ${MODELS.find((x) => x.id === repairModel)?.label || repairModel}…`);
    setUploadState({ stage: "model", pct: 100, bytes: 0, label: "در حال اجرای پاس اصلاح روی سرور (بدون آپلود مجدد تصویر)…" });
    try {
      let r;
      if (uploadId) {
        try {
          r = await callPass("repair", null, 0, { uploadId, json: base, issues }, repairModel);
        } catch (e) {
          if (e.code === "UPLOAD_EXPIRED" || e.status === 410) {
            r = await callPass("repair", images, 0, { json: base, issues }, repairModel);
          } else throw e;
        }
      } else {
        r = await callPass("repair", images, 0, { json: base, issues }, repairModel);
      }
      const fixed = { ...base, ...r.data };
      sanitize(fixed);
      const after = buildModel(fixed);

      const verdict = acceptRepair(m, after, base, fixed);
      if (!verdict.accept) return { data: base, ran: true, kept: true, why: verdict.why };
      return { data: fixed, ran: true, notes: r.data.repairNotes || [] };
    } catch (e) {
      return { data: base, ran: true, failed: true, why: e.message };
    }
  }

  async function onFile(f) {
    if (!f) return;
    setErr(null); setNote(null); setSelected(null); clearLocalReview(); setPendingCloud(null); setSourceProject(session.projectId);

    if (isPdf(f)) {
      try {
        setBusy("خواندن PDF…");
        const { doc, pages } = await openPdf(f);
        setSourceFile(f);
        setPdf({ doc, pages, file: f });
        setBusy("");
        // One sheet needs no choosing.
        if (pages.length === 1) await onPdfPage(1, { doc, pages, file: f });
      } catch (e) {
        setErr("PDF باز نشد: " + e.message);
        setBusy("");
      }
      return;
    }

    if (reader === "local") {
      setErr("خواندن بدون مدل فقط برای فایل PDF است؛ برای تصویر، روش «مدل» را انتخاب کنید یا PDF نقشه را بدهید.");
      return;
    }
    try {
      setBusy("آماده‌سازی تصویر…");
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

  /**
   * Quality-First 3-Stage BOM-Locked Pipeline:
   *   Upload semantic high-res crops + PDF vectorTextHints ONCE via binary multipart/form-data;
   *   Server runs Stage 1 (BOM/Title) -> Stage 2 (BOM-locked Geometry) -> Stage 3 (4-Gate Math Check + Auto-Repair up to 2 rounds).
   */
  async function runExtraction({ images, bytes, w, h, grid, long }, { prefix = "", page = null, vectorTextHints = null } = {}) {
    try {
      setReconciliation(null);
      setRepairRounds([]);
      setLocalNoBalloons(false);
      const { fd, wireBytes } = buildExtractFormData({
        images,
        mode: "quality_3stage",
        extraSecondModel: secondModel || undefined,
        vectorTextHints,
        includeMarks: true,
      });
      fd.append("streamProgress", "1");

      const startedAt = Date.now();
      const hintsCount = vectorTextHints?.items?.length || 0;
      setNote(`${prefix}${w}×${h} px → ${images.length} برش معنایی باکیفیت (${formatKb(wireBytes)})${hintsCount ? ` · ${hintsCount} متن برداری PDF` : ""}`);
      setBusy(`در حال آپلود برش‌های باکیفیت (${formatKb(wireBytes)})…`);
      setUploadState({ stage: "upload", pct: 0, bytes: wireBytes, startedAt, label: `در حال آپلود برش‌های معنایی باکیفیت (${formatKb(wireBytes)})…` });

      const bundle = await uploadMultipartStream("/api/extract", fd, {
        totalTimeoutMs: 480_000,
        idleTimeoutMs: 120_000,
        onUploadProgress: ({ pct }) => {
          const lbl = `در حال آپلود برش‌های باکیفیت (${formatKb(wireBytes)}${pct != null ? ` — ${pct}%` : ""})…`;
          setBusy(lbl);
          setUploadState((prev) => ({ ...(prev || {}), stage: "upload", pct: pct != null ? Math.round(pct * 0.15) : 8, uploadPct: pct, bytes: wireBytes, startedAt, label: lbl }));
        },
        onUploadComplete: () => {
          const lbl = `آپلود کامل شد (${formatKb(wireBytes)}) — شروع استریم پیشرفت مرحله‌به‌مرحله روی سرور…`;
          setBusy(lbl);
          setUploadState((prev) => ({ ...(prev || {}), stage: "stage1_start", pct: 18, bytes: wireBytes, startedAt, label: lbl }));
        },
        onEvent: (ev) => {
          if (!ev || !ev.type) return;
          if (ev.type === "heartbeat") {
            setUploadState((prev) => prev ? { ...prev, heartbeats: (prev.heartbeats || 0) + 1 } : prev);
            return;
          }
          if (ev.type === "stage1_start") {
            const lbl = ev.message || "مرحله ۱/۳: در حال استخراج جدول BOM و تایتل‌بلاک…";
            setBusy(lbl);
            setUploadState((prev) => ({ ...(prev || {}), stage: "stage1_start", pct: 25, bytes: wireBytes, startedAt, label: lbl }));
          } else if (ev.type === "stage1_done") {
            const lineTag = ev.lineNo || ev.drawingNo || "—";
            const lbl = `مرحله ۱ انجام شد: ${ev.bomCount ?? 0} قلم BOM · خط ${lineTag}`;
            setBusy(lbl);
            setUploadState((prev) => ({
              ...(prev || {}),
              stage: "stage1_done",
              pct: 45,
              bytes: wireBytes,
              startedAt,
              bomCount: ev.bomCount ?? 0,
              lineNo: lineTag,
              label: lbl,
            }));
          } else if (ev.type === "stage2_start") {
            const lbl = ev.message || "مرحله ۲/۳: در حال استخراج توپولوژی و سرجوش‌گذاری قفل‌شده به BOM…";
            setBusy(lbl);
            setUploadState((prev) => ({ ...(prev || {}), stage: "stage2_start", pct: 55, bytes: wireBytes, startedAt, label: lbl }));
          } else if (ev.type === "stage2_done") {
            const lbl = `مرحله ۲ انجام شد: ${ev.nodeCount ?? 0} گره · ${ev.edgeCount ?? 0} اتصال · ${ev.weldCount ?? 0} سرجوش`;
            setBusy(lbl);
            setUploadState((prev) => ({
              ...(prev || {}),
              stage: "stage2_done",
              pct: 78,
              bytes: wireBytes,
              startedAt,
              nodeCount: ev.nodeCount ?? 0,
              edgeCount: ev.edgeCount ?? 0,
              weldCount: ev.weldCount ?? 0,
              label: lbl,
            }));
          } else if (ev.type === "reconcile_done") {
            const lbl = ev.allPassed
              ? "بررسی ریاضی ۴ دروازه (BOM / طول / بسته ۳D): همه سبز ✓"
              : `بررسی ریاضی انجام شد (${ev.mismatchCount ?? 0} مغایرت) — آماده‌سازی اصلاح خودکار…`;
            setBusy(lbl);
            setUploadState((prev) => ({
              ...(prev || {}),
              stage: "reconcile_done",
              pct: ev.needsAutoRepair ? 82 : 95,
              bytes: wireBytes,
              startedAt,
              mismatchCount: ev.mismatchCount ?? 0,
              label: lbl,
            }));
          } else if (ev.type.startsWith("repair_round_")) {
            const rnd = ev.round || 1;
            const maxR = ev.maxRounds || 2;
            const lbl = ev.phase === "done"
              ? `اصلاح خودکار دور ${rnd}/${maxR} ${ev.accepted ? "پذیرفته شد ✓" : "پایان یافت"}`
              : `مرحله ۳/۳: اصلاح خودکار دور ${rnd} از ${maxR}…`;
            setBusy(lbl);
            setUploadState((prev) => ({
              ...(prev || {}),
              stage: ev.type,
              pct: Math.min(96, 84 + rnd * 5),
              bytes: wireBytes,
              startedAt,
              repairText: `دور ${rnd}/${maxR}`,
              weldCount: ev.weldCount ?? prev?.weldCount,
              label: lbl,
            }));
          }
        },
      });

      if (bundle.partial && bundle.data) {
        setData(bundle.data);
        setEditing(JSON.stringify(bundle.data, null, 2));
        setTab("json");
        setErr(bundle.error || "مرحله ۲ ناقص ماند؛ BOM استخراج شد و قابل تکمیل در تب JSON است.");
        return;
      }

      let final = bundle.data || {};
      const fixes = sanitize(final);
      const srvRec = bundle.reconciliation || buildReconciliationReport(final, buildModel(final, { strictBom, gradeElevationMm }));
      const rounds = Array.isArray(bundle.repairRounds) ? bundle.repairRounds : [];
      setReconciliation(srvRec);
      setRepairRounds(rounds);

      const secondGeom = bundle.stages?.secondGeometry;
      if (secondGeom?.data) {
        const cmp = compareReads(
          { nodes: final.nodes, bom: final.bom, cutLengths: final.cutLengths },
          { nodes: secondGeom.data.nodes, bom: final.bom, cutLengths: final.cutLengths },
        );
        final = { ...final, secondRead: { model: secondGeom.model, issues: cmp.issues } };
      }

      const printed = bundle.stages?.welds?.data || null;
      let marksNote = "";
      setMarksInfo(null);
      if (printed?.marks?.some((m) => String(m.outline || "").toLowerCase() !== "dashed")) {
        const conv = weldListFromMarks({ ...final, weldMarks: printed },
          { shop: profile.data?.project?.weld_symbol_shop, field: profile.data?.project?.weld_symbol_field,
            thdLabelled: Boolean(profile.data?.project?.weld_thd_labelled) });
        final = { ...final, weldMarks: printed, weldList: conv.weldList };
        setMarksInfo(conv);
        marksNote = ` · رجیستر از ${conv.weldList.length} شمارهٔ جوش چاپ‌شده روی نقشه`;
      }

      let seedNote = "";
      if (SHEET_MARKUP) {
        const sm = bundle.stages?.sheetmarks?.data || null;
        if (sm) {
          const seed = seedFromPass(sm, { shop: profile.data?.project?.weld_symbol_shop, field: profile.data?.project?.weld_symbol_field });
          final = { ...final, sheetMarkup: { page: page || 1, items: seed.items } };
          seedNote = ` · نشان‌های روی نقشه: ${seed.items.length}`;
        } else {
          final = { ...final, sheetMarkup: { page: page || 1, items: [] } };
        }
        if (!final.sheetMarkup.items.some((m) => m.kind.startsWith("weld"))) {
          const eng = fromEngine(buildModel(final, { strictBom, gradeElevationMm }), final.nodes, w / h, final.bom);
          final = { ...final, sheetMarkup: { ...final.sheetMarkup, items: normalizeMarks([...final.sheetMarkup.items, ...eng.items]) } };
          seedNote += ` · ${eng.items.length} سرجوش موتور روی نقشه گذاشته شد`;
        }
      }

      setData(final);
      setEditing(JSON.stringify(final, null, 2));
      setOpenRun(null);

      const stBom = bundle.stages?.bom;
      const stGeo = bundle.stages?.geometry;
      const repSummary = rounds.length
        ? ` · خوداصلاحی سرور: ${rounds.length} دور (${rounds.filter((r) => r.accepted).length} پذیرفته‌شده)`
        : " · همه دروازه‌های ریاضی BOM/مختصات در دور اول سبز";
      setNote(`${prefix}${w}×${h} px · ${images.length} برش معنایی (${formatKb(wireBytes)})` +
        (hintsCount ? ` · ${hintsCount} متن برداری PDF` : "") +
        ` · ${stGeo?.model || stBom?.model || "AI"} (${((bundle.ms || 0) / 1000).toFixed(1)}s)` +
        ` · ${srvRec?.materialFamily?.labelFa || ""}` +
        repSummary +
        (fixes.length ? ` · ${fixes.join(" · ")}` : "") + marksNote + seedNote);
      if (long < 2200) {
        setErr(`رزولوشن منبع ${w}×${h} px است. برای حداکثر دقت BOM و ابعاد ریز، ضلع بلند حداقل ۲۵۰۰ px (۳۰۰ DPI) توصیه می‌شود.`);
      }
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
      setUploadState(null);
    }
  }

  /** Render one sheet of an open PDF, then run the same pipeline an image takes. */
  async function onPdfPage(index, source = pdf, forceReader = null) {
    if (!source) return;
    const activeReader = forceReader || reader;
    setErr(null); setNote(null); setSelected(null); setLocalNoBalloons(false);
    clearLocalReview();
    if (activeReader === "local") return readLocal(index, source);
    try {
      setBusy(`رندر باکیفیت برگ ${index} در ۳۰۰ DPI + استخراج متن برداری PDF…`);
      const [{ canvas, effectiveDpi }, vectorTextHints] = await Promise.all([
        renderPage(source.doc, index, { dpi: 300 }),
        extractVectorTextHints(source.doc, index),
      ]);
      setPreview(canvas.toDataURL("image/jpeg", 0.72));
      setPdfPage(index);
      setPendingCloud({
        image: canvas,
        page: index,
        projectId: session.projectId,
        vectorTextHints,
        prefix: `برگ ${index} · ${effectiveDpi} DPI · `,
      });
      setBusy("");
    } catch (e) {
      setErr(e.message);
      setBusy("");
    }
  }

  /**
   * Read one sheet with no model: the server finds the weld frames and reads
   * their numbers (OpenCV + tesseract). What comes back is what a model's
   * `welds` pass returns — number, frame shape, outline, label — and goes
   * through the same rules (lib/register/weld-marks.mjs) into the weld-list
   * form, where a person completes size, type and spool. The title block's
   * isometric number, sheet and revision prefill the form when they were
   * read for certain; the BOM and the line data (design and operating
   * pressure and temperature, test, class, insulation, paint, NDT, PWHT,
   * line number) and the CUT PIPE LENGTH table as OCR read them, for a
   * person to check.
   */
  async function readLocal(index, source) {
    const epoch = localReviewEpoch.current;
    try {
      const prepLabel = `آماده‌سازی تک‌برگ ${index} (استخراج صفحه با pdf-lib)…`;
      setBusy(prepLabel);
      setUploadState({ stage: "prepare", pct: null, bytes: 0, label: prepLabel });
      // the sheet the rows are reviewed beside: sharp enough to read a weld number at a zoom
      const { canvas } = await renderPage(source.doc, index, { dpi: 150 });
      setPreview(canvas.toDataURL("image/jpeg", 0.8));
      setPdfPage(index);

      // Extract ONLY the selected page via pdf-lib (or optimized binary JPEG if >600 KB) —
      // never upload the entire multi-page PDF or Base64 JSON.
      const prepared = await prepareSingleSheetUpload(source, index, { maxPdfBytes: 600_000 });
      const sizeStr = formatKb(prepared.bytes);
      const fd = new FormData();
      fd.append("projectId", String(session.projectId || ""));
      fd.append("page", String(prepared.pageOnServer || 1));
      fd.append("originalPage", String(index));
      fd.append("uploadMode", prepared.mode);
      fd.append("file", prepared.blob, prepared.filename);
      if (prepared.imageBlob) fd.append("image", prepared.imageBlob, `sheet-${index}.jpg`);

      const initUpLabel = `در حال آپلود برگ ${index} (${sizeStr})…`;
      setBusy(initUpLabel);
      setUploadState({ stage: "upload", pct: 0, bytes: prepared.bytes, label: initUpLabel });

      const r = await uploadMultipartWithProgress("/api/read-local", fd, {
        timeoutMs: 140_000,
        onUploadProgress: ({ pct }) => {
          const lbl = `در حال آپلود برگ ${index} (${sizeStr}${pct != null ? ` — ${pct}%` : ""})…`;
          setBusy(lbl);
          setUploadState({ stage: "upload", pct, bytes: prepared.bytes, label: lbl });
        },
        onUploadComplete: () => {
          const lbl = `آپلود برگ ${index} کامل شد (${sizeStr}) — در حال پردازش OCR روی سرور…`;
          setBusy(lbl);
          setUploadState({ stage: "ocr", pct: 100, bytes: prepared.bytes, label: lbl });
        },
      });
      if (epoch !== localReviewEpoch.current) return;
      // The optional vision review is an explicit second step, after OCR.
      // Downsize locally; this data is sent only to the dedicated local-only route.
      const thumb = document.createElement("canvas");
      const scale = Math.min(1, 1600 / Math.max(canvas.width, canvas.height));
      thumb.width = Math.max(1, Math.round(canvas.width * scale)); thumb.height = Math.max(1, Math.round(canvas.height * scale));
      thumb.getContext("2d").drawImage(canvas, 0, 0, thumb.width, thumb.height);
      setLocalReviewInput({ image: thumb.toDataURL("image/jpeg", 0.72).split(",")[1], marks: r.marks, bom: Array.isArray(r.bom) ? r.bom : [] });
      const title = r.meta || {};
      const line = r.lineData || {};
      // the line number and class only as read for certain (the reader returns null otherwise)
      const meta = { drawingNo: title.drawingNo || "", rev: title.rev || "", sheet: title.sheet || "", lineNo: line.lineNo || "", unit: "",
        pipingClass: line.lineClass || "", nps: null, schedule: "" };
      const bom = Array.isArray(r.bom) ? r.bom : [];
      const cutLengths = Array.isArray(r.cutLengths) ? r.cutLengths : [];
      // which reader produced the markers travels with them: the review says so, and the saved run keeps
      // it, with what the title block read (OCR, for a person to check — not verified data)
      const weldMarks = { marks: r.marks.map(({ at, weldAt, weldDot, ...m }) => m), reader: "local", readerVersion: r.reader, titleRead: title };
      // where each number was read on the sheet, for the review beside it, and where its leader meets the
      // pipe when the reader followed it there (its weld point); a person moves or adds the rest
      const placed = Object.fromEntries(r.marks.filter((m) => Array.isArray(m.at) && String(m.outline || "").toLowerCase() !== "dashed")
        .map((m) => [String(m.no).trim(), { x: m.at[0], y: m.at[1], ...(Array.isArray(m.weldAt) ? { ax: m.weldAt[0], ay: m.weldAt[1] } : {}), src: "reader" }]));
      const conv = weldListFromMarks({ meta, bom, weldMarks },
        { shop: profile.data?.project?.weld_symbol_shop, field: profile.data?.project?.weld_symbol_field,
          thdLabelled: Boolean(profile.data?.project?.weld_thd_labelled) });
      // a sheet with no weld numbers printed: the weld dots found on the pipe, as welds suggested for a person to check
      const printedWelds = r.marks.some((m) => String(m.outline || "").toLowerCase() !== "dashed");
      setLocalNoBalloons(!printedWelds);
      const sockets = Array.isArray(r.socketEnds) ? r.socketEnds : [];
      const dots = !printedWelds && ((Array.isArray(r.weldDots) && r.weldDots.length) || sockets.length)
        ? suggestFromDots(r.weldDots || [], canvas.width / canvas.height, sockets) : null;
      if (dots) { Object.assign(conv, { weldList: dots.rows, fromDots: true, problems: [], notes: [] }); Object.assign(placed, dots.marks); }
      // the spool numbers (ovals) and support numbers (hexagons) the reader found, to be moved or corrected on the sheet
      const tags = fromReaderTags(r.tags);
      const hasLine = Object.values(line).some(Boolean);
      const final = { meta, bom, nodes: [], edges: [], notes: [], weldMarks, weldList: conv.weldList,
        ...(hasLine ? { lineData: line } : {}),
        ...(cutLengths.length ? { cutLengths } : {}),
        ...(Object.keys(placed).length ? { weldMarkup: { page: index, marks: placed } } : {}),
        ...(tags.length ? { sheetMarkup: { page: index, items: tags } } : {}) };
      setMarksInfo(conv);
      setStyleRead({ style: r.style, fingerprint: r.fingerprint || null, template: r.template || null, page: index });
      setData(final);
      setEditing(JSON.stringify(final, null, 2));
      setOpenRun(null);
      const traced = r.marks.filter((m) => Array.isArray(m.weldAt)).length;
      const vectorBadge = r.vector?.isVectorCad ? ` · Tier 1 برداری (${r.vector.pipeSegments} خط / ${r.vector.circles || 0} بالن)` : "";
      const ocrBadge = r.rapidOcr?.available ? ` · RapidOCR ONNX (${r.rapidOcr.itemCount} متن)` : "";
      setNote(`برگ ${index} · تک‌برگ ${sizeStr} · بدون مدل و بدون توکن · ${(r.ms / 1000).toFixed(1)}s` +
        vectorBadge + ocrBadge +
        (r.style === "generic" ? " · سبک نقشه‌ای غیر از الگوی شناخته‌شده: جدول عنوان از روی برچسب‌هایش خوانده شد" : "") +
        ` · ${r.marks.length} نشانگر جوش` +
        (r.marks.length ? ` (${traced} با محل سرجوش روی لوله، از خط رهبرش)` : "") +
        (dots ? ` · شمارهٔ جوش چاپ نشده: ${dots.rows.length} سرجوش پیشنهادی روی لوله (نقطهٔ جوش و سر ساکتی) — شماره‌ها فقط ترتیبی برای شروع‌اند، محل (کارگاه/سایت) خالی است؛ همه را با نقشه بررسی کنید` : "") + (tags.length ? ` · ${tags.filter((t) => t.kind === "spool").length} اسپول · ${tags.filter((t) => t.kind === "support").length} ساپورت` : "") +
        (bom.length ? ` · BOM ${bom.length} ردیف` : " · BOM خوانده نشد") +
        (cutLengths.length ? ` · جدول برش ${cutLengths.length} قطعه` : "") +
        (hasLine ? ` · مشخصات خط ${Object.values(line).filter(Boolean).length} مورد` : "") +
        (r.orientation ? ` · صفحه ${r.orientation}° چرخانده شد` : "") +
        (conv.problems.length ? ` · ${conv.problems.join(" ")}` : "") + (conv.notes.length ? ` · ${conv.notes.join(" · ")}` : ""));
    } catch (e) {
      setErr(e.message);
      session.setError(null);
    } finally {
      setBusy("");
      setUploadState(null);
    }
  }

  async function sendMaskedToModel(boxes, pending = null) {
    try {
      setErr(null); setBusy("آماده‌سازی تصویر پوشیده برای مدل…");
      if (!sourceProject || sourceProject !== currentProject.current || (pending && pending.projectId !== currentProject.current)) throw new Error("پروژه تغییر کرده است؛ نقشه را دوباره انتخاب کنید.");
      const rendered = pending?.image || (await renderPage(pdf.doc, pdfPage, { dpi: 300 })).canvas;
      if (sourceProject !== currentProject.current) throw new Error("پروژه تغییر کرده است؛ نقشه را دوباره انتخاب کنید.");
      const prepared = prepareMaskedSource(rendered, boxes);
      const vectorTextHints = pending?.vectorTextHints || (pdf?.doc && pdfPage ? await extractVectorTextHints(pdf.doc, pdfPage) : null);
      setPendingCloud(null);
      await runExtraction(prepared, { prefix: pending?.prefix || `برگ ${pdfPage} · `, page: pending?.page ?? pdfPage, vectorTextHints });
    } catch (e) { setErr(e.message); setBusy(""); }
  }

  async function reviewCloudOcr(boxes) {
    if (!localReviewInput || !pdf || !pdfPage) return;
    const epoch = ++localReviewEpoch.current;
    setLocalReviewBusy(true); setLocalReview(null); setLocalReviewError("");
    try {
      if (!sourceProject || sourceProject !== currentProject.current) throw new Error("پروژه تغییر کرده است؛ نقشه را دوباره انتخاب کنید.");
      const rendered = (await renderPage(pdf.doc, pdfPage, { dpi: 300 })).canvas;
      if (epoch !== localReviewEpoch.current || sourceProject !== currentProject.current) return;
      const prepared = prepareMaskedSource(rendered, boxes);
      const result = await callPass("ocr_review", prepared.images, 0, { ocrContext: { marks: localReviewInput.marks, bom: localReviewInput.bom } });
      if (epoch === localReviewEpoch.current && sourceProject === currentProject.current) { setLocalReview(result.data); setReviewSource(`بازبینی API · ${result.model || "مدل انتخاب‌شده"}`); }
    } catch (e) { if (epoch === localReviewEpoch.current) setLocalReviewError(e.message); }
    finally { if (epoch === localReviewEpoch.current) setLocalReviewBusy(false); }
  }

  async function reviewLocalOcr() {
    if (!localReviewInput) return;
    const epoch = ++localReviewEpoch.current;
    setLocalReviewBusy(true); setLocalReview(null); setLocalReviewError("");
    try {
      const result = await session.call("/api/iso-local-review", { method: "POST",
        body: JSON.stringify({ projectId: session.projectId, ...localReviewInput }) });
      if (epoch === localReviewEpoch.current) { setLocalReview(result.review); setReviewSource("بازبینی مدل محلی"); }
    } catch (e) { if (epoch === localReviewEpoch.current) setLocalReviewError(e.message); }
    finally { if (epoch === localReviewEpoch.current) setLocalReviewBusy(false); }
  }

  function loadDemo() {
    clearLocalReview(); setErr(null); setNote(null); setPreview(null); setSelected(null); setSourceFile(null);
    setOpenRun(null);
    setData(DEMO);
    setEditing(JSON.stringify(DEMO, null, 2));
  }

  /**
   * The drawing is here but no model read it (none configured, or the read
   * failed): the register is keyed by hand, in the JSON tab, and saved with
   * THIS file — the engine still computes every weld. Nothing is prefilled:
   * a drawing number guessed from a file name would be a fact nobody read.
   */
  function manualEntry() {
    clearLocalReview();
    const blank = { meta: { drawingNo: "", rev: "", sheet: "1/1", lineNo: "", unit: "", pipingClass: "", nps: null, schedule: "" },
      bom: [], nodes: [], edges: [], notes: [] };
    setErr(null); setNote(null); setPdf(null); setOpenRun(null); setSelected(null);
    setData(blank);
    setEditing(JSON.stringify(blank, null, 2));
    setTab("json");
  }

  function applyEdit() {
    try {
      setData(JSON.parse(editing)); setErr(null); setSelected(null);
    } catch (e) { setErr("JSON نامعتبر: " + e.message); }
  }

  function download() {
    const csv = registerCsv(model, data.meta);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `${(data.meta?.drawingNo || "weld-register").replace(/\s+/g, "_")}_weld_register.csv`;
    a.click();
  }

  const uploadStageBadge = (st) => {
    if (!st) return "";
    if (st.stage === "prepare") return "آماده‌سازی شیت";
    if (st.stage === "upload") return `آپلود${st.uploadPct != null ? ` ${st.uploadPct}%` : st.pct != null ? ` ${st.pct}%` : ""}`;
    if (st.stage === "ocr") return "پردازش OCR سرور";
    if (st.stage === "stage1_start") return "مرحله ۱/۳ · BOM و تایتل‌بلاک";
    if (st.stage === "stage1_done") return "مرحله ۱ تکمیل ✓";
    if (st.stage === "stage2_start") return "مرحله ۲/۳ · هندسه و سرجوش";
    if (st.stage === "stage2_done") return "مرحله ۲ تکمیل ✓";
    if (st.stage === "reconcile_done") return "بررسی ریاضی ۴ دروازه";
    if (String(st.stage || "").startsWith("repair_round_")) return `مرحله ۳/۳ · اصلاح خودکار (${st.repairText || ""})`;
    return "پردازش مدل سرور";
  };

  const renderUploadStatusCard = () => uploadState && (
    <div className="card" data-upload-status={uploadState.stage} style={{ padding: "10px 14px", gap: 6, borderColor: "var(--cy)" }}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <span className="b sm" style={{ color: "var(--ink)" }}>{uploadState.label}</span>
        <div className="row" style={{ gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          {uploadState.startedAt && (
            <span className="pill mono" data-upload-elapsed>{elapsedSec} ثانیه</span>
          )}
          <span className="pill ok mono">{uploadStageBadge(uploadState)}</span>
        </div>
      </div>
      {(uploadState.bomCount != null || uploadState.nodeCount != null || uploadState.repairText) && (
        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
          {uploadState.bomCount != null && (
            <span className="pill mono">BOM: {uploadState.bomCount} قلم{uploadState.lineNo ? ` · خط ${uploadState.lineNo}` : ""}</span>
          )}
          {uploadState.nodeCount != null && (
            <span className="pill mono">هندسه: {uploadState.nodeCount} گره · {uploadState.edgeCount ?? 0} اتصال · {uploadState.weldCount ?? 0} سرجوش</span>
          )}
          {uploadState.repairText && (
            <span className="pill warn mono">اصلاح خودکار: {uploadState.repairText}</span>
          )}
        </div>
      )}
      <div style={{ height: 6, width: "100%", borderRadius: 999, background: "var(--rule)", overflow: "hidden" }}>
        <div style={{
          height: "100%",
          width: uploadState.stage === "prepare" ? "12%" : uploadState.pct != null ? `${Math.max(8, Math.min(100, uploadState.pct))}%` : "100%",
          background: uploadState.stage === "upload" ? "var(--cy)" : "var(--ok)",
          transition: "width .25s ease",
        }} />
      </div>
    </div>
  );

  return (
    <main dir="rtl" className="page">
      <div className="pagehead">
        <h1>پایپینگ</h1>
        <span className="sub">ایزومتریک ← مدل سه‌بعدی ← رجیستر جوش</span>
        <span className="grow" />
        {data?.meta?.drawingNo && <span className="chip mono">{data.meta.drawingNo} · REV {data.meta.rev || "?"}</span>}
        {data?.meta?.pipingClass && (
          <span className="chip mono cy">{data.meta.pipingClass} · {data.meta.nps}&quot; · {data.meta.schedule}</span>
        )}
      </div>
      <PipingShellHeader active="intake" projectId={session.projectId} />
      {/* The stage is derived from what is actually true right now rather
          than tracked separately, so it cannot drift out of step with the
          screen: a saved-and-approved run is approved, a saved one is under
          review, a computed one is extracted, an engine error is failed. */}
      <StageRail stage={
        model?.error ? STAGES.FAILED
        : openRun?.run?.status === "approved" ? STAGES.APPROVED
        : openRun ? STAGES.IN_REVIEW
        : data ? STAGES.EXTRACTED
        : STAGES.DRAFT
      } />

      {!data && (
        <section className="intake">
          <div className="ask">
            {!SHEET_MARKUP && <div className="ask-q">با کدام نما شروع کنیم؟</div>}
            {!SHEET_MARKUP && <div className="ask-opts">
              <button className={dim === "2d" ? "on" : ""} onClick={() => setDim("2d")}>
                <b>نقشه دوبعدی</b>
                <span>تصویر ایزومتریک با تگ جوش — همان چیزی که QC چاپ می‌کند. خروجی SVG برداری.</span>
              </button>
              <button className={dim === "3d" ? "on" : ""} onClick={() => setDim("3d")}>
                <b>مدل سه‌بعدی</b>
                <span>چرخش آزاد، حالت شفاف و تک‌خط، اسپول باز. برای بررسی مسیر و تداخل.</span>
              </button>
            </div>}
            <label className="chk">
              <input type="checkbox" checked={strictBom} onChange={(e) => setStrictBom(e.target.checked)} />
              <span>فقط اقلامی رسم شود که در MTO وجود دارند
                <em>اتصالی که هیچ ردیفی در لیست متریال ندارد از طراحی حذف و گزارش می‌شود</em>
              </span>
            </label>
          </div>

          <div className="iso-reader" data-reader={reader} style={{ display: "grid", gap: 8 }}>
            <span className="muted sm b">مسیر ورود نقشه (۳ روش شفاف و تفکیک‌شده):</span>
            <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))" }}>
              <label className="card" style={{ padding: "10px 12px", cursor: "pointer", borderColor: reader === "pcf" ? "var(--cy)" : "var(--rule)" }}>
                <div className="row" style={{ gap: 6, alignItems: "center" }}>
                  <input type="radio" name="iso-reader" value="pcf" checked={reader === "pcf"} onChange={() => setReader("pcf")} />
                  <b className="sm">۱. ورود CAD مستقیم (Native PCF / IDF)</b>
                </div>
                <span className="muted sm">دقت ۱۰۰٪ قطعی، بدون AI و بدون خطای OCR — مستقیم از SP3D / PDMS / ISOGEN</span>
              </label>
              <label className="card" style={{ padding: "10px 12px", cursor: "pointer", borderColor: reader === "model" ? "var(--cy)" : "var(--rule)" }}>
                <div className="row" style={{ gap: 6, alignItems: "center" }}>
                  <input type="radio" name="iso-reader" value="model" checked={reader === "model"} onChange={() => setReader("model")} />
                  <b className="sm">۲. سرجوش‌گذاری هوشمند با حداکثر دقت (Frontier AI + BOM Lock)</b>
                </div>
                <span className="muted sm">ویژه نقشه‌های طراحی PDF/تصویر بدون شماره جوش — برش معنایی باکیفیت + متن برداری + قفل BOM + خوداصلاحی</span>
              </label>
              <label className="card" style={{ padding: "10px 12px", cursor: "pointer", borderColor: reader === "local" ? "var(--cy)" : "var(--rule)" }}>
                <div className="row" style={{ gap: 6, alignItems: "center" }}>
                  <input type="radio" name="iso-reader" value="local" checked={reader === "local"} onChange={() => setReader("local")} />
                  <b className="sm">۳. خوانش سریع بالون‌های چاپ‌شده (Local RapidOCR)</b>
                </div>
                <span className="muted sm">ویژه نقشه‌های پیمانکار که شماره جوش روی آن‌ها چاپ شده + استخراج BOM برداری (بدون توکن)</span>
              </label>
            </div>
          </div>

          <div className="row" data-cascade-rail style={{ gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
            <span className={`pill mono ${reader === "pcf" ? "ok" : ""}`}>T0 PCF/IDF</span>
            <span className="muted sm">→</span>
            <span className={`pill mono ${reader === "local" ? "ok" : ""}`}>T1 Vector PDF</span>
            <span className="muted sm">→</span>
            <span className={`pill mono ${reader === "local" ? "ok" : ""}`}>T2 RapidOCR/LSD</span>
            <span className="muted sm">→</span>
            <span className="pill ok mono">IRLS Gate</span>
            <span className="muted sm">→</span>
            <span className={`pill mono ${reader === "model" ? "warn" : ""}`}>T3/T4 Redacted ROI</span>
          </div>

          {reader === "pcf" ? (
            <PcfImportPanel projectId={session.projectId} />
          ) : (
          <div className={"drop" + (dim ? "" : " locked")}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files?.[0];
              if (f && /\.(pcf|idf)$/i.test(f.name)) { setReader("pcf"); return; }
              if (dim) onFile(f);
            }}
            onClick={() => dim && !busy && fileRef.current?.click()}>
            <div className="big">{busy || (dim ? t("w4.wb.dropTitle") : "اول نما را انتخاب کنید")}</div>
            <div className="muted">{t("w4.wb.dropHint")}</div>
            <input ref={fileRef} type="file" accept=".pcf,.idf,application/pdf,image/png,image/jpeg,image/webp" hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f && /\.(pcf|idf)$/i.test(f.name)) { setReader("pcf"); return; }
                onFile(f);
              }} />
          </div>
          )}

          {pendingCloud && preview && <RedactionPreview src={preview} onSend={(boxes) => sendMaskedToModel(boxes, pendingCloud)} busy={!!busy} />}

          <div className="key" data-project-ai-summary>
            <div className="card" style={{ padding: "12px 14px", gap: 10 }}>
              <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <div>
                  <div className="b sm" style={{ color: "var(--ink)" }}>روتر هوشمند پروژه (AvalAI / Local vLLM)</div>
                  <div className="muted sm">
                    کلیدها و آدرس‌های سرور به‌صورت یکپارچه و رمزنگاری‌شده (AES-256-GCM) در تنظیمات پروژه نگهداری می‌شوند و هرگز به مرورگر برنمی‌گردند.
                  </div>
                </div>
                <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                  <button type="button" className="btn ghost sm" disabled={modelsBusy} onClick={() => loadModels()}>
                    {modelsBusy ? "در حال خواندن مدل‌ها…" : "خواندن مدل‌ها"}
                  </button>
                  <a className="btn sm" href="/project#piping-ai" style={{ textDecoration: "none" }}>
                    ویرایش کلید و آدرس در تنظیمات پایپینگ و AI
                  </a>
                </div>
              </div>

              {catalogue?.routingProfile && (
                <div className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center" }} data-active-routing-badges>
                  <span className="pill ok mono">
                    {catalogue.routingProfile.routing_mode === "AIR_GAPPED_VLLM_ONLY"
                      ? "حالت: Air-Gapped Local vLLM"
                      : catalogue.routingProfile.routing_mode === "NO_MODEL_LOCAL_ONLY"
                        ? "حالت: فقط محلی بدون مدل"
                        : "حالت: AvalAI Hybrid"}
                  </span>
                  <span className={`pill mono ${catalogue.routingProfile.avalaiConfigured ? "ok" : "warn"}`}>
                    AvalAI: {catalogue.routingProfile.avalaiConfigured
                      ? `متصل (${catalogue.routingProfile.avalaiSource === "db" ? "خزانه پروژه" : "ENV"})`
                      : "تنظیم نشده"}
                  </span>
                  <span className={`pill mono ${catalogue.routingProfile.vllmConfigured ? "ok" : ""}`}>
                    Local vLLM: {catalogue.routingProfile.vllmConfigured ? "متصل" : "غیرفعال"}
                  </span>
                  {catalogue.routingProfile.redact_title_block && (
                    <span className="pill ok mono">سانسور تایتل‌بلاک فعال</span>
                  )}
                  {modelName && (
                    <span className="pill mono">مدل فعال: {modelName}</span>
                  )}
                </div>
              )}
            </div>

            {session.error && <div className="err">{session.error}</div>}

            {catalogue && (
              <>
                <div className="note mono" data-providers>
                  ارائه‌دهنده‌ها: {(catalogue.providers || []).map((p) => `${p.label}${p.configured ? " ✓" : " (تنظیم نشده)"}`).join(" · ") || catalogue.provider}
                </div>
                <label className="muted">انتخاب سریع مدل استخراج (پیش‌فرض از /project#piping-ai)</label>
                {modelPicker(modelName, setModelName, true)}
                <label className="muted">
                  مدل پاس اصلاح — فقط وقتی چک‌ها نخوانند اجرا می‌شود (پیش‌فرض T4 پروژه)
                </label>
                {modelPicker(repairModel, setRepairModel, false)}
                <label className="muted">
                  خوانش دوم — مقایسه متقاطع گره‌ها و BOM با یک مدل متفاوت
                </label>
                <div data-second-reader>
                  <div className="models"><button className={secondModel === "" ? "on" : ""} data-second-off onClick={() => setSecondModel("")}><b>خاموش</b></button></div>
                  {modelPicker(secondModel, setSecondModel, false)}
                </div>
              </>
            )}
            <button className="ghost" disabled={!dim} onClick={loadDemo}>نمونه بدون سرور: SW 265022A</button>
          </div>

          {renderUploadStatusCard()}

          {note && <div className="note mono">{note}</div>}
          {err && <div className="err">{err}</div>}
          {sourceFile && !busy && (
            <div className="row">
              <button className="ghost" onClick={manualEntry}>ورود دستی (JSON) برای همین نقشه</button>
              <span className="muted sm">«{sourceFile.name}» همراه رجیستر ذخیره می‌شود؛ هندسه و MTO را در تب JSON بنویسید یا بچسبانید — جوش‌ها را باز هم موتور می‌سازد.</span>
            </div>
          )}

          {pdf && pdf.pages.length > 1 && !data && (
            <div className="queuebox">
              <PdfSheetPicker doc={pdf.doc} pages={pdf.pages} busy={!!busy}
                onPick={(i) => onPdfPage(i)} />
            </div>
          )}

          {session.projectId && (
            <div className="queuebox">
              <div className="ask-q">صف بازبینی</div>
              <ReviewQueue session={session} onOpen={openRunForReview}
                currentRunId={openRun?.run?.id} />
            </div>
          )}

          {/* An equipment list is usually the FIRST document on a project —
              it often arrives before a single isometric is issued. Putting
              it only behind the drawing tabs would make it unreachable at
              exactly the moment it is useful. */}
          {/* No drawing to extract, but a weld map or its Excel: the register
              is typed or read from the list, and checked the same way. */}
          <details className="intake-more" id="weld-list-entry">
            <summary>فهرست جوش دارید؟ سرجوش‌ها را دستی یا از فایل Excel وارد کنید</summary>
            <WeldListEntry session={session} onSaved={openRunForReview} />
          </details>

          <details className="intake-more">
            <summary>لیست تجهیزات دارید؟ تگ‌ها و زیرسیستم‌ها را همین‌جا بخوانید</summary>
            <EquipmentBar />
          </details>

          <ol className="how">
            <li>تصویر در مرورگر به <b>یک نمای کامل + چهار کاشی هم‌پوشان</b> تقسیم می‌شود تا متن ریز BOM خوانده شود و حجم زیر سقف درخواست استخراج بماند.</li>
            <li>مدل فقط <b>داده خام</b> برمی‌گرداند: title block، BOM، و مختصات گره‌ها.</li>
            <li>موتور قطعی، take-out استاندارد B16.9 را اعمال و <b>سرجوش‌گذاری</b> را تولید می‌کند — نه مدل زبانی.</li>
            <li>سه چک متقاطع اجرا می‌شود؛ اگر نخواند، هشدار می‌بینید و می‌توانید JSON را اصلاح کنید.</li>
          </ol>
        </section>
      )}

      {data && listed && (
        // one column: the weld list (and the drawing beside its rows) takes the page's width
        <section className="stage listed">
          {!openRun && localNoBalloons && data.weldMarks?.reader === "local" && (
            <div className="card" data-local-no-balloons style={{ margin: "0 12px 10px", padding: "12px 14px", borderColor: "var(--warn)", background: "var(--warn-bg)", gap: 8 }}>
              <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <div>
                  <b className="sm" style={{ color: "var(--ink)" }}>روی این برگ شمارهٔ جوش چاپ‌شده (بالون پیمانکار) یافت نشد — این فایل یک نقشه طراحی است.</b>
                  <div className="muted sm">
                    مسیر محلی RapidOCR برای خواندن بالون‌های از پیش چاپ‌شده و BOM برداری است. برای سرجوش‌گذاری خودکار با قفل BOM و حداکثر دقت، مسیر ۲ (Frontier AI + BOM Verification) را اجرا کنید.
                  </div>
                </div>
                {pdf && pdfPage && (
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => {
                      setReader("model");
                      setData(null);
                      setLocalNoBalloons(false);
                      onPdfPage(pdfPage, pdf, "model");
                    }}
                  >
                    اجرای سرجوش‌گذاری هوشمند با حداکثر دقت (مسیر ۲)
                  </button>
                )}
              </div>
            </div>
          )}
          {!openRun && preview && data.weldMarks?.reader === "local" && <RedactionPreview src={preview} onSend={pdf && pdfPage && sourceProject === session.projectId ? (boxes) => sendMaskedToModel(boxes) : undefined} onReview={pdf && pdfPage && localReviewInput && sourceProject === session.projectId ? reviewCloudOcr : undefined} busy={!!busy || localReviewBusy} />}
          {!openRun && localReviewInput && <div className="note" data-local-ai-review>
            <button type="button" className="btn ghost sm" disabled={localReviewBusy} onClick={reviewLocalOcr}>
              {localReviewBusy ? "در حال بررسی با مدل محلی…" : "بررسی نتیجهٔ OCR با مدل محلی"}</button>
            <span className="sm muted">  پیشنهاد مدل نیاز به بازبینی مهندس دارد و رجیستر را تغییر نمی‌دهد؛ بازبینی ابری در بخش پوشاندن لوگو با یک درخواست انجام می‌شود.</span>
            {localReviewError && <p className="err">{localReviewError}</p>}
            {localReview && <div data-local-ai-proposals>
              <p className="sm muted">{reviewSource} — علامت‌های قرمز فقط پیشنهاد مدل‌اند؛ شماره و محل را پیش از ثبت کنترل کنید.</p>
              <div style={{ position: "relative", width: "min(100%, 800px)" }}>
                <img alt="نقاط پیشنهادی مدل روی تصویر ارسالی" src={`data:image/jpeg;base64,${localReviewInput.image}`} style={{ display: "block", width: "100%" }} />
                {localReview.welds.map((w, i) => <span key={i} title={w.reason} style={{ position: "absolute", left: `${w.x * 100}%`, top: `${w.y * 100}%`, transform: "translate(-50%, -50%)", background: "#c40000", color: "white", borderRadius: "50%", padding: "3px 6px" }}>{w.no || "?"}</span>)}
              </div>
              {localReview.notes.map((n, i) => <p className="sm" key={i}>{n}</p>)}
              {localReview.welds.map((w, i) => <p className="sm" key={`w${i}`}>{w.no || "؟"}: {w.reason}</p>)}
            </div>}
          </div>}
          <div className="pane">
            <WeldListEntry key={`${openRun?.run?.id || "new"}:${openRun?.run?.payloadHash || ""}`} session={session} initial={data} run={openRun}
              sheet={openRun ? runSheet : preview ? { src: preview, page: pdfPage || 1, file: sourceFile } : null}
              progress={openRun ? progress : null}
              // the sheets of the open PDF, to move between them from the workspace's explorer (a saved run opened from the queue has no PDF here)
              sheets={!openRun && pdf && pdf.pages.length > 1 ? { pages: pdf.pages, current: pdfPage || 1,
                onPick: (i) => { if (window.confirm("برگ دیگر خوانده شود؟ تغییرات ذخیره‌نشدهٔ این برگ از بین می‌رود.")) onPdfPage(i); } } : null}
              onSaved={openRunForReview} onClose={() => { clearLocalReview(); setData(null); setOpenRun(null); }}
              // the drawing style's template (another designer's sheets): its own tab of the workspace
              styleTab={data.weldMarks?.reader === "local" && styleRead?.style === "generic" && preview ? (
                <StyleTemplate session={session} preview={preview} read={styleRead} open
                  sample={`${sourceFile?.name || ""} · برگ ${styleRead.page}`.slice(0, 200)} />) : null} />
          </div>
          {data.weldMarks && (
            <details className="pane">
              <summary>مقایسه با رجیستر پیمانکار (حقیقت مرجع) — همان‌طور که از نقشه خوانده شد</summary>
              <TruthBar data={data} computed={data.weldList.map((r) => ({
                no: r.no, loc: r.loc || null, kind: r.kind || null, nps: Number(r.nps) || null }))} />
            </details>
          )}
        </section>
      )}

      {data && !listed && (
        // the model route's workspace: the drawing or model in the middle, the register's tabs in the data panel
        <WorkspaceFrame
          toolbar={(<>
            <span className="chip mono" dir="ltr" data-ws-chip="drawing">{data.meta?.drawingNo || "؟"} · REV {data.meta?.rev || "؟"} · {data.meta?.sheet || "؟"}</span>
            {data.meta?.lineNo && <span className="chip mono cy" dir="ltr" data-ws-chip="line">{data.meta.lineNo}</span>}
            <span className="chip" data-ws-chip="status">{model?.error ? "ناموفق" : openRun?.run?.status === "approved" ? "تأییدشده" : openRun ? "در بازبینی" : "استخراج‌شده"}</span>
            {!model?.error && <span className="muted sm" data-ws-chip="counts">{model.totals.welds} جوش · {model.spoolIds.length} اسپول</span>}
          </>)}
          explorer={<Explorer meta={data.meta || {}} items={data.sheetMarkup?.items || []} selectedId={markSel} onSelect={setMarkSel}
            layers={SHEET_MARKUP ? { hidden: hiddenLayers, onToggle: toggleLayer } : null}
            sheets={pdf && pdf.pages.length > 1 ? { pages: pdf.pages, current: pdfPage || 1,
              onPick: (i) => { if (window.confirm("برگ دیگر خوانده شود؟ تغییرات ذخیره‌نشدهٔ این برگ از بین می‌رود.")) onPdfPage(i); } } : null} />}
          panel={
            <aside className="ws-aside">
            <TabNav tab={tab} setTab={setTab} model={model} data={data} />

            {tab === "weld" && !model.error && (
              <div className="pane">
                {reconciliation && (
                  <div className="card" data-reconciliation-report style={{ padding: "10px 12px", gap: 8, borderColor: reconciliation.allPassed ? "var(--ok)" : "var(--warn)" }}>
                    <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                      <b className="sm" style={{ color: "var(--ink)" }}>
                        گزارش تطبیق مهندسی BOM ↔ گراف و سرجوش‌ها (۴ دروازه ریاضی)
                      </b>
                      <div className="row" style={{ gap: 6 }}>
                        <span className={`pill mono ${reconciliation.allPassed ? "ok" : "warn"}`}>
                          {reconciliation.allPassed ? "۴/۴ دروازه سبز ✓" : "نیازمند بازبینی مغایرت"}
                        </span>
                        {reconciliation.materialFamily?.isNonMetallic && (
                          <span className="pill ok mono">{reconciliation.materialFamily.family} · {reconciliation.materialFamily.defaultJointKind}</span>
                        )}
                      </div>
                    </div>
                    <div style={{ display: "grid", gap: 4 }}>
                      {reconciliation.gates.map((g) => (
                        <div key={g.key} className={`check ${g.status}`} style={{ padding: "5px 8px" }}>
                          <b>{g.status === "ok" ? "✓" : g.status === "warn" ? "!" : "–"} {g.label}</b>
                          <span className="mono sm">{g.detail}</span>
                        </div>
                      ))}
                    </div>
                    {reconciliation.items?.length > 0 && (
                      <details open={!reconciliation.allPassed}>
                        <summary className="sm b" style={{ cursor: "pointer" }}>
                          جدول تطبیق تک‌تک اقلام BOM ({reconciliation.summary?.fittingItemsMatched}/{reconciliation.summary?.fittingItemsTotal} اتصال منطبق)
                        </summary>
                        <div className="wrap" style={{ marginTop: 6 }}>
                          <table className="dtable">
                            <thead>
                              <tr><th>PT</th><th>دسته</th><th>Ø</th><th>BOM</th><th>گراف</th><th>وضعیت</th></tr>
                            </thead>
                            <tbody>
                              {reconciliation.items.map((it, idx) => (
                                <tr key={`${it.itemNo}-${idx}`}>
                                  <td className="mono">{it.itemNo}</td>
                                  <td className="sm">{it.category}</td>
                                  <td className="mono sm">{it.diam ?? "—"}</td>
                                  <td className="mono sm">{it.bomQty ?? "—"} {it.unit}</td>
                                  <td className="mono sm">{it.graphQty ?? "—"}</td>
                                  <td>
                                    <span className={`pill mono ${it.status === "ok" ? "ok" : it.status === "non_welded" ? "" : "warn"}`}>
                                      {it.note}
                                    </span>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </details>
                    )}
                    {repairRounds.length > 0 && (
                      <div className="muted sm mono">
                        دورهای خوداصلاحی سرور: {repairRounds.map((r) => `#${r.round} (${r.accepted ? "پذیرفته" : "رد"}: ${r.beforeMismatchCount}→${r.afterMismatchCount})`).join(" · ")}
                      </div>
                    )}
                  </div>
                )}
                <div className="tot mono">
                  {model.totals.welds} جوش · {model.spoolIds.length} اسپول ·
                  لوله {(model.totals.pipeLen / 1000).toFixed(2)} m ·
                  CL {(model.totals.clCalc / 1000).toFixed(2)} m
                  {model.totals.girth > 0 ? ` · ${model.totals.girth} girth` : ""}
                  {model.totals.buried === null
                    ? " · زیرزمینی: تراز گرید ثبت نشده"
                    : ` · ${model.totals.buried} زیرزمینی / ${model.totals.aboveGround} روزمینی (${gradeSource})`}
                </div>
                {/* one table: the welds, spools and supports of the sheet, with the engine's Shop/Field, NDT and level beside them */}
                {SHEET_MARKUP ? (
                  <MarkTables protect={protect} items={data.sheetMarkup?.items || []} model={model}
                    onChange={(items) => {
                      const next = { ...data, sheetMarkup: { page: data.sheetMarkup?.page || pdfPage || 1, items: normalizeMarks(items) } };
                      setData(next);
                      setEditing(JSON.stringify(next, null, 2));
                    }}
                    selectedId={markSel} onSelect={setMarkSel} attachId={attachId} onAttach={setAttachId}
                    bom={data.bom || []} focus={editFocus}
                    onOpen={(mode, id, kind) => { if (id) setMarkSel(id); setMarkForm({ mode, id, kind }); }} />
                ) : (
                <TableKit name="iso-register"><table className="dtable">
                  <thead><tr><th>No</th><th>Spool</th><th>محل</th><th>نوع</th><th>اتصال</th><th>EL</th><th>NDT</th></tr></thead>
                  <tbody>
                    {model.register.map((w) => (
                      <tr key={w.no} data-key={w.no} className={selected === w.no ? "sel" : ""}
                        onClick={() => setSelected(selected === w.no ? null : w.no)}>
                        <td className="mono b">{w.no}</td>
                        <td className="mono">{w.spool}</td>
                        <td className={w.loc === "Field" ? "fld" : ""}>{w.loc === "Field" ? "سایت" : "کارگاه"}</td>
                        <td className="mono">{w.kind}</td>
                        <td className="mono sm">{w.role}</td>
                        <td className="mono sm">{w.el.toLocaleString("en-US")}</td>
                        <td className={"mono sm " + (w.ndt.includes("100") ? "fld" : "")}>{w.ndt}</td>
                      </tr>
                    ))}
                  </tbody>
                </table></TableKit>
                )}
                <div className="row">
                  <button className="ghost" onClick={() => exportWorkbook(model, data)}>دانلود Excel (۶ شیت)</button>
                  <button className="ghost" onClick={download}>CSV</button>
                </div>
                <SaveBar session={session} data={data} model={model} sourceFile={sourceFile}
                  strictBom={strictBom} onSaved={openRunForReview} />
                <p className="muted sm">
                  ستون‌های WPS No، Welder ID، NDT Report و Status در CSV خالی گذاشته شده تا QC پر کند.
                </p>
                <div className="disclaimer">{DISCLAIMER_FA}</div>
              </div>
            )}

            {tab === "check" && !model.error && (
              <div className="pane">
                {model.checks.map((c, i) => (
                  <div key={i} className={"check " + c.status}>
                    <b>{c.status === "ok" ? "✓" : c.status === "warn" ? "!" : "–"} {c.label}</b>
                    <span className="mono sm">{c.detail}</span>
                  </div>
                ))}
                <p className="muted sm">
                  «محاسبه» از مختصات گره‌ها و take-out استاندارد B16.9 می‌آید و «نقشه» از BOM و title block.
                  اختلاف زیاد یعنی یک گره یا یک عدد اشتباه خوانده شده — در تب JSON اصلاحش کنید.
                </p>
                {data.unreadable?.length > 0 && (
                  <div className="check warn"><b>! خوانده نشد</b><span className="sm">{data.unreadable.join(" · ")}</span></div>
                )}
              </div>
            )}

            {tab === "line" && (
              <div className="pane">
                <TableKit name="iso-meta"><table className="dtable kv"><thead><tr><th>فیلد</th><th>مقدار</th></tr></thead><tbody>
                  {Object.entries(data.meta || {}).map(([k, v]) => (
                    <tr key={k}><td className="muted sm">{k}</td><td className="mono sm">{String(v ?? "—")}</td></tr>
                  ))}
                </tbody></table></TableKit>
                <h4>گره‌ها</h4>
                <TableKit name="iso-nodes"><table className="dtable"><thead><tr><th>ID</th><th>نوع</th><th>E</th><th>N</th><th>EL</th></tr></thead>
                  <tbody>{(data.nodes || []).map((n, i) => (
                    <tr key={n.id || i}><td className="mono">{n.id}</td><td className="sm">{TYPE_FA[n.type] || n.type}</td>
                      <td className="mono sm">{n.E}</td><td className="mono sm">{n.N}</td><td className="mono sm">{n.EL}</td></tr>
                  ))}</tbody></table></TableKit>
              </div>
            )}

            {tab === "mto" && (
              <div className="pane">
                <TableKit name="iso-mto"><table className="dtable"><thead><tr><th>PT</th><th>شرح</th><th>Ø</th><th>Stock</th><th>Qty</th></tr></thead>
                  <tbody>{(data.bom || []).map((b, i) => (
                    <tr key={i}><td className="mono">{b.pt}</td><td className="sm">{b.description}</td>
                      <td className="mono sm">{b.diam}</td><td className="mono sm">{b.stockCode}</td>
                      <td className="mono">{b.qty}</td></tr>
                  ))}</tbody></table></TableKit>
              </div>
            )}

            {tab === "cut" && !model.error && <CutList model={model} data={data} />}

            {tab === "review" && (
              <div className="pane">
                {openRun ? (
                  <>
                    <div className="tot mono">
                      {openRun.run.docNo} · REV {openRun.run.revision} · {openRun.run.status}
                    </div>
                    <EditPanel session={session} run={openRun} edited={editing}
                      onApplied={() => openRunForReview(openRun.run.id)} onReload={() => openRunForReview(openRun.run.id)} />
                  </>
                ) : (
                  <>
                    <p className="muted sm">
                      این نقشه هنوز در سامانه ذخیره نشده است. اول از تب سرجوش ذخیره‌اش کنید،
                      یا یک اجرای موجود را از صف بازبینی باز کنید.
                    </p>
                    <ReviewQueue session={session} onOpen={openRunForReview} />
                  </>
                )}
              </div>
            )}

            {tab === "equip" && <EquipmentBar />}
            {tab === "truth" && <TruthBar model={model} data={data} />}

            {tab === "json" && (
              <div className="pane">
                <textarea className="mono" value={editing} onChange={(e) => setEditing(e.target.value)} spellCheck={false} />
                <div className="row">
                  <button className="ghost" onClick={applyEdit}>اعمال محلی</button>
                  <button className="ghost" onClick={() => {
                    setData(null); setPreview(null); setErr(null); setNote(null); setOpenRun(null);
                  }}>نقشه جدید</button>
                </div>
                {openRun && (
                  <p className="muted sm">
                    «اعمال محلی» فقط نمای همین مرورگر را تازه می‌کند. برای ثبت اصلاح روی سرور —
                    با لاگ فیلدبه‌فیلد — به تب <b>بازبینی</b> بروید.
                  </p>
                )}
                <p className="muted sm">
                  اگر هندسه ناقص ماند، معمولاً سریع‌ترین راه این است که آرایه <code>nodes</code> را
                  خودتان از روی نقشه بنویسید: هر گره یک <code>type</code> و مختصات
                  <code>E</code>/<code>N</code>/<code>EL</code> بر حسب میلی‌متر، به ترتیب مسیر.
                  مختصات دو سر خط روی نقشه چاپ شده‌اند؛ گره‌های میانی از ابعاد جاری درمی‌آیند.
                  موتور بقیه را خودش می‌سازد.
                </p>
                {preview && <img src={preview} alt="نقشه آپلودشده" className="thumb" />}
              </div>
            )}

            {sel && !model.error && (
              <div className="card">
                <b className="mono">{sel.no}</b>
                <span className="mono sm">{sel.role} · {sel.size} · {sel.kind}</span>
                <span className="mono sm">{sel.spool} · {sel.loc === "Field" ? "جوش سایت" : "جوش کارگاه"} · EL {sel.el.toLocaleString("en-US")}</span>
                <span className="mono sm">{sel.ndt} · پیش‌گرم ۱۰°C min · P1↔P1</span>
              </div>
            )}
            {renderUploadStatusCard()}

          {note && <div className="note mono">{note}</div>}
            {err && <div className="err">{err}</div>}
          </aside>}>
          {model.error ? (
            <div className="canvas empty">
              <div>
                <div className="big">هندسه ناقص است</div>
                <p className="muted sm">{model.error}</p>
                <p className="muted sm">
                  در تب JSON، آرایه <code>nodes</code> را کامل کنید: هر گره یک <code>type</code>
                  (tie-in / elbow90 / elbow45 / tee / reducer / flange-wn / valve-bw) و مختصات
                  <code>E</code>، <code>N</code>، <code>EL</code> بر حسب میلی‌متر می‌خواهد،
                  به ترتیب مسیر از یک سر خط تا سر دیگر.
                </p>
              </div>
            </div>
          ) : SHEET_MARKUP ? (
            <div className="canvas" data-sheet-stage style={{ overflow: "auto", padding: 12 }}>
              <div className="row no-print" data-visual-mode-bar style={{ gap: 6, marginBottom: 10, flexWrap: "wrap", alignItems: "center" }}>
                <button type="button" className={`btn sm ${visualMode === "2d" ? "" : "ghost"}`} onClick={() => setVisualMode("2d")}>
                  {t("w4.wb.view2d")}
                </button>
                <button type="button" className={`btn sm ${visualMode === "3d" ? "" : "ghost"}`} onClick={() => setVisualMode("3d")}>
                  {t("w4.wb.view3d")}
                </button>
                <button type="button" className={`btn sm ${visualMode === "split" ? "" : "ghost"}`} onClick={() => setVisualMode("split")}>
                  {t("w4.wb.viewSplit")}
                </button>
              </div>
              <div style={{ display: "grid", gap: 12, gridTemplateColumns: visualMode === "split" ? "repeat(auto-fit, minmax(380px, 1fr))" : "1fr" }}>
              {visualMode !== "3d" && (
              <SheetMarkup protect={protect} src={openRun ? runSheet?.src : preview}
                items={data.sheetMarkup?.items || []}
                selectedId={markSel} onSelect={setMarkSel} attachId={attachId} onAttach={setAttachId}
                onEdit={(id, kind) => { setMarkSel(id); setTab("weld"); setEditFocus((f) => ({ id, n: (f?.n || 0) + 1 })); setMarkForm({ mode: "edit", id, kind }); }}
                onView={(id, kind) => { setMarkSel(id); setMarkForm({ mode: "view", id, kind }); }}
                onAdd={(kind, point, aspect) => setMarkForm({ mode: "create", id: null, kind, point, aspect })}
                hidden={hiddenLayers} onToggleLayer={toggleLayer}
                onSeedEngine={(aspect) => {
                  // the engine's welds again, where the model saw their nodes: what a person placed or kept stays
                  const kept = (data.sheetMarkup?.items || []).filter((m) => m.src !== "engine");
                  const eng = fromEngine(model, data.nodes, aspect, data.bom).items.filter((m) => !kept.some((k) => k.no === m.no && (k.kind === m.kind || (k.kind.startsWith("weld") && m.kind.startsWith("weld")))));
                  const next = { ...data, sheetMarkup: { page: data.sheetMarkup?.page || pdfPage || 1, items: normalizeMarks([...kept, ...eng]) } };
                  setData(next);
                  setEditing(JSON.stringify(next, null, 2));
                }}
                fileName={`${data.meta?.drawingNo || "iso"}-${data.meta?.sheet || "1"}-marked`.replace(/[^\w.-]+/g, "_")}
                onChange={(items) => {
                  const next = { ...data, sheetMarkup: { page: data.sheetMarkup?.page || pdfPage || 1, items: normalizeMarks(items) } };
                  setData(next);
                  setEditing(JSON.stringify(next, null, 2));
                }} />
              )}
              {visualMode !== "2d" && (
                <Iso3DViewer model={model} projectId={session.projectId} selected={selected} onSelect={setSelected} height={visualMode === "3d" ? 540 : 420} />
              )}
              </div>
            </div>
          ) : (
            <div className="canvas">
            {dim === "3d" ? (
              <Viewer3D model={model} selected={selected} onSelect={setSelected}
                exploded={exploded} showTags={showTags} showDims={showDims} view={view}
                renderMode={renderMode} colorBy={colorBy} />
            ) : (
              <WeldMap2D model={model} meta={data.meta} selected={selected} onSelect={setSelected}
                showDims={showDims} colorBy={colorBy} />
            )}
            <div className="ctl">
              <div className="row seg">
                {[["3d", "سه‌بعدی"], ["2d", "نقشه ۲بعدی"]].map(([k, t]) => (
                  <button key={k} className={dim === k ? "on" : ""} onClick={() => setDim(k)}>{t}</button>
                ))}
              </div>
              {dim === "3d" && (
                <>
                  <div className="row">
                    {[["iso", "ایزو"], ["elev", "نما"], ["plan", "پلان"]].map(([k, t]) => (
                      <button key={k} className={view === k ? "on" : ""} onClick={() => setView(k)}>{t}</button>
                    ))}
                  </div>
                  <div className="row">
                    {[["solid", "توپر"], ["xray", "شفاف"], ["wire", "مش"], ["centerline", "تک‌خط"]].map(([k, t]) => (
                      <button key={k} className={renderMode === k ? "on" : ""} onClick={() => setRenderMode(k)}>{t}</button>
                    ))}
                  </div>
                </>
              )}
              <div className="row">
                <button className={strictBom ? "on wide" : "wide"} onClick={() => setStrictBom(!strictBom)}
                  title="اقلام خارج از MTO رسم نشوند">فقط اقلام MTO</button>
              </div>
              <div className="row">
                <span className="lbl">رنگ:</span>
                {[["spool", "اسپول"], ["size", "قطر"], ["none", "خنثی"]].map(([k, t]) => (
                  <button key={k} className={colorBy === k ? "on" : ""} onClick={() => setColorBy(k)}>{t}</button>
                ))}
              </div>
              {dim === "3d" && (
                <button className={exploded ? "on wide" : "wide"} onClick={() => setExploded(!exploded)}>اسپول باز</button>
              )}
              {dim === "3d" && (
                <button className={showTags ? "on wide" : "wide"} onClick={() => setShowTags(!showTags)}>تگ جوش</button>
              )}
              <button className={showDims ? "on wide" : "wide"} onClick={() => setShowDims(!showDims)}>ابعاد</button>
            </div>
            <div className="legend">
              {colorBy === "size"
                ? [...new Set(model.elements.map((e) => e.nps || model.nps))].sort((a, b) => b - a).map((n, i) => (
                    <span key={n}><i style={{ background: SPOOL_COLORS[i % SPOOL_COLORS.length] }} />
                      <b className="mono">{n}&quot;</b></span>
                  ))
                : colorBy === "spool" && model.spoolIds.map((id, i) => (
                <span key={id}><i style={{ background: SPOOL_COLORS[i % SPOOL_COLORS.length] }} /><b className="mono">{id}</b></span>
              ))}
              <span className="sep" />
              <span><i className="dot" style={{ background: "#FF6B4A" }} />سایت ({model.totals.field})</span>
              <span><i className="dot" style={{ background: "#CFDDE6" }} />کارگاه ({model.totals.shop})</span>
            </div>
            <div className="hint">{dim === "3d"
              ? "بکشید تا بچرخد · اسکرول یا پینچ زوم · روی حلقه جوش بزنید"
              : "بکشید تا جابه‌جا شود · اسکرول زوم · روی تگ جوش بزنید"}</div>
          </div>
          )}
        </WorkspaceFrame>
      )}
      {data && !listed && markForm && (
        <MarkForm key={`${markForm.mode}-${markForm.id || "new"}-${markForm.kind}`} mode={markForm.mode}
          mark={markForm.id ? findMark(data.sheetMarkup?.items || [], markForm.id) : { kind: markForm.kind }}
          items={data.sheetMarkup?.items || []} bom={data.bom || []} lists={valueLists} readOnly={openRun?.run?.status === "approved"} thisDoc={data.meta?.drawingNo} thisSheet={data.meta?.sheet} saved={savedState}
          onClose={() => setMarkForm(null)}
          onSave={(d) => {
            const items0 = data.sheetMarkup?.items || [];
            let items = items0, sel = markForm.id;
            if (markForm.id) items = updateMark(items0, markForm.id, { kind: d.kind, no: d.no, attrs: d.attrs });
            else {
              items = addMark(items0, { kind: d.kind, no: d.no });
              sel = items[items.length - 1].id;
              items = updateMark(items, sel, { attrs: d.attrs });
              if (markForm.point) items = placeAt(items, sel, markForm.point, markForm.aspect);
              else setAttachId(sel);
            }
            const next = { ...data, sheetMarkup: { page: data.sheetMarkup?.page || pdfPage || 1, items: normalizeMarks(items) } };
            setData(next); setEditing(JSON.stringify(next, null, 2)); setMarkSel(sel); setMarkForm(null);
          }} />
      )}
    </main>
  );
}
