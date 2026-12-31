# ممیزی ریشه‌ای خط لوله استخراج ایزومتریک و طرح بازطراحی با اولویت حداکثر دقت مهندسی (P0)

**تاریخ ممیزی:** 2026-12-31  
**مبنای کد:** `master @ d7edd2b` (میگریشن نهایی `173`)  
**شاخه پیاده‌سازی:** `feat/high-accuracy-weld-mapping`

---

## ۱. پنج علت ریشه‌ای تاییدشده در کد فعلی

| # | علت ریشه‌ای | محل دقیق در کد فعلی | اثر مخرب روی دقت سرجوش‌گذاری |
| :--- | :--- | :--- | :--- |
| **۱** | **شبکه کور `3×3` و فشرده‌سازی مخرب زیر `100 KB/tile`** | `lib/client/image-prep.mjs:52-97` (`tiles()`، کیفیت `0.82→0.58`، ۱۰ کاشی = `831 KB` ≈ `83 KB` هر تصویر) | خطوط لوله، زانویی‌ها، ابعاد ریز و ردیف‌های BOM از وسط بریده می‌شوند؛ ارقام `3/8`، `6/8`، `1/7` و کدهای متریال تار و اشتباه خوانده می‌شوند. |
| **۲** | **دور ریختن متن برداری دقیق PDFهای CAD در مسیر `/api/extract`** | `lib/client/pdf.mjs:119-160` و `app/piping/page.jsx:575-590` | حتی وقتی PDF خروجی مستقیم CAD/SP3D/PDMS است و لایه متنی دقیق `(text, x, y)` دارد، فقط به بوم پیکسلی رندر می‌شود و اعداد برداری دور ریخته می‌شوند. |
| **۳** | **تنظیمات پیش‌فرض کم‌قدرت (مدل لایت، `reasoning_effort: low`، `maxTokens: 4000`، بدون `detail: "high"`) و سانسور بیش‌ازحد تایتل‌بلاک** | `lib/db/repos/ai-routing.mjs:16-45`، `lib/llm/iran-router.mjs:330-420`، `tools/redact-title-block.py:29-33` | مدل پیش‌فرض `gemini-2.5-flash` بدون `detail: "high"` و با سقف `4000` توکن روی نقشه‌های شلوغ JSON را وسط مسیر می‌برد؛ همچنین ماسک سیاه `28%×22%` پایین-راست بخش‌هایی از `Line No / Piping Class / Rev / CL LENGTH` را نیز می‌پوشاند. |
| **۴** | **پاس‌های کور موازی `meta` و `nodes` بدون قفل BOM-to-Graph و بدون حلقه Auto-Repair خودکار سمت سرور** | `app/api/extract/route.js:550-610`، `app/piping/page.jsx:390-480`، `lib/bom.js:65-148` | پاس `nodes` هیچ اطلاعی از جدول BOM ندارد؛ هر گره به `bomItemNo` قفل نمی‌شود؛ در خط غیرفلزی (`GRE/GRP/HDPE`) به اشتباه جوش فولادی `BW` تولید می‌شود؛ و اگر تعداد اتصالات یا متراژ لوله یا بسته‌شدن مختصات `ΔE/ΔN/ΔEL` نخواند، حلقه خوداصلاحی هدفمند سمت سرور اجرا نمی‌شود. |
| **۵** | **ابهام نقش `/api/read-local` و ضعف استخراج BOM برداری** | `app/piping/page.jsx:780-810`، `lib/piping/rapidocr-sheet-parser.mjs:140-260` | حالت «بدون مدل» برای کاربر طوری نمایش داده می‌شد که گویی روی نقشه‌های طراحی بدون شماره جوش هم سرجوش‌گذاری می‌کند؛ در حالی که `parseRapidOcrSheet` جدول BOM را همیشه `[]` برمی‌گرداند و بدون بالون چاپی فقط شماره‌های پراکنده می‌خواند. |

---

## ۲. طرح بازطراحی Quality-First (شاخه `feat/high-accuracy-weld-mapping`)

