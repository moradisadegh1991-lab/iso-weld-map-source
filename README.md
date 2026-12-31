# پلتفرم جامع Digital EPC پتروشیمی

پلتفرم یکپارچه، بدون کاغذ و مبتنی بر داده ساختاریافته (`Tag-Centric / CFIHOS 1.5`) برای مدیریت کامل چرخه عمر احداث مجتمع‌های پتروشیمی — از **انتخاب طراح و مهندسی پایه (Pre-EPC & FEED)**، **خرید و انبار MESC**، **مناقصه و قراردادهای EPC**، **مهندسی تفصیلی** و **ساخت، نصب، کیفیت و ایمنی** تا **پیش‌راه‌اندازی (MC/RFC/RFSU)** و **تحویل به بهره‌برداری و تعمیرات (O&M / CMMS)**.

گزارش ممیزی کامل مخزن و نقشه راه معماری: [`docs/redesign-audit/`](docs/redesign-audit/)

---

## اصول معماری (Non-Negotiable Architecture)

1. **تفکیک مطلق استخراج خام (AI / OCR) از موتورهای قطعی قواعد مهندسی:**
   - مدل‌های بینایی/زبانی و OCR محلی فقط داده خام استخراج می‌کنند (Title Block، BOM، هندسه ایزومتریک، P&ID، دیتاشیت).
   - تمامی محاسبات مهندسی، استانداردهای **ASME B16.9 / B36.10M / B31.3 / IX**، **ACI**، **IEC**، **ISA**، **ISO 14224**، کنترل رویژن، گیت‌های AWP، CPM/Blast Radius، قفل تأیید و فرمول‌های شرطی منحصراً توسط **موتورهای قطعی (`lib/`)** اجرا می‌شوند (بدون `eval()` و بدون سپردن حکم مهندسی به LLM).
2. **امنیت و یکپارچگی در سطح پایگاه داده (PostgreSQL 16):**
   - ایزولاسیون چندپروژه‌ای و چندقراردادی با **`ENABLE + FORCE ROW LEVEL SECURITY`** و سیاست‌های `RESTRICTIVE contract_isolation` (`app.project_id` و `app.contract_id`).
   - ۱۰۰٪ ویوهای گزارش‌دهی (`87/87` در اسکیمای `reporting`) با `security_invoker = true` و Materialized Viewهای پوششی (`v_mv_fact_weld`, `v_mv_spool_stage`, `v_mv_subsystem_readiness`).
   - تریگرهای پایگاه داده برای قفل نسخه‌های تأییدشده و جداول Audit غیرقابل تغییر (`Append-Only`).
   - امضای رمزنگاری‌شده **Ed25519** متصل به هش SHA-256 نسخه و کد اصالت‌سنجی QR (`lib/security/attestation.mjs`).
3. **پردازش غیرهم‌زمان و استقرار On-Premise:**
   - صف کار و الگوی Outbox مستقیم روی PostgreSQL (`domain_outbox` و `job_queue` با `FOR UPDATE SKIP LOCKED`، بدون نیاز به Redis) و پردازشگر پس‌زمینه مستقل (`tools/worker.mjs`).
   - جداسازی کامل **PGlite** (فقط توسعه و تست سریع CI) از **PostgreSQL 16 + PgBouncer + MinIO S3** در محیط تولید (گارد `assertProductionDatabaseConfig()` در `lib/server/db.mjs`).

---

## نقشه ماژول‌های پیاده‌سازی‌شده (۱۷۶ میگریشن تا شماره `176` · پلتفرم جامع Digital EPC)

