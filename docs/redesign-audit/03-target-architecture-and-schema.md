# ۰۳ — بازطراحی معماری هدف و اسکیمای PostgreSQL (مبتنی بر هسته `3f96c92`)

> **اصل کلیدی:** این معماری بدون بازنویسی هسته موفق فعلی (`165` میگریشن، موتورهای قطعی ASME/ACI/IEC/ISA/ISO، RLS، AWP، DAG و گردش کار چندمرحله‌ای)، شکاف‌های باقی‌مانده برای اجرای مگاپروژه پتروشیمی (**۴۰ هزار ایزومتریک، ۵۰۰ هزار سرجوش، ۵۰ هزار تگ، ۵۰۰ کاربر هم‌زمان**) را می‌بندد.

---

## ۱. نمای کلان معماری هدف روی ۴ ستون غیرقابل مذاکره

```mermaid
flowchart LR
  subgraph UI["لایه کاربری (Next.js 15 Stateless App + Offline PWA)"]
    WEB["پلتفرم وب (87 صفحه + Control Tower + What-If + Dossier UI)"]
    PWA["اپ میدانی آفلاین (/field + IndexedDB Chunked Sync + QR)"]
    PUB["راستی‌آزمایی عمومی QR (/verify/public/[token])"]
  end

  subgraph API["لایه سرویس (Next.js Route Handlers — Stateless)"]
    AUTH["Auth / RBAC / EffectivePermissionEngine"]
    DET["موتورهای قطعی مهندسی (ASME/ACI/IEC/ISA/CPM/DAG/AWP/Conditional)"]
    EX["استخراج خام AI/OCR (VLM/Tesseract/PCF/IDF/DEXPI/XER)"]
  end

  subgraph DATA["لایه داده و صف کار (PostgreSQL 16 + PgBouncer + S3/MinIO)"]
    PG[("PostgreSQL 16 (FORCE RLS + Contract RESTRICTIVE + Partitioned Facts)")]
    OUTBOX["domain_outbox + job_queue (FOR UPDATE SKIP LOCKED)"]
    MV["Reporting MatViews (v_mv_* با فیلتر RLS)"]
    S3[("MinIO / S3 (ایزومتریک، MTC، فیلم RT، PDF/A-2b)")]
  end

  subgraph WORKER["لایه پردازش غیرهم‌زمان (tools/worker.mjs — Multi-Worker)"]
    W1["OCR/Extraction Worker"]
    W2["DAG / Blast Radius / AWP / MatView Worker"]
    W3["PDF/A-2b Final Dossier + CMMS Sync Worker"]
    W4["9 Agentic Control Tower Watchdogs + LLM Brief"]
  end

  WEB --> AUTH
  PWA --> AUTH
  PUB --> PG
  AUTH --> DET
  AUTH --> EX
  DET --> PG
  EX --> OUTBOX
  PG --> OUTBOX
  OUTBOX --> W1 & W2 & W3 & W4
  W2 --> MV
  W3 --> S3
  W4 --> PG
```

---

## ۲. طراحی تفصیلی ۴ ستون معماری هدف

### ستون ۱: کاملاً بدون کاغذ و قابل استناد حقوقی (Zero-Paper & Legally Auditable)
1. **امضای رمزنگاری‌شده متصل به هش نسخه:** بر پایه `lib/security/attestation.mjs` (Ed25519 + SHA-256 + `digital_attestation` در `163`)، هر گواهی MC/RFC/RFSU، هر نسخه تاییدشده گردش کار (`report_version`) و هر `dossier_package` با کلید دائمی سرور (`ATTESTATION_PRIVATE_KEY_PEM`) امضا و در دیتابیس با تریگر append-only قفل می‌شود.
2. **QR اصالت‌سنجی عمومی روی تمام خروجی‌های چاپی:**
   - هر صفحه چاپی (`/contract-reports/print`, `/forms/[code]/print`, `/dossier/print`, برچسب‌های `/labels`) QR حاوی لینک `/verify/[code]` چاپ می‌کند.
   - **اصلاح حیاتی معماری:** افزودن مسیر عمومی فقط‌خواندنی `GET /api/verify/public/[code]` (با Rate-Limit و نمایش صرفاً فراداده غیرمحرمانه: شماره سند، نسخه، هش SHA-256، نام امضاکنندگان، تاریخ تایید و وضعیت معتبر/منقضی) تا کارفرما یا بازرس ثالث بدون نیاز به لاگین اصالت نسخه چاپی را بسنجد.
