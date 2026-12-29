# گزارش ۴: نقشه راه جامع تکمیل پلتفرم (Master Completion Roadmap — Epics & Atomic PRs)

> این نقشه راه تمام شکاف‌های شناسایی‌شده در گزارش‌های ۱ تا ۳ را به **۴ فاز اجرایی** و **۱۶ PR اتمی، مستقل و قابل تست** می‌شکند. هر PR دارای فایل‌های هدف دقیق، شماره میگریشن، معیار پذیرش (Acceptance Criteria) و پوشش تست سناریوی End-to-End (گسترش سناریوهای واقعی **DM-Water Pump** در `lib/scenario/dm-pump.mjs` و **Furnace F-110** در `tools/load-furnace.mjs`) است.

---

## فاز ۰: تثبیت، امنیت دیتابیس، مقیاس‌پذیری و پاک‌سازی بدهی فنی

### PR-0.1 — سخت‌سازی RLS، توابع SQL، تغییرناپذیری ممیزی و تفکیک PGlite از Production
- **میگریشن:** `db/migrations/155_security_rls_audit_hardening.sql`
- **فایل‌های هدف:**
  - `db/migrations/155_security_rls_audit_hardening.sql`
  - `lib/db/scope.mjs` (تنظیم `app.contract_id` در کنار `app.project_id` و fail-fast برای PGlite در پروداکشن)
  - `lib/db/migrate.mjs` (افزودن `pg_advisory_lock` برای جلوگیری از Race در استقرار چند-اینستنسی)
  - `lib/server/db.mjs`
  - `db/test/pg-scope.mjs` (افزودن تست‌های ایزولاسیون `app.contract_id` و ممیزی غیرقابل تغییر)
- **معیار پذیرش (Acceptance Criteria):**
  1. `FORCE ROW LEVEL SECURITY` روی `revision_carry_op` و `revision_carry_map` فعال و در تست PG تایید شود.
  2. `company_renamed()` دارای `SET search_path = public, pg_temp` باشد؛ توابع `138`/`144`/`145` بازبینی و امن شوند.
  3. با ست شدن `app.contract_id`، هیچ کوئری‌ای نتواند رکورد قرارداد دیگر را روی جداول مالی/قراردادی بخواند یا ویرایش کند (حتی بدون شرط `WHERE` در اپلیکیشن).
  4. هر `UPDATE`/`DELETE` روی `extraction_edit` و `planning_identifier_audit` در سطح DB Trigger رد شود.
  5. در `NODE_ENV=production` بدون `DATABASE_URL` (و بدون `ALLOW_PGLITE_IN_PROD=1`) سرور با خطای شفاف متوقف شود.
- **تست E2E:** گسترش `db/test/contract-overhaul-integration.mjs` روی `postgres:16` با سناریوی نشت عمدی کوئری بدون `WHERE contract_id`.

### PR-0.2 — ایندکس‌های مگاپروژه، Materialized Views و خروج عملیات سنگین از `withProject`
- **میگریشن:** `db/migrations/156_megaproject_indexes_and_matviews.sql`
- **فایل‌های هدف:**
  - `db/migrations/156_megaproject_indexes_and_matviews.sql`
  - `lib/db/repos/kpi.mjs` (حذف N+1 و خواندن از `mv_fact_weld` / `mv_spool_stage` / `mv_subsystem_readiness`)
  - `lib/db/repos/eps-activities.mjs` (تجمیع یک‌جای `report_version` به‌جای N+1)
  - `app/api/piping/reports/route.js`, `app/api/doc-intake/route.js`, `app/api/agents/route.js` (بستن `withProject` پیش از تولید `.xlsx` / پارس PDF / تماس LLM)
  - `tools/bench-megaproject.mjs` (اسکریپت جدید تولید داده مصنوعی ۵۰ هزار سرجوش / ۲ هزار ایزو و بنچمارک `EXPLAIN ANALYZE`)
- **معیار پذیرش:**
  1. `EXPLAIN ANALYZE` روی `reporting.mv_fact_weld` و `kpi_subsystem_readiness` با ۵۰ هزار سرجوش زیر **150ms** و بدون Sequential Scan روی `weld`/`ndt_record` باشد.
  2. هیچ تماس شبکه LLM یا `XLSX.write` یا `readPdf` داخل بلاک `withProject` باقی نماند.
  3. تمام ویوهای جدید روی Materialized Views دارای `WITH (security_invoker = true)` باشند.
