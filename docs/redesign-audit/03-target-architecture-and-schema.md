# گزارش ۳: معماری هدف، طراحی اسکیماهای PostgreSQL، قراردادهای API و استقرار On-Premise

> **اصل طلایی غیرقابل مذاکره (Golden Architecture Rule):**
> در کل معماری هدف، **تفکیک مطلق** میان لایهٔ استخراج خام داده (`AI / VLM / OCR / Native Parser`) و لایهٔ **موتورهای قطعی قواعد مهندسی (`Deterministic Engines`)** حفظ می‌شود. هیچ محاسبهٔ ASME/ACI/IEC/ISA/ISO، هیچ محاسبهٔ `CPM / Total Float / Blast Radius`، هیچ کنترل رویژن، هیچ قفل تایید و هیچ تصمیم مالی/ایمنی به LLM سپرده نمی‌شود. مدل زبانی صرفاً دو نقش دارد: (۱) پیشنهاد استخراج خام با بازبینی اجباری انسانی، و (۲) خلاصه‌سازی مدیریتی (Control Tower Brief) صرفاً بر روی خروجی JSON تاییدشدهٔ موتورهای قطعی.

---

## ۱. نمای کلان معماری هدف بر روی هسته فعلی (بدون بازنویسی بی‌مورد)

هسته فعلی (`154` میگریشن، `96` ریپو، موتورهای ASME IX / B31.3 / ACI 318 / IEC / ISA / ITP / HSE / EPS / Workflow) به‌عنوان **سیستم رکورد (System of Record)** حفظ شده و با ۶ لایهٔ تکمیلی به مقیاس مگاپروژه پتروشیمی (۴۰ هزار ایزومتریک، ۵۰۰ هزار سرجوش، ۵۰ هزار تگ، صدها کاربر هم‌زمان) ارتقا می‌یابد:

```mermaid
flowchart TB
  subgraph Clients["لایه کاربران (کارفرما، مشاور، پیمانکاران EPC، طراحان، وندورها)"]
    Web["Next.js Web App (Desk, EPS, AWP, Control Tower)"]
    PWA["Field PWA Offline-First (QR, IndexedDB, Idempotent Sync)"]
    Portals["پرتال‌های ایزوله: Designer Portal & Vendor Portal"]
  end

  subgraph Edge["Caddy TLS + Auth/MFA + Rate Limit"]
    App["Next.js App Instances (Stateless, بدون پردازش سنگین)"]
  end

  subgraph DataPlane["لایه داده و صف کار (PostgreSQL 16 + PgBouncer)"]
    PG[("PostgreSQL 16 (RLS: project_id + contract_id, MatViews, GIN/B-Tree)")]
    Outbox["domain_outbox & job_queue (SKIP LOCKED / pg-boss)"]
    S3[("MinIO S3 (WORM/Object Lock: Drawings, MTC, PDF/A Dossier)")]
  end

  subgraph Workers["استخر کارگران غیرهم‌زمان (Async Worker Pool)"]
    W1["OCR / CAD Worker (iso-read.py, PCF/IDF, DEXPI, XER)"]
    W2["Intelligence Worker (CPM, Unified DAG, Blast Radius, Material Swap)"]
    W3["Dossier & Export Worker (PDF/A-2b + QR, Heavy XLSX, MatView Refresh)"]
    W4["Agent & SLA Worker (9+ Deterministic Agents, Calendar SLA, Mail/SMS)"]
    LLM["Local On-Prem vLLM (فقط Extraction خام و خلاصه مدیریتی)"]
  end

  Clients --> Edge --> App
  App --> PG
  App --> S3
  App -- "Enqueue فقط متادیتا" --> Outbox
  Outbox --> W1 & W2 & W3 & W4
  W1 & W2 & W3 & W4 --> PG
  W1 & W3 --> S3
  W1 & W4 -. "اختیاری و ایزوله" .-> LLM
```

---

## ۲. طراحی معماری بر اساس ۴ ستون اصلی

### ستون ۱: کاملاً بدون کاغذ و قابل استناد حقوقی (Zero-Paper & Legally Auditable)
1. **امضای رمزنگاری‌شده متصل به هش نسخه (`crypto_signature`)**:
   - در زمان امضای گزارش، صورت‌وضعیت، گواهی MC/RFC/RFSU، مجوز کار e-PTW یا IR، سرور یک بستهٔ متعارف (`canonical_json`) تولید و `SHA-256` آن را محاسبه می‌کند.
   - امضا با کلید اختصاصی کاربر یا کلید سازمانی HSM/Server-Sealed (`Ed25519` / `ECDSA P-256`) به همراه رفرنس `user_signature_id` (تصویر بصری امضا)، نقش/وظیفه، `on_behalf_of`، کد احراز دومرحله‌ای (`otp_verified_at` برای اسناد مالی و گواهی‌های تحویل) و مهر زمان اختیاری `RFC 3161 TSA` در جدول تغییرناپذیر `digital_attestation` ثبت می‌شود.
   - گزینهٔ حساس `accept_changes = true` برای اسناد مالی/تأیید نهایی (IPC، MC/RFC/RFSU، Award) توسط سیاست نوع مدرک مسدود می‌شود.