3. **تولید خودکار کتابچه نهایی کیفیت با فرمت آرشیوی PDF/A-2b (`dossier_pdfa`):**
   - پیاده‌سازی هندلر `dossier_pdfa` در `tools/worker.mjs` (خارج از HTTP تا Timeout ندهد):
     1. خواندن بخش‌های تاییدشده از `dossier_section` (`01_INDEX` تا `06_COMPLETIONS`).
     2. تولید PDF جلد، فهرست مطالب لینک‌دار و جداول با فونت تعبیه‌شده Vazirmatn/Inter + مهر QR اصالت روی هر صفحه.
     3. ادغام باینری PDF پیوست‌های تاییدشده (گواهینامه‌های MTC، گزارش‌های NDT، چارت‌های Hydrotest) از MinIO/S3.
     4. تبدیل به **PDF/A-2b** (Ghostscript `gs -dPDFA=2 -dPDFACompatibilityPolicy=1`) و ذخیره SHA-256 فایل نهایی در `dossier_package.pdfa_storage_uri` و `pdfa_sha256`.
4. **فرم‌های میدانی آفلاین با Sync تکرارپذیر (Idempotent):**
   - بر پایه `field_op` و کلید یکتای `op_id` (`app/api/field/route.js`)؛ افزودن آپلود تکه‌تکه عکس/پیوست آفلاین از IndexedDB به Presigned URL و عملیات آفلاین `itp_witness`، `preservation_check` و `loop_check`.

---

### ستون ۲: کوتاه‌تر شدن زمان انجام کارها و حذف گلوگاه (Velocity)
1. **Smart Work Front (`AWP / CWA / CWP / IWP`) با ماتریس ۷-گیت:**
   - هسته دیتابیس (`158_awp_work_packages.sql`)، موتور قطعی (`lib/awp/gates.mjs`) و UI (`/workfront`) ساخته شده‌اند.
   - **تکمیل معماری برای مگاپروژه:**
     - ارزیابی خودکار ۷ گیت (`Engineering/IFC`، `Material 100% Reserved & Released`، `Physical Predecessor`، `QA/QC ITP/WQT/WPS`، `HSE/e-PTW/LOTO/SIMOPS`، `Crew/Resources`، `Contract/WO`) از طریق رویدادهای `domain_outbox` در Worker (`awp_evaluate`) تا وضعیت هر IWP به‌صورت لحظه‌ای به‌روز بماند.
     - محاسبه و نمایش KPI **موجودی کار بدون مانع (Constraint-Free Backlog ≥ 3 Weeks)** به‌تفکیک دیسیپلین، پیمانکار و CWA، با هشدار خودکار وقتی موجودی کار هر اکیپ زیر ۲۱ روز برسد.
2. **ردیابی SLA کارتابل (`Desk`) و تفویض اختیار/جانشین (`user_delegation`):**
   - اتصال جدول `user_delegation` (`163`) به `lib/reports/workflow.mjs` و `lib/db/repos/desk.mjs` تا هنگام مرخصی (`OOO`) هر تاییدکننده، کارتابل بدون توقف به جانشین مجاز با ثبت صریح `on_behalf_of` منتقل شود.
   - نمایش شاخص `Approval Bottleneck Velocity` (میانه و صدک ۹۰ زمان توقف در هر مرحله/گروه) در داشبورد مدیریت.
