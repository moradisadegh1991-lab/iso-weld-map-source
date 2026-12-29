# ۰۴ — نقشه راه جامع تکمیل، تثبیت و استقرار مگاپروژه (اپیک‌ها و PRهای اتمی)

- **خط مبنا (`Baseline`):** کامیت **`3f96c92`** (`master`, `2026-12-29` — ۱۵۴ فایل میگریشن تا شماره `165`).
- **نکته مهم:** بخش عمده‌ای از زیرساخت‌های فازهای ۰ تا ۳ در موج ۶ (`f9fd625`..`38a5372`) در لایه دیتابیس و Backend ساخته و تست شده‌اند. این نقشه راه ضمن ثبت دقیق PRهای تکمیل‌شده، **PRهای اتمی باقی‌مانده** برای بستن کامل شکاف‌های UI، استقرار PostgreSQL 16 + Worker، تولید PDF/A-2b، تست بار ۵۰۰k سرجوش و همگام‌سازی کامل مستندات را مشخص می‌کند.

---

## وضعیت خط مبنا: PRهای قبلاً ادغام‌شده در `master` (`3f96c92`)

| کد PR | وضعیت | هش کامیت | دستاورد واقعی در کد |
|---|---|---|---|
| `PR-0.1` | ✅ ادغام‌شده | `f9fd625` | میگریشن `155` (FORCE RLS + `app.contract_id` RESTRICTIVE + تریگر Append-Only + `pg_advisory_lock` + گارد تولید PGlite) |
| `PR-0.2` | ✅ ادغام‌شده | `5bf85d7` | میگریشن `156` (ایندکس‌های مگاپروژه + ۳ MatView با پوشش `v_mv_*` + `tools/bench-megaproject.mjs`) |
| `PR-0.3` | ✅ ادغام‌شده | `2646cb3` | میگریشن `157` (`domain_outbox` + `job_queue` + `tools/worker.mjs` + `deploy/docker/docker-compose.prod.yml`) |
| `PR-1.1` | ✅ ادغام‌شده | `74bc753` | میگریشن `161` (`heat_no` روی `weld_execution` + `cfihos_class/property`) |
| `PR-1.2` | ✅ ادغام‌شده | `e97172e` | میگریشن `158` (AWP CWA/CWP/IWP + ماتریس ۷-گیت + UI `/workfront`) |
| `PR-1.3` | ✅ ادغام‌شده | `b54b018` | میگریشن `159` (CPM + Unified DAG + Blast Radius → RFSU + Material Swap — Backend) |
| `PR-2.1` | ✅ ادغام‌شده | `7f86585` | میگریشن `160` (PQ + AVL PO Gate + TBE/CBE چندارزی + LOA + Bonds + Claims + UI `/tenders`) |
| `PR-2.2` | ✅ ادغام‌شده | `59bba6e` | پارسر و ایمپورت/اکسپورت Primavera P6 `.xer` (Backend) |
| `PR-2.3` | ✅ ادغام‌شده | `343c5a9` | ایمپورترهای Native `PCF/IDF` و `DEXPI` + Revision Delta (Backend) |
| `PR-2.4` | ✅ ادغام‌شده | `e718924` | میگریشن `162` (PO Milestones + FAT→Punch + Preservation MC Gate + LOTO e-PTW Gate — Backend) |
| `PR-3.1` | ✅ ادغام‌شده | `26a3ed5` | میگریشن `163` (امضای Ed25519 + تفویض OOO + Final QC Dossier JSON + `/verify/[code]`) |
| `PR-3.2` | ✅ ادغام‌شده | `04ceed0` | عملیات آفلاین `weld_assign`، `ndt_shot`، `ptw_gas_test` در `/field` |
| `PR-3.3` | ✅ ادغام‌شده | `d30f160` | میگریشن `164` (CFIHOS 1.5 Export + آداپتور SAP PM/Maximo + O&M/WO/TAR/RBI + UI `/maintenance`) |
| `PR-WF20` | ✅ ادغام‌شده | `3f96c92` | میگریشن `165` (فیلدهای شرطی/اعشاری/متن بلند، قفل سبز/قرمز محدوده، درخت کد فرم‌ها، بازیابی ۲۴ ساعته، نوتیفیکیشن، احجام دوگانه، سقف ۱۰۰٪) |

---