2. **QR اصالت‌سنجی روی تمام خروجی‌های چاپی و PDF**:
   - هر خروجی چاپی/PDF یک `verification_code` کوتاه متصل به `digital_attestation.payload_hash` و URL استعلام (`/verify/[code]`) دارد که وضعیت زندهٔ سند (`معتبر` / `منسوخ با رویژن جدید` / `ابطال‌شده`)، نام امضاکنندگان و زمان امضا را نشان می‌دهد.
3. **موتور تولید خودکار کتابچه نهایی کیفیت (`Automated Final QC Dossier — PDF/A-2b`)**:
   - در کارگر غیرهم‌زمان `Dossier Worker`: تجمیع خودکار شاخص ساب‌سیستم (فهرست مطالب Bookmarkدار + صفحات جداساز + MDR/ایزومتریک آخرین رویژن + رجیستر سرجوش/WPS/WQT + گزارش‌های NDT + MTCهای متصل به Heat No + ITP/IRها + Test Pack + گواهی‌های MC/RFC/RFSU) ← خروجی استاندارد بایگانی **PDF/A-2b** با هش SHA-256، ذخیره در MinIO با Object Lock (WORM) و درج QR اصالت‌سنجی در صفحه جلد.
4. **گسترش PWA میدانی آفلاین (`app/field/`, `public/sw.js`, `lib/db/repos/field.mjs`)**:
   - افزودن عملیات آفلاین `assign_weld` (با کش محلی لیست جوشکاران مجاز ASME IX برای پیش‌بررسی)، `record_ndt_shot` و `record_gas_test` / `ptw_sign` به `field_op` با کلید `op_id` یکتا (Idempotent) و رابط تعاملی حل تعارض (`Conflict Resolver`) برای رکوردهای `rejected`.

### ستون ۲: کوتاه‌تر شدن زمان انجام کارها و حذف گلوگاه (Velocity & 7-Gate AWP)
1. **ماژول Smart Work Front مبتنی بر AWP (`CWP / EWP / IWP`) و ماتریس ۷-گیت**:
   - سلسله‌مراتب استاندارد AWP متصل به `eps_pms` و `subsystem`:
     - `CWA` (Construction Work Area) ← `CWP` (Construction Work Package، هر بسته ۱ رشته در ۱ ناحیه) ← `EWP` (بسته مهندسی) & `PWP` (بسته تدارکات) ← **`IWP`** (Installation Work Package، سقف اجرایی ۵۰۰ تا ۱۰۰۰ نفر-ساعت معادل ۱ تا ۲ هفته کار یک اکیپ).
   - **ماتریس قطعی ۷-گیت آزادسازی IWP** (محاسبه شده در `lib/awp/gates.mjs`):
     1. **گیت ۱ — مهندسی (Engineering IFC):** تمام مدارک مرتبط (`mdr_document`) در وضعیت `IFC` و بدون TQ باز بحرانی باشند.
     2. **گیت ۲ — متریال (100% Material Ready):** تمام اقلام BOM/MTO بسته در انبار ۱۰۰٪ رزرو (`material_reservation`)، قرنطینه MTC/MIR آزادشده (`assertStepReleased`) و دارای Heat No معتبر باشند.
     3. **گیت ۳ — پیش‌نیاز فیزیکی (Physical Predecessors):** گام‌های پیش‌نیاز در `lib/platform/precedence.mjs` (مثلاً بتن‌ریزی و عمل‌آوری ۲۸ روزه فونداسیون پیش از نصب سازه/تجهیز) تکمیل و تایید شده باشند.
     4. **گیت ۴ — کیفیت و صلاحیت (QA/QC & ITP/WQT):** ITP مصوب فعال، WPS معتبر و حداقل یک جوشکار/تکنسین دارای صلاحیت غیرمنقضی (`QW-322.1`) در دسترس باشد.
     5. **گیت ۵ — ایمنی و دسترسی (HSE / SIMOPS / LOTO / Equipment):** عدم تداخل SIMOPS در ناحیه/تاریخ، JSA مصوب، مجوز e-PTW/LOTO آماده و داربست/جرثقیل دارای بازرسی معتبر (`hse_equipment_inspection`).
     6. **گیت ۶ — منابع و اکیپ (Crew & Supervision):** سرپرست اجرا (`foreman_id`) و اکیپ دارای کارت صلاحیت معتبر تخصیص داده شده باشند.
     7. **گیت ۷ — قرارداد و دستور کار (Contract / WO):** قرارداد پیمانکار فعال (`status='active'`), PQ منقضی نشده (`!lapsedWithWork`) و دستور کار/ردیف BOQ مجاز باشد.
   - **KPI کلیدی سرعت اجرا:** `Constraint-Free Backlog (Weeks)` — موجودی IWPهای ۷-گیت سبز به تفکیک هر رشته و پیمانکار با هدف حداقل **۳ هفته** پیشاپیش؛ هر رشته با Backlog کمتر از ۲ هفته خودکار آلارم بحرانی در Control Tower تولید می‌کند.