- **تست E2E:** اجرای `tools/bench-megaproject.mjs` در تست بار روی PG 16 + عبور کامل `db/test/reporting.mjs` و `db/test/kpi.mjs`.

### PR-0.3 — صف کار غیرهم‌زمان PostgreSQL (`domain_outbox` + `job_queue`) و استقرار Docker On-Premise
- **میگریشن:** `db/migrations/157_async_outbox_and_jobs.sql`
- **فایل‌های هدف:**
  - `db/migrations/157_async_outbox_and_jobs.sql`
  - `lib/jobs/queue.mjs`, `lib/jobs/outbox.mjs`, `tools/worker.mjs`
  - `app/api/jobs/route.js`, `app/api/jobs/[id]/route.js`
  - `lib/intake/ocr-queue.mjs` (جایگزینی صف فرّار RAM با `job_queue`)
  - `app/api/read-local/route.js` (پشتیبانی حالت Async Job با سقف هم‌زمانی کارگر پایتون)
  - `deploy/docker/docker-compose.prod.yml`, `deploy/docker/Dockerfile`
- **معیار پذیرش:**
  1. کارهای OCR، تولید Excel سنگین و Sweep عامل‌ها در `job_queue` پایدار بمانند و پس از ری‌استارت Worker بدون گم‌شدن ادامه یابند.
  2. دو Worker موازی با `FOR UPDATE SKIP LOCKED` هیچ کاری را دوبار اجرا نکنند.
  3. `docker compose -f deploy/docker/docker-compose.prod.yml config` معتبر و بدون خطا باشد.
- **تست E2E:** تست جدید `db/test/job-queue-concurrency.mjs` روی PG 16 با شبیه‌سازی کرش کارگر و بازیابی خودکار.

### PR-0.4 — اصلاح CI، یکپارچه‌سازی Test Runner، اتصال تست‌های یتیم و همگام‌سازی `README.md` / `CLAUDE.md`
- **میگریشن:** ندارد
- **فایل‌های هدف:**
  - `tools/run-db-tests.mjs` (جایگزین رشته غول‌پیکر `package.json:16` با کشف خودکار همه `db/test/*.mjs` + تفکیک PGlite/PG)
  - `package.json`, `.github/workflows/eval.yml`, `README.md`, `CLAUDE.md`
  - `eval/cases/golden/` (افزودن ۵ ایزومتریک آلیاژی/بخار/PWHT برای شکستن انحصار ۵۴/۵۶ HDPE)
- **معیار پذیرش:**
  1. هر ۳ سوئیت یتیم (`agents.mjs`, `contract-overhaul-integration.mjs`, `workflow-requests-pms-copy.mjs`) و `eval:pid` در CI اجرا و سبز شوند.
  2. `README.md` و `CLAUDE.md` دقیقاً با کد واقعی (۵۵ صفحه، ۳ ارائه‌دهنده LLM، PG اجباری پروداکشن، تست‌های واقعی) هم‌تراز شوند.
  3. خطای ساختاری در `db/test/pg-scope.mjs`: در CI وقتی `CI=true` باشد، نبود `PG_TEST_URL` باید Fail شود نه `SKIPPED (exit 0)`.

---

## فاز ۱: ستون فقرات داده، AWP (۷-گیت)، CPM و موتور Blast Radius تا RFSU

### PR-1.1 — تکمیل ستون فقرات Tag-Centric: ردیابی Heat No تا سرجوش، اتصال BOM↔Lot و CFIHOS
- **میگریشن:** `db/migrations/158_weld_heat_traceability_and_cfihos.sql`
- **فایل‌های هدف:**
  - `db/migrations/158_weld_heat_traceability_and_cfihos.sql`
  - `lib/db/repos/execution.mjs`, `lib/db/repos/joint.mjs`, `lib/db/repos/warehouse.mjs`, `lib/db/repos/bom-allocation.mjs`
  - `lib/db/repos/asset.mjs` (اتصال `cmms` و `vendor` به `/asset` و حذف از `NOT_HELD`)
  - `lib/db/repos/handover.mjs` (تعمیم `asset_master` به `instrumentation`/`electrical` + ثبت کلاس/پراپرتی CFIHOS)
  - `app/piping/welding/page.jsx`, `app/asset/page.jsx`