3. **خروج پردازش‌های سنگین از HTTP به صف PostgreSQL (`tools/worker.mjs`):**
   - جداسازی کامل استخر اتصال وب (`DATABASE_POOL_MAX=25` از طریق PgBouncer) از Worker (`DATABASE_POOL_MAX=10` مستقیم به PG16).
   - انتقال پردازش‌های سنگین: `ocr_batch`، `matview_refresh`، `dag_recompute`، `awp_evaluate`، `dossier_pdfa`، `cmms_sync`، `agent_sweep`.

---

### ستون ۳: هوشمندسازی پیش‌بینانه و قطعی (Deterministic + Predictive Intelligence)
1. **گراف واحد وابستگی‌ها (`Unified Dependency DAG`):**
   - جدول‌های `dep_node` و `dep_edge` (`159`) تمام گره‌ها را از `PO / Heat No / Doc Rev / VDRL` تا `Spool / Weld / IWP / Test Pack / Subsystem MC / RFC / RFSU` در یک گراف واحد پیوند می‌دهند.
   - **تکمیل کلیدی:** افزودن گره‌های `vdrl_item` و `preservation_plan` به `lib/intelligence/dag-builder.mjs` و ساخت رابط کاربری تعاملی در مسیر جدید `/intelligence` (متصل به `/api/intelligence`).
2. **موتور قطعی `Blast Radius → RFSU` و شبیه‌ساز `What-If`:**
   - موتور CPM (`lib/intelligence/cpm.mjs`) و `lib/intelligence/blast-radius.mjs` با تفکیک دقیق:
     - **Float Erosion (مصرف شناوری بدون تغییر تاریخ RFSU):** `delay <= TotalFloat`
     - **Critical Path Breach (شکست مسیر بحرانی و جابه‌جایی قطعی RFSU):** `delay > TotalFloat`
   - رابط کاربری شبیه‌ساز `What-If`: کاربر تاخیر فرضی (مثلاً «تاخیر ۱۴ روزه PO-1042» یا «فراخوان Heat No H-8821») را وارد می‌کند و بدون تغییر داده تولید، فهرست IWPها، Test Packها، MCها و روزهای تاخیر RFSU را فوراً می‌بیند.
3. **الگوریتم `Smart Material Reservation Swap`:**
   - پیاده‌شده در `lib/intelligence/material-swap.mjs`: یافتن اقلام رزروشده با کد `MESC` و سایز/متریال یکسان روی زیرسیستم‌های با `TotalFloat` بالا (`>= 15 روز`) و پیشنهاد جابه‌جایی اتمی رزرو به زیرسیستم روی مسیر بحرانی (`TotalFloat <= 3 روز`) با تأیید انسانی (HITL).
4. **پیش‌بینی تأخیرهای خاموش + خلاصه‌ساز مدیریتی (Control Tower Brief):**
   - **شاخص‌های قطعی (بدون LLM):**
     - `Vendor Slip Score`: میانگین وزنی تاخیر مایلستون‌های `po_milestone` هر وندور.
     - `Approval Bottleneck Velocity`: نرخ تجمع و دیرکرد امضا در هر گروه گردش کار.
     - `Welder/NDT Repair Rate Drift`: روند صعودی نرخ ریپیر هر جوشکار (روند ۵٪→۱۰٪ قبل از نقض سقف B31.3).
   - **لایه خلاصه‌ساز LLM (فقط روی خروجی تاییدشده موتور):** ایجنت `WorkfrontDailySynthesizer` صرفاً JSON خروجی قطعی موتور را دریافت کرده و خلاصه اجرایی روزانه فارسی/انگلیسی (Control Tower Brief) تولید می‌کند — هیچ محاسبه مهندسی به LLM سپرده نمی‌شود.

---

### ستون ۴: تبدیل همه اسناد به داده دیجیتال ساختاریافته (Document-to-Data / Tag-Centric)
1. **ستون فقرات یکپارچه `Tag-Centric / CFIHOS 1.5`:**
   - هر مدرک (ایزومتریک، P&ID، دیتاشیت، MTC، گزارش NDT، مدارک وندور VDRL، پیشنهاد فنی مناقصه) به `tag_id` / `line_id` / `mesc_code` / `heat_no` متصل است (`161`).