1. **برش معنایی باکیفیت (`lib/client/image-prep.mjs` + `lib/client/pdf.mjs`):**
   - حذف شبکه کور `3×3` و جایگزینی با **برش‌های معنایی باکیفیت (`JPEG 0.92` با رزولوشن بالا، بدون تار کردن ارقام ریز)**:
     - `DRAWING AREA` (۷۲٪ چپ و مرکز؛ برای نقشه‌های عریض ۲ نیمه با ۲۵٪ هم‌پوشانی، نه شبکه ۳×۳)
     - `BOM AREA` (ستون کامل سمت راست با رزولوشن بومی تیز)
     - `TITLE BLOCK + NOTES` (نوار پایین و یادداشت‌ها با سانسور **فقط لوگوی کارفرما/شماره قرارداد**، حفظ ۱۰۰٪ اطلاعات فنی)
     - همراه با `FULL SHEET` باکیفیت بالا برای حفظ پیوستگی کل مسیر.
   - استخراج سبک و دقیق `vectorTextHints` (`page.getTextContent()` با مختصات نرمال `x, y`) در مرورگر و ارسال آن همراه تصاویر در همان آپلود یکباره.

2. **پایپ‌لاین ۳ مرحله‌ای قفل‌شده به BOM در `/api/extract` (`quality_3stage`):**
   - **مرحله ۱ (`stage1_bom`):** استخراج ۱۰۰٪ دقیق Title Block + BOM کامل (`itemNo`, `category`, `nps`, `nps2`, `endType`, `materialClass`, `qty`, `stockCode`, `description`) با اتکا به `vectorTextHints` + برش BOM + تایتل‌بلاک و تشخیص خودکار خطوط غیرفلزی (`GRE/GRP/HDPE`).
   - **مرحله ۲ (`stage2_geometry`):** استخراج توپولوژی لوله با `detail: "high"` و `max_tokens >= 8192` در حالی که جدول BOM مرحله ۱ و `vectorTextHints` در پرامپت قفل شده‌اند (`bomItemNo` اجباری روی هر اتصال + علامت‌گذاری `fittingToFitting: true`).
   - **مرحله ۳ (`lib/piping/bom-reconciliation.mjs` + `lib/engine.js` + حلقه Auto-Repair تا ۲ دور):**
     - اجرای ۴ چک سخت قطعی (تطبیق تک‌تک آیتم‌های BOM با گراف، متراژ لوله/Cut List، بسته‌شدن مختصات `ΔE/ΔN/ΔEL` + `IRLS`، و `CL LENGTH`/نوع اتصال غیرفلزی).
     - اجرای خودکار تا ۲ دور اصلاح هدفمند سمت سرور با لیست دقیق مغایرت‌ها و تولید `reconciliationReport` شفاف برای نمایش ۵ ثانیه‌ای در UI.

3. **پروفایل پیش‌فرض `MAX_ACCURACY` (میگریشن `174`):**
   - ستون‌های `quality_profile` (`MAX_ACCURACY` / `BALANCED`), `vision_detail` (`high`), `max_output_tokens` (`8192`), `auto_repair_rounds` (`2`), `redact_logo_only` (`true`) و پشتیبانی از `reasoning_effort: "medium"` در `ai_routing_profile`، `lib/llm/iran-router.mjs` و `/project#piping-ai`.

4. **تفکیک صادقانه ۳ مسیر ورودی در `/piping` و ارتقای استخراج BOM برداری:**
   - مسیر ۱: **ورود CAD مستقیم (`Native PCF / IDF`) — دقت ۱۰۰٪، بدون AI**
   - مسیر ۲: **سرجوش‌گذاری هوشمند با حداکثر دقت (`Vector-Assisted Frontier AI + BOM Verification`)**
   - مسیر ۳: **خوانش سریع بالون‌های چاپ‌شده (`Local RapidOCR Marker Reader`) + استخراج BOM برداری** با هشدار شفاف و دکمه یک‌کلیکی انتقال به مسیر ۲ برای نقشه‌های بدون شماره جوش چاپی.