- **معیار پذیرش:**
  1. هنگام ثبت جوش در `weld_execution`، شماره ذوب طرف A/B (`lot_id_a`/`lot_id_b`) و الکترود (`consumable_lot_id`) قابل ثبت و از لات‌های آزادشده انبار قابل ردیابی باشد.
  2. در صورت رد دیرهنگام MTC یک لات (`recall`)، سیستم دقیقاً فهرست **سرجوش‌ها، اسپول‌ها و تگ‌های متأثر** را برگرداند.
  3. صفحه `/asset` کل زنجیره Digital Thread یک تگ شامل `PO / Vendor / MTC / PM Plan / SPIR / DCS` را یکجا نمایش دهد.
- **تست E2E (توسعه DM-Water Pump):** در `lib/scenario/dm-pump.mjs`، یک لات لوله پس از جوشکاری دو سرجوش به حالت `MTC Rejected` برود و گزارش Recall دقیقاً هر دو سرجوش و Test Pack مرتبط را مسدود کند.

### PR-1.2 — ماژول Smart Work Front مبتنی بر AWP (`CWP / EWP / IWP`) و ماتریس ۷-گیت
- **میگریشن:** `db/migrations/159_awp_work_packages.sql`
- **فایل‌های هدف:**
  - `db/migrations/159_awp_work_packages.sql`
  - `lib/awp/gates.mjs` (موتور قطعی ۷-گیت: IFC، Material 100%، Precedence، ITP/WQT، HSE/SIMOPS/Equipment، Crew، Contract/WO)
  - `lib/db/repos/awp.mjs`, `app/api/awp/route.js`, `app/api/awp/iwp/[id]/evaluate/route.js`
  - `app/workfront/page.jsx` (ارتقا به داشبورد AWP با کارت KPI «موجودی ۳ هفته کار بدون مانع» + ماتریس ۷-گیت رنگی برای هر IWP)
- **معیار پذیرش:**
  1. هیچ IWPای بدون سبز شدن هر ۷ گیت (یا ثبت Waiver رسمی دارای مجوز برای گیت‌های مجاز به چشم‌پوشی) وارد وضعیت `issued` نشود.
  2. KPI «هفته‌های کار بدون مانع (Constraint-Free Backlog Weeks)» به تفکیک هر رشته و پیمانکار محاسبه و زیر ۲ هفته هشدار دهد.
- **تست E2E (توسعه DM-Water Pump):** ساخت IWP نصب پمپ و پایپینگ DM-Water؛ اثبات قفل‌شدن IWP وقتی هر یک از ۷ گیت (مثلاً انقضای بازرسی جرثقیل، یا رویژن غیر-IFC نقشه، یا کسری ۱ فلنج) باز است، و آزادشدن خودکار پس از رفع آخرین مانع.

### PR-1.3 — موتور قطعی CPM، گراف واحد وابستگی (Unified DAG)، Blast Radius → RFSU و شبیه‌ساز What-If
- **میگریشن:** `db/migrations/160_unified_dependency_dag_and_cpm.sql`
- **فایل‌های هدف:**
  - `db/migrations/160_unified_dependency_dag_and_cpm.sql`
  - `lib/intelligence/cpm.mjs` (Forward/Backward Pass واقعی روی `activity_relation` + تقویم کاری قرارداد ← `ES/EF/LS/LF/TotalFloat/FreeFloat/CriticalPath`)
  - `lib/intelligence/dag-builder.mjs` (ساخت و به‌روزرسانی افزایشی `dep_node` و `dep_edge` از `domain_outbox`)
  - `lib/intelligence/blast-radius.mjs` (محاسبه `Float Erosion` vs `Critical Path Breach` تا `RFSU` + موتور `What-If`)
  - `app/api/intelligence/{dag,blast-radius,what-if}/route.js`, `app/controls/page.jsx` و `app/agents/page.jsx`