2. **موتور SLA تقویمی کارتابل (`Desk`) و تفویض خودخدمت**:
   - محاسبه زمان ماندگاری مرحله بر اساس `wf.arrivedAt(snap, stageSeq)` (رفع باگ `workflow-sla-watchdog.mjs:41`) و کسر تعطیلات رسمی/روزهای غیرکاری از `contract_work_calendar` (`124`, `141`).
   - جدول `user_delegation` برای تفویض اختیار خودخدمت (Out-of-Office) در بازه تاریخ مشخص + ارسال یادآوری فعال (ایمیل/وب‌هوک) در ۷۵٪ و ۱۰۰٪ مهلت SLA توسط `Agent & SLA Worker`.
3. **صف کار غیرهم‌زمان روی PostgreSQL (`domain_outbox` + `job_queue`)**:
   - خروج کامل پردازش‌های سنگین (`iso-read.py`, `doc-intake` OCR, PDF/A Dossier, Heavy `.xlsx`, CPM/DAG Refresh, 9-Agent Sweeps) از HTTP و `withProject`.
   - استفاده از الگوی **Transactional Outbox** در همان تراکنش دامین + مصرف‌کننده با `SELECT ... FOR UPDATE SKIP LOCKED` (یا کتابخانه `pg-boss` روی همان PostgreSQL بدون نیاز به Redis اضافی).

### ستون ۳: هوشمندسازی پیش‌بینانه و قطعی (Predictive Intelligence)
1. **گراف واحد وابستگی‌ها (`Unified Dependency DAG`)**:
   - دو جدول سبک و ایندکس‌شده (`dep_node` و `dep_edge`) که به‌صورت افزایشی از طریق رویدادهای Outbox به‌روز می‌شوند و کل زنجیره را به یک گراف واحد وصل می‌کنند:
     `Vendor/PO Line → Shipment → Material Lot (Heat No) → BOM/Spool/Tag/Cable/Instrument → IWP / WBS Activity → Test Pack → MC → RFC → RFSU`
   - همچنین گره‌های مهندسی: `MDR Doc Rev / TQ / NCR / Punch A-B → Target Entity`.
2. **موتور قطعی CPM و شعاع انفجار تا RFSU (`Blast Radius → RFSU`)**:
   - **موتور CPM (`lib/intelligence/cpm.mjs`)**: اجرای Forward Pass (`ES, EF`) و Backward Pass (`LS, LF`) بر اساس روابط `FS/SS/FF/SF + lag` و تقویم کاری قرارداد ← محاسبه قطعی `Total Float`، `Free Float` و `is_critical`.
   - **موتور Blast Radius (`lib/intelligence/blast-radius.mjs`)**: با دریافت هر رخداد تأخیر (مثلاً «تأخیر ۱۴ روزه PO-204»، «رد MTC لات H-882»، «تغییر رویژن ایزومتریک باعث Rework اسپول S-12»، «باز شدن NCR بحرانی»)، گراف `dep_edge` را تا ریشهٔ `RFSU` پیمایش می‌کند و برای هر زیرسیستم و مایلستون متأثر دقیقاً محاسبه می‌کند:
     - `delay_days <= total_float` ← **Float Erosion** (فرسایش شناوری — هشدار نارنجی، بدون جابه‌جایی تاریخ RFSU)
     - `delay_days > total_float` ← **Critical Path Breach** (شکست مسیر بحرانی — جابه‌جایی دقیق `RFSU` به اندازه `delay_days - total_float` روز + لیست دقیق IWP/Test Pack/MCهای قفل‌شده).
   - **شبیه‌ساز `What-If` (بدون تغییر دیتابیس):** API غیرمخرب `POST /api/intelligence/what-if` که سناریوی فرضی (مثلاً «افزودن ۲ اکیپ جوشکار»، «تعویض وندور»، «تسریع حمل هوایی ۷ روزه») را روی کپی حافظه‌ای گراف اجرا و اثر آن را روی RFSU و هزینه نمایش می‌دهد.
3. **الگوریتم هوشمند جابه‌جایی رزرو متریال (`Smart Material Reservation Swap`)**:
   - در `lib/intelligence/material-swap.mjs`: هنگامی که یک IWP یا اسپول روی مسیر بحرانی (`total_float <= 5d`) به‌دلیل کسری متریال قفل است:
     1. کد دقیق `mesc_code` (و مشخصات فنی کلاس/سایز/گرید) قلم کسری را می‌خواند.
     2. تمام `material_reservation`های فعال روی لات‌های آزادشده (`released`) با همان `mesc_code` را می‌یابد که متعلق به اسپول/IWPهایی هستند که: (الف) کار اجرایی آن‌ها شروع نشده، (ب) `total_float >= 20d` دارند، و (ج) یک `po_line`/`shipment` ورودی با ETA زودتر از `LS` (شروع دیرهنگام) آن زیرسیستم غیربحرانی در راه است.
     3. پیشنهاد جابه‌جایی (Swap) را همراه با محاسبهٔ دقیق «تعداد روزهای نجات‌یافتهٔ RFSU» به‌عنوان یک `agent_proposal` (HITL) برای تایید مدیر تدارکات و کنترل پروژه ثبت می‌کند.
