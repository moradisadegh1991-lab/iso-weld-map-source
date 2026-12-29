# ۰۱ — جرم‌شناسی کامل مخزن، تاریخچه ۳۹۷ کامیت و ممیزی معماری فعلی

- **تاریخ ممیزی:** `2026-12-29`
- **شاخه و کامیت مرجع (`HEAD`):** `master` @ **`3f96c92`** (`Merge feat/workflow-fields-scope-numbering-overhaul into master`)
- **محدوده ممیزی:** کل تاریخچه گیت از اولین کامیت (`94b13af`, `2026-07-28`) تا آخرین کامیت (`3f96c92`, `2026-12-29`) — **۳۹۷ کامیت کامل**، **۱۵۴ فایل میگریشن** (`001` تا `165`)، **۲۹۸ جدول**، **۸۷ ویو**، **۳ Materialized View**، **۲۸ تریگر**، **۱۳۴ مسیر API**، **۸۷ صفحه UI**، **۱۰۷ ریپوزیتوری دیتابیس**، **۱۵۰ فایل تست `db/test/`**، **۴ تست واحد `test/`**، **۱۲ اسکریپت `eval/`** و **۱۳۳ ابزار `tools/`**.

---

## ۱. خط زمانی تکامل معماری در کل ۳۹۷ کامیت (Architectural Evolution Waves)

توزیع زمانی کامیت‌ها (`git log --format="%ad" --date=format:"%Y-%m"`):

| ماه | تعداد کامیت | موج اصلی توسعه |
|---|---:|---|
| `2026-07` | 9 | هسته اولیه نمایشگر ایزومتریک و استخراج خام (`94b13af`..`97a372a`) |
| `2026-09` | 113 | موتور قطعی پایپینگ، لایه دیتابیس چندپروژه‌ای، رویژن، صلاحیت جوشکار، NDT، Auth/RLS، تمام دیسیپلین‌های کارگاهی (سیویل، استراکچر، برق، ابزاردقیق، رنگ، HSE، خرید، انبار، پیش‌راه‌اندازی، کار میدانی) |
| `2026-10` | 126 | ماژول قراردادها، EPS/PMS/WBS/Planning/Activities (P6)، گزارش روزانه قراردادی، فرم‌ساز و گردش کار چندمرحله‌ای، کارتابل (`Desk`)، نوتیفیکیشن و سه‌زبانه‌سازی (`fa/en/ar`) |
| `2026-11` | 102 | بازطراحی عمیق فضای کار ایزومتریک (BOM Allocation، Cut Model، Tie-in، Material Override Audit، Web Spool Operations، Local OCR/No-Model + Cloud Review) |
| `2026-12` | 47 | بازنگری دسترسی قراردادی و ایجنت‌های کنترل پروژه (`c702cbe`..`265b44b`)، زیرفرم‌های افقی و حذف تأییدمحور چندمرحله‌ای (`699df7a`..`9c89321`)، تکمیل فازهای ۰ تا ۳ نقشه راه Digital EPC (`f9fd625`..`38a5372`) و بازنگری ۲۰‌بندی فیلدهای شرطی/شماره‌گذاری/بازیابی ۲۴ ساعته (`895029e`..`3f96c92`) |

### جدول موج‌های معماری با هش کامیت دقیق