- **معیار پذیرش:**
  1. `total_float_hr_cnt` و `free_float_hr_cnt` فعالیت‌های EPS به‌صورت قطعی از روابط و تقویم محاسبه شوند (نه عدد تایپی).
  2. تأخیر ۵ روزه روی PO با `Total Float = 18d` به‌عنوان `float_erosion` (بدون تغییر RFSU) و تأخیر ۲۵ روزه به‌عنوان `critical_breach` با `rfsu_slip_days = 7` گزارش شود.
  3. شبیه‌ساز `What-If` هیچ ردیفی در جداول اجرایی تغییر ندهد.
- **تست E2E (توسعه Furnace F-110):** اجرای CPM روی برنامه واقعی ۸۷۵ مرحله‌ای کوره F-110 (`data/f10/F10.xml`)، استخراج مسیر بحرانی، تزریق تأخیر ۲۰ روزه روی تجهیز بحرانی و راستی‌آزمایی `rfsu_slip_days` قطعی.

### PR-1.4 — الگوریتم Smart Material Reservation Swap + تعمیر اتوبوس رویداد و باگ‌های Agentic Control Tower
- **میگریشن:** ندارد (از `151`, `157`, `160` استفاده می‌کند)
- **فایل‌های هدف:**
  - `lib/intelligence/material-swap.mjs` (الگوریتم تطبیق MESC + Float بالا ← مسیر بحرانی + بررسی ETA محموله ورودی)
  - `lib/agents/workflow-sla-watchdog.mjs` (**رفع باگ خط ۴۱**: جایگزینی `rep.created_at` با `wf.arrivedAt(snap, stageSeq)` + کسر روزهای تعطیل تقویم قرارداد)
  - `lib/agents/orchestrator.mjs` (**رفع باگ خط ۲۶۴**: امکان اجرای L3 در `worker` با شناسه `system_agent`)
  - `lib/agents/events.mjs` + اتصال `emitAgentEvent` از طریق `domain_outbox` در `procurement.mjs`, `contracts.mjs`, `doc-control.mjs`, `planning.mjs`, `warehouse.mjs`
  - `lib/agents/executor.mjs` (افزودن اکشن‌های HITL جدید: `execute_material_swap`, `draft_ncr`, `send_vendor_expedite_notice`)
  - `lib/intelligence/silent-delays.mjs` (`Vendor Slip Score`, `Approval Bottleneck Velocity`, `Repair Rate Drift` + Daily Executive Brief)
- **معیار پذیرش:**
  1. با ثبت کسری متریال در یک IWP بحرانی و وجود رزرو همان MESC روی زیرسیستم با `Total Float >= 20d`، پیشنهاد `execute_material_swap` با تعداد روزهای نجات‌یافته RFSU در `/agents` ثبت و پس از تایید انسانی، رزرو اتمیک جابه‌جا شود.
  2. گزارش تازه‌وارد به مرحله ۲ دیگر به‌اشتباه راکد شناخته نشود.
  3. تغییر تاریخ `po_forecast` از طریق `domain_outbox` به‌صورت خودکار عامل `material_shortage` و `blast_radius` را بیدار کند.
- **تست E2E:** گسترش `db/test/agents.mjs` با سناریوی کامل Swap متریال بین دو زیرسیستم DM-Water و F-110 + تایید HITL.

---

## فاز ۲: تکمیل ابتدای چرخه (Pre-EPC & EPC Tendering)، ایمپورت‌های بومی و شکاف‌های مهندسی/راه‌اندازی

### PR-2.1 — ماژول PQ، فهرست سازندگان مجاز (AVL)، مناقصه لایسنسور/طراح/پیمانکار EPC و تضامین/Claims
- **میگریشن:** `db/migrations/161_pre_epc_tendering_pq_avl.sql`
- **فایل‌های هدف:**
  - `db/migrations/161_pre_epc_tendering_pq_avl.sql`
  - `lib/tendering/scoring.mjs` (موتور قطعی TBE/CBE وزنی + تبدیل چندارزی با `exchange_rate_table` + بررسی Line-item)
  - `lib/db/repos/{avl,service-tender,contract-claims}.mjs`
  - `lib/db/repos/procurement.mjs` (قفل منع صدور RFQ/PO برای وندور فاقد AVL معتبر)
  - `lib/db/repos/contracts.mjs` (همگام‌سازی خودکار سقف `contract.value` و `contract_line.qty` پس از تایید `contract_amendment`)
  - `app/tenders/page.jsx`, `app/procurement/Avl.jsx`, `app/contracts/Claims.jsx`