4. **پیش‌بینی تأخیرهای خاموش و Control Tower Brief**:
   - `Vendor Slip Score`: نرخ جابه‌جایی تاریخ `po_forecast` وندور در ۶۰ روز گذشته (روند خزنده تأخیر پیش از عبور از ددلاین).
   - `Approval Bottleneck Velocity`: میانه و صدک ۹۰ زمان توقف در هر نقش/مرحله گردش‌کار.
   - `Welder & NDT Repair Rate Drift`: روند صعودی نرخ تعمیر جوشکار یا کلاس پایپینگ پیش از رسیدن به آستانه ۵٪ و افتادن در دام B31.3 Progressive Sampling 100%.
   - **Control Tower Daily Brief**: اجرای زمان‌بندی‌شده در `Agent & SLA Worker` با حساب سیستمی `system_agent` (رفع مشکل `userId == null` در `orchestrator.mjs:264`) و تولید خلاصه روزانه ۱ صفحه‌ای برای مدیر پروژه.

### ستون ۴: تبدیل همه اسناد به داده ساختاریافته (Document-to-Data & CFIHOS)
1. **ستون فقرات واحد `Tag-Centric / CFIHOS`**:
   - تعمیم `asset_master` از صرفاً `equipment` به تمام تگ‌های قابل نگهداری (Equipment، Instrumentation، Electrical Panels/Motors، Piping Specialty/Safety Valves) با نگاشت به `cfihos_class` و `cfihos_property`.
   - تکمیل اتصال `/asset` به `maintenance.mjs` (`pm_task`, `spare_part`) و `procurement.mjs` (`vendor`, `po_line`) تا هیچ بخش «متصل‌نشده‌ای» در نمای Digital Thread یک تگ نماند.
2. **پایپ‌لاین یکپارچه Document-to-Data**:
   - **ورودی‌های بومی مهندسی (اولویت اول برای دقت ۱۰۰٪ و حذف OCR):**
     - `PCF / IDF Parser` (`lib/piping/pcf-parser.mjs`) ← استخراج مستقیم خطوط، اسپول‌ها، BOM، طول برش و سرجوش‌ها با دقت ۱۰۰٪ و تغذیه مستقیم به `extraction_run` (با `pass_name='pcf'`).
     - `DEXPI Proteus XML Parser` (`lib/pid/dexpi-parser.mjs`) ← ورود استاندارد P&ID هوشمند به رجیستر `tag/line/instrument`.
     - `Primavera P6 .xer Parser & Exporter` (`lib/eps/xer.mjs`) ← ورود/خروج کامل WBS، فعالیت‌ها، روابط، منابع، تقویم‌ها و Float.
   - **یکپارچه‌سازی وب `/pid` و `SLD`:** اتصال `/pid` به `legend_code` عمومی (`063`)، اجرای OCR از طریق `job_queue` و دکمهٔ کنترل‌شدهٔ `Publish Approved P&ID → Spine Registers` با `Revision Delta` و قفل بازبینی؛ تکمیل UI و موتور توپولوژی `/sld`.
   - **تکمیل پیوست‌های اسنادی:** افزودن `file_uri`/`sha256` به `vendor_doc_submission` و `material_lot` (PDF گواهی MTC + استخراج خودکار Heat No و ترکیب شیمیایی/مکانیکی MTC به صف بازبینی).

---

## ۳. تصمیم معماری برای فاز ۷: اتصال CMMS در برابر ماژول O&M داخلی (ADR-01)

در مگاپروژه‌های پتروشیمی دو سناریوی واقعی برای بهره‌برداری وجود دارد:
- **سناریو A (مجتمع‌های بزرگ با SAP PM / IBM Maximo موجود):** کارفرما نمی‌خواهد سیستم ERP تعمیراتی سازمان مادر را عوض کند؛ نیاز به **تحویل دیجیتال بی‌نقص (CFIHOS + ISO 14224 + SPIR + PM Plan + Final PDF/A Dossier)** و کانکتور استاندارد دارد.
- **سناریو B (پتروشیمی‌های Greenfield / خصوصی بدون CMMS مستقر):** کارفرما می‌خواهد از روز اول راه‌اندازی (`RFSU`) تعمیرات را در همان پلتفرم بدون مهاجرت داده ادامه دهد.