| موج | بازه کامیت‌ها | دستاوردهای واقعی در کد |
|---|---|---|
| **موج ۱: هسته ایزومتریک و موتور قطعی** | `94b13af` → `1f61d7b` | تفکیک استخراج خام VLM (`app/api/extract/route.js`) از موتور قطعی (`lib/engine.js`, `lib/standards.js`)، `eval/` (`66cb309`), لایه دیتابیس (`0203bec`), کنترل رویژن (`616fea6`), جوشکار/NDT (`ba02ccf`, `48af34d`), قفل تایید در DB (`e03cd5a`), اسکیمای `reporting` (`1f61d7b`). |
| **موج ۲: بسط به کل دیسیپلین‌های کارگاهی** | `2026-09-22` → `2026-09-30` | سیویل، اسکلت فلزی، تجهیزات، برق، ابزاردقیق، رنگ و عایق، HSE/e-PTW، کنترل اسناد، خرید (MR/RFQ/PO)، انبار MESC و رزرو، کیفیت (ITP/NCR/Punch)، پیش‌راه‌اندازی (Test Pack/MC/RFC/RFSU)، PWA آفلاین (`/field`) و سناریوی DM-Water Pump (`lib/scenario/dm-pump.mjs`). |
| **موج ۳: قراردادها، EPS/PMS/P6 و گردش کار** | `2026-10-01` → `2026-10-31` | ساختار قراردادی، EPS/PMS/WBS/Activities/Planning/Progress، گزارش روزانه قراردادی، موتور گردش کار چندمرحله‌ای با گروه/وظیفه/تاییدکننده نهایی/جانشین (`lib/reports/workflow.mjs`), فرم‌ساز پویا (`lib/reports/forms.mjs`), کارتابل (`/desk`), نوتیفیکیشن (`/notifications`), سه‌زبانه‌سازی کامل (`lib/i18n/`). |
| **موج ۴: عمیق‌سازی پایپینگ و Material Integrity** | `2026-11-01` → `2026-11-30` | ردیابی `mark_identity`، `bom_allocation`، `cut_model`، `tie_in`، `material_override` با ممیزی (`567cbea`)، هم‌زمانی رزرو متریال (`material-concurrency.mjs`)، پایپ‌لاین OCR محلی + مرور اختیاری Cloud AI و P&ID/SLD Intake. |
| **موج ۵: حاکمیت دسترسی، ایجنت‌ها و UX صنعتی** | `05f472c` → `1c9116d` | موتور دسترسی موثر (`lib/permissions/effective.mjs`)، ۹ ایجنت کنترل پروژه با صف HITL و Cron (`lib/agents/`, `151_agentic_core.sql`)، ردیابی تغییرات درخواست روی EPS (`152`), حذف تأییدمحور چندمرحله‌ای (`153`), زیرفرم‌های سفارشی افقی (`154`), بازطراحی UI صنعتی و جداول هوشمند (`9c89321`). |
| **موج ۶: تکمیل Digital EPC (فازهای ۰ تا ۳)** | `f9fd625` → `38a5372` | سخت‌سازی FORCE RLS و `app.contract_id` (`155`, `f9fd625`)، ایندکس‌ها و MatViewهای مگاپروژه (`156`, `5bf85d7`)، صف غیرهم‌زمان `domain_outbox`/`job_queue` + `tools/worker.mjs` + Docker Compose (`157`, `2646cb3`)، ماژول AWP 7-Gate (`158`, `e97172e`)، گراف DAG + CPM + Blast Radius تا RFSU + Material Swap (`159`, `b54b018`)، مناقصات Pre-EPC/PQ/AVL/TBE/CBE/LOA/Bonds/Claims (`160`, `7f86585`)، ایمپورت/اکسپورت P6 `.xer` (`59bba6e`)، ایمپورت Native `PCF/IDF` و `DEXPI` با Revision Delta (`343c5a9`)، ردیابی Heat No روی جوش + CFIHOS (`161`, `74bc753`)، Milestones/FAT→Punch/Preservation/LOTO/Tie-in (`162`, `e718924`)، امضای رمزنگاری Ed25519 + تفویض OOO + QR + Final Dossier (`163`, `26a3ed5`)، عملیات آفلاین جدید (`/field`, `04ceed0`) و CMMS/O&M + CFIHOS 1.5 (`164`, `d30f160`). |
| **موج ۷: بازنگری جامع گردش کار، فیلدهای شرطی و شماره‌گذاری** | `895029e` → `3f96c92` | فیلدهای سند/بازنگری گردش کار، موتور شرطی قطعی (`lib/forms/conditional-engine.mjs`) با پرانتز/AND/OR/ELSE/between، منبع داده ۳حالته Combo/ListBox، قفل سبز/قرمز محدودهٔ برنامه‌ریزی، درخت کد فرم‌ها و شماره‌گذاری خودکار، بازیابی ۲۴ ساعته درخواست‌ها (`165`, `report_recovery`)، نمایش دوگانه احجام مرحله ۱ و مراحل بعدی، سقف قطعی ۱۰۰٪ پیشرفت برنامه‌ای و ویرایش/حذف تاریخچه Planning. |

