# Wave 4 — ممیزی سطح کد و طرح معماری ترکیبی ۵ سطحی، روتر دوحالته ایران و موتور سه‌بعدی WebGPU

- **تاریخ ممیزی:** 2026-12-30
- **نقطه شروع مخزن:** `master` @ `d242ada` (میگریشن نهایی: `171_nonmetallic_piping_qc.sql`، ۱۵۵ سوئیت `db:test`، ۹۳/۹۳ `eval:check`)
- **وضعیت زیرساخت:** PostgreSQL 16 (`epc_live`)، سرویس‌های `epc-live.service` و `epc-live-worker.service` هر دو `active`، فضای آزاد دیسک `17GB` روی `/` (بالای گیت سخت `10GB`).

---

## ۱. یافته‌های ممیزی سطح کد (Zero Duplication & License Audit)

| ماژول / مسیر فعلی | وضعیت واقعی در کد | شکاف / نکته ممیزی (مجوز و معماری) | اقدام در موج ۴ |
|---|---|---|---|
| `lib/piping/pcf-parser.mjs` | پارسر قطعی پایه `PCF` با پشتیبانی `END-POINT`، `SPOOL-IDENTIFIER` و `UCI` | فاقد دیکد کامل کلیدهای چهارحرفی استاندارد `SKEY` (`ELBW/TEBW/REBW/FLWN/VBFL/VBBW/...`)، تفکیک ساختاری اقلام `FABRICATION-ITEM` از نصب (`ERECTION`) و خوانش رکوردهای `-55` (`WS/WF/WO`) | ارتقا در **PR-4.1 (Tier 0)** بدون ایجاد پارسر موازی |
| `pdfjs-dist` (`^6.3.289`) | نصب‌شده در `node_modules/pdfjs-dist/legacy/build/pdf.mjs` (مجوز **Apache 2.0**) | تاکنون صرفاً برای رندر کلاینت و استخراج متن ساده استفاده شده؛ عملگرهای برداری (`getOperatorList` + `CTM`) و لایه `PDFSHX` استخراج نمی‌شوند | افزودن `lib/piping/pdf-vector-extractor.mjs` در **PR-4.1 (Tier 1)** |
| `tools/iso-read.py` و `tools/pid-ocr.py` | خواننده No-Model فعلی با OpenCV + `tesseract`؛ در `tools/pid-ocr.py` وابستگی قدیمی `pymupdf` (**AGPL-3.0**) دیده شد | در پشته تجاری جدید استفاده از `PyMuPDF (fitz)` و `Ultralytics YOLO` ممنوع است. روی VPS فعلی پکیج‌های سنگین Python نصب نیستند؛ نیاز به موتور هندسی LSD + Skeleton + Touchpoint و رپر سبک **RapidOCR ONNX CPU (Apache 2.0)** با فال‌بک شفاف و گزارش موتور فعال است | ساخت `lib/piping/raster-geometry.mjs` + `tools/iso-rapidocr.py` در **PR-4.2 (Tier 2)** (۱۰۰٪ Apache 2.0 / MIT) |
| `lib/engine.js` و `lib/piping/geometry-checks.mjs` | موتور قطعی مدل برش، `ASME B36.10M` (`lib/standards.js`)، چک گپ ساکت، فاصله جوش IPS-C-PI-240 و Rolling Offset پایه | فاقد بازسازی سه‌بعدی کامل `(E, N, EL)` از گراف دوبعدی ایزومتریک (`North Arrow`، `BOP/TOP → CL`، شیب `1:100`، `Continuation Stitching`) و فاقد حل‌کننده مقاوم **IRLS با تابع زیان کوشی (Cauchy Loss)** برای مکان‌یابی دقیق خطای OCR و چک پاکت حمل سه‌بعدی (`12×2.4×2.4 m`) | ساخت `lib/piping/solver-3d-irls.mjs` در **PR-4.3** |
| `lib/llm/` (`index.mjs`, `openai-compat.mjs`, `endpoints.mjs`, `iso-local-review.mjs`) | روتر ساده بر اساس `anthropic` / `gemini` / `openai-compatible` بدون Circuit Breaker، بدون AvalAI/vLLM دوحالته بومی، بدون کش ضمنی پیشوند، بدون `json_schema` با فال‌بک `json_object` و بدون سانسور خودکار تایتل‌بلاک سمت سرور | استفاده از `LiteLLM` ممنوع است؛ `OpenRouter` نباید مسیر اصلی باشد. باید روتر بومی Node.js دوحالته (`AvalAI` + `Air-Gapped Local vLLM` با `Qwen3-VL-8B/32B`)، سپر سانسور تایتل‌بلاک (`lib/piping/title-block-redactor.mjs`)، ارکستراسیون ۵ سطحی در `tools/worker.mjs` و میگریشن `172` (با RLS و Append-Only Audit) ساخته شود | ارتقای `lib/llm/` + `lib/piping/title-block-redactor.mjs` + `lib/piping/hybrid-orchestrator.mjs` + `db/migrations/172_hybrid_ai_routing_and_audit.sql` در **PR-4.4** |
| `components/Viewer3D.jsx` (`three@0.160.1`) | نمایشگر قدیمی `WebGLRenderer` با یک `Mesh` جداگانه برای هر قطعه و رینگ جوش (بدون `BatchedMesh`/`InstancedMesh`، بدون `BVH`، بدون `LOD`، بدون `WebGPURenderer`، بدون `frameloop="demand"` و بدون صادرات `PCF/GLB/IFC 4.3`) | در صحنه Test Pack / Subsystem باعث انفجار Draw Calls (>500) می‌شود و در `app/piping/page.jsx` پشت فلگ `SHEET_MARKUP = true` پنهان مانده بود | ارتقا به `components/piping/Iso3DViewer.jsx` کنار نمای 2D (با `WebGPURenderer` + فال‌بک خودکار `WebGL2`، `BatchedMesh`/`InstancedMesh`، `three-mesh-bvh`، `LOD` سه‌سطحی، بودجه `<= 100 draw calls`، رنگ‌آمیزی زنده مهندسی و `Clipping Plane`) + APIهای صادرات `PCF / GLB (Meshopt) / IFC 4.3 (CFIHOS 1.5)` در **PR-4.5** |