**تصمیم معماری (Hybrid Adapter-First):**
1. **هسته اجباری (فاز ۳):** تکمیل کامل **CFIHOS RDL + Digital Handover Package + Automated PDF/A Dossier + Webhook/REST CMMS Connector** (صادرات استاندارد به SAP PM / Maximo / CSV هش‌دار).
2. **ماژول اختیاری O&M (فاز ۳.۵ / فعال‌سازی با Feature Flag در سطح پروژه):** افزودن لایه سبک و استاندارد **Operational CMMS** روی همان `asset_master` و `pm_task` شامل: `cmms_work_order` (WO اصلاحی/پیشگیرانه)، `cmms_failure_report` (کد خرابی ISO 14224)، `turnaround_package` (برنامه‌ریزی تعمیرات اساسی TAR متصل به همان موتور AWP/IWP) و `rbi_assessment` (ماتریس ریسک خوردگی API 580/581 متصل به `line` و `equipment`).

---

## ۴. طراحی اسکیمای جدید PostgreSQL (میگریشن‌های `155` تا `166`)

> تمام جداول جدید به‌صورت پیش‌فرض دارای `project_id UUID NOT NULL REFERENCES project(id)`, `ENABLE + FORCE ROW LEVEL SECURITY`, سیاست دوگانه `current_project_id()` (و در جداول قراردادی `current_contract_id()`), `WITH (security_invoker = true)` روی تمام ویوها، و تریگرهای `BEFORE UPDATE OR DELETE` برای جداول ممیزی هستند.

### ۴.۱. میگریشن `155_security_rls_audit_hardening.sql` (فاز ۰ — اصلاح فوری)
```sql
-- 1. رفع نقص FORCE RLS در میگریشن 106
ALTER TABLE revision_carry_op FORCE ROW LEVEL SECURITY;
ALTER TABLE revision_carry_map FORCE ROW LEVEL SECURITY;

-- 2. رفع search_path در تنها تابع SECURITY DEFINER (076)
ALTER FUNCTION company_renamed() SET search_path = public, pg_temp;

-- 3. اسکوپ دوگانه RLS برای قرارداد (اختیاری در نشست؛ اجباری برای اعضای قراردادی)
CREATE OR REPLACE FUNCTION current_contract_id() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.contract_id', true), '')::uuid
$$;

-- سیاست اضافی RESTRICTIVE روی جداول قراردادی (contract, pay_statement, contract_line,
-- contract_payment, contract_amendment, agent_proposal, report و ...)
-- وقتی app.contract_id ست شده باشد فقط همان قرارداد قابل مشاهده/ویرایش است:
-- CREATE POLICY contract_isolation ON pay_statement AS RESTRICTIVE
--   USING (current_contract_id() IS NULL OR contract_id = current_contract_id());

-- 4. سخت‌سازی ممیزی Append-Only روی جداول آسیب‌پذیر
REVOKE UPDATE, DELETE, TRUNCATE ON extraction_edit, planning_identifier_audit FROM app_rw;
REVOKE DELETE, TRUNCATE ON bom_allocation FROM app_rw;
-- افزودن تریگر prevent_mutation() روی extraction_edit و planning_identifier_audit
-- (و تفکیک وضعیت تایید حذف از request_change_log به جدول جانبی request_delete_vote
--  تا خود request_change_log کاملاً Append-Only شود)
```

### ۴.۲. میگریشن `156_megaproject_indexes_and_matviews.sql` (فاز ۰ — مقیاس ۵۰۰ هزار سرجوش)
```sql
-- ایندکس‌های B-Tree مفقود برای جداول با کاردینالیتی بالا
CREATE INDEX CONCURRENTLY IF NOT EXISTS weld_proj_spool_idx ON weld (project_id, spool_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS weld_proj_line_idx ON weld (project_id, line_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS weld_proj_doc_idx ON weld (project_id, document_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS spool_proj_line_idx ON spool (project_id, line_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS spool_proj_no_idx ON spool (project_id, spool_no);
CREATE INDEX CONCURRENTLY IF NOT EXISTS weld_exec_proj_line_idx ON weld_execution (project_id, line_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS weld_exec_proj_wps_idx ON weld_execution (project_id, wps_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ext_run_current_idx
  ON extraction_run (project_id, document_id, (status = 'approved') DESC, created_at DESC)
  WHERE engine_error IS NULL;

-- ایندکس‌های GIN برای فیلدهای JSONB پرتکرار
CREATE INDEX CONCURRENTLY IF NOT EXISTS agent_prop_ev_gin ON agent_proposal USING GIN (evidence_json);
CREATE INDEX CONCURRENTLY IF NOT EXISTS intake_item_attrs_gin ON intake_item USING GIN (attrs);
CREATE INDEX CONCURRENTLY IF NOT EXISTS report_ver_content_gin ON report_version USING GIN (content);

-- بازنویسی reporting.fact_weld بدون LATERAL همبسته (استفاده از CTE با DISTINCT ON)
-- + Materialized Views با Refresh غیرمسدودکننده (REFRESH CONCURRENTLY) در Worker:
-- reporting.mv_fact_weld (UNIQUE INDEX روی project_id, weld_uid)
-- reporting.mv_spool_stage (UNIQUE INDEX روی project_id, spool_id)
-- reporting.mv_subsystem_readiness (UNIQUE INDEX روی project_id, subsystem_id)
-- به همراه ویوهای security_invoker = true روی آن‌ها برای حفظ RLS کامل!
```

