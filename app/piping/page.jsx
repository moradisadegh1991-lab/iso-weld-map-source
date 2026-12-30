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
import { isPdf, openPdf, renderPage, prepareSingleSheetUpload } from "../../lib/client/pdf.mjs";
import { base64ToBlob, formatKb, uploadMultipartWithProgress } from "../../lib/client/upload.mjs";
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
  const [uploadState, setUploadState] = useState(null); // { stage: "prepare"|"upload"|"ocr"|"model", pct, bytes, label }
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
  // How a sheet is read: a model (the three passes), or with no model at all —
  // OpenCV and a local tesseract on this server read the printed weld markers
  // (app/api/read-local, tools/iso-read.py). A new page always starts locally;
  // an old browser preference must not silently send a new drawing to a model.
  const [reader, setReader] = useState("local");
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

  function buildExtractFormData({ images, pass, passes, extra = {}, overrideModel, extraSecondModel }) {
    const fd = new FormData();
    const chosenModel = overrideModel || modelName || "";
    const chosenProvider = providerForModel(chosenModel);
    fd.append("projectId", String(session.projectId || ""));
    if (pass) fd.append("pass", pass);
    if (Array.isArray(passes) && passes.length) fd.append("passes", JSON.stringify(passes));
    if (chosenModel) fd.append("model", chosenModel);
    if (chosenProvider) fd.append("provider", chosenProvider);
    if (extraSecondModel) {
      fd.append("secondModel", extraSecondModel);
      const secProv = providerForModel(extraSecondModel);
      if (secProv) fd.append("secondProvider", secProv);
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
   * Upload the prepared tiles ONCE via binary `multipart/form-data`, execute all
   * extraction passes in parallel on the server, and reuse `uploadId` for repair.
   */
  async function runExtraction({ images, bytes, w, h, grid, long }, { prefix = "", page = null } = {}) {
    try {
      const { fd, wireBytes } = buildExtractFormData({
        images,
        passes: ["meta", "nodes", "welds", "sheetmarks"],
        extraSecondModel: secondModel || undefined,
      });

      setNote(`${prefix}${w}×${h} px → شبکه ${grid}×${grid} · ${images.length} کاشی · آپلود یکباره ${formatKb(wireBytes)}`);
      setBusy(`در حال آپلود یکباره تصویر (${formatKb(wireBytes)})…`);
      setUploadState({ stage: "upload", pct: 0, bytes: wireBytes, label: `در حال آپلود تصویر نقشه (${formatKb(wireBytes)})…` });

      const bundle = await uploadMultipartWithProgress("/api/extract", fd, {
        timeoutMs: 180_000,
        onUploadProgress: ({ pct }) => {
          const lbl = `در حال آپلود تصویر نقشه (${formatKb(wireBytes)}${pct != null ? ` — ${pct}%` : ""})…`;
          setBusy(lbl);
          setUploadState({ stage: "upload", pct, bytes: wireBytes, label: lbl });
        },
        onUploadComplete: () => {
          const lbl = secondModel
            ? `آپلود کامل شد (${formatKb(wireBytes)}) — در حال اجرای ۶ پاس موازی روی سرور…`
            : `آپلود کامل شد (${formatKb(wireBytes)}) — در حال اجرای ۴ پاس موازی روی سرور…`;
          setBusy(lbl);
          setUploadState({ stage: "model", pct: 100, bytes: wireBytes, label: lbl });
        },
      });

      const resMap = bundle.results || {};
      const uploadId = bundle.uploadId || null;
      const toSettled = (r) => r?.ok ? { status: "fulfilled", value: r } : { status: "rejected", reason: new Error(r?.error || "پاس ناموفق بود.") };

      const ra = toSettled(resMap.meta);
      const rb = toSettled(resMap.nodes);
      const rc = toSettled(resMap.welds);
      const rs = toSettled(resMap.sheetmarks);
      const rn2 = secondModel ? toSettled(resMap.nodes2) : null;
      const rm2 = secondModel ? toSettled(resMap.meta2) : null;

      if (ra.status === "rejected" && rb.status === "rejected") {
        throw new Error(ra.reason.message);
      }
      const a = ra.status === "fulfilled" ? ra.value : null;
      const b = rb.status === "fulfilled" ? rb.value : null;

      const merged = mergePasses(a, b);

      const fixes = sanitize(merged);
      // Where the two readings disagree, the engine raises it as a check, so the repair pass is shown it.
      let second2 = null;
      if (rn2?.status === "fulfilled") {
        second2 = mergePasses(rm2?.status === "fulfilled" ? rm2.value : null, rn2.value);
        sanitize(second2);
        const cuts2 = rm2?.status === "fulfilled" ? rm2.value?.data?.cutLengths : undefined;
        const cmp = compareReads({ nodes: merged.nodes, bom: merged.bom, cutLengths: a?.data?.cutLengths },
          { nodes: second2.nodes, bom: second2.bom, cutLengths: cuts2 });
        merged.secondRead = { model: rn2.value.model, issues: cmp.issues };
      }
      let final = merged, rep = { ran: false };
      if (a && b) { rep = await repair(merged, images, uploadId); final = rep.data; }
      sanitize(final);
      // the repair may have changed the geometry: say what still disagrees with the second reading now
      if (second2 && final.secondRead) {
        const cmp2 = compareReads({ nodes: final.nodes, bom: final.bom, cutLengths: a?.data?.cutLengths },
          { nodes: second2.nodes, bom: second2.bom, cutLengths: rm2?.status === "fulfilled" ? rm2.value?.data?.cutLengths : undefined });
        final = { ...final, secondRead: { ...final.secondRead, issues: cmp2.issues } };
      }

      // A sheet whose designer printed every joint: the register is the one
      // printed, read marker by marker and turned into rows by rule
      // (lib/register/weld-marks.mjs). It opens in the weld-list form for a
      // person to complete whatever the drawing did not say.
      const printed = rc.status === "fulfilled" ? rc.value?.data : null;
      let marksNote = "";
      setMarksInfo(null);
      if (printed?.marks?.some((m) => String(m.outline || "").toLowerCase() !== "dashed")) {
        const conv = weldListFromMarks({ ...final, weldMarks: printed },
          { shop: profile.data?.project?.weld_symbol_shop, field: profile.data?.project?.weld_symbol_field,
            thdLabelled: Boolean(profile.data?.project?.weld_thd_labelled) });
        final = { ...final, weldMarks: printed, weldList: conv.weldList };
        setMarksInfo(conv);
        marksNote = ` · رجیستر از ${conv.weldList.length} شمارهٔ جوش چاپ‌شده روی نقشه` +
          (conv.problems.length ? ` · ${conv.problems.join(" ")}` : "") + (conv.notes.length ? ` · ${conv.notes.join(" · ")}` : "");
      }

      // the marks drawn on the sheet start from what the model saw printed on it
      let seedNote = "";
      if (SHEET_MARKUP) {
        if (rs.status === "fulfilled") {
          const seed = seedFromPass(rs.value?.data, { shop: profile.data?.project?.weld_symbol_shop, field: profile.data?.project?.weld_symbol_field });
          final = { ...final, sheetMarkup: { page: page || 1, items: seed.items } };
          seedNote = ` · نشان‌های روی نقشه: ${seed.items.length} پیشنهاد مدل` + (seed.dropped.length ? ` (${seed.dropped.length} مورد بی‌شماره یا بی‌محل کنار گذاشته شد)` : "");
        } else {
          final = { ...final, sheetMarkup: { page: page || 1, items: [] } };
          seedNote = " · نشان‌های چاپی از نقشه خوانده نشد";
        }
        // a sheet with no weld numbers printed: the engine's welds, each where the model saw its node drawn
        if (!final.sheetMarkup.items.some((m) => m.kind.startsWith("weld"))) {
          const eng = fromEngine(buildModel(final, { strictBom, gradeElevationMm }), final.nodes, w / h, final.bom);
          final = { ...final, sheetMarkup: { ...final.sheetMarkup, items: normalizeMarks([...final.sheetMarkup.items, ...eng.items]) } };
          seedNote += ` · ${eng.items.length} سرجوش موتور روی نقشه گذاشته شد` + (eng.missing.length ? `، ${eng.missing.length} جا نیفتاد (گره‌اش روی نقشه دیده نشد) — از فهرست بگذارید` : "");
        }
      }

      setData(final);
      setEditing(JSON.stringify(final, null, 2));
      setOpenRun(null);

      // A half-failure is recoverable: open the editor on the missing half.
      if (!a || !b) {
        setTab("json");
        setErr((!a ? ra.reason.message : rb.reason.message) +
          `\n\nنیمه دیگر استخراج شد. ${!b ? "گره‌ها" : "title block و BOM"} را در همین تب دستی وارد و «اعمال» بزنید.`);
      }

      const tok = (x) => (x && x.usage ? `${x.usage.input_tokens || "?"}/${x.usage.output_tokens || "?"}` : "?");
      setNote(`${prefix}${w}×${h} px · شبکه ${grid}×${grid} · ${images.length} کاشی · آپلود یکباره ${formatKb(wireBytes)} · ` +
        `${(a || b).model} · meta ${a ? (a.ms / 1000).toFixed(1) + "s " + tok(a) : "ناموفق"} · ` +
        `nodes ${b ? (b.ms / 1000).toFixed(1) + "s " + tok(b) : "ناموفق"}` +
        (fixes.length ? ` · بررسی خوانش (چیزی تغییر داده نشد): ${fixes.join(" · ")}` : "") +
        (rep.ran
          ? rep.failed ? ` · پاس اصلاح ناموفق (${rep.why || "?"})`
            : rep.kept ? ` · پاس اصلاح رد شد (${rep.why}) — نسخه اول نگه داشته شد`
              : ` · پاس اصلاح اعمال شد${rep.notes?.length ? `: ${rep.notes.join(" ")}` : ""}`
          : " · همه چک‌ها پاس") + marksNote + seedNote +
        (secondModel
          ? rn2?.status !== "fulfilled" ? " · خوانش دوم ناموفق (نتیجهٔ خوانش اول بدون مقایسه)"
            : final.secondRead?.issues?.length ? ` · خوانش دوم (${final.secondRead.model}): ${final.secondRead.issues.length} اختلاف`
              : ` · خوانش دوم (${final.secondRead?.model}): هم‌خوان` : ""));
      if (long < 2200) {
        setErr(`رزولوشن منبع ${w}×${h} px است. برای خواندن مطمئن BOM و ابعاد ریز، ضلع بلند حداقل ۲۵۰۰ px لازم است — ترجیحاً اسکن ۳۰۰ DPI از PDF اصلی. نتیجه فعلی را حتماً در تب JSON بازبینی کنید.`);
      }
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
      setUploadState(null);
    }
  }

  /** Render one sheet of an open PDF, then run the same pipeline an image takes. */
  async function onPdfPage(index, source = pdf) {
    if (!source) return;
    setErr(null); setNote(null); setSelected(null);
    clearLocalReview();
    if (reader === "local") return readLocal(index, source);
    try {
      setBusy(`رندر برگ ${index} در ۳۰۰ DPI…`);
      const { canvas, effectiveDpi } = await renderPage(source.doc, index, { dpi: 300 });
      setPreview(canvas.toDataURL("image/jpeg", 0.6));
      setPdfPage(index);
      setPendingCloud({ image: canvas, page: index, projectId: session.projectId, prefix: `برگ ${index} · ${effectiveDpi} DPI · ` });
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
      setPendingCloud(null);
      await runExtraction(prepared, { prefix: pending?.prefix || `برگ ${pdfPage} · `, page: pending?.page ?? pdfPage });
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

          <div className="iso-reader" data-reader={reader}>
            <span className="muted sm">روش خواندن نقشه:</span>
            <label className="sm"><input type="radio" name="iso-reader" value="model" checked={reader === "model"}
              onChange={() => setReader("model")} /> مدل API — خواندن نقشه پس از پوشاندن لوگو</label>
            <label className="sm"><input type="radio" name="iso-reader" value="local" checked={reader === "local"}
              onChange={() => setReader("local")} /> بدون مدل — OCR روی همین سرور، بدون توکن (فقط PDF)</label>
            <label className="sm"><input type="radio" name="iso-reader" value="pcf" checked={reader === "pcf"}
              onChange={() => setReader("pcf")} /> Native PCF / IDF — ورود مستقیم CAD بدون OCR/LLM (دقت ۱۰۰٪)</label>
            {reader === "model" && <span className="muted sm" role="note">پس از مشخص‌کردن لوگو، تصویر پوشیده و اطلاعات نقشه به ارائه‌دهندهٔ مدل انتخاب‌شده ارسال می‌شود.</span>}
            {reader === "local" && <span className="muted sm">شمارهٔ جوش، شکل قاب و برچسب THD/FFW/BR خوانده می‌شود؛ شمارهٔ نقشه، قطر، نوع اتصال و اسپول را شخص در فرم کامل می‌کند.</span>}
            {reader === "pcf" && <span className="muted sm">فایل‌های استاندارد Alias/ISOGEN (.pcf / .idf) به‌صورت قطعی با مقایسه رویژن و هشدار دوباره‌کاری (Rework Alarm) خوانده می‌شوند.</span>}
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

          {uploadState && (
            <div className="card" data-upload-status={uploadState.stage} style={{ padding: "10px 14px", gap: 6, borderColor: "var(--cy)" }}>
              <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <span className="b sm" style={{ color: "var(--ink)" }}>{uploadState.label}</span>
                <span className="pill ok mono">
                  {uploadState.stage === "prepare"
                    ? "۱/۳ آماده‌سازی"
                    : uploadState.stage === "upload"
                      ? `۲/۳ آپلود${uploadState.pct != null ? ` ${uploadState.pct}%` : ""}`
                      : uploadState.stage === "ocr"
                        ? "۳/۳ پردازش OCR سرور"
                        : "۳/۳ پردازش مدل سرور"}
                </span>
              </div>
              <div style={{ height: 6, width: "100%", borderRadius: 999, background: "var(--rule)", overflow: "hidden" }}>
                <div style={{
                  height: "100%",
                  width: uploadState.stage === "prepare" ? "20%" : uploadState.pct != null ? `${Math.max(8, uploadState.pct)}%` : "100%",
                  background: uploadState.stage === "upload" ? "var(--cy)" : "var(--ok)",
                  transition: "width .2s ease",
                }} />
              </div>
            </div>
          )}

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
            {uploadState && (
            <div className="card" data-upload-status={uploadState.stage} style={{ padding: "10px 14px", gap: 6, borderColor: "var(--cy)" }}>
              <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <span className="b sm" style={{ color: "var(--ink)" }}>{uploadState.label}</span>
                <span className="pill ok mono">
                  {uploadState.stage === "prepare"
                    ? "۱/۳ آماده‌سازی"
                    : uploadState.stage === "upload"
                      ? `۲/۳ آپلود${uploadState.pct != null ? ` ${uploadState.pct}%` : ""}`
                      : uploadState.stage === "ocr"
                        ? "۳/۳ پردازش OCR سرور"
                        : "۳/۳ پردازش مدل سرور"}
                </span>
              </div>
              <div style={{ height: 6, width: "100%", borderRadius: 999, background: "var(--rule)", overflow: "hidden" }}>
                <div style={{
                  height: "100%",
                  width: uploadState.stage === "prepare" ? "20%" : uploadState.pct != null ? `${Math.max(8, uploadState.pct)}%` : "100%",
                  background: uploadState.stage === "upload" ? "var(--cy)" : "var(--ok)",
                  transition: "width .2s ease",
                }} />
              </div>
            </div>
          )}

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
