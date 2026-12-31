# Unified Quality-First Piping Rearchitecture, HITL Staging Gate & Cleanup Plan

- **Audit Date:** 2026-12-31
- **Baseline Commit:** `master @ bd9f0ab` (Latest Migration: `175_avalai_timeout_and_streaming.sql`, `165/165` `db:test`, `39/39` `db:test:pg`, `96/96` `eval:check`)
- **Target Feature Branch (post-approval):** `refactor/unified-quality-first-piping`
- **Target Repo Doc Path (committed in Task 1):** `docs/redesign-audit/09-unified-piping-rearchitecture-and-cleanup.md`
- **Host Disk Free (`/`):** `12G` available (`90%` used — satisfies `>= 10GB` gate; `zod` install is `< 1 MB`).

> [!IMPORTANT]
> **Planning Mode Hard Stop:** Zero repository files have been modified in Phase 1. Execution starts strictly after explicit user approval of this plan and resolution of the open edge-case questions in Section 7.

---

## 1. Complete Current Inventory (Empirically Verified From Code)

### 1.1 Piping & Extraction Pages (`app/`)
| File | Lines | Current Role & Audit Verdict |
| :--- | ---: | :--- |
| [app/piping/page.jsx](file:///home/agydev/workspaces/github/epc/app/piping/page.jsx) | 1,611 | Monolithic workbench mixing intake, dead `SHEET_MARKUP=false` (`Viewer3D`/`WeldMap2D`), `loadDemo()`, `manualEntry()`, raw JSON `<textarea>`, duplicate model picker, legacy `callPass`/`repair`, `reviewLocalOcr`/`reviewCloudOcr`, and `PipingShellHeader`. **Re-architect cleanly around Intake + A3 Triage + Supervisory Review Workbench.** |
| [app/piping/overview/page.jsx](file:///home/agydev/workspaces/github/epc/app/piping/overview/page.jsx) | 229 | Piping dashboard. Mounts duplicate `<PipingShellHeader>`. **Remove duplicate header; add Staging Queue KPI link.** |
| [app/piping/execution/page.jsx](file:///home/agydev/workspaces/github/epc/app/piping/execution/page.jsx) | 441 | Spool fabrication/erection & supports. Mounts duplicate `<PipingShellHeader>`. **Remove duplicate header.** |
| [app/piping/welding/page.jsx](file:///home/agydev/workspaces/github/epc/app/piping/welding/page.jsx) | 272 | Multi-welder, repairs `R1/R2/C1`, PWHT/PMI/Ferrite governance. Mounts duplicate `<PipingShellHeader>`. **Remove duplicate header.** |
| [app/ndt-joints/page.jsx](file:///home/agydev/workspaces/github/epc/app/ndt-joints/page.jsx) | 244 | Unified QC (`NDT B31.3`, `Flange PCC-1`, `Non-Metallic GRE/HDPE`). Mounts duplicate `<PipingShellHeader>`. **Remove duplicate header; add `/ndt-joints` tab to `navigation.mjs` `piping` section so it is 1-click from `Shell` `<SectionTabs>`.** |
| [app/piping/joint/page.jsx](file:///home/agydev/workspaces/github/epc/app/piping/joint/page.jsx) | 276 | Joint passport history. Clean (no duplicate header). **Keep.** |
| [app/piping/reports/page.jsx](file:///home/agydev/workspaces/github/epc/app/piping/reports/page.jsx) | 260 | Piping reports, load lists, spool labels. Clean. **Keep.** |
| [app/piping/defaults/page.jsx](file:///home/agydev/workspaces/github/epc/app/piping/defaults/page.jsx) | 130 | Value-list defaults for piping forms. Clean. **Keep.** |
| [app/project/page.jsx](file:///home/agydev/workspaces/github/epc/app/project/page.jsx) | 950 | Project settings hosting `<PipingAiSettingsPanel>` at `/project#piping-ai`. **Keep as single source of truth for AI & Piping config.** |

### 1.2 Piping, Extraction, OCR & Router API Routes (`app/api/`)
| Route | Lines | Current Role & Audit Verdict |
| :--- | ---: | :--- |
| [app/api/extract/route.js](file:///home/agydev/workspaces/github/epc/app/api/extract/route.js) | 1,422 | Contains BOTH `quality_3stage` SSE pipeline AND obsolete legacy `meta`/`nodes`/`repair`/`ocr_review`/`passes` branches + legacy `createLlmRouter` fallback. Also handles `pass: "equipment"` (called by `EquipmentBar.jsx`). **Strip all legacy piping passes/branches; upgrade to Unified Grounded Hybrid (`SoM + ICMAP + JSON Schema + Zod + IRLS + Auto-Repair + Dual-Family Consensus + Staging persistence`), preserving `pass: "equipment"` via `iran-router.mjs`.** |
| [app/api/read-local/route.js](file:///home/agydev/workspaces/github/epc/app/api/read-local/route.js) | 410 | Single-page multipart Tier 1 Vector + RapidOCR ONNX + legacy `iso-read.py`. **Retain strictly as Track B2 (contractor sheets with pre-printed weld balloons) + Tier 1/2 pre-grounding helper; never writes directly to production DB.** |
| [app/api/iso-local-review/route.js](file:///home/agydev/workspaces/github/epc/app/api/iso-local-review/route.js) | 28 | Side-channel OCR review via `ISO_LOCAL_MODEL_URL`, bypassing `/project#piping-ai` and `iran-router.mjs`. **DELETE.** |
| [app/api/piping/ai-routing/route.js](file:///home/agydev/workspaces/github/epc/app/api/piping/ai-routing/route.js) | 138 | Duplicate profile save/read route (duplicates `/api/settings/piping-ai`). Only caller: `HybridRoutingPanel.jsx`. **DELETE.** |
| [app/api/settings/piping-ai/route.js](file:///home/agydev/workspaces/github/epc/app/api/settings/piping-ai/route.js) + `test/route.js` | 109 + 244 | Authoritative AES-256-GCM vault, SSRF-checked URLs, live diagnostics, breaker reset, Append-Only settings audit. **Upgrade for late-2026 stage model slots + symbol legend URI + dual-consensus toggle.** |
| [app/api/models/route.js](file:///home/agydev/workspaces/github/epc/app/api/models/route.js) | 180 | Fetches live `/v1/models` from project `AvalAI` / `Local vLLM` vault. **Update frontier regex & late-2026 model ordering (`gpt-6.2-sol`, `claude-sonnet-5-6`, `claude-opus-5-6`, `gemini-4-hydrogen`, `gemini-4-carbon`, `Qwen3-VL-32B/8B`).** |
| [app/api/runs/route.js](file:///home/agydev/workspaces/github/epc/app/api/runs/route.js) + `[id]/*` | 180 + 180 | Directly writes `extraction_run`, `weld`, `spool`, `bom_allocation` on `POST /api/runs`. **Keep backward-compatible for existing platform tests & non-staging API consumers, while `/piping` UI exclusively saves to new Staging API (`/api/piping/staging/**`) and commits to production ONLY through atomic `POST /api/piping/staging/[id]/promote`!** |
| [app/api/piping/pcf/route.js](file:///home/agydev/workspaces/github/epc/app/api/piping/pcf/route.js) | — | Track A Native `PCF/IDF` deterministic importer. **Keep; add option to open preview directly in Supervisory Review Workbench or commit directly with deterministic audit.** |
| [app/api/piping/export/route.js](file:///home/agydev/workspaces/github/epc/app/api/piping/export/route.js) | — | `PCF`, `GLB (Meshopt)`, `IFC 4.3` exporter. **Keep + add `Cut List CSV/XLSX` export button in 3D/Review toolbar.** |
| [app/api/llm-endpoints/route.js](file:///home/agydev/workspaces/github/epc/app/api/llm-endpoints/route.js) | 55 | **NOT piping-only**: still imported by `lib/agents/orchestrator.mjs` (`resolveEndpoints`) and tested by `db/test/llm-endpoints.mjs`. **Unlink from piping (`app/api/extract/route.js`), keep for non-piping agents.** |

### 1.3 Piping, 3D, Form & Settings Components (`components/`)
| Component | Lines | Callers (Verified) | Verdict |
| :--- | ---: | :--- | :--- |
| [components/piping/PipingShellHeader.jsx](file:///home/agydev/workspaces/github/epc/components/piping/PipingShellHeader.jsx) | 118 | 5 pages + `db/test/upload-hotfix-and-dossier-key.mjs` | **DELETE** (duplicates `Shell.jsx` `<SectionTabs>`); replace with compact status pill in `/piping` page header only. |
| [components/LlmEndpoints.jsx](file:///home/agydev/workspaces/github/epc/components/LlmEndpoints.jsx) | 97 | **0 runtime callers** (only negative test in `extract-project-router.mjs`) | **DELETE.** |
| [components/Viewer3D.jsx](file:///home/agydev/workspaces/github/epc/components/Viewer3D.jsx) | 270 | Only dead `SHEET_MARKUP=false` branch of `app/piping/page.jsx` | **DELETE** (replaced by `Iso3DViewer.jsx`). |
| [components/WeldMap2D.jsx](file:///home/agydev/workspaces/github/epc/components/WeldMap2D.jsx) | 224 | Only dead `SHEET_MARKUP=false` branch of `app/piping/page.jsx` | **DELETE** (replaced by `SheetMarkup.jsx`). |
| [components/SessionBar.jsx](file:///home/agydev/workspaces/github/epc/components/SessionBar.jsx) | 33 | **0 code callers** (only `lib/review/README.md`) | **DELETE.** |
| [components/piping/HybridRoutingPanel.jsx](file:///home/agydev/workspaces/github/epc/components/piping/HybridRoutingPanel.jsx) | 199 | `PcfImportPanel.jsx`, `app/admin/page.jsx` | **DELETE** (duplicates `/project#piping-ai`; replace `/admin` instance with read-only efficiency/audit summary over `/api/settings/piping-ai`). |
| [components/piping/PcfImportPanel.jsx](file:///home/agydev/workspaces/github/epc/components/piping/PcfImportPanel.jsx) | 264 | `app/piping/page.jsx` | **KEEP & CLEAN**: remove nested `<HybridRoutingPanel>` and `<IfcGateAndStandardsPanel>` bloat. |
| [components/piping/Iso3DViewer.jsx](file:///home/agydev/workspaces/github/epc/components/piping/Iso3DViewer.jsx) | 415 | `app/piping/page.jsx` | **KEEP & ENHANCE**: synchronize selected weld/SoM marker bidirectionally with 2D Sheet Overlay + add Cut List export. |
| [components/piping/IfcGateAndStandardsPanel.jsx](file:///home/agydev/workspaces/github/epc/components/piping/IfcGateAndStandardsPanel.jsx) | 245 | `PcfImportPanel.jsx` | **KEEP & RELOCATE** to Supervisory Review / Engineering tab where IFC release gate belongs. |
| [components/SheetMarkup.jsx](file:///home/agydev/workspaces/github/epc/components/SheetMarkup.jsx), `MarkTables.jsx`, `MarkForm.jsx`, `BomTable.jsx`, `BomForm.jsx`, `CutList.jsx`, `CutForm.jsx`, `PdfSheetPicker.jsx`, `WeldListEntry.jsx`, `ReviewQueue.jsx`, `SaveBar.jsx`, `EditPanel.jsx`, `TruthBar.jsx`, `RedactionPreview.jsx` | — | `app/piping/page.jsx` | **KEEP & CONSOLIDATE**: upgrade `PdfSheetPicker` with A3 Multi-Page Triage; upgrade `SheetMarkup` with SoM `J1..Jn` overlay, `HIGH/MEDIUM/MISS` badges, and IRLS residual highlights; enforce display-only tables + `FormDialog` (`MarkForm`, `BomForm`, `CutForm`) in Supervisory Review Workbench; remove `tab === "json"` from main `TabNav`. |
| [components/settings/PipingAiSettingsPanel.jsx](file:///home/agydev/workspaces/github/epc/components/settings/PipingAiSettingsPanel.jsx) | 581 | `app/project/page.jsx` | **KEEP & ENHANCE**: late-2026 stage model slots (`Stage 1`, `Stage 2`, `Stage 3/4 Escalation`), `vLLM 32B/8B` presets, ICMAP symbol legend upload/URI, Dual-Family Consensus toggle. |

### 1.4 Core Libraries & Python Tools (`lib/`, `tools/`)
- **Keep & Upgrade:** `lib/engine.js`, `lib/piping/pcf-parser.mjs`, `lib/piping/pdf-vector-extractor.mjs`, `lib/piping/raster-geometry.mjs`, `lib/piping/rapidocr-client.mjs`, `lib/piping/rapidocr-sheet-parser.mjs`, `lib/piping/solver-3d-irls.mjs`, `lib/piping/bom-reconciliation.mjs`, `lib/piping/title-block-redactor.mjs`, `lib/piping/hybrid-orchestrator.mjs`, `lib/piping/scene-3d-builder.mjs`, `lib/piping/exporters-3d.mjs`, `lib/llm/iran-router.mjs`, `lib/db/repos/ai-routing.mjs`, `lib/client/pdf.mjs`, `lib/client/image-prep.mjs`, `lib/client/upload.mjs`, `tools/iso-rapidocr.py`, `tools/redact-title-block.py`.
- **Empirical Inspection of Real Multi-Page A3 Sample (`docs/AISPC-10-DE-930-PI-ISO-0001-REV A0 .pdf`, 2.7 MB, 17 pages):**
  - `P1` (`216×279 mm`, 64 text items, 107 ops): `"ISOMETRIC DRAWINGS FOR UNDERGROUND COOLING WATER UNIT"` → **`COVER`**
  - `P2` (`210×297 mm`, 301 text items, 467 ops): Revision history matrix (`A0 A1 B0 x x ...`) → **`INDEX`**
  - `P3` (`297×420 mm`, 318 text items, 502 ops): `"ITEM NO. LINE SIZE FLUID AREA NO. PIPING CLASS ... ISOMETRIC SHEET NO."` → **`INDEX` / `MTO_SUMMARY`**
  - `P4–P17` (`420×297 mm` Landscape A3, **0 `textItems`, 0 `annotations`, 13,003 `constructPath` + 11,770 `beginMarkedContentProps` ≈ 36,500–40,200 ops/page**): Real **`ISOMETRIC_SHEET`** pages with exploded AutoCAD `.SHX` stroke paths!
  - **Architectural Consequence:** A3 Triage must inspect BOTH `textItems` keywords/dimensions AND vector operator density (`constructPath` count + landscape A3 aspect `~1.414`). For `.SHX`-only CAD sheets (`textItems === 0`, `constructPath > 2000`), server-side `pdf-vector-extractor.mjs` + `.SHX` cluster RapidOCR ONNX + SoM anchor synthesis (`J1..Jn`) supplies the grounded geometry anchors that Stage 2 relies on!

---

## 2. Explicit Deletion & Consolidation Manifest (Zero Broken External Callers)

| # | Item to Delete / Remove | Exact Path / Lines | Verified Callers Outside Piping | Action & Proof of Zero Regression |
| :--- | :--- | :--- | :--- | :--- |
| **D1** | Duplicate piping navbar component & CSS | `components/piping/PipingShellHeader.jsx` (118L); `.piping-station-tab*` in `app/design.css` | `app/ndt-joints/page.jsx` (QC piping station) + `db/test/upload-hotfix-and-dossier-key.mjs` test #4 | Delete file & CSS; remove import from `overview`, `piping`, `execution`, `welding`, `ndt-joints`; add `/ndt-joints` tab to `lib/platform/navigation.mjs` `piping` section (`Shell.jsx` `<SectionTabs>` is now the ONE navbar); render compact single-line active-profile status pill inside `/piping` page header linking to `/project#piping-ai`; update `upload-hotfix-and-dossier-key.mjs` test #4. |
| **D2** | Unused legacy inline API-key accordion | `components/LlmEndpoints.jsx` (97L) | **0** runtime callers (only negative check in `db/test/extract-project-router.mjs`) | Delete file. `extract-project-router.mjs` negative check still passes. *(Non-piping `app/api/llm-endpoints/route.js` stays untouched because `lib/agents/orchestrator.mjs` & `db/test/llm-endpoints.mjs` depend on it.)* |
| **D3** | Duplicate AI routing panel & duplicate API route | `components/piping/HybridRoutingPanel.jsx` (199L); `app/api/piping/ai-routing/route.js` (138L) | `app/admin/page.jsx` (line 477 only) + `lib/platform/tile-apis.mjs` (generated) | Delete both files; remove from `PcfImportPanel.jsx`; replace `app/admin/page.jsx` usage with a lightweight read-only `AiEfficiencyCard` backed by `GET /api/settings/piping-ai` + link to `/project#piping-ai`; run `npm run tiles:map`. |
| **D4** | Dead legacy 2D/3D viewers & `SHEET_MARKUP` dead branch | `components/Viewer3D.jsx` (270L); `components/WeldMap2D.jsx` (224L); `SHEET_MARKUP` const & `else` branch in `app/piping/page.jsx` | **0** callers outside `app/piping/page.jsx` | Delete both files and dead `else` branch (~130L in `app/piping/page.jsx`). `Iso3DViewer.jsx` + `SheetMarkup.jsx` are the sole synchronized 2D/3D visualizers. |
| **D5** | Dead unused component | `components/SessionBar.jsx` (33L) | **0** code callers (only doc note in `lib/review/README.md`) | Delete file. |
| **D6** | Obsolete side-channel OCR review routes & pass | `app/api/iso-local-review/route.js` (28L); `lib/llm/iso-local-review.mjs` (38L); `lib/llm/ocr-cloud-review.mjs` (20L); `ocr_review` pass in `app/api/extract/route.js` | **0** non-piping callers (tests: `db/test/llm.mjs`, `test/iso-local-review.test.mjs`, `test/ocr-cloud-review.test.mjs`, `lib/platform/areas.mjs`) | Delete all 3 files + `ocr_review` branch in `/api/extract` + `reviewLocalOcr`/`reviewCloudOcr` UI in `/piping`; remove `/api/iso-local-review` from `lib/platform/areas.mjs`; remove obsolete test files & update `db/test/llm.mjs` + `package.json` `db:test` + `npm run tiles:map`. |
| **D7** | Legacy blind `3×3` / `2×2` numeric grid tiler | Numeric grid branch of `tiles()` in `lib/client/image-prep.mjs` (lines 147–187) | **0** runtime callers (`db/test/pdf.mjs` only) | Delete numeric `3×3`/`2×2` grid branch; export strictly semantic high-res A3 cropper (`computeSemanticCropDefs`, `prepareSource`, `overlaySomAnchors`); update `db/test/pdf.mjs`. |
| **D8** | Ungrounded parallel `meta`/`nodes` fan-out & legacy piping provider fallback | `META_PROMPT`, `NODES_PROMPT`, `REPAIR_PROMPT`, `passes: [...]` fan-out (lines 1363–1401), legacy `createLlmRouter` piping branch (lines 838–928) in `app/api/extract/route.js`; `callPass()`/`repair()` in `app/piping/page.jsx` | `components/EquipmentBar.jsx` calls `/api/extract` with `pass: "equipment"` ONLY | Delete ungrounded piping passes & parallel `meta/nodes` fan-out; keep `pass: "equipment"` cleanly routed via `iran-router.mjs` (with fallback only for non-piping explicit `equipment` tests); update `db/test/llm.mjs` & `db/test/upload-hotfix-and-dossier-key.mjs`. |
| **D9** | Legacy Demo button & Manual Raw-JSON bypass in `/piping` | `loadDemo()`, `manualEntry()`, raw JSON `<textarea>` tab (`tab === "json"` in `app/piping/page.jsx` & `TabNav.jsx`) | **0** runtime callers (`lib/demo.js` itself is **KEPT** because 44 `db/test/*` & seed files import it) | Remove `loadDemo`, `manualEntry`, and raw JSON editor tab from `/piping` and `TabNav.jsx`; all review edits go strictly through `FormDialog` (`MarkForm`, `BomForm`, `CutForm`) or sheet right-click menu per `CLAUDE.md`. |
| **D10** | Orphaned i18n keys | `lib/i18n/sections/wave4.mjs`: `w4.v3d.explode`, `w4.v3d.reset`, `w4.wb.qcTabNdt`, plus `w4.wb.step1..step6` and `w4.ai.*` keys exclusive to deleted `HybridRoutingPanel`/`PipingShellHeader` | Verified via full-repo grep (`lib/i18n/sections/piping.mjs` dynamic `pi.*` keys are **ACTIVE** and preserved!) | Prune strictly confirmed dead keys in `wave4.mjs` and add trilingual (`fa/en/ar`) keys for A3 Triage, Staging Gate, SoM/IRLS badges, and Supervisory Review actions. |

> [!NOTE]
> **Hard Preservation Rules Honored:**
> - **ZERO** historical `db/migrations/*.sql` files (`001..175`) will be deleted or edited.
> - **ZERO** golden evaluation cases in `eval/` will be deleted or weakened (`npm run eval:check` must stay `96/96 GATE PASSED`).
> - `lib/demo.js` stays untouched for the 44 existing test/seed suites.
> - `app/api/llm-endpoints/route.js` & `lib/db/repos/llm-endpoints.mjs` stay untouched for non-piping `lib/agents/orchestrator.mjs`.

---

## 3. Unified Quality-First Grounded Hybrid Pipeline Design

### 3.1 Single Orchestrator & Two Clear Engineering Tracks (+ Scoped Balloon Sub-Mode)
In `/piping` (`components/piping/PipingIntakeWorkbench.jsx`), replace the fragmented 3-card clutter + legacy model pickers with:
1. **Compact Single-Line Active Profile Status Pill** in the `/piping` page header:
   `IPS_NACE · AI: AvalAI Hybrid (Stage1: gemini-4-hydrogen / Stage2: gpt-6.2-sol) · OCR: RapidOCR ONNX` + `[تنظیمات پایپینگ و AI → /project#piping-ai]`.
2. **Track A — Native CAD (`Tier 0: PCF / IDF`)**: 100% deterministic import (`SKEY`, `-55 WS/WF/WO`, `FABRICATION-ITEM`, `UCI`, revision delta & rework alarms) via `lib/piping/pcf-parser.mjs` + `lib/engine.js`. Supports previewing in Supervisory Review or direct deterministic commit.
3. **Track B — Quality-First Grounded AI (`Multi-Page A3 PDF / Scanned Sheet`)**:
   - **Sub-mode toggle (clearly scoped):** *"این نقشه شماره جوش چاپ‌شده پیمانکار دارد (خوانش سریع بالون محلی RapidOCR بدون توکن)"* — routes to Track B2 (`/api/read-local`) and opens directly in **Staging Review** (never writes straight to production DB!). If zero printed balloons are found, shows a 1-click switch to Track B Grounded AI.
   - **Multi-Page A3 Triage (`lib/client/a3-triage.mjs` + upgraded `components/PdfSheetPicker.jsx`)**:
     - Runs client-side via `pdfjs-dist` on every page of a multi-page package (e.g., `AISPC-10-DE-930-PI-ISO-0001-REV A0 .pdf`, 17 pages):
     - Classifies each page deterministically into:
       - `COVER` (cover keywords: `CONTRACT NO`, `ISSUED FOR`, `OWNER/MC`, low op density `< 600`, portrait)
       - `INDEX` (index/revision keywords: `ISOMETRIC SHEET NO`, `ISO LIST`, `REV. A0 A1 B0`, table text density)
       - `MTO_SUMMARY` (summary MTO keywords: `MATERIAL TAKE OFF`, `BILL OF MATERIAL SUMMARY`, `TOTAL QUANTITY` without pipe centerline ops)
       - `ISOMETRIC_SHEET` (landscape A3/A2/A1 aspect `w/h >= 1.15` OR high CAD vector density `constructPath >= 800` OR drawing graphics ink density)
     - **Pre-selects ONLY `ISOMETRIC_SHEET` pages** (`P4–P17` on the AISPC package!), showing clear color-coded badges (`COVER`, `INDEX`, `MTO_SUMMARY`, `ISOMETRIC_SHEET`) with a filter toggle (`نمایش فقط برگ‌های ایزومتریک (۱۴)` / `همه صفحات (۱۷)`).
   - **Deterministic Pre-Grounding + Set-of-Mark (SoM) Anchoring (`lib/piping/som-grounding.mjs` + `lib/client/image-prep.mjs`)**:
     - Client uploads ONE single binary `multipart/form-data` payload: extracted 1-page PDF (when `<= 1.2 MB` for Tier 1 vector extraction) + crisp high-res semantic A3 crops (PNG or JPEG Q=92 up to 2800 px, ZERO 3×3 grid, ZERO `< 100 KB` compression):
       - `DRAWING_AREA` (left/center geometry; max 2 overlapping halves if `W >= 3400 px`)
       - `BOM_AREA` (`x: 58%..100%, y: 0%..82%`) + `BOM_AREA_UPPER_RIGHT` (`x: 62%..100%, y: 0%..45%`)
       - `TITLE_BLOCK_STRIP` (`x: 0%..100%, y: 76%..100%`, split into overlapping `BOTTOM-LEFT`/`BOTTOM-RIGHT` on wide A3; **logo-only redaction** on `BOTTOM-RIGHT` & `FULL_SHEET` only)
       - `vectorTextHints` (`text + normalized (x, y)` from `PDF.js`)
     - Server pre-grounding before Stage 1/2:
       1. Runs `extractVectorPdf` (`pdfjs-dist` `getOperatorList`, CTM `25.4/72` mm, `fillIsWhite`, circle fitting, `PDFSHX` + `.SHX` stroke clusters) on the 1-page PDF if present.
       2. Runs `RapidOCR ONNX` (`OMP_NUM_THREADS=2`, `OPENBLAS_NUM_THREADS=2`, `Apache 2.0`, targeting `PP-OCRv5/v6`) on raster / `.SHX` cluster regions + `raster-geometry.mjs` (LSD/skeleton centerlines & Type-1/Type-2 dimension disambiguation) to enrich `vectorTextHints` when `textItems === 0` (exact case of AISPC `P4–P17`!).
       3. Detects candidate pipe junctions/fittings/circles from Tier 1/2 geometry and synthesizes **Set-of-Mark (SoM) anchor tags `J1, J2, ...`** (`{ anchorId, xNorm, yNorm, kindHint, source }`) stamped cleanly onto a high-res `DRAWING_AREA` overlay via `tools/som-overlay.py` (Pillow, MIT/HPND) for Stage 2 grounding!
   - **Stage 1 Prompt (`stage1_bom` — BOM + Title Block Lock)**:
     - Model: Stage 1 route (`gemini-4-hydrogen` default; omits `temperature`/`top_p`/`top_k` on Google Hydrogen routes; `reasoning_effort: "low"` or `enable_thinking: false` on Qwen; `max_tokens: 4096`).
     - Inputs: `BOM_AREA`, `BOM_AREA_UPPER_RIGHT`, `TITLE_BLOCK_STRIP`, `vectorTextHints` (+ RapidOCR BOM hints).
     - Strict AvalAI-compatible JSON Schema (`additionalProperties: false`, flat root, no root `anyOf`/`allOf`/`if-then-else`) + server-side **Zod** validation (`lib/piping/extraction-schemas.mjs`).
     - Extracts `FABRICATION` / `ERECTION` BOM (`itemNo`, `category`, `nps`, `nps2`, `endType`, `materialFamily: METALLIC | GRE_GRP | HDPE`, `qty`, `lengthMeters`) + Title Block technical metadata; returns explicit `null` + `uncertaintyReason` for illegible fields.
   - **Stage 2 Prompt (`stage2_geometry` — SoM + ICMAP Legend Topology & Weld Mapping)**:
     - Model: Stage 2 primary (`gpt-6.2-sol` or `claude-sonnet-5-6` on Tier 2+); `detail: "high"`, `stream: true`, `reasoning_effort: "medium"`, `max_tokens: 12288`.
     - Inputs: SoM-annotated `DRAWING_AREA` crop(s), optional 1-shot annotated project symbol legend (`ICMAP` pattern from `ai_routing_profile.symbol_legend_uri`), locked Stage 1 BOM JSON, `somAnchors` table, and `vectorTextHints`.
     - Strict AvalAI-compatible JSON Schema + mandatory server-side **Zod** validation requiring every joint/fitting to cite: `anchorId`, `bomItemNoA`, `bomItemNoB`, `weldCategory` (`SW|FW|FFW|FLANGED|THREADED|BONDED|FUSED`), `fittingToFitting`, normalized `evidenceBox [ymin, xmin, ymax, xmax]` (0–1000), and `confidence (0..1)`.
   - **Stage 3 Deterministic Judge + Auto-Repair + Optional Dual-Family Consensus**:
     - Runs `lib/engine.js` (`buildModel`) + `Cauchy IRLS` (`c = 5 mm`, `lib/piping/solver-3d-irls.mjs`) + 4-Gate Reconciliation (`lib/piping/bom-reconciliation.mjs`):
       1. BOM fitting count & `bomItemNo` match
       2. Cut pipe length vs BOM / `CUT PIPE LENGTH`
       3. 3D closure `(ΔE, ΔN, ΔEL)` + Cauchy IRLS residual localization + Rolling Offset / Slope / Continuation
       4. ASME B31.3 / B16.9 / IPS-C-PI-240/290 & non-metallic GRE/HDPE rules
     - On any gate failure: up to **2 targeted repair rounds** with ONLY the exact mathematical discrepancy + zoomed ROI crop (via Pillow crop around failing `evidenceBox` / IRLS outlier edge). Round 2 (or sheets with low-confidence joints `< 0.75` or `enable_dual_consensus`) automatically escalates to **`claude-opus-5-6`** (or `gemini-4-carbon`), merging disagreements into `HIGH / MEDIUM / MISS` badges for the Supervisory Engineer!
     - Streams live SSE events (`triage`, `preground_done`, `stage1_start`, `stage1_done`, `stage2_start`, `stage2_done`, `reconcile_done`, `repair_round_1`, `repair_round_2`, `consensus_done`, `staged_saved`, `heartbeat` every 10s, `final_result`) with `X-Accel-Buffering: no`.
     - Automatically persists the completed extraction into `piping_extraction_staging` (`status = 'STAGING_DRAFT'`) and returns `stagingId` + `version` — **NEVER touches production `weld`/`spool`/`bom_allocation` tables!**

---

## 4. Late-2026 Router Defaults & AvalAI Resilience (`lib/llm/iran-router.mjs`)

1. **Verified Late-2026 Model Defaults** (synced across Migration `176`, `lib/db/repos/ai-routing.mjs`, `lib/llm/iran-router.mjs`, `app/api/models/route.js`, `PipingAiSettingsPanel.jsx`, `.env.example`, `README.md`):
   - **AvalAI Online Profile**:
     - Stage 1 (BOM + Title Block): `gemini-4-hydrogen`
     - Stage 2 (SoM Geometry & Weld Mapping): `gpt-6.2-sol` (or `claude-sonnet-5-6` on Tier 2+)
     - Stage 3/4 (Escalation / Dual-Family Consensus): `claude-opus-5-6` (alternative: `gemini-4-carbon`)
   - **Air-Gapped Local `vLLM` Profile**:
     - High-Accuracy Primary: `Qwen/Qwen3-VL-32B-Instruct`
     - Compact 24 GB GPU Secondary: `Qwen/Qwen3-VL-8B-Instruct`
2. **Protocol Compliance & Resilience Hardening in `lib/llm/iran-router.mjs`**:
   - **Google Hydrogen Route Compliance**: When `model` matches `/^gemini-4-hydrogen/i`, automatically omit `temperature`, `top_p`, and `top_k` from the request body (Hydrogen routes reject sampling overrides).
   - **Alibaba/Qwen `enable_thinking` Streaming Compliance**: On Qwen models (`/^qwen/i`), pass `extra_body` / top-level `enable_thinking: false` for Stage 1 (`low`/`none` reasoning) and `enable_thinking: true` ONLY when `stream: true` on Stage 2/3, stripping `<think>...</think>` or `reasoning_content` cleanly from SSE chunks.
   - **Zero Data Retention**: Send `store: false` on OpenAI/AvalAI requests (auto-stripped on 400/422 if an upstream gateway rejects `store`).
   - **Internal SSE Streaming**: `stream: true` default, `90s` per-chunk idle timeout, `240–300s` total ceiling, explicit handling of `refusal`, `incomplete`, `response.failed`, and inline `error` SSE frames before JSON parsing.
   - **Rate-Limit Pacing + Tier-1 Advisory**: Honor `x-ratelimit-remaining-requests` + `retry-after` with exponential backoff + jitter on 429; if `claude-opus-5-6` / `claude-sonnet-5-6` returns 429 with `x-ratelimit-limit-requests <= 2`, attach a non-blocking `rateLimitAdvisory` banner recommending a $10 AvalAI Tier 2 upgrade.
   - **Circuit Breaker**: Trips ONLY on consecutive transport/5xx errors (`circuit_breaker_threshold`, default 3) or monthly USD budget cap — NEVER trips on a single slow `MAX_ACCURACY` reasoning timeout; recovers via `HALF_OPEN → CLOSED` after cooldown.

---

## 5. Additive Database Migration (`db/migrations/176_piping_staging_hitl_and_late2026_defaults.sql`)

Strictly additive & idempotent — zero modifications to migrations `001..175`:

1. **Extend `ai_routing_profile` with Late-2026 Stage Model Columns & ICMAP/Consensus Settings**:
   - `avalai_model_stage1 text NOT NULL DEFAULT 'gemini-4-hydrogen'`
   - `avalai_model_stage2 text NOT NULL DEFAULT 'gpt-6.2-sol'`
   - `avalai_model_stage3_escalation text NOT NULL DEFAULT 'claude-opus-5-6'`
   - `symbol_legend_uri text` (optional project-level 1-shot ICMAP symbol legend)
   - `enable_dual_consensus boolean NOT NULL DEFAULT false`
   - Update column `DEFAULT`s on `avalai_model_t3` → `'gpt-6.2-sol'`, `avalai_model_t4_secondary` → `'claude-opus-5-6'`, `vllm_model_t3` → `'Qwen/Qwen3-VL-32B-Instruct'`, `vllm_model_t4` → `'Qwen/Qwen3-VL-8B-Instruct'`, `request_timeout_sec` → `240` (without forcibly overwriting existing customized project rows unless still on legacy defaults — see Open Question Q1).
2. **New Table `piping_extraction_staging`** (Mandatory HITL Staging Gate):
   - Columns: `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`, `project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE`, `contract_id uuid REFERENCES contract(id) ON DELETE SET NULL`, `document_id uuid REFERENCES document(id) ON DELETE SET NULL`, `doc_no text`, `revision text`, `sheet_no text NOT NULL DEFAULT '1/1'`, `source_track text NOT NULL CHECK (source_track IN ('NATIVE_PCF', 'GROUNDED_AI', 'LOCAL_BALLOON_OCR'))`, `status text NOT NULL DEFAULT 'STAGING_DRAFT' CHECK (status IN ('STAGING_DRAFT', 'IN_REVIEW', 'PROMOTED', 'REJECTED'))`, `version integer NOT NULL DEFAULT 1 CHECK (version >= 1)`, `payload jsonb NOT NULL`, `som_anchors jsonb NOT NULL DEFAULT '[]'::jsonb`, `reconciliation_report jsonb NOT NULL DEFAULT '{}'::jsonb`, `irls_report jsonb NOT NULL DEFAULT '{}'::jsonb`, `extraction_meta jsonb NOT NULL DEFAULT '{}'::jsonb`, `promoted_run_id uuid REFERENCES extraction_run(id) ON DELETE SET NULL`, `promoted_by uuid REFERENCES app_user(id) ON DELETE SET NULL`, `promoted_at timestamptz`, `attestation_sha256 text`, `attestation_sig text`, `attestation_code text`, `created_by uuid REFERENCES app_user(id) ON DELETE SET NULL`, `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at timestamptz NOT NULL DEFAULT now()`.
   - Indexes: `(project_id, status, updated_at DESC)`, `(project_id, contract_id) WHERE contract_id IS NOT NULL`, `(project_id, doc_no, sheet_no)`.
   - Trigger `trg_piping_staging_promoted_immutable` (`BEFORE UPDATE OR DELETE`): refuses any modification or deletion once `status = 'PROMOTED'`.
3. **New Table `piping_staging_edit_audit`** (Append-Only Engineer Field Edit Log):
   - Columns: `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`, `project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE`, `contract_id uuid REFERENCES contract(id) ON DELETE SET NULL`, `staging_id uuid NOT NULL REFERENCES piping_extraction_staging(id) ON DELETE CASCADE`, `path text NOT NULL`, `field text NOT NULL`, `kind text NOT NULL CHECK (kind IN ('changed', 'added', 'removed'))`, `before_value jsonb`, `after_value jsonb`, `reason text`, `edited_by uuid REFERENCES app_user(id) ON DELETE SET NULL`, `edited_at timestamptz NOT NULL DEFAULT now()`.
   - Trigger `trg_piping_staging_edit_audit_immutable` (`BEFORE UPDATE OR DELETE` → `audit_row_immutable()`).
4. **PG16 Security & Reporting View**:
   - `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` on both new tables.
   - `project_isolation` policy + `AS RESTRICTIVE contract_isolation` policy on both tables.
   - `REVOKE UPDATE, DELETE, TRUNCATE ON piping_staging_edit_audit FROM app_rw;` + `GRANT SELECT, INSERT ON piping_staging_edit_audit TO app_rw;`.
   - `GRANT SELECT, INSERT, UPDATE ON piping_extraction_staging TO app_rw;` + `GRANT SELECT ON ... TO app_report;`.
   - `CREATE OR REPLACE VIEW reporting.v_piping_staging_queue WITH (security_invoker = true)` + `GRANT SELECT TO app_rw, app_report`.

---

## 6. Mandatory Supervisory Engineer Review Workbench (`/piping`)

1. **Staging API Surface (`app/api/piping/staging/`)**:
   - `GET /api/piping/staging?projectId=...` — list `STAGING_DRAFT` / `IN_REVIEW` / `PROMOTED` staging sheets (worst reconciliation gate failures first).
   - `POST /api/piping/staging` — create staging record (also invoked automatically at end of `/api/extract` and `/api/read-local` when `autoStage: true` or via explicit "ذخیره در صف پیش‌نویس").
   - `GET /api/piping/staging/[id]?projectId=...` — load full staging sheet, SoM anchors, 4-gate Reconciliation Report, IRLS residuals, edit log, and live Revision Delta preview against latest production `extraction_run`.
   - `PATCH /api/piping/staging/[id]` — apply form-driven edits (`MarkForm`, `BomForm`, `CutForm`, or sheet right-click move/add/delete) with optimistic `version` check (`409 STALE_STAGING`), append field diffs to `piping_staging_edit_audit`, and recompute all 4 deterministic gates + Cauchy IRLS live on the server!
   - `POST /api/piping/staging/[id]/promote` — **Atomic Promotion Action (`Approve & Commit to Production DB`)**:
     - RBAC-gated strictly to `ACTIONS.APPROVE_REGISTER`.
     - Single short PG transaction: `SELECT ... FOR UPDATE`, optimistic `version` check, `assertStagingPromotionAllowed()` guard (verifies zero engine errors, required `docNo` + `revision`, and 4-gate readiness — rolls back with `422` if blocked), `approvedRunFor` duplicate-revision guard (`409`), creates `extraction_run` + calls `persistRegister()` (writes `spool`, `spool_material`, `weld`, `bom`, `bom_allocation`, `iso_equipment` with `weld_uid` carry-over), copies `piping_staging_edit_audit` → `extraction_edit` (`edit-hotspots`), signs `Ed25519` SHA-256 attestation, sets `extraction_run.status = 'approved'` (triggering `extraction_run_lock`), marks staging `PROMOTED`, and inserts `iso.staging.promoted` into `domain_outbox` for `tools/worker.mjs`.
2. **Synchronized Workbench UI (`components/piping/SupervisoryReviewWorkbench.jsx`)**:
   - **Left/Top Stage:** Synchronized **2D Sheet Overlay (`SheetMarkup` upgraded with clickable SoM `J1..Jn` markers, `HIGH / MEDIUM / MISS` badges, and IRLS residual error callouts)** beside **3D Digital Twin (`Iso3DViewer`, `<= 100 draw calls`)** with one-click `PCF / GLB (Meshopt) / IFC 4.3 / Cut List` exports. Clicking a weld/anchor in 2D highlights it in 3D and focuses its row in the display-only table, and vice versa.
   - **Live 4-Gate Reconciliation Scorecard (`components/piping/ReconciliationScorecard.jsx`)**: Real-time green/yellow/red gate statuses + per-item BOM ↔ Graph table + Cauchy IRLS max residual mm + Auto-Repair history.
   - **Display-Only Tables + `FormDialog` Editing (strictly per `CLAUDE.md`)**: Tabs for `Welds` (`MarkTables` + `MarkForm`), `BOM` (`BomTable` + `BomForm`), `Spools & Cut List` (`CutList` + `CutForm`), `Revision Delta` (diff vs previous approved revision + Rework Alarms), `IFC Gate` (`IfcGateAndStandardsPanel`), and `Truth Check` (`TruthBar`). **Zero inline cell editing, zero raw JSON `<textarea>`.**
   - **Supervisory Approval Bar**: Displays current `STAGING_DRAFT` / `IN_REVIEW` version badge, edit count, and RBAC-gated **`تأیید مهندس ناظر و ثبت قطعی در دیتابیس تولید (Approve & Commit)`** button with confirmation dialog + `Ed25519` verification code display upon promotion.

---

## 7. Open Edge-Case Questions (Please Confirm Before Phase 2)

1. **Q1 — Existing Live Project Model Migration:** On the live production DB (`epc_live`), `ai_routing_profile` currently has `avalai_model_t3 = 'gemini-2.5-flash'` and `avalai_model_t4_secondary = 'gpt-4.1-mini'`. Should Migration `176` automatically upgrade rows still holding those exact legacy defaults to the new late-2026 defaults (`Stage 1 = gemini-4-hydrogen`, `Stage 2 = gpt-6.2-sol`, `Stage 3/4 = claude-opus-5-6`, `vLLM = Qwen/Qwen3-VL-32B-Instruct`), OR keep existing project rows untouched and apply the new defaults only to newly created projects (and via a 1-click "Reset to Late-2026 Defaults" button in `/project#piping-ai`)? *(Recommended: auto-migrate ONLY rows still on the old hardcoded defaults `gemini-2.5-flash`/`gpt-4.1-mini`/`gemini-2.5-pro`/`claude-sonnet-4-5`, while preserving any custom user-entered model names.)*
2. **Q2 — Supervisory Override on Minor Gate Warnings:** During `POST /api/piping/staging/[id]/promote`, engine geometry errors, missing `docNo`/`rev`, or zero welds must ALWAYS hard-block promotion (`422`). What about a minor BOM length tolerance warning (e.g., `+3.5%` pipe MTO rounding excess on a multi-sheet line)? Should promotion hard-block unless `mtoCoversWholeLine = true` / gate passes, OR allow a Supervisory Engineer to promote with a mandatory written `overrideJustification` logged in the immutable `piping_staging_edit_audit` + `Ed25519` attestation payload? *(Recommended: hard-block all engine errors & missing fitting mismatches; allow documented supervisory override ONLY for MTO pipe-length rounding warnings with mandatory written justification.)*
3. **Q3 — Legacy `POST /api/runs` Guard Scope:** Several existing platform tests (`db/test/api.mjs`, `db/test/review.mjs`, `db/test/revisions.mjs`, `db/test/run-atomic.mjs`, etc.) test `POST /api/runs` directly for low-level `extraction_run` persistence. Our plan keeps `POST /api/runs` working for those legacy/integration callers while enforcing that `/piping` UI and `/api/extract` / `/api/read-local` NEVER call `POST /api/runs` and ALWAYS go through `piping_extraction_staging` → `POST /api/piping/staging/[id]/promote`. Confirm this boundary is acceptable so all 165 existing platform DB suites remain 100% green without breaking non-piping contracts.
4. **Q4 — `zod` Dependency:** `zod` is not yet installed in `package.json`. Confirm installing `zod` (MIT license, zero transitive dependencies, `< 1 MB` on disk) for mandatory server-side Stage 1 & Stage 2 response validation.