### ۴.۳. میگریشن `157_async_outbox_and_jobs.sql` (فاز ۰ — صف کار بدون Redis)
```sql
CREATE TABLE domain_outbox (
  id           BIGSERIAL PRIMARY KEY,
  project_id   UUID NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id  UUID NULL,
  event_type   TEXT NOT NULL,          -- 'po.forecast_slipped', 'mtc.rejected', 'iso.rev_approved', ...
  entity_type  TEXT NOT NULL,
  entity_id    UUID NOT NULL,
  payload      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ NULL
);
CREATE INDEX domain_outbox_pending_idx ON domain_outbox (created_at) WHERE processed_at IS NULL;

CREATE TABLE job_queue (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     UUID NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL,        -- 'iso_ocr', 'doc_ocr', 'dossier_pdfa', 'dag_recompute', 'agent_sweep', 'xlsx_export', 'matview_refresh'
  dedupe_key     TEXT NULL,
  priority       INT NOT NULL DEFAULT 50,
  status         TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed','cancelled')),
  payload        JSONB NOT NULL DEFAULT '{}'::jsonb,
  result         JSONB NULL,
  error_text     TEXT NULL,
  attempts       INT NOT NULL DEFAULT 0,
  max_attempts   INT NOT NULL DEFAULT 3,
  run_after      TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_by      TEXT NULL,
  locked_at      TIMESTAMPTZ NULL,
  created_by     UUID NULL REFERENCES app_user(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at    TIMESTAMPTZ NULL
);
CREATE UNIQUE INDEX job_queue_dedupe_active_idx ON job_queue (project_id, kind, dedupe_key)
  WHERE dedupe_key IS NOT NULL AND status IN ('queued','running');
CREATE INDEX job_queue_poll_idx ON job_queue (priority DESC, run_after ASC) WHERE status = 'queued';
```

### ۴.۴. میگریشن `158_weld_heat_traceability_and_cfihos.sql` (فاز ۱ — تکمیل ستون فقرات)
- افزودن ستون‌های ردیابی کامل شماره ذوب روی سرجوش و اتصال BOM:
  - `weld_execution`: افزودن `lot_id_a UUID REFERENCES material_lot(id)`, `lot_id_b UUID REFERENCES material_lot(id)`, `heat_no_a TEXT`, `heat_no_b TEXT`, `consumable_lot_id UUID REFERENCES material_lot(id)`, `consumable_heat_no TEXT`, `wps_rev TEXT`.
  - `material_lot`: افزودن `mtc_file_uri TEXT`, `mtc_sha256 TEXT`, `pmi_result TEXT`, `shelf_life_until DATE`.
  - `bom_allocation`: افزودن `material_lot_id UUID NULL REFERENCES material_lot(id)` برای بستن حلقه BOM ↔ انبار.
  - `cfihos_class`, `cfihos_property`, `asset_property_value` و تعمیم `asset_master` برای پوشش `equipment`, `instrumentation`, `electrical`, `piping_specialty`.

### ۴.۵. میگریشن `159_awp_work_packages.sql` (فاز ۱ — AWP / CWP / IWP و ۷-گیت)
```sql
CREATE TABLE cwa (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  code TEXT NOT NULL, name TEXT NOT NULL, unit_id UUID NULL REFERENCES unit(id),
  UNIQUE (project_id, code)
);

CREATE TABLE cwp (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id UUID NULL REFERENCES contract(id),
  cwa_id UUID NOT NULL REFERENCES cwa(id),
  subsystem_id UUID NULL REFERENCES subsystem(id),
  discipline TEXT NOT NULL,
  code TEXT NOT NULL, title TEXT NOT NULL,
  planned_start DATE, planned_end DATE, budget_hours NUMERIC(12,2) DEFAULT 0,
  UNIQUE (project_id, code)
);

CREATE TABLE iwp (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id UUID NULL REFERENCES contract(id),
  cwp_id UUID NOT NULL REFERENCES cwp(id) ON DELETE CASCADE,
  wbs_activity_id UUID NULL REFERENCES wbs_activity(id),
  subsystem_id UUID NULL REFERENCES subsystem(id),
  code TEXT NOT NULL, title TEXT NOT NULL,
  planned_hours NUMERIC(10,2) NOT NULL CHECK (planned_hours > 0 AND planned_hours <= 2000),
  planned_start DATE, planned_end DATE,
  foreman_user_id UUID NULL REFERENCES app_user(id),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','constraint_check','ready','issued','in_progress','completed','closed')),
  gates_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb, -- خروجی قطعی 7-Gate با تاریخ ارزیابی
  released_by UUID NULL REFERENCES app_user(id),
  released_at TIMESTAMPTZ NULL,
  UNIQUE (project_id, code)
);

CREATE TABLE iwp_item (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  iwp_id UUID NOT NULL REFERENCES iwp(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('spool','tag','cable','instrument','foundation','structure','coating_item')),
  entity_id UUID NOT NULL,
  UNIQUE (project_id, entity_type, entity_id)
);

CREATE TABLE iwp_constraint (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  iwp_id UUID NOT NULL REFERENCES iwp(id) ON DELETE CASCADE,
  gate_no SMALLINT NOT NULL CHECK (gate_no BETWEEN 1 AND 7),
  constraint_code TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','cleared','waived')),
  owner_user_id UUID NULL REFERENCES app_user(id),
  due_on DATE NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  cleared_at TIMESTAMPTZ NULL
);
```