## نقشه راه اجرایی PRهای اتمی باقی‌مانده (Completion & Megaproject Readiness)

### فاز ۰ (تثبیت نهایی، تست یکپارچه، Cutover به PG16 و پاک‌سازی بدهی فنی)

#### `PR-0.4` — یکپارچه‌سازی ۱۶ تست گمشده در CI، سخت‌سازی RLS میگریشن `165` و بازنویسی `README.md`
- **فایل‌های هدف:**
  - `db/migrations/166_rls_and_partitioning_readiness.sql` (افزودن سیاست `RESTRICTIVE contract_isolation` روی `report_recovery` + ایندکس‌های ترکیبی `weld`/`ndt_record`/`domain_outbox`/`job_queue`/`workflow_event`)
  - `package.json` (اتصال تمام ۱۶ تست جدید از جمله `security-and-scale.mjs`, `awp.mjs`, `intelligence.mjs`, `job-queue.mjs`, `pre-epc-tendering.mjs`, `eps-xer.mjs`, `native-engineering.mjs`, `weld-heat-cfihos.mjs`, `preservation-loto.mjs`, `attestation-dossier.mjs`, `field-extended.mjs`, `cmms-cfihos.mjs`, `workflow-overhaul-20.mjs`, `agents.mjs` به `db:test` و `db:test:pg`)
  - `README.md` (بازنویسی کامل متناسب با پلتفرم جامع Digital EPC، حذف ارجاع قدیمی Power BI، مستندسازی استقرار PG16 + Worker)
- **معیار پذیرش (Acceptance Criteria):**
  - ۱۰۰٪ فایل‌های `db/test/*.mjs` (۱۵۰/۱۵۰) در `package.json` پوشش داده شده و روی PGlite و PG16 سبز شوند.
  - `pg-scope.mjs` ایزولاسیون قراردادی `report_recovery` را تایید کند.
  - صفر خطای `tiles:map` و `i18n`.

#### `PR-0.5` — مهاجرت عملیاتی Production از PGlite به PostgreSQL 16 + راه‌اندازی `epc-live-worker.service` + تست بار ۵۰۰k سرجوش
- **فایل‌های هدف:**
  - `tools/migrate-pglite-to-pg.mjs` (ابزار مهاجرت بدون افت داده با تطبیق `COUNT(*)` و چک‌سام هر جدول)
  - `deploy/vps/epc-live-worker.service` (سرویس systemd مستقل برای `tools/worker.mjs`)
  - `app/admin/page.jsx` (افزودن تب پایش `job_queue` و `domain_outbox` متصل به `/api/jobs` با قابلیت Retry)
  - `tools/bench-megaproject.mjs` (گسترش بنچمارک به ۵۰ هزار ایزو / ۵۰۰ هزار سرجوش + ۲۰۰ درخواست هم‌زمان روی PG16)
- **معیار پذیرش:**
  - سرور زنده بدون `ALLOW_PGLITE_IN_PROD=1` روی PostgreSQL 16 + PgBouncer و همراه با `epc-live-worker.service` فعال شود.
  - کوئری‌های `v_mv_fact_weld` و `v_mv_spool_stage` در مقیاس ۵۰۰k سرجوش زیر `100ms` (صدک ۹۵) پاسخ دهند.
  - تست `tools/worker.mjs --once` کارهای Outbox و `matview_refresh` را بدون قفل کردن وب اجرا کند.

---

### فاز ۱ (بستن شکاف‌های UI ستون فقرات داده، AWP و موتور هوش پیش‌بینانه)

#### `PR-1.4` — داشبورد تعاملی هوش پیش‌بینانه (`/intelligence`: Blast Radius → RFSU، What-If و Smart Material Swap)
- **فایل‌های هدف:**
  - `app/intelligence/page.jsx` (صفحه جدید متصل به `/api/intelligence`)
  - `components/intelligence/BlastRadiusPanel.jsx` (نمایش تفکیک‌شده **Float Erosion** در برابر **Critical Path Breach** تا RFSU + جدول IWPها و Test Packهای متأثر)
  - `components/intelligence/MaterialSwapPanel.jsx` (لیست پیشنهادهای Smart Material Reservation Swap بین زیرسیستم‌های با Float بالا و مسیر بحرانی با دکمه تأیید انسانی HITL)
  - `lib/intelligence/silent-delays.mjs` (محاسبه قطعی `Vendor Slip Score`، `Approval Bottleneck Velocity` و `Welder/NDT Repair Rate Drift`)
  - `lib/platform/navigation.mjs` + `lib/i18n/`
