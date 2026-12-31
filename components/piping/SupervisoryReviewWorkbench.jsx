"use client";
import { useMemo, useState } from "react";
import { can, ACTIONS } from "../../lib/authz.mjs";
import { buildModel, registerCsv } from "../../lib/engine";
import { exportWorkbook } from "../../lib/excel";
import { normalize as normalizeMarks, addMark, updateMark, placeAt, findMark, fromEngine } from "../../lib/sheet/markup.mjs";
import { usage as bomUsage } from "../../lib/register/bom-allocation.mjs";
import { DISCLAIMER_FA } from "../../lib/disclaimer.mjs";
import WorkspaceFrame from "../workspace/WorkspaceFrame";
import Explorer from "../workspace/Explorer";
import TabNav from "../TabNav";
import SheetMarkup from "../SheetMarkup";
import Iso3DViewer from "./Iso3DViewer";
import ReconciliationScorecard from "./ReconciliationScorecard";
import MarkTables from "../MarkTables";
import MarkForm from "../MarkForm";
import BomTable from "../BomTable";
import BomForm from "../BomForm";
import CutList from "../CutList";
import CutForm from "../CutForm";
import TruthBar from "../TruthBar";
import IfcGateAndStandardsPanel from "./IfcGateAndStandardsPanel";
import EditPanel from "../EditPanel";
import ReviewQueue from "../ReviewQueue";
import { useValueLists } from "../ui/Pick";
import { usePrefs } from "../../lib/client/prefs.mjs";
import { useSavedProtection } from "../../lib/client/saved-protection.mjs";

/**
 * Mandatory Supervisory Engineer Review & Staging Gate Workbench (`/piping`).
 *
 * Enforces:
 *   1. Synchronized 2D Sheet Overlay (clickable SoM J1..Jn markers, confidence badges, IRLS highlights)
 *      + Interactive 3D Digital Twin (`Iso3DViewer`, <= 100 draw calls, PCF / GLB / IFC 4.3 / Cut List exports).
 *   2. Live 4-Gate Deterministic Reconciliation Scorecard.
 *   3. Display-only tables (`Welds`, `BOM`, `Spools & Cut List`, `Revision Delta`, `IFC Gate`, `Truth Check`)
 *      where ALL edits strictly use `FormDialog` (`MarkForm`, `BomForm`, `CutForm`) or sheet right-click menu.
 *   4. RBAC-gated (`ACTIONS.APPROVE_REGISTER`) Atomic Promotion Action (`Approve & Commit to Production DB`)
 *      with optimistic concurrency, deterministic 4-gate check, Append-Only edit audit & Ed25519 attestation.
 */