---

## ۲. نقاط پرتغییر (Churn Hotspots) و میگریشن‌های ترمیمی

### پرتغییرترین فایل‌ها در کل تاریخچه ۳۹۷ کامیت

| رتبه | تعداد تغییر | فایل | تحلیل فنی ریسک Churn |
|---|---:|---|---|
| 1 | 137 | `package.json` | افزودن تدریجی ۱۳۴ تست به اسکریپت خطی `db:test`؛ **۱۶ فایل تست جدید هنوز به آن اضافه نشده‌اند**. |
| 2 | 60 | `app/globals.css` | فایل استایل یکپارچه؛ نیازمند دیسیپلین ماژولار در توسعه‌های آینده. |
| 3 | 58 | `lib/platform/navigation.mjs` | منوی ناوبری و ساختار بخش‌ها — نقطه اتصال کل UI. |
| 4 | 43 | `lib/platform/tile-apis.mjs` | فایل تولیدی خودکار توسط `npm run tiles:map` برای نگاشت صفحه←API در RBAC تایل‌ها. |
| 5 | 43 | `app/piping/page.jsx` | متراکم‌ترین صفحه کل پلتفرم (`369 kB` کل بندل صفحه / `701 kB` First Load JS — نزدیک به ۲.۵ برابر سایر صفحات). |
| 6 | 33 | `components/WeldListEntry.jsx` | هسته ویرایش سرجوش‌ها روی نقشه. |
| 7 | 31 | `tools/seed-demo.mjs` | داده نمونه؛ باید همگام با جداول جدید (`157`..`165`) نگه داشته شود. |
| 8 | 30 | `lib/db/repos/projects.mjs` | ریپوزیتوری مرکزی پروژه/کاربر. |
| 9 | 27 | `app/api/extract/route.js` | مسیر استخراج ایزومتریک (VLM + پاس‌های موازی). |
| 10 | 24 | `app/project/page.jsx` / `README.md` | `README.md` از نسخه ۳.۱ (حدود ۱۴۰ میگریشن قبل) به‌روزرسانی نشده است. |
| 11 | 23 | `lib/db/repos/reports.mjs` | هسته موتور گزارش/درخواست (۹۸۵+ خط)؛ نیازمند جداسازی به زیرماژول‌های کوچکتر (`reports-lifecycle`, `reports-recovery`, `reports-notifications`). |
| 12 | 20 | `components/workflow/ReportSetup.jsx` / `app/eps/page.jsx` | کامپوننت‌های بزرگ و پرتعامل با stateهای چندلایه. |

### ممیزی میگریشن‌ها (`db/migrations/`)
- **تعداد واقعی فایل‌ها:** ۱۵۴ فایل SQL، بیشینه شماره: **`165`**.
- **شماره‌های تکراری (Duplicate Prefix):**
  - `044_spool_material.sql` و `044b_material_itp_reassign.sql`
  - `082_llm_usage.sql` و `082z_split_version_trees.sql`
- **شکاف شماره‌گذاری (Numbering Gap):** شماره‌های **`107` تا `119`** (۱۳ شماره) خالی هستند (احتمالاً از شاخه‌های ادغام‌نشده/بازتنظیم‌شده قبلی).
- **میگریشن‌های ترمیمی/سخت‌سازی:** `024_auth_hardening.sql` و `155_security_rls_audit_hardening.sql`.
- **قفل میگریشن هم‌زمان:** در `lib/db/migrate.mjs` قفل `pg_advisory_lock` برای PostgreSQL پیاده‌سازی شده (`f9fd625`) تا هنگام استقرار چندکانتینره، دو نمونه هم‌زمان میگریشن را اجرا نکنند.

---

## ۳. آنچه «واقعاً پیاده‌سازی و تست شده» در برابر «Backend-Only / نیمه‌متصل / فقط در مستندات»

ممیزی دقیق کد، مسیرهای API و ارجاعات UI در `app/` و `components/` نشان می‌دهد شکاف اصلی امروز دیگر «نبود موتور مهندسی» نیست، بلکه **عدم اتصال ۷ API ساخته‌شده به رابط کاربری (UI Wiring Gap)** و **اجرا بودن محیط زنده روی PGlite به‌جای PostgreSQL 16 + Worker** است:

### الف) کاملاً پیاده‌سازی، تست‌شده و متصل به UI
- هسته پایپینگ، ایزومتریک، BOM Allocation، Cut Model، Tie-in، جوشکاری (ASME IX)، NDT تدریجی (ASME B31.3)، قفل دیتابیس رویژن‌های تاییدشده، OCR محلی + مرور AI، P&ID و SLD.
- کل دیسیپلین‌های کارگاهی: سیویل، اسکلت فلزی، تجهیزات، رنگ و عایق، برق، ابزاردقیق، HSE/e-PTW، کیفیت (ITP/NCR/Punch)، انبار MESC و رزرو اتمی، پیش‌راه‌اندازی و تکمیل (MC/RFC/RFSU).
- قراردادها، EPS/PMS/WBS/Activities/Planning/Progress + گزارش روزانه قراردادی + فرم‌ساز و گردش کار چندمرحله‌ای + فیلدهای شرطی قطعی + شماره‌گذاری درختی + بازیابی ۲۴ ساعته (`165`).
- ماژول‌های جدید دارای UI کامل:
  - **AWP / Smart Work Front (`/workfront` → `/api/awp`)** با ماتریس ۷-گیت و KPI موجودی کار ۳ هفته‌ای (`app/workfront/page.jsx`).
  - **مناقصات Pre-EPC و لیست AVL (`/tenders` → `/api/tenders/services`, `/api/avl`)** (`app/tenders/page.jsx`).
  - **نگهداری و تعمیرات و خروجی CFIHOS (`/maintenance` → `/api/maintenance`)** (`app/maintenance/page.jsx`).
  - **کنترل‌تاور ۹ ایجنت با صف HITL (`/agents` → `/api/agents`, `/api/agents/proposals`)** (`app/agents/page.jsx`).
  - **صفحه راستی‌آزمایی کد اصالت QR (`/verify/[code]` → `/api/verify/[code]`)** (`app/verify/[code]/page.jsx`).

### ب) پیاده‌سازی و تست‌شده در Backend/DB، ولی هنوز فاقد رابط کاربری (`UI_REFS = 0`)
| ماژول و API واقعی در کد | فایل‌های Backend و تست | وضعیت اتصال به UI (`grep` روی `app/`, `components/`) |
|---|---|---|
| **هوش پیش‌بینانه (DAG + Blast Radius → RFSU + What-If + Material Swap)** | `app/api/intelligence/route.js`, `lib/intelligence/{cpm,dag-builder,blast-radius,material-swap}.mjs`, `db/test/intelligence.mjs` | **۰ ارجاع در UI** — هیچ صفحه یا تب گرافیکی برای شبیه‌ساز What-If، نقشه Blast Radius و پیشنهاد Swap وجود ندارد. |
| **ایمپورت/اکسپورت Primavera P6 `.xer`** | `app/api/eps/xer/route.js`, `lib/eps/xer.mjs`, `lib/db/repos/eps-xer.mjs`, `db/test/eps-xer.mjs` | **۰ ارجاع در UI** — مودال `ImportPlan` در `app/eps/page.jsx` هنوز فقط `mspdi` (MS Project XML) و Excel را ارائه می‌دهد! |
| **ایمپورت Native `PCF/IDF` و `DEXPI` + Revision Delta** | `app/api/piping/pcf/route.js`, `app/api/pid/publish/route.js`, `lib/piping/pcf-parser.mjs`, `lib/pid/dexpi-parser.mjs`, `db/test/native-engineering.mjs` | **۰ ارجاع در UI** — دکمه آپلود PCF/IDF روی `/piping` و DEXPI روی `/pid` اضافه نشده است. |
| **کتابچه نهایی کیفیت (`Final QC Dossier`)** | `app/api/dossier/route.js`, `lib/dossier/compiler.mjs`, `lib/security/attestation.mjs`, `db/test/attestation-dossier.mjs` | **۰ ارجاع در UI** (به‌جز `/verify/[code]`) — هیچ دکمه‌ای در `/completions` یا `/handover` برای کامپایل/دانلود کتابچه نیست، و خروجی فعلی JSON امضاشده است نه فایل باینری **PDF/A-2b**. |
| **حفاظت تجهیزات (`Preservation`)، LOTO و Tie-in** | `app/api/preservation/route.js`, `lib/db/repos/preservation-loto.mjs`, `db/test/preservation-loto.mjs` | **۰ ارجاع در UI** — به صفحات `/precom` و `/hse` متصل نشده است. |
| **صف کار غیرهم‌زمان و پایش Worker** | `app/api/jobs/route.js`, `app/api/jobs/[id]/route.js`, `tools/worker.mjs`, `db/test/job-queue.mjs` | **۰ ارجاع در UI** — صفحه پایش صف کار در `/admin` وجود ندارد و سرویس `epc-live-worker.service` روی سرور زنده فعال نیست. |