2. **پایپ‌لاین واحد استخراج برای کل اسناد پروژه:**
   - فاز اول (استخراج خام): Native Parser (`PCF/IDF`، `DEXPI`، `P6 .xer`، `MS Project XML`، `Excel`) در اولویت اول، و برای PDFهای اسکن‌شده پایپ‌لاین OCR/VLM از طریق `job_queue` (`ocr_batch`).
   - فاز دوم (اعتبارسنجی قطعی): موتورهای قواعد مهندسی، بررسی یکتایی، واحدها و سازگاری با کلاس خط/تجهیز.
   - فاز سوم (صف بازبینی ریسک‌محور + `edit-hotspots`): تعمیم `review-queue` و `edit-hotspots` از ایزومتریک به MTC، گزارش NDT و جداول TBE مناقصه.

---

## ۳. طراحی میگریشن‌های تکمیلی PostgreSQL (`166` تا `169`)

> تمام جداول جدید ملزم به `ENABLE + FORCE ROW LEVEL SECURITY`، سیاست `project_isolation` (و عنداللزوم `RESTRICTIVE contract_isolation`)، `GRANT TO app_rw / app_report` و ویوهای `security_invoker = true` هستند.

### میگریشن `166_rls_and_partitioning_readiness.sql` (تثبیت امنیت و مقیاس ۵۰۰k سرجوش)
```sql
-- 1. تکمیل سیاست RESTRICTIVE قراردادی روی report_recovery (میگریشن 165)
CREATE POLICY contract_isolation ON report_recovery AS RESTRICTIVE
  USING (contract_id IS NULL OR current_contract_id() IS NULL OR contract_id = current_contract_id())
  WITH CHECK (contract_id IS NULL OR current_contract_id() IS NULL OR contract_id = current_contract_id());

-- 2. ایندکس‌های ترکیبی تکمیلی برای مقیاس ۵۰۰ هزار سرجوش و ۴۰ هزار ایزومتریک
CREATE INDEX IF NOT EXISTS weld_proj_line_uid_idx ON weld (project_id, line_id, weld_uid);
CREATE INDEX IF NOT EXISTS ndt_proj_uid_cycle_idx ON ndt_record (project_id, weld_uid, method, repair_cycle DESC);
CREATE INDEX IF NOT EXISTS outbox_pending_idx ON domain_outbox (status, created_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS job_queue_claim_idx ON job_queue (status, priority, run_after) WHERE status IN ('queued', 'retry');
CREATE INDEX IF NOT EXISTS event_proj_sec_time_idx ON workflow_event (project_id, section, at DESC);
```
> **استراتژی Partitioning در مگاپروژه (PG16):** برای پروژه با بیش از ۵۰۰k سرجوش یا چند پروژه هم‌زمان، جداول `weld`، `ndt_record`، `workflow_event` و `domain_outbox` با پارتیشن‌بندی `HASH (project_id)` (۱۶ پارتیشن) یا `RANGE (created_at)` (ماهانه برای `workflow_event` و `domain_outbox`) به‌صورت آنلاین در بازه Maintenance پیاده‌سازی می‌شوند تا `VACUUM` و `EXPLAIN ANALYZE` زیر ۱۵ میلی‌ثانیه بمانند.