export default function SupervisoryReviewWorkbench({
  session,
  data,
  setData,
  staging,
  setStaging,
  openRun,
  onOpenRun,
  preview,
  runSheet,
  pdf,
  pdfPage,
  onPickPdfPage,
  somAnchors = [],
  reconciliation = null,
  irlsReport = null,
  repairRounds = [],
  advisories = [],
  revisionDelta = null,
  strictBom = true,
  gradeElevationMm = null,
  gradeSource = "گرید پروژه",
  uploadStatusCard = null,
  note = null,
  err = null,
  onCloseWorkspace,
  onRefreshStaging,
}) {
  const { t } = usePrefs();
  const valueLists = useValueLists();
  const mayApprove = can({ role: session?.identity?.role || session?.role }, ACTIONS.APPROVE_REGISTER);

  const [tab, setTab] = useState("weld");
  const [visualMode, setVisualMode] = useState("split"); // "split" | "2d" | "3d"
  const [markSel, setMarkSel] = useState(null);
  const [selectedWeldNo, setSelectedWeldNo] = useState(null);
  const [attachId, setAttachId] = useState(null);
  const [editFocus, setEditFocus] = useState(null);
  const [hiddenLayers, setHiddenLayers] = useState(() => new Set());
  const toggleLayer = (k) => setHiddenLayers((h) => { const n = new Set(h); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  // FormDialog states — ALL edits strictly via MarkForm / BomForm / CutForm per CLAUDE.md
  const [markForm, setMarkForm] = useState(null); // { mode, id, kind, point, aspect }
  const [bomForm, setBomForm] = useState(null);   // { mode, index }
  const [cutForm, setCutForm] = useState(null);   // { mode, index }
  const [metaFormOpen, setMetaFormOpen] = useState(false);
  const [metaDraft, setMetaDraft] = useState(null);

  // Staging persistence & atomic promotion state
  const [syncBusy, setSyncBusy] = useState(false);
  const [promoteBusy, setPromoteBusy] = useState(false);
  const [overrideJustification, setOverrideJustification] = useState("");
  const [gateMsg, setGateMsg] = useState(null); // { tone: "ok"|"err", text: string }

  const locked = openRun?.run?.status === "approved" || staging?.status === "PROMOTED";
  const model = useMemo(
    () => (data ? buildModel(data, { strictBom, gradeElevationMm }) : null),
    [data, strictBom, gradeElevationMm],
  );
  const bomLiveUsage = useMemo(
    () => bomUsage(data?.sheetMarkup?.items || [], data?.bom || []),
    [data?.sheetMarkup?.items, data?.bom],
  );
  const { protect, saved: savedState } = useSavedProtection({
    session,
    documentId: openRun?.run?.documentId || staging?.document_id || null,
    items: data?.sheetMarkup?.items || [],
    status: locked ? "approved" : openRun?.run?.status,
  });

  // Bidirectional selection sync between 2D SheetMarkup and 3D Iso3DViewer
  const selectMark = (id) => {
    setMarkSel(id);
    const m = (data?.sheetMarkup?.items || []).find((x) => x.id === id);
    if (m?.no) setSelectedWeldNo(String(m.no).trim());
  };
  const selectFrom3D = (weldNo) => {
    setSelectedWeldNo(weldNo);
    if (!weldNo) return;
    const m = (data?.sheetMarkup?.items || []).find((x) => String(x.no).trim() === String(weldNo).trim());
    if (m) setMarkSel(m.id);
  };

  // Persist any form-driven edit directly to staging (`PATCH /api/piping/staging/[id]`) so
  // Append-Only edit audit & all 4 deterministic gates recompute live on the server.
  async function commitPayloadChange(nextPayload, reason = "form_edit") {
    setData(nextPayload);
    setGateMsg(null);
    if (!staging?.id || locked || !session.projectId) return;
    setSyncBusy(true);
    try {
      const res = await session.call(`/api/piping/staging/${staging.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          projectId: session.projectId,
          expectedVersion: staging.version,
          payload: nextPayload,
          reason,
          strictBom,
        }),
      });
      setStaging(res.staging);
      onRefreshStaging?.(res);
    } catch (e) {
      setGateMsg({ tone: "err", text: e.message });
    } finally {
      setSyncBusy(false);
    }
  }

  async function saveDraftToStaging() {
    if (!session.projectId || !data) return;
    setSyncBusy(true);
    setGateMsg(null);
    try {
      const res = await session.call("/api/piping/staging", {
        method: "POST",
        body: JSON.stringify({
          projectId: session.projectId,
          sourceTrack: "GROUNDED_AI",
          payload: data,
          somAnchors,
          strictBom,
        }),
      });
      setStaging(res.staging);
      onRefreshStaging?.({ staging: res.staging, reconciliationReport: res.staging.reconciliation_report, irlsReport: res.staging.irls_report });
      setGateMsg({ tone: "ok", text: `در صف پیش‌نویس مهندس ناظر ذخیره شد (نسخه v${res.staging.version}).` });
    } catch (e) {
      setGateMsg({ tone: "err", text: e.message });
    } finally {
      setSyncBusy(false);
    }
  }

  async function promoteToProduction() {
    if (!staging?.id || !session.projectId) return;
    const docLabel = `${data?.meta?.drawingNo || "—"} · REV ${data?.meta?.rev || "—"}`;
    if (!window.confirm(`آیا رجیستر «${docLabel}» پس از بازبینی نهایی تأیید و به‌صورت قطعی و قفل‌شده به دیتابیس تولید منتقل شود؟`)) return;
    setPromoteBusy(true);
    setGateMsg(null);
    try {
      const res = await session.call(`/api/piping/staging/${staging.id}/promote`, {
        method: "POST",
        body: JSON.stringify({
          projectId: session.projectId,
          expectedVersion: staging.version,
          overrideJustification,
          strictBom,
        }),
      });
      setStaging(res.staging);
      setGateMsg({
        tone: "ok",
        text: `تأیید و ثبت قطعی انجام شد ✓ · ${res.register?.length || 0} سرجوش · کد گواهی Ed25519: ${res.attestation?.verificationCode || res.staging.attestation_code || "—"}`,
      });
      if (res.run?.id) onOpenRun?.(res.run.id);
    } catch (e) {
      setGateMsg({ tone: "err", text: e.message });
    } finally {
      setPromoteBusy(false);
    }
  }

  function downloadCsv() {
    if (!model || model.error) return;
    const csv = registerCsv(model, data.meta);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `${(data.meta?.drawingNo || "weld-register").replace(/\s+/g, "_")}_weld_register.csv`;
    a.click();
  }

  const hardBlocked = Boolean(
    model?.error ||
    !data?.meta?.drawingNo ||
    !data?.meta?.rev ||
    (reconciliation?.gates || []).some(
      (g) => ["bom_fitting_reconciliation", "coordinate_closure"].includes(g.key) && g.status === "warn",
    ),
  );
  const hasSoftWarn = (reconciliation?.gates || []).some(
    (g) => !["bom_fitting_reconciliation", "coordinate_closure"].includes(g.key) && g.status === "warn",
  );

  return (
    <div data-supervisory-workbench>
      {/* Mandatory Supervisory Engineer Staging Gate Banner */}
      <div
        className="card no-print"
        data-staging-gate-bar
        style={{
          marginBottom: 10,
          padding: "10px 14px",
          gap: 8,
          borderColor: locked ? "var(--ok)" : hardBlocked ? "var(--warn)" : "var(--cy)",
        }}
      >
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span className={`pill mono ${locked ? "ok" : "warn"}`} data-staging-status>
              {locked
                ? `PROMOTED & LOCKED (Ed25519: ${staging?.attestation_code || openRun?.run?.approvedSha256?.slice(0, 10) || "✓"})`
                : staging
                  ? `${staging.status} · v${staging.version}`
                  : "پیش‌نویس محلی (ثبت‌نشده در تولید)"}
            </span>
            <span className="mono sm" dir="ltr">
              {data?.meta?.drawingNo || "بدون شماره نقشه"} · REV {data?.meta?.rev || "؟"} · SH {data?.meta?.sheet || "1/1"}
            </span>
            {syncBusy && <span className="pill mono">در حال همگام‌سازی پیش‌نویس…</span>}
          </div>

          <div className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            {!locked && (
              <button
                type="button"
                className="btn ghost sm"
                data-edit-meta-btn
                onClick={() => {
                  setMetaDraft({
                    drawingNo: data?.meta?.drawingNo || "",
                    rev: data?.meta?.rev || "",
                    sheet: data?.meta?.sheet || "1/1",
                    lineNo: data?.meta?.lineNo || "",
                    pipingClass: data?.meta?.pipingClass || "",
                    unit: data?.meta?.unit || "",
                  });
                  setMetaFormOpen(true);
                }}
              >
                ویرایش مشخصات شیت
              </button>
            )}
            {!staging && !locked && (
              <button type="button" className="btn ghost sm" disabled={syncBusy} onClick={saveDraftToStaging}>
                ذخیره در صف پیش‌نویس (Staging)
              </button>
            )}
            {staging && !locked && (
              <button
                type="button"
                className="btn sm"
                data-promote-production-btn
                disabled={promoteBusy || syncBusy || !mayApprove || hardBlocked}
                title={
                  !mayApprove
                    ? "فقط مهندس ناظر مجاز (APPROVE_REGISTER) می‌تواند به دیتابیس تولید منتقل کند."
                    : hardBlocked
                      ? "پیش از تأیید نهایی، شماره نقشه/رویژن و دروازه‌های سخت BOM/مختصات باید سبز شوند."
                      : undefined
                }
                onClick={promoteToProduction}
              >
                {promoteBusy ? "در حال انتقال اتمی…" : "تأیید مهندس ناظر و ثبت قطعی در دیتابیس تولید"}
              </button>
            )}
            <button type="button" className="btn ghost sm" onClick={onCloseWorkspace}>
              بازگشت به ورود نقشه
            </button>
          </div>
        </div>

        {staging && !locked && hasSoftWarn && !hardBlocked && (
          <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <label className="sm" style={{ flex: 1, minWidth: 260 }}>
              توجیه مکتوب مهندس ناظر برای هشدار تلرانس متراژ/اسپول (در Audit Log ثبت می‌شود):
              <input
                type="text"
                data-override-justification
                value={overrideJustification}
                onChange={(e) => setOverrideJustification(e.target.value)}
                placeholder="مثلاً: اختلاف ۳٪ ناشی از گردکردن MTO کل خط در برگ ۲/۲ است."
              />
            </label>
          </div>
        )}

        {metaFormOpen && metaDraft && (
          <form
            className="card"
            data-meta-dialog
            style={{ padding: "10px 12px", gap: 8, background: "var(--surface-2)" }}
            onSubmit={async (e) => {
              e.preventDefault();
              const next = { ...data, meta: { ...(data.meta || {}), ...metaDraft } };
              setMetaFormOpen(false);
              await commitPayloadChange(next, "meta_form_update");
            }}
          >
            <div className="grid2" style={{ gap: 8 }}>
              <label className="sm">شماره نقشه (drawingNo)<input dir="ltr" required value={metaDraft.drawingNo} onChange={(e) => setMetaDraft({ ...metaDraft, drawingNo: e.target.value })} /></label>
              <label className="sm">رویژن (rev)<input dir="ltr" required value={metaDraft.rev} onChange={(e) => setMetaDraft({ ...metaDraft, rev: e.target.value })} /></label>
              <label className="sm">شماره برگ (sheet)<input dir="ltr" value={metaDraft.sheet} onChange={(e) => setMetaDraft({ ...metaDraft, sheet: e.target.value })} /></label>
              <label className="sm">شماره خط (lineNo)<input dir="ltr" value={metaDraft.lineNo} onChange={(e) => setMetaDraft({ ...metaDraft, lineNo: e.target.value })} /></label>
              <label className="sm">کلاس پایپینگ<input dir="ltr" value={metaDraft.pipingClass} onChange={(e) => setMetaDraft({ ...metaDraft, pipingClass: e.target.value })} /></label>
              <label className="sm">واحد (Unit)<input dir="ltr" value={metaDraft.unit} onChange={(e) => setMetaDraft({ ...metaDraft, unit: e.target.value })} /></label>
            </div>
            <div className="row" style={{ gap: 6 }}>
              <button type="submit" className="btn sm">ثبت تغییرات شیت</button>
              <button type="button" className="btn ghost sm" onClick={() => setMetaFormOpen(false)}>انصراف</button>
            </div>
          </form>
        )}

        {gateMsg && (
          <p className={gateMsg.tone === "err" ? "err" : "note mono"} role={gateMsg.tone === "err" ? "alert" : "status"} data-staging-gate-msg>
            {gateMsg.text}
          </p>
        )}
      </div>

      <WorkspaceFrame
        toolbar={(
          <>
            <span className="chip mono" dir="ltr" data-ws-chip="drawing">
              {data.meta?.drawingNo || "؟"} · REV {data.meta?.rev || "؟"} · {data.meta?.sheet || "؟"}
            </span>
            {data.meta?.lineNo && <span className="chip mono cy" dir="ltr" data-ws-chip="line">{data.meta.lineNo}</span>}
            <span className="chip" data-ws-chip="status">
              {model?.error ? "خطای هندسی" : locked ? "تأیید و قفل‌شده" : staging ? "بازبینی ناظر (Staging)" : "استخراج‌شده"}
            </span>
            {!model?.error && (
              <span className="muted sm" data-ws-chip="counts">
                {model.totals.welds} جوش · {model.spoolIds.length} اسپول
              </span>
            )}
          </>
        )}
        explorer={
          <Explorer
            meta={data.meta || {}}
            items={data.sheetMarkup?.items || []}
            selectedId={markSel}
            onSelect={selectMark}
            layers={{ hidden: hiddenLayers, onToggle: toggleLayer }}
            sheets={
              pdf && pdf.pages.length > 1
                ? {
                    pages: pdf.pages,
                    current: pdfPage || 1,
                    onPick: (i) => {
                      if (window.confirm("برگ دیگر خوانده شود؟ تغییرات ذخیره‌نشدهٔ این برگ از بین می‌رود.")) {
                        onPickPdfPage(i);
                      }
                    },
                  }
                : null
            }
          />
        }
        panel={
          <aside className="ws-aside">
            <TabNav tab={tab} setTab={setTab} model={model} data={data} />

            {tab === "weld" && !model?.error && (
              <div className="pane">
                <ReconciliationScorecard
                  reconciliation={reconciliation}
                  irlsReport={irlsReport}
                  repairRounds={repairRounds}
                  advisories={advisories}
                />

                <div className="tot mono">
                  {model.totals.welds} جوش · {model.spoolIds.length} اسپول · لوله {(model.totals.pipeLen / 1000).toFixed(2)} m · CL {(model.totals.clCalc / 1000).toFixed(2)} m
                  {model.totals.buried === null
                    ? " · زیرزمینی: گرید ثبت نشده"
                    : ` · ${model.totals.buried} زیرزمینی / ${model.totals.aboveGround} روزمینی (${gradeSource})`}
                </div>

                <MarkTables
                  protect={protect}
                  items={data.sheetMarkup?.items || []}
                  model={model}
                  onChange={(items) => {
                    const next = { ...data, sheetMarkup: { page: data.sheetMarkup?.page || pdfPage || 1, items: normalizeMarks(items) } };
                    commitPayloadChange(next, "mark_table_update");
                  }}
                  selectedId={markSel}
                  onSelect={selectMark}
                  attachId={attachId}
                  onAttach={setAttachId}
                  bom={data.bom || []}
                  focus={editFocus}
                  onOpen={(mode, id, kind) => {
                    if (id) selectMark(id);
                    setMarkForm({ mode, id, kind });
                  }}
                />

                <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                  <button type="button" className="ghost sm" onClick={() => exportWorkbook(model, data)}>
                    دانلود Excel (۶ شیت)
                  </button>
                  <button type="button" className="ghost sm" onClick={downloadCsv}>
                    دانلود CSV رجیستر
                  </button>
                </div>
                <div className="disclaimer">{DISCLAIMER_FA}</div>
              </div>
            )}

            {tab === "mto" && (
              <div className="pane">
                <BomTable
                  rows={data.bom || []}
                  live={bomLiveUsage}
                  locked={locked}
                  session={session}
                  documentId={openRun?.run?.documentId || staging?.document_id || null}
                  onView={(index) => setBomForm({ mode: "view", index })}
                  onEdit={(index) => setBomForm({ mode: "edit", index })}
                  onAdd={() => setBomForm({ mode: "create", index: -1 })}
                  onDelete={(index) => {
                    const nextBom = (data.bom || []).filter((_, j) => j !== index);
                    commitPayloadChange({ ...data, bom: nextBom }, "bom_row_delete");
                  }}
                />
              </div>
            )}

            {tab === "cut" && !model?.error && (
              <div className="pane">
                {!locked && (
                  <div className="row" style={{ justifyContent: "flex-end", marginBottom: 6 }}>
                    <button type="button" className="ghost sm" data-cut-add onClick={() => setCutForm({ mode: "create", index: -1 })}>
                      + ثبت قطعه برش (CutForm)
                    </button>
                  </div>
                )}
                <CutList model={model} data={data} />
                {(data.cutLengths || []).length > 0 && (
                  <div className="row" style={{ gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                    {(data.cutLengths || []).map((c, idx) => (
                      <button
                        key={`${c.piece}-${idx}`}
                        type="button"
                        className="ghost sm mono"
                        onClick={() => setCutForm({ mode: locked ? "view" : "edit", index: idx })}
                      >
                        ویرایش قطعه &lt;{c.piece}&gt; ({c.lengthMm}mm)
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {tab === "check" && (
              <div className="pane">
                <ReconciliationScorecard
                  reconciliation={reconciliation}
                  irlsReport={irlsReport}
                  repairRounds={repairRounds}
                  advisories={advisories}
                />
                {!model?.error && (model.checks || []).map((c, i) => (
                  <div key={i} className={"check " + c.status}>
                    <b>{c.status === "ok" ? "✓" : c.status === "warn" ? "!" : "–"} {c.label}</b>
                    <span className="mono sm">{c.detail}</span>
                  </div>
                ))}
              </div>
            )}

            {tab === "delta" && (
              <div className="pane" data-revision-delta>
                {revisionDelta ? (
                  <div className="card" style={{ padding: "10px 12px", gap: 6 }}>
                    <b className="sm">تفاوت با رویژن قبلی در دیتابیس تولید</b>
                    <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                      <span className="pill ok mono">+{revisionDelta.added} افزوده</span>
                      <span className="pill bad mono">-{revisionDelta.removed} حذف</span>
                      <span className="pill warn mono">~{revisionDelta.changed} تغییر</span>
                      <span className="pill mono">={revisionDelta.unchanged} بدون تغییر</span>
                    </div>
                  </div>
                ) : (
                  <p className="muted sm">رویژن قبلی برای این شماره نقشه و برگ در دیتابیس تولید ثبت نشده است (اولین انتشار).</p>
                )}
              </div>
            )}

            {tab === "ifc" && (
              <div className="pane">
                <IfcGateAndStandardsPanel projectId={session.projectId} />
              </div>
            )}

            {tab === "truth" && <TruthBar model={model} data={data} />}

            {tab === "review" && (
              <div className="pane">
                {openRun ? (
                  <>
                    <div className="tot mono">
                      {openRun.run.docNo} · REV {openRun.run.revision} · {openRun.run.status}
                    </div>
                    <EditPanel
                      session={session}
                      run={openRun}
                      edited={JSON.stringify(data, null, 2)}
                      onApplied={() => onOpenRun?.(openRun.run.id)}
                      onReload={() => onOpenRun?.(openRun.run.id)}
                    />
                  </>
                ) : (
                  <ReviewQueue session={session} onOpen={onOpenRun} />
                )}
              </div>
            )}

            {uploadStatusCard}
            {note && <div className="note mono">{note}</div>}
            {err && <div className="err" role="alert">{err}</div>}
          </aside>
        }
      >
        {model?.error ? (
          <div className="canvas empty">
            <div>
              <div className="big">هندسه برای ساخت مدل سه‌بعدی ناقص است</div>
              <p className="muted sm">{model.error}</p>
              <p className="muted sm">
                نشانه‌ها و ردیف‌های BOM را با فرم‌های <b>MarkForm</b> و <b>BomForm</b> تکمیل کنید تا هر ۴ دروازه قطعی سبز شوند.
              </p>
            </div>
          </div>
        ) : (
          <div className="canvas" data-sheet-stage style={{ overflow: "auto", padding: 12 }}>
            <div className="row no-print" data-visual-mode-bar style={{ gap: 6, marginBottom: 10, flexWrap: "wrap", alignItems: "center" }}>
              <button type="button" className={`btn sm ${visualMode === "split" ? "" : "ghost"}`} onClick={() => setVisualMode("split")}>
                {t("w4.wb.viewSplit")}
              </button>
              <button type="button" className={`btn sm ${visualMode === "2d" ? "" : "ghost"}`} onClick={() => setVisualMode("2d")}>
                {t("w4.wb.view2d")}
              </button>
              <button type="button" className={`btn sm ${visualMode === "3d" ? "" : "ghost"}`} onClick={() => setVisualMode("3d")}>
                {t("w4.wb.view3d")}
              </button>
              {somAnchors.length > 0 && (
                <span className="pill ok mono" style={{ marginInlineStart: "auto" }} data-som-count>
                  SoM Anchors: {somAnchors.length}
                </span>
              )}
            </div>

            <div style={{ display: "grid", gap: 12, gridTemplateColumns: visualMode === "split" ? "repeat(auto-fit, minmax(380px, 1fr))" : "1fr" }}>
              {visualMode !== "3d" && (
                <SheetMarkup
                  protect={protect}
                  src={openRun ? runSheet?.src : preview}
                  items={data.sheetMarkup?.items || []}
                  somAnchors={somAnchors}
                  irlsOutliers={irlsReport?.outliers || []}
                  readOnly={locked}
                  selectedId={markSel}
                  onSelect={selectMark}
                  attachId={attachId}
                  onAttach={setAttachId}
                  onEdit={(id, kind) => {
                    selectMark(id);
                    setTab("weld");
                    setEditFocus((f) => ({ id, n: (f?.n || 0) + 1 }));
                    setMarkForm({ mode: "edit", id, kind });
                  }}
                  onView={(id, kind) => {
                    selectMark(id);
                    setMarkForm({ mode: "view", id, kind });
                  }}
                  onAdd={(kind, point, aspect) => setMarkForm({ mode: "create", id: null, kind, point, aspect })}
                  hidden={hiddenLayers}
                  onToggleLayer={toggleLayer}
                  onSeedEngine={(aspect) => {
                    const kept = (data.sheetMarkup?.items || []).filter((m) => m.src !== "engine");
                    const eng = fromEngine(model, data.nodes, aspect, data.bom).items.filter(
                      (m) => !kept.some((k) => k.no === m.no && (k.kind === m.kind || (k.kind.startsWith("weld") && m.kind.startsWith("weld")))),
                    );
                    const next = { ...data, sheetMarkup: { page: data.sheetMarkup?.page || pdfPage || 1, items: normalizeMarks([...kept, ...eng]) } };
                    commitPayloadChange(next, "seed_engine_marks");
                  }}
                  fileName={`${data.meta?.drawingNo || "iso"}-${data.meta?.sheet || "1"}-marked`.replace(/[^\w.-]+/g, "_")}
                  onChange={(items) => {
                    const next = { ...data, sheetMarkup: { page: data.sheetMarkup?.page || pdfPage || 1, items: normalizeMarks(items) } };
                    commitPayloadChange(next, "sheet_markup_move");
                  }}
                />
              )}

              {visualMode !== "2d" && (
                <Iso3DViewer
                  model={model}
                  data={data}
                  projectId={session.projectId}
                  selected={selectedWeldNo}
                  onSelect={selectFrom3D}
                  height={visualMode === "3d" ? 540 : 440}
                />
              )}
            </div>
          </div>
        )}
      </WorkspaceFrame>

      {/* FormDialog Modals (MarkForm / BomForm / CutForm — strictly display-only tables) */}
      {markForm && (
        <MarkForm
          key={`${markForm.mode}-${markForm.id || "new"}-${markForm.kind}`}
          mode={markForm.mode}
          mark={markForm.id ? findMark(data.sheetMarkup?.items || [], markForm.id) : { kind: markForm.kind }}
          items={data.sheetMarkup?.items || []}
          bom={data.bom || []}
          lists={valueLists}
          readOnly={locked}
          thisDoc={data.meta?.drawingNo}
          thisSheet={data.meta?.sheet}
          saved={savedState}
          onClose={() => setMarkForm(null)}
          onSave={(d) => {
            const items0 = data.sheetMarkup?.items || [];
            let items = items0;
            let sel = markForm.id;
            if (markForm.id) {
              items = updateMark(items0, markForm.id, { kind: d.kind, no: d.no, attrs: d.attrs });
            } else {
              items = addMark(items0, { kind: d.kind, no: d.no });
              sel = items[items.length - 1].id;
              items = updateMark(items, sel, { attrs: d.attrs });
              if (markForm.point) items = placeAt(items, sel, markForm.point, markForm.aspect);
              else setAttachId(sel);
            }
            const next = { ...data, sheetMarkup: { page: data.sheetMarkup?.page || pdfPage || 1, items: normalizeMarks(items) } };
            selectMark(sel);
            setMarkForm(null);
            commitPayloadChange(next, "mark_form_save");
          }}
        />
      )}

      {bomForm && (
        <BomForm
          key={`${bomForm.mode}-${bomForm.index}`}
          mode={bomForm.mode}
          lists={valueLists}
          readOnly={locked}
          rows={data.bom || []}
          row={bomForm.index >= 0 ? (data.bom || [])[bomForm.index] : {}}
          onClose={() => setBomForm(null)}
          onSave={(row) => {
            const rows0 = [...(data.bom || [])];
            if (bomForm.index >= 0) rows0[bomForm.index] = row;
            else rows0.push(row);
            setBomForm(null);
            commitPayloadChange({ ...data, bom: rows0 }, "bom_form_save");
          }}
        />
      )}

      {cutForm && (
        <CutForm
          key={`${cutForm.mode}-${cutForm.index}`}
          mode={cutForm.mode}
          lists={valueLists}
          readOnly={locked}
          cuts={data.cutLengths || []}
          cut={cutForm.index >= 0 ? (data.cutLengths || [])[cutForm.index] : {}}
          items={data.sheetMarkup?.items || []}
          onClose={() => setCutForm(null)}
          onSave={(row) => {
            const cuts0 = [...(data.cutLengths || [])];
            if (cutForm.index >= 0) cuts0[cutForm.index] = row;
            else cuts0.push(row);
            setCutForm(null);
            commitPayloadChange({ ...data, cutLengths: cuts0 }, "cut_form_save");
          }}
        />
      )}
    </div>
  );
}