- **معیار پذیرش:**
  1. صدور PO برای وندور `suspended`/`blacklisted` در AVL با کد `422 VENDOR_NOT_APPROVED` رد شود.
  2. مناقصه طراح FEED و پیمانکار EPC با ارزیابی فنی/مالی وزنی و دو ارز مختلف (`IRR` + `EUR`) رتبه‌بندی و با ابلاغ برنده (LOA) خودکار `contract` بسازد.
  3. تصویب الحاقیه (`contract_amendment`) سقف قرارداد را در محاسبات صورت‌وضعیت و عامل `commercial_ipc` به‌روز کند.
- **تست E2E (فاز ۰ جدید در DM-Water):** انتخاب طراح و پیمانکار EPC از طریق PQ → ITB → TBE/CBE → Award → ایجاد قرارداد، و سپس ورود به فاز ۱ فعلی DM-Water.

### PR-2.2 — ایمپورت و اکسپورت استاندارد Primavera P6 (`.xer`) و یکپارچه‌سازی PMS قدیم/جدید
- **میگریشن:** ندارد (اتصال به `eps_pms`, `eps_version`, `wbs_node`, `wbs_activity`, `activity_relation`, `contract_work_calendar`)
- **فایل‌های هدف:**
  - `lib/eps/xer.mjs` (پارسر و مولد کامل جدول‌های `%T PROJECT, PROJWBS, CALENDAR, TASK, TASKPRED, RSRC, TASKRSRC`)
  - `app/api/eps/xer/route.js`, `app/eps/page.jsx`
  - `lib/db/repos/kpi.mjs` (حذف تدریجی دوگانگی `pms_import` قدیم با مسیر مهاجرت به `eps_pms`)
- **معیار پذیرش:**
  1. ایمپورت فایل `.xer` واقعی (WBS، فعالیت، روابط `FS/SS/FF/SF` + lag، تقویم و هزینه‌ها) در `eps_pms` و سپس اجرای Export → Re-import بدون افت داده (Round-trip integrity).
  2. تطابق عددی CPM محاسبه‌شده توسط `lib/intelligence/cpm.mjs` با `total_float_hr_cnt` فایل `.xer` ورودی با خطای صفر.
- **تست E2E:** تست جدید `db/test/eps-xer.mjs` با فیکسچر `.xer` کوره F-110.

### PR-2.3 — ایمپورت‌های بومی مهندسی (`PCF / IDF` و `DEXPI`) + یکپارچه‌سازی وب P&ID و تکمیل SLD
- **میگریشن:** ندارد (استفاده از `extraction_run`, `legend_code`, `tag`, `line`, `instrument`, `cable`)
- **فایل‌های هدف:**
  - `lib/piping/pcf-parser.mjs` و `app/api/piping/pcf/route.js` (استخراج قطعی 100% دقیق BOM، طول برش، اسپول و سرجوش از فایل `.pcf`/`.idf`)
  - `lib/pid/dexpi-parser.mjs`, `lib/db/repos/pid.mjs`, `app/api/pid/publish/route.js`, `app/pid/page.jsx` (اتصال وب `/pid` به `legend_code` عمومی + اجرای OCR از طریق `job_queue` + انتشار کنترل‌شده با `Revision Delta` به رجیستر `tag/line/instrument`)
  - `lib/sld/topology.mjs`, `app/sld/page.jsx` (تکمیل صفحه UI و انتقال SLD تاییدشده به `cable`/`tag`)
  - `lib/db/repos/incoming.mjs` (تفکیک چند-طراحه در `designerBoard` بر اساس شرکت طراح/قرارداد)
- **معیار پذیرش:**
  1. آپلود یک فایل `.pcf` استاندارد باعث ایجاد رجیستر کامل سرجوش/اسپول/BOM بدون نیاز به OCR/LLM و عبور ۱۰۰٪ از قوانین `lib/engine.js` شود.
  2. انتشار یک P&ID تاییدشده از `/pid` تگ‌های جدید را در `tag`/`line`/`instrument` ایجاد و تغییرات رویژن بعدی را به‌عنوان Delta گزارش کند (بدون حذف سابقه).