### میگریشن `167_dossier_pdfa_and_public_verify.sql` (لایه بدون کاغذ حقوقی)
```sql
ALTER TABLE dossier_package
  ADD COLUMN IF NOT EXISTS pdfa_storage_uri text NULL,
  ADD COLUMN IF NOT EXISTS pdfa_sha256      text NULL,
  ADD COLUMN IF NOT EXISTS pdfa_byte_size   bigint NULL,
  ADD COLUMN IF NOT EXISTS pdfa_generated_at timestamptz NULL;

-- جدول توکن عمومی راستی‌آزمایی QR (بدون افشای داده‌های داخلی پروژه)
CREATE TABLE IF NOT EXISTS public_attestation_index (
  verification_code text PRIMARY KEY,
  project_code      text NOT NULL,
  entity_type       text NOT NULL,
  document_label    text NOT NULL,
  payload_sha256    text NOT NULL,
  signature_b64     text NOT NULL,
  public_key_fp     text NOT NULL,
  signer_name       text NOT NULL,
  on_behalf_of_name text NULL,
  attested_at       timestamptz NOT NULL,
  status            text NOT NULL DEFAULT 'valid' CHECK (status IN ('valid', 'superseded', 'revoked'))
);
-- این جدول فاقد اطلاعات محرمانه تجاری است و برای مسیر عمومی /api/verify/public/[code] خوانده می‌شود.
GRANT SELECT, INSERT, UPDATE ON TABLE public_attestation_index TO app_rw;
GRANT SELECT ON TABLE public_attestation_index TO app_report;
```

### میگریشن `168_vdrl_po_gate_and_unified_intake.sql` (تکمیل زنجیره VDRL و Document-to-Data)
```sql
CREATE TABLE IF NOT EXISTS vdrl_requirement (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id        uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  po_id             uuid NOT NULL REFERENCES purchase_order(id) ON DELETE CASCADE,
  vdrl_code         text NOT NULL,
  title             text NOT NULL,
  required_for      text NOT NULL CHECK (required_for IN ('manufacturing', 'fat', 'shipment', 'mc')),
  document_id       uuid NULL REFERENCES document(id) ON DELETE SET NULL,
  due_on            date NULL,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'submitted', 'approved', 'rejected')),
  created_at        timestamptz NOT NULL DEFAULT now()
);
-- ENABLE + FORCE RLS + project_isolation + GRANT TO app_rw / app_report

CREATE TABLE IF NOT EXISTS unified_extraction_task (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id        uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  doc_kind          text NOT NULL CHECK (doc_kind IN ('isometric', 'pid', 'datasheet', 'mtc', 'ndt_report', 'vendor_bid', 'vdrl')),
  document_id       uuid NULL REFERENCES document(id) ON DELETE SET NULL,
  storage_uri       text NOT NULL,
  status            text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'extracting', 'needs_review', 'approved', 'rejected')),
  risk_score        numeric(5,2) NOT NULL DEFAULT 0,
  extracted_json    jsonb NOT NULL DEFAULT '{}'::jsonb,
  reviewed_json     jsonb NULL,
  edit_hotspots     jsonb NOT NULL DEFAULT '[]'::jsonb,
  reviewed_by       uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);
-- ENABLE + FORCE RLS + project_isolation + GRANT TO app_rw / app_report
```

### میگریشن `169_dcs_historian_tag_map.sql` (تکمیل فاز ۷: پل بهره‌برداری و تله‌متری)
```sql
CREATE TABLE IF NOT EXISTS dcs_tag_mapping (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id        uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  tag_id            uuid NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
  dcs_point_id      text NOT NULL,
  historian_tag     text NULL,
  engineering_unit  text NULL,
  range_low         numeric NULL,
  range_high        numeric NULL,
  alarm_hi          numeric NULL,
  alarm_hihi        numeric NULL,
  opc_node_id       text NULL,
  verified_at       timestamptz NULL,
  UNIQUE (project_id, dcs_point_id)
);
-- ENABLE + FORCE RLS + project_isolation + GRANT TO app_rw / app_report
```

---

## ۴. قراردادهای API جدید / تکمیلی