| فاز چرخه عمر | ماژول‌ها و مسیرهای کلیدی |
|---|---|
| **۱. Pre-EPC & FEED** | ارزیابی صلاحیت (PQ)، مناقصات لیسانسور/طراح (ITB/TBE/CBE چندارزی در `/tenders`)، پورتال طراح و کنترل مدارک (`/documents/designer`, `/documents`)، استخراج P&ID و ایمپورت `DEXPI` (`/pid`). |
| **۲. خرید، تدارکات و انبار** | لیست وندور مجاز با گیت سخت روی PO (`AVL` در `/tenders`)، MR/RFQ/PO (`/procurement`)، مایلستون‌های Expediting/FAT/TPI (`162`)، انبار MESC، قرنطینه MIR/MTC، رزرو اتمی (`/warehouse`) و ردیابی کامل `Heat Number` تا سرجوش (`161`). |
| **۳. قراردادها و کنترل پروژه** | قراردادها، الحاقیه‌ها، ضمانت‌نامه‌ها، ادعاها (`/contracts`)، EPS/PMS/WBS/Activities/Planning/Progress (`/eps/*`)، ایمپورت MS Project XML و Primavera P6 `.xer` (`/api/eps/xer`)، EVM (`/controls`)، صورت‌وضعیت و کارکرد تأییدشده (`/work-approval`). |
| **۴. مهندسی تفصیلی و پایپینگ** | خط لوله یکپارچه **Quality-First Grounded Hybrid** (تریاژ چندصفحه‌ای A3، برداری PDF.js + RapidOCR ONNX + برچسب‌گذاری SoM `J1..Jn`، قفل BOM با `Zod`، حل‌کننده `Cauchy IRLS`، خوداصلاحی ۲ مرحله‌ای، روتر دوحالته `AvalAI` با مدل‌های ۲۰۲۶ `gemini-4-hydrogen` / `gpt-6.2-sol` / `claude-opus-5-6` و `Air-Gapped Local vLLM` با `Qwen3-VL-32B/8B`)، ایمپورت Native `PCF/IDF` (`/api/piping/pcf`)، **دروازه بازبینی و تأیید مهندس ناظر (HITL Staging Gate)** (`/api/piping/staging/**`) پیش از ثبت قطعی و قفل در دیتابیس تولید، دوقلوی سه‌بعدی `WebGPU` (`<= 100 draw calls`) + صادرات `PCF / GLB / IFC 4.3 / Cut List` (`/piping`) و دیسیپلین‌های سیویل، استراکچر، تجهیزات، رنگ و عایق، برق و ابزاردقیق. |
| **۵. ساخت، AWP، کیفیت و HSE** | **Smart Work Front (AWP/CWP/IWP)** با ماتریس ۷-گیت (`/workfront`)، جوشکاری ASME IX و NDT تدریجی B31.3 (`/piping/welding`, `/ndt-joints`)، ITP/NCR/Punch (`/inspection`, `/quality`)، ایمنی e-PTW/گاز/LOTO/SIMOPS (`/hse`)، کار میدانی آفلاین PWA+QR (`/field`). |
| **۶. گردش کار، فرم‌ساز و هوش پیش‌بینانه** | موتور گردش کار چندمرحله‌ای، فرم‌ساز پویا با فیلدهای شرطی قطعی (`lib/forms/conditional-engine.mjs`)، شماره‌گذاری درختی خودکار (`/project`)، بازیابی ۲۴ ساعته درخواست‌ها (`/desk`)، گزارش روزانه قراردادی (`/contract-reports`)، کنترل‌تاور ۹ ایجنت با HITL (`/agents`)، گراف واحد DAG + Blast Radius → RFSU + Material Swap (`/api/intelligence`). |
| **۷. پیش‌راه‌اندازی، تحویل و O&M** | سیستم‌بندی (`/subsystems`)، Test Pack و Preservation (`/precom`)، گواهی‌های MC/RFC/RFSU (`/completions`)، کتابچه نهایی کیفیت مهروموم‌شده با Ed25519 و QR (`/api/dossier`, `/verify/[code]`)، استاندارد `CFIHOS 1.5` و ماژول O&M/WO/TAR/RBI + آداپتور SAP PM/Maximo (`/maintenance`). |

---

## اجرا در محیط توسعه (Local Dev)

```bash
npm install
npm run dev
```

پلتفرم در حالت توسعه به‌صورت خودکار روی `PGlite` (دایرکتوری `.pglite`) اجرا می‌شود و میگریشن‌ها را اعمال می‌کند.

---

## استقرار تولید On-Premise (PostgreSQL 16 + PgBouncer + Worker + MinIO)