- **تست E2E:** توسعه سناریوی **DM-Water Pump** — تزریق تاخیر ۱۰ روزه روی PO پمپ ← تایید گزارش Blast Radius با تفکیک Float Erosion/Breach ← اجرای Swap متریال MESC یکسان ← تایید برگشت تاریخ RFSU.

#### `PR-1.5` — پنل ردیابی شماره ذوب (`Heat Recall Impact`) و تکمیل اتصال Outbox به AWP 7-Gate
- **فایل‌های هدف:**
  - `components/piping/HeatRecallModal.jsx` و اتصال در `app/warehouse/page.jsx` و `app/piping/execution/page.jsx` (نمایش فوری همه سرجوش‌ها، اسپول‌ها، Test Packها و IWPهای متأثر از رد شدن یک MTC/Heat Number با قفل خودکار)
  - `lib/db/repos/warehouse.mjs` و `lib/db/repos/doc-control.mjs` (انتشار رویدادهای `mtc.quarantined` و `doc.superseded` روی `domain_outbox` برای بازمحاسبه خودکار ۷ گیت IWPها در Worker)
- **تست E2E:** قرنطینه کردن Heat Number یک لوله در سناریوی **Furnace F-110** ← بازمحاسبه خودکار گیت متریال IWP مربوطه در Worker ← تغییر وضعیت IWP از `ready` به `blocked` در کمتر از ۵ ثانیه.

---

### فاز ۲ (بستن شکاف‌های UI ابتدای چرخه: P6 `.xer`، `PCF/IDF`، `DEXPI`، VDRL و Preservation/LOTO)

#### `PR-2.5` — اتصال UI ایمپورت/اکسپورت Primavera P6 `.xer` و فایل‌های Native مهندسی (`PCF/IDF` و `DEXPI`)
- **فایل‌های هدف:**
  - `app/eps/page.jsx` (افزودن گزینه `Primavera P6 (.xer)` به مودال `ImportPlan` + دکمه Export `.xer` متصل به `/api/eps/xer`)
  - `app/piping/page.jsx` (افزودن دکمه آپلود مستقیم `PCF / IDF` با پیش‌نمایش غیرمخرب `Revision Delta` متصل به `/api/piping/pcf`)
  - `app/pid/page.jsx` (افزودن دکمه ایمپورت `DEXPI XML` متصل به `lib/pid/dexpi-parser.mjs` + انتشار مستقیم Line List / Equipment / Instrument به Tag Spine از طریق `/api/pid/publish`)
- **معیار پذیرش:** وارد کردن فایل نمونه `.xer` از UI ← ایجاد ساختار WBS/Activities با تطابق `Total Float`؛ وارد کردن دو رویژن `PCF` از UI ← حفظ سابقه جوش/تست‌های تغییرنکرده و نمایش هشدار دوباره‌کاری برای جوش‌های حذف/تغییریافته.

#### `PR-2.6` — اتصال UI حفاظت تجهیزات (`Preservation`)، LOTO، Tie-in و مایلستون‌های Expediting/TPI + گیت VDRL
- **فایل‌های هدف:**
  - `db/migrations/168_vdrl_po_gate_and_unified_intake.sql` (`vdrl_requirement` + `unified_extraction_task`)
  - `app/precom/page.jsx` (افزودن تب‌های `Preservation` و `Tie-In` متصل به `/api/preservation`)
  - `app/hse/page.jsx` (افزودن تب `LOTO Certificates` متصل به `/api/preservation` و نمایش مسدود شدن e-PTW بدون ایزولاسیون فعال)
  - `app/procurement/page.jsx` (افزودن زیرفرم `PO Milestones / FAT / TPI` و `VDRL Gate`)
- **معیار پذیرش:** ثبت عدم انطباق در FAT از UI ← ایجاد خودکار Punch رده A؛ تلاش برای صدور MC با Preservation معوق ← مسدود شدن با خطای قطعی.