---

## ۲. نقشه میگریشن، ماژول‌ها و دروازه‌های راستی‌آزمایی

- **میگریشن جدید:** `db/migrations/172_hybrid_ai_routing_and_audit.sql`
  - `ai_routing_profile` (تنظیمات پروژه: `HYBRID_ONLINE_AVALAI` / `AIR_GAPPED_VLLM_ONLY`، سقف بودجه، سانسور تایتل‌بلاک، تلرانس `IRLS` و `flex` tier) — با `id uuid PRIMARY KEY DEFAULT gen_random_uuid()` و `project_id UNIQUE` و `ENABLE/FORCE RLS`.
  - `ai_extraction_audit` (Append-Only با تریگر `audit_row_immutable()`، `ENABLE/FORCE RLS`، `RESTRICTIVE contract_isolation` و ثبت `tier`, `provider`, `model`, `roi_count`, `redacted_sha256`, `input_tokens`, `output_tokens`, `cached_tokens`, `estimated_cost_usd`, `failover_reason`).
  - `reporting.v_ai_extraction_efficiency` با `security_invoker = true`.
- **گسترش `npm run db:test:pg`:** پوشش کامل RLS تحت نقش `app_rw` روی تمام جداول موج ۳ و ۴ (میگریشن‌های `167..172`).
- **گیت‌های سخت هر PR:**
  1. `npm run tiles:map`
  2. `npm run eval:check`
  3. `npm run db:test`
  4. `npm run db:test:pg` (PostgreSQL 16 واقعی)
  5. `NEXT_TELEMETRY_DISABLED=1 npm run build`

---

## ۳. ترتیب اجرای اتمی PRها
1. **PR-4.1 (`feat/pr-4.1-tier0-pcf-tier1-vector-pdf`):** تکمیل Tier 0 `PCF/IDF` (`SKEY`، `FABRICATION-ITEM`، `-55`) + Tier 1 `PDF.js Vector-First` (`CTM`، `Circle Fitting`، `PDFSHX` / `.SHX` clustering).
2. **PR-4.2 (`feat/pr-4.2-tier2-lsd-skeleton-rapidocr`):** ارتقای Tier 2 رستر (`LSD` + `Skeleton` + تفکیک ابعاد Type 1/2 + `Perspective Deskew` + رپر `RapidOCR ONNX Apache 2.0` + استخراج ساختاریافته BOM).
3. **PR-4.3 (`feat/pr-4.3-3d-solver-robust-irls`):** بازسازی سه‌بعدی `(E, N, EL)` (`North Arrow`, `BOP/TOP`, `Slope 1:100`, `Rolling Offset`, `Continuation Stitching`), حل‌کننده مقاوم `IRLS` کوشی + چک پاکت حمل سه‌بعدی + تست عددی ۴ قطعه‌ای خطای `2000 → 200 mm`.
4. **PR-4.4 (`feat/pr-4.4-iran-dual-router-redactor-orchestrator`):** میگریشن `172` + روتر بومی `AvalAI` / `Air-Gapped Local vLLM` با Circuit Breaker + سپر سانسور تایتل‌بلاک + ارکستراسیون ۵ سطحی در `tools/worker.mjs` + پنل‌های UI در `/piping` و `/admin` + تست RLS میگریشن‌های `167..172`.
5. **PR-4.5 (`feat/pr-4.5-webgpu-3d-viewer-exports`):** نمایشگر `Iso3DViewer.jsx` (`WebGPU + WebGL2`, `BatchedMesh`, `InstancedMesh`, `three-mesh-bvh`, `LOD`, `<= 100 draw calls`) + صادرات `PCF / GLB (Meshopt) / IFC 4.3` + تست E2E کامل موج ۴ و استقرار زنده.