فایل استقرار کامل کانتینری در [`deploy/docker/docker-compose.prod.yml`](deploy/docker/docker-compose.prod.yml) قرار دارد:

```bash
# ۱. تنظیم متغیرهای محیطی تولید (PG16 + S3 + کلیدهای رمزنگاری)
# DATABASE_URL=postgres://epc_owner:...@pgbouncer:5432/epc
# DB_AUTO_MIGRATE=off
# SESSION_SECRET=<حداقل ۳۲ نویسه تصادفی>
# ATTESTATION_PRIVATE_KEY_PEM=<کلید خصوصی Ed25519>

# ۲. اجرای یک‌باره میگریشن‌ها (با pg_advisory_lock)
npm run db:migrate

# ۳. بیلد و اجرای اپلیکیشن Stateless + پردازشگر پس‌زمینه
npm run build
npm run start
# در پروسس/سرویس مجزا:
node --import ./tools/register.mjs tools/worker.mjs
```

| متغیر محیطی کلیدی | توضیح |
|---|---|
| `DATABASE_URL` | اتصال PostgreSQL 16 (در تولید الزامی؛ بدون آن اجرا روی PGlite متوقف می‌شود مگر با `ALLOW_PGLITE_IN_PROD=1` صرفاً برای دمو تک‌گره) |
| `DB_AUTO_MIGRATE` | در محیط چندنمونه‌ای روی `off` قرار گیرد و میگریشن با `npm run db:migrate` اجرا شود |
| `SESSION_SECRET` | کلید امضای کوکی نشست (دست‌کم ۳۲ کاراکتر) |
| `ATTESTATION_PRIVATE_KEY_PEM` | کلید خصوصی دائمی Ed25519 برای امضای گواهی‌ها و کتابچه نهایی کیفیت |
| `STORAGE_DRIVER` / `S3_*` | درایور ذخیره‌سازی فایل (`local` یا `s3` متصل به MinIO) |
| `AVALAI_API_KEY` / `VLLM_BASE_URL` | فال‌بک سرور برای روتر دوحالته پایپینگ (اولویت اول با خزانه رمزنگاری‌شده AES-256-GCM هر پروژه در `/project#piping-ai`؛ پیش‌فرض ۲۰۲۶: `gemini-4-hydrogen` → `gpt-6.2-sol` → `claude-opus-5-6` و محلی `Qwen/Qwen3-VL-32B-Instruct` / `8B`) |

فهرست کامل متغیرها در [`.env.example`](.env.example) و راهنمای VPS در [`docs/DEPLOY-VPS.md`](docs/DEPLOY-VPS.md).

---

## تست، ارزیابی و کیفیت (Verification & CI)

```bash
# به‌روزرسانی نقشه صفحه ← API (الزامی پس از تغییر مسیرهای API در صفحات)
npm run tiles:map

# اجرای کامل ۱۵۰ تست پایگاه داده (PGlite) + ۴ تست واحد
npm run db:test

# اجرای تست‌های ایزولاسیون RLS و هم‌زمانی روی PostgreSQL 16 واقعی
PG_TEST_URL=postgres://epc_test_owner:epc_test_pw@127.0.0.1:5432/epc_test npm run db:test:pg

# دروازه دقت موتور مهندسی ایزومتریک (باید GATE PASSED چاپ کند)
npm run eval:check

# بنچمارک مقیاس مگاپروژه (روی دیتابیس تست ایزوله)
DATABASE_URL=postgres://... WELD_COUNT=50000 node --import ./tools/register.mjs tools/bench-megaproject.mjs

# بیلد نهایی پروداکشن
npm run build
```

---

## سلب مسئولیت مهندسی

خروجی‌های استخراج‌شده توسط مدل‌های بینایی/OCR همواره **پیش‌نویس** محسوب می‌شوند و پیش از اجرا، ساخت یا راه‌اندازی باید توسط مهندس مسئول در برابر آخرین رویژن مصوب نقشه‌ها، Piping Class و استانداردهای پروژه بازبینی و امضا شوند.