### ۴.۶. میگریشن `160_unified_dependency_dag_and_cpm.sql` (فاز ۱ — DAG و Blast Radius تا RFSU)
```sql
CREATE TABLE dep_node (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   UUID NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  node_type    TEXT NOT NULL CHECK (node_type IN (
    'vendor','po_line','shipment','material_lot','mdr_doc','tq','ncr','punch',
    'spool','tag','cable','instrument','iwp','wbs_activity','test_package','mc','rfc','rfsu'
  )),
  entity_id    UUID NOT NULL,
  label        TEXT NOT NULL,
  subsystem_id UUID NULL REFERENCES subsystem(id),
  es_date      DATE NULL, ef_date DATE NULL,
  ls_date      DATE NULL, lf_date DATE NULL,
  total_float_days INT NULL,
  free_float_days  INT NULL,
  is_critical  BOOLEAN NOT NULL DEFAULT false,
  computed_at  TIMESTAMPTZ NULL,
  UNIQUE (project_id, node_type, entity_id)
);

CREATE TABLE dep_edge (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  UUID NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  from_node   UUID NOT NULL REFERENCES dep_node(id) ON DELETE CASCADE,
  to_node     UUID NOT NULL REFERENCES dep_node(id) ON DELETE CASCADE,
  edge_type   TEXT NOT NULL CHECK (edge_type IN ('FS','SS','FF','SF','supplies','blocks','certifies','revises')),
  lag_days    INT NOT NULL DEFAULT 0,
  source_ref  TEXT NULL,
  UNIQUE (project_id, from_node, to_node, edge_type)
);

CREATE TABLE blast_radius_run (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   UUID NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  trigger_node UUID NOT NULL REFERENCES dep_node(id),
  delay_days   INT NOT NULL,
  is_what_if   BOOLEAN NOT NULL DEFAULT false,
  impact_kind  TEXT NOT NULL CHECK (impact_kind IN ('none','float_erosion','critical_breach')),
  rfsu_slip_days INT NOT NULL DEFAULT 0,
  affected_subsystems JSONB NOT NULL DEFAULT '[]'::jsonb,
  swap_candidates     JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by   UUID NULL REFERENCES app_user(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### ۴.۷. میگریشن‌های `161` تا `166` (فازهای ۲ و ۳)
- `161_pre_epc_tendering_pq_avl.sql`: جداول `pq_template`, `pq_evaluation`, `avl_entry` (وضعیت وندور به تفکیک کلاس MESC/تجهیز + تاریخ انقضا و قفل صدور PO)، `service_tender` (ITB لایسنسور/طراح FEED/پیمانکار EPC)، `tender_criterion`, `service_bid`, `service_bid_line`, `tender_clarification`, `exchange_rate_table`, `contract_bond` (ضمانت‌نامه‌های بانکی) و `contract_claim` (ادعاهای قراردادی EOT/Prolongation).
- `162_expediting_tpi_and_preservation.sql`: `po_milestone` (KOM/RawMat/Fab/Coat/FAT/ExWorks/BL/Customs)، `tpi_callout` متصل به `inspection_request`، `preservation_plan`, `preservation_record` (برنامه دوره‌ای حفاظت تجهیزات تا راه‌اندازی)، `loto_certificate`, `loto_point` و `tie_in_package`.
- `163_digital_attestation_and_dossier.sql`: `digital_attestation` (Append-Only با `payload_hash`, `signature_alg`, `signature_b64`, `tsa_token`, `verification_code`, `otp_verified_at`), `dossier_package`, `dossier_section` و `user_delegation` (تفویض اختیار خودخدمت OOO).
- `164_cmms_operations_optional.sql` (اختیاری/Feature-Flagged): `cmms_work_order`, `cmms_failure_report`, `turnaround_event`, `rbi_assessment`.

---

## ۵. قراردادهای کلیدی API جدید

| مسیر API | متد | شرح و گاردها |
|---|---|---|
| `/api/jobs` و `/api/jobs/[id]` | `GET / POST` | مشاهده وضعیت صف کارهای غیرهم‌زمان (OCR، PDF/A Dossier، `.xer`، Excel سنگین) و لغو/تلاش مجدد |
| `/api/awp` و `/api/awp/iwp/[id]/evaluate` | `GET / POST` | مدیریت CWA/CWP/IWP، ارزیابی قطعی ۷-گیت، آزادسازی IWP و گزارش KPI «۳ هفته کار بدون مانع» |
| `/api/intelligence/dag` | `GET / POST` | بازمحاسبه CPM/DAG و نمایش گراف وابستگی از PO/Doc تا RFSU |
| `/api/intelligence/blast-radius` و `/api/intelligence/what-if` | `POST` | محاسبه قطعی `Float Erosion` vs `Critical Path Breach` و شبیه‌سازی What-If بدون تغییر داده |
| `/api/intelligence/material-swap` | `GET / POST` | یافتن کاندیداهای `Smart Material Reservation Swap` و ثبت `agent_proposal` برای تایید HITL |
| `/api/tenders/services` و `/api/avl` | `GET / POST` | PQ، AVL با قفل صدور PO، مناقصه لایسنسور/طراح/پیمانکار EPC با TBE/CBE وزنی و تسعیر ارز |
| `/api/eps/xer` | `POST / GET` | ایمپورت و اکسپورت فایل استاندارد Primavera P6 `.xer` |
| `/api/piping/pcf` و `/api/pid/dexpi` و `/api/pid/publish` | `POST` | ایمپورت بومی PCF/IDF و DEXPI + انتشار کنترل‌شده P&ID تأییدشده به رجیستر `tag/line/instrument` |
| `/api/dossier` و `/api/dossier/[id]/download` | `GET / POST` | صف تولید کتابچه نهایی PDF/A-2b به تفکیک ساب‌سیستم و دانلود از MinIO |
| `/api/verify/[code]` | `GET` | استعلام اصالت QR (وضعیت امضا، هش نسخه، منسوخ‌شدن یا اعتبار فعلی) |

---

## ۶. معماری استقرار On-Premise و استراتژی جداسازی کامل PGlite از Production

### استراتژی جداسازی PGlite از Production (قانون سخت)
1. **Production = PostgreSQL 16 اجباری:** در `lib/server/db.mjs` هرگاه `NODE_ENV === "production"` و `ALLOW_PGLITE_IN_PROD !== "1"` باشد، نبود `DATABASE_URL` باعث **توقف فوری استارتاپ (Fail-Fast)** می‌شود تا هرگز سرور تولید ناخواسته روی PGlite تک‌نخی بالا نیاید.
2. **PGlite صرفاً برای تست واحد سریع (`npm run db:test`) و دمو/توسعه محلی** باقی می‌ماند؛ به‌موازات آن در CI یک Job اجباری تمام سوئیت‌های کلیدی را روی `postgres:16` واقعی اجرا می‌کند.
3. **قفل میگریشن امن:** در `lib/db/migrate.mjs` پیش از اجرای میگریشن، `pg_advisory_lock(hashtext('epc_db_migrate'))` گرفته می‌شود و در پروداکشن `DB_AUTO_MIGRATE=off` بوده و میگریشن به‌صورت گام صریح پیش از استارت کانتینرها (`npm run db:migrate`) اجرا می‌شود.
4. **پشتیبان‌گیری بدون قطعی (Zero-Downtime Backup):** استفاده از `pg_dump --format=custom --snapshot` + WAL Archiving (`pgBackRest`) بدون هیچ نیازی به خاموش کردن سرویس (حذف کامل `offline()` از چرخه تولید).

### طرح استقرار On-Premise (`deploy/docker/docker-compose.prod.yml`)
| سرویس | نقش و تنظیمات کلیدی |
|---|---|
| `caddy` | TLS داخلی/عمومی، فشرده‌سازی، هدرهای امنیتی، پروکسی به `app` و محدودیت سایز آپلود |
| `app` (۲+ اینستنس) | Next.js 15 Stateless (`DB_AUTO_MIGRATE=off`, `STORAGE_DRIVER=s3`, اتصال از طریق `pgbouncer`) — بدون اجرای OCR/PDF/XLSX سنگین |
| `worker` (۲+ اینستنس) | کارگر صف `job_queue` و `domain_outbox` (محدودیت هم‌زمانی جداگانه برای OCR پایتون، PDF/A Chromium/Ghostscript، CPM/DAG و ایجنت‌ها) |
| `postgres` | PostgreSQL 16 (`shared_buffers=25% RAM`, `max_connections=200`, RLS با نقش `app_rw` غیراَبَرکاربر، بک‌آپ آنلاین PITR) |
| `pgbouncer` | Transaction/Session Pooling امن (حالت `session` برای `SET LOCAL`/RLS یا بازنویسی `withProject` به تراکنش با `SET LOCAL` برای حالت `transaction` با تحمل ۵۰۰+ کاربر هم‌زمان) |
| `minio` | ذخیره‌سازی S3-compatible On-Premise با Object Lock (WORM) برای نقشه‌ها، MTCها، عکس‌های پانچ و کتابچه‌های PDF/A |
| `vllm` (اختیاری GPU) | مدل بینایی/زبانی کاملاً داخلی (Air-Gapped) بدون خروج حتی یک پیکسل از شبکه پتروشیمی |