| مسیر API | متد | کاربرد |
|---|---|---|
| `/api/verify/public/[code]` | `GET` | راستی‌آزمایی عمومی QR امضای Ed25519 (بدون نیاز به نشست، با Rate-Limit) |
| `/api/dossier` | `POST` (`kind=compile_pdfa`) | ثبت کار غیرهم‌زمان تولید PDF/A-2b کتابچه نهایی کیفیت در `job_queue` و دریافت فایل نهایی |
| `/api/intelligence` | `GET` / `POST` | دریافت گراف DAG، اجرای What-If (`blast_radius`)، پیشنهاد و اعمال `material_swap` و شاخص‌های تاخیر خاموش (متصل به صفحه جدید `/intelligence`) |
| `/api/vdrl` | `GET` / `POST` | مدیریت تعهدات مدارک وندور متصل به PO و گیت آزادسازی FAT/Shipment |
| `/api/intake/unified` | `GET` / `POST` | صف یکپارچه استخراج و بازبینی ریسک‌محور برای MTC، گزارش NDT و پیشنهادهای فنی مناقصه |
| `/api/jobs` | `GET` / `POST` | پایش صف کارها، Retry کارهای ناموفق و مشاهده وضعیت Worker در `/admin` |

---

## ۵. معماری استقرار On-Premise و استراتژی جداسازی کامل PGlite از Production

### توپولوژی استقرار On-Premise
فایل [deploy/docker/docker-compose.prod.yml](file:///home/agydev/workspaces/github/epc/deploy/docker/docker-compose.prod.yml) پایه آماده دارد (PostgreSQL 16 + PgBouncer + MinIO + Migrate + Stateless App + Worker). برای سرور لینوکس فعلی (بدون نیاز به بازسازی سرور) نیز دو سرویس هم‌زمان تعریف می‌شود:
1. **`epc-live.service` (Stateless Next.js):** متصل به `DATABASE_URL=postgres://epc_app:...@127.0.0.1:6432/epc` (PgBouncer)، `DB_AUTO_MIGRATE=off`، `ALLOW_PGLITE_IN_PROD` **حذف‌شده**.
2. **`epc-live-worker.service` (`tools/worker.mjs`):** سرویس systemd مستقل متصل مستقیم به PostgreSQL 16 (`127.0.0.1:5432`) با `Restart=always` جهت اجرای مداوم Outbox، MatView Refresh، DAG/AWP Recompute، تولید PDF/A-2b و ایجنت‌ها.

### برنامه مهاجرت بدون افت داده از PGlite به PostgreSQL 16 (Zero-Data-Loss Cutover)
1. **پیش‌نیاز:** تهیه نسخه پشتیبان کامل از `/var/lib/epc-live/db` و ساخت دیتابیس `epc_prod` روی `postgresql@16-main.service` با نقش‌های کم‌دسترس `epc_owner` (میگریشن)، `app_rw` (اپلیکیشن) و `app_report` (گزارش‌دهی).
2. **اجرای میگریشن‌ها:** `DATABASE_URL=postgres://epc_owner:...@127.0.0.1:5432/epc_prod npm run db:migrate` (اعمال هر ۱۶۵+ میگریشن با `pg_advisory_lock`).
3. **ابزار انتقال داده (`tools/migrate-pglite-to-pg.mjs`):** توقف موقت `epc-live.service` (۵ دقیقه)، استخراج ردیف‌های جداول فعال از PGlite به ترتیب توپولوژیک کلیدهای خارجی (`pg_dump` منطقی JSON/COPY)، درج در `epc_prod` با `session_replication_role = replica` و تطبیق تعداد ردیف (`COUNT(*)`) و SHA-256 برای هر جدول.
4. **سوئیچ نهایی:** تنظیم `DATABASE_URL` و حذف `ALLOW_PGLITE_IN_PROD=1` در `/etc/epc-live/runtime.env`، فعال‌سازی `epc-live-worker.service` و ری‌استارت `epc-live.service`.
5. **مرز قطعی PGlite:** از آن لحظه، `PGlite` **منحصراً** برای اجرای سریع تست‌های CI/توسعه محلی (`db/test/*.mjs`) استفاده می‌شود و در محیط Production اجرای PGlite توسط `assertProductionDatabaseConfig()` مسدود می‌ماند.