### ج) صرفاً در مستندات قدیمی یا ناقص نسبت به مقیاس مگاپروژه
- **`README.md`:** هنوز سند نسخه ۳.۱ `ISO Weld Map` است و به Power BI اشاره می‌کند، در حالی که کل معماری به پلتفرم جامع EPC تبدیل شده است.
- **راستی‌آزمایی عمومی QR (`/verify/[code]`):** `app/api/verify/[code]/route.js` به `projectId` و نشست لاگین وابسته است؛ بازرس خارجی یا کارفرما بدون حساب کاربری نمی‌تواند با اسکن QR روی برگه چاپی اصالت سند را ببیند.
- **تولید باینری PDF/A-2b:** نوع کار `dossier_pdfa` در `lib/jobs/queue.mjs` تعریف شده ولی هندلر آن در `tools/worker.mjs` پیاده‌سازی نشده است.
- **کانکتورهای زنده SAP PM / IBM Maximo و DCS/Historian:** `lib/cmms/connector.mjs` نگاشت قطعی JSON و ارسال Webhook + `cmms_sync_log` را دارد، اما احراز هویت OAuth2/IDoc/OData زنده و دریافت تگ‌های Historian هنوز پیاده نشده‌اند.

---

## ۴. ممیزی امنیت، یکپارچگی دیتابیس و مرز PGlite / PostgreSQL 16

### الف) وضعیت واقعی RLS، ویوها و تریگرها
- **جداول (`298` جدول):** میگریشن `155_security_rls_audit_hardening.sql` به‌صورت پویا روی تمام جداول پروژه‌محور تا میگریشن ۱۵۴، `ENABLE + FORCE ROW LEVEL SECURITY` را اعمال کرده، و میگریشن‌های `157` تا `165` هر یک در بلوک `DO $$` روی جداول جدید خود `ENABLE + FORCE RLS` + سیاست `project_isolation` + `GRANT TO app_rw` را اجرا می‌کنند.
- **سیاست محدودکننده قراردادی (`RESTRICTIVE app.contract_id`):** در میگریشن‌های `155`، `157`، `158` و `160` فعال و در `db/test/pg-scope.mjs` (تست ۱۳) روی PostgreSQL 16 تست شده است. **نقص جزئی:** جدول جدید `report_recovery` در میگریشن `165` ستون `contract_id` دارد ولی هنوز سیاست `RESTRICTIVE` قراردادی برای آن تعریف نشده است.
- **ویوها (`87` ویو):** **۱۰۰٪ ویوها (`87/87`) دارای `security_invoker = true`** هستند (۰ نقض!).
- **Materialized Views (`3` ویو در `156`):** `reporting.mv_fact_weld`، `reporting.mv_spool_stage` و `reporting.mv_subsystem_readiness` با ویوهای پوششی `v_mv_*` دارای فیلتر `project_key = current_project_id()` محافظت شده‌اند.
- **تریگرها (`28` تریگر):** شامل قفل نسخه‌های تاییدشده (`extraction_run`، `weld`) و append-only کردن جداول audit/log (`155`).