- **تست E2E:** تست `db/test/pcf-dexpi-publish.mjs` + افزودن یک طراح دوم به تست `incoming.mjs` برای اثبات ایزولاسیون پرتال طراح.

### PR-2.4 — مایلستون‌های Expediting، اتصال FAT به ITP/TPI، برنامه Preservation، LOTO و Tie-in Package
- **میگریشن:** `db/migrations/162_expediting_tpi_and_preservation.sql`
- **فایل‌های هدف:**
  - `db/migrations/162_expediting_tpi_and_preservation.sql`
  - `lib/db/repos/procurement.mjs` (`po_milestone`، اتصال `fat_record` به `inspection_request` با نقش `tpi` و انتقال FAT Punch به `punch_item`)
  - `lib/db/repos/preservation.mjs` و `app/precom/Preservation.jsx` (برنامه دوره‌ای حفاظت تجهیزات + قفل بررسی Preservation پیش از MC/RFC)
  - `lib/db/repos/hse-loto.mjs` (گواهی ایزولاسیون LOTO/Blind List متصل به `hse_permit`) و `lib/db/repos/tie-in-pkg.mjs` (پکیج Tie-in و پنجره Shutdown)
- **معیار پذیرش:**
  1. تجهیز دارای برنامه Preservation عقب‌افتاده (`overdue`) مانع صدور `MC`/`RFC` ساب‌سیستم شود.
  2. پانچ باز ثبت‌شده در FAT کارخانه خودکار به‌عنوان Punch روی ساب‌سیستم در `punch_item` ظاهر و مانع حمل یا MC شود.
  3. مجوز کار روی خط دارای انرژی بدون `loto_certificate` فعال صادر نشود.
- **تست E2E (توسعه DM-Water Pump):** ثبت برنامه چرخش شفت ماهانه (Preservation) برای پمپ DM-Water؛ اثبات رد MC هنگام عقب‌افتادن چک، و پذیرش MC پس از ثبت رکورد Preservation.

---

## فاز ۳: لایه بدون کاغذ حقوقی (PDF/A + QR + PKI)، آفلاین کامل و تحویل/O&M

### PR-3.1 — امضای رمزنگاری‌شده، تفویض خودخدمت (OOO)، QR اصالت‌سنجی و کتابچه نهایی کیفیت (PDF/A-2b)
- **میگریشن:** `db/migrations/163_digital_attestation_and_dossier.sql`
- **فایل‌های هدف:**
  - `db/migrations/163_digital_attestation_and_dossier.sql`
  - `lib/security/attestation.mjs` (امضای `Ed25519` روی `SHA-256` + OTP/PIN برای اسناد مالی و گواهی‌های تحویل + `verification_code`)
  - `app/api/verify/[code]/route.js` و `app/verify/[code]/page.jsx` (صفحه استعلام QR اصالت سند)
  - `lib/dossier/compiler.mjs`, `tools/worker-dossier.mjs` (تولید غیرهم‌زمان کتابچه PDF/A-2b ساب‌سیستم با فهرست Bookmarkدار، MTCها، رجیستر جوش/NDT، Test Pack و گواهی‌ها + ذخیره WORM در MinIO)
  - `app/api/dossier/route.js`, `app/handover/Dossier.jsx`
  - `lib/db/repos/workflows.mjs` (تفویض اختیار خودخدمت `user_delegation` + اتصال گردش‌کار به MR/PO Award و IPC)
- **معیار پذیرش:**
  1. هر تغییر ۱ بایتی در رکورد یا خروجی باعث رد اعتبارسنجی رمزنگاری‌شده در `/verify/[code]` شود.
  2. تولید Final QC Dossier برای یک ساب‌سیستم کامل از طریق `job_queue` یک فایل معتبر **PDF/A-2b** با هش SHA-256 و QR جلد تولید کند.
  3. تفویض اختیار OOO توسط مدیر بخش در بازه مرخصی، کارتابل او را با برچسب `on_behalf_of` به جانشین منتقل و پس از پایان بازه خودکار لغو کند.
- **تست E2E (توسعه DM-Water Pump):** تولید کتابچه نهایی کیفیت ساب‌سیستم DM-Water پس از RFSU و تایید موفقیت استعلام `/verify/[code]`.