#### `PR-2.7` — صف یکپارچه Document-to-Data برای MTC، گزارش NDT و پیشنهادهای فنی مناقصه (با `edit-hotspots`)
- **فایل‌های هدف:**
  - `lib/intake/unified-pipeline.mjs`, `app/api/intake/unified/route.js`, `app/documents/intake/page.jsx`
  - انتقال اجرای OCR دسته‌ای به `tools/worker.mjs` (`ocr_batch`) و ثبت فیلدهای پرتصحیح در `edit_hotspots`.
- **معیار پذیرش:** آپلود PDF نمونه MTC و گزارش RT ← استخراج ساختاریافته در Worker ← ورود به صف بازبینی ریسک‌محور ← پس از تایید مهندس، ثبت خودکار در `material_certificate` و `ndt_record`.

---

### فاز ۳ (لایه بدون کاغذ حقوقی PDF/A-2b، راستی‌آزمایی عمومی QR، PWA آفلاین و پل O&M/DCS)

#### `PR-3.4` — تولید باینری آرشیوی **PDF/A-2b** کتابچه کیفیت + UI صدور Dossier + راستی‌آزمایی عمومی QR بدون لاگین
- **فایل‌های هدف:**
  - `db/migrations/167_dossier_pdfa_and_public_verify.sql` (`pdfa_*` روی `dossier_package` + جدول `public_attestation_index`)
  - `lib/dossier/pdfa-renderer.mjs` + هندلر `dossier_pdfa` در `tools/worker.mjs` (تولید PDF/A-2b با فونت فارسی، QR روی هر صفحه، ادغام پیوست‌های MTC/NDT)
  - `app/api/verify/public/[code]/route.js` + به‌روزرسانی `app/verify/[code]/page.jsx` (راستی‌آزمایی عمومی QR بدون نیاز به لاگین)
  - `app/completions/page.jsx` و `app/handover/page.jsx` (دکمه «تولید و مهروموم کتابچه نهایی کیفیت (PDF/A + QR)» متصل به `/api/dossier`)
- **تست E2E:** تکمیل کل چرخه **DM-Water Pump** (از PO تا MC) ← اجرای `dossier_pdfa` در Worker ← دریافت فایل PDF/A-2b با SHA-256 معتبر ← اسکن کد QR در حالت بدون لاگین (`/verify/[code]`) ← نمایش وضعیت `معتبر / Valid`.

#### `PR-3.5` — تکمیل PWA آفلاین (آپلود عکس Chunked + چک‌لیست‌های ITP/Preservation/Loop-Check) و اتصال O&M/CMMS + DCS/Historian
- **فایل‌های هدف:**
  - `db/migrations/169_dcs_historian_tag_map.sql` (`dcs_tag_mapping`)
  - `app/field/page.jsx`, `lib/field/ops.mjs`, `lib/client/offline-store.mjs` (همگام‌سازی عکس آفلاین + چک‌لیست‌های ITP، Preservation و Loop-Check)
  - `lib/cmms/connector.mjs` + هندلر `cmms_sync` در `tools/worker.mjs` (ارسال تکرارپذیر با Retry و OAuth2/Token به SAP PM / IBM Maximo)
  - `app/maintenance/page.jsx` (افزودن تب نگاشت تگ‌های DCS/Historian و نمایش لاگ `cmms_sync_log`)
- **تست E2E:** توسعه سناریوی **Furnace F-110** از نصب کوره تا Loop Check آفلاین، صدور RFSU، نگاشت تگ‌های DCS و تولید بسته تحویل CFIHOS 1.5 + ارسال دستور کار PM به آداپتور SAP PM/Maximo.

---

## اولویت‌بندی اجرایی پیشنهادی (بالاترین اثر فوری)

۱. **`PR-0.4`** (بستن حفره CI روی ۱۶ تست جدید + RLS قراردادی `report_recovery` + ایندکس‌های مقیاس + همگام‌سازی `README.md`)
۲. **`PR-0.5`** (مهاجرت سرور زنده از PGlite به PostgreSQL 16 + راه‌اندازی `epc-live-worker.service` + تب پایش Job Queue در `/admin` + بنچمارک مقیاس)
۳. **`PR-1.4`** (ساخت رابط کاربری تعاملی `/intelligence` برای موتورهای آماده Blast Radius → RFSU، شبیه‌ساز What-If و Smart Material Swap — تبدیل سرمایه‌گذاری Backend به ارزش فوری مدیریتی)