### ب) مرز بحرانی `PGlite` در برابر `PostgreSQL 16` در سرور زنده
- در کد (`lib/server/db.mjs`, `f9fd625`) گارد تولید `assertProductionDatabaseConfig()` اضافه شده که بالا آمدن روی PGlite در `NODE_ENV=production` را بدون `ALLOW_PGLITE_IN_PROD=1` مسدود می‌کند.
- **وضعیت واقعی سرور زنده (`/etc/epc-live/runtime.env`):** در حال حاضر سرویس `epc-live.service` همچنان با `PGLITE_DIR=/var/lib/epc-live/db` و `ALLOW_PGLITE_IN_PROD=1` روی **PGlite تک‌پروسس** اجرا می‌شود، با اینکه PostgreSQL 16 روی همین هاست (`postgresql@16-main.service`) در حال اجرا است!
- **ریسک مقیاس‌پذیری:** روی PGlite، تمام تراکنش‌های `withProject()` از طریق صف انحصاری (`exclusive()` در `lib/db/scope.mjs`) سریال می‌شوند؛ بنابراین با ۵۰ تا ۳۰۰ کاربر هم‌زمان در مگاپروژه، صف درخواست‌ها قفل شده و به Timeout می‌رسد. همچنین `tools/bench-megaproject.mjs` تا ۴ تا ۲۰ هزار جوش تست شده و هنوز زیر بار واقعی **۵۰۰ هزار سرجوش / ۴۰ هزار ایزو / ۲۰۰ کاربر هم‌زمان** روی PG16 بدون Partitioning تست نشده است.

---

## ۵. خلاصه بدهی‌های فنی (Technical Debt Ledger)

| کد | اولویت | بدهی فنی مستند در کد | مسیر فایل / مدرک |
|---|---|---|---|
| **TD-01** | P0 (بحرانی) | سرور زنده هنوز روی PGlite (`ALLOW_PGLITE_IN_PROD=1`) و بدون `epc-live-worker.service` اجرا می‌شود. | `/etc/epc-live/runtime.env`, `lib/server/db.mjs`, `tools/worker.mjs` |
| **TD-02** | P0 (بحرانی) | ۷ ماژول/API کلیدی ساخته‌شده (`intelligence`, `eps/xer`, `piping/pcf`, `dossier`, `preservation`, `jobs`) هیچ رابط کاربری متصل (`UI_REFS=0`) ندارند. | `app/api/{intelligence,eps/xer,piping/pcf,dossier,preservation,jobs}/route.js` |
| **TD-03** | P0 (بحرانی) | ۱۶ فایل تست جدید از جمله کل تست‌های فازهای ۰ تا ۳ و `workflow-overhaul-20.mjs` به `npm run db:test` متصل نیستند. | `package.json`, `db/test/*.mjs` |
| **TD-04** | P1 (بالا) | نبود هندلر تولید PDF/A-2b باینری (`dossier_pdfa`) و نیاز صفحه `/verify/[code]` به لاگین برای راستی‌آزمایی QR. | `lib/dossier/compiler.mjs`, `tools/worker.mjs`, `app/api/verify/[code]/route.js` |
| **TD-05** | P1 (بالا) | سیاست `RESTRICTIVE` قراردادی روی `report_recovery` (`165`) و پاک‌سازی میگریشن‌های تکراری `044b`/`082z` در مستندات اسکیما. | `db/migrations/165_workflow_fields_numbering_trash24h.sql` |
| **TD-06** | P1 (بالا) | حجم بالای بندل `app/piping/page.jsx` (`369 kB` / `701 kB` First Load) و بزرگی `lib/db/repos/reports.mjs` (بیش از ۹۸۰ خط). | `app/piping/page.jsx`, `lib/db/repos/reports.mjs` |
| **TD-07** | P2 (متوسط) | عدم همگام‌سازی `README.md` (در سطح v3.1 مانده) و تعدد شاخه‌های قدیمی ادغام‌شده محلی/ریموت. | `README.md`, `git branch -a` |
| **TD-08** | P2 (متوسط) | نبود Partitioning برای جداول پرحجم (`weld`, `ndt_record`, `workflow_event`, `domain_outbox`) و تست بار ۵۰۰k جوش روی PG16. | `db/migrations/156_megaproject_indexes_and_matviews.sql`, `tools/bench-megaproject.mjs` |