### PR-3.2 — گسترش عملیات میدانی آفلاین (Weld / NDT / e-PTW) و رابط حل تعارض (Conflict Resolution)
- **میگریشن:** ندارد (از `field_op` مهاجرت `028` استفاده می‌کند)
- **فایل‌های هدف:**
  - `lib/field/ops.mjs`, `lib/db/repos/field.mjs`, `lib/client/offline-store.mjs`, `app/field/page.jsx`
- **معیار پذیرش:**
  1. ثبت آفلاین تخصیص جوش/جوشکار (با پیش‌بررسی محلی کارت WQT)، ثبت شات NDT و ثبت تست گاز e-PTW در IndexedDB و همگام‌سازی Idempotent پس از اتصال اینترنت.
  2. برای عملیات‌های `rejected` (مثل انقضای هم‌زمان WQT یا تغییر رویژن)، رابط کاربری امکان مشاهده علت، اصلاح و ارسال مجدد با `op_id` جدید را بدهد.
- **تست E2E:** گسترش `db/test/field.mjs` + تست Playwright آفلاین (`context.setOffline(true)`).

### PR-3.3 — بسته تبادل استاندارد CFIHOS، کانکتور CMMS و ماژول اختیاری اجرای O&M (WO / TAR / RBI)
- **میگریشن:** `db/migrations/164_cmms_operations_optional.sql`
- **فایل‌های هدف:**
  - `db/migrations/164_cmms_operations_optional.sql`
  - `lib/cmms/cfihos-export.mjs` (تولید بسته ZIP استاندارد CFIHOS شامل Tag / Document / Class / Property / Spare / PM با Manifest هش‌دار)
  - `lib/cmms/connector.mjs` (آداپتور Webhook/REST برای SAP PM و IBM Maximo)
  - `lib/db/repos/cmms-ops.mjs`, `app/maintenance/page.jsx` (فعال با Feature Flag پروژه: WO، ثبت خرابی ISO 14224، Turnaround/TAR متصل به AWP، ماتریس RBI API 580/581)
- **معیار پذیرش:**
  1. خروجی CFIHOS روی ساب‌سیستم تحویل‌شده از تست اعتبارسنجی اسکیمای کلاس/پراپرتی عبور کند و شامل لینک تمام مدارک As-Built و SPIR باشد.
  2. در پروژه‌هایی که ماژول O&M فعال است، پس از RFSU بتوان مستقیماً از `pm_task` دستور کار (`cmms_work_order`) تولید و قطعه یدکی را از انبار SPIR برداشت کرد.
- **تست E2E (تکمیل کامل چرخه DM-Water Pump):** از PQ/انتخاب طراح (فاز ۰) ← مهندسی/خرید/ساخت/AWP/راه‌اندازی/کتابچه PDF/A ← تا صدور اولین دستور کار PM پس از RFSU و برداشت قطعه یدکی SPIR.

---

## ماتریس اولویت‌بندی و وابستگی PRها

```mermaid
flowchart LR
  P01["PR-0.1 Security/RLS/PG-Guard"] --> P02["PR-0.2 Indexes & MatViews"]
  P02 --> P03["PR-0.3 PG Outbox & Job Queue"]
  P01 --> P04["PR-0.4 CI & Test Runner & Docs"]
  P03 --> P11["PR-1.1 Weld Heat & CFIHOS Spine"]
  P03 --> P12["PR-1.2 7-Gate AWP (CWP/IWP)"]
  P03 --> P13["PR-1.3 CPM + DAG + Blast Radius"]
  P12 & P13 --> P14["PR-1.4 Material Swap & Agents Fix"]
  P11 --> P21["PR-2.1 PQ/AVL/EPC Tendering"]
  P13 --> P22["PR-2.2 Primavera P6 .xer"]
  P03 --> P23["PR-2.3 PCF/IDF, DEXPI & P&ID Publish"]
  P11 --> P24["PR-2.4 Expediting, TPI, Preservation, LOTO"]
  P03 & P24 --> P31["PR-3.1 Crypto Sign, QR & PDF/A Dossier"]
  P11 --> P32["PR-3.2 Offline Field (Weld/NDT/PTW)"]
  P31 --> P33["PR-3.3 CFIHOS Export & CMMS/O&M"]
```
