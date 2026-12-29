# ۰۲ — ماتریس تحلیل شکاف کل چرخه عمر ساخت پتروشیمی (۷ فاز End-to-End)

- **کامیت مرجع:** `3f96c92` (`master`, `2026-12-29`)
- **معیار طبقه‌بندی وضعیت:**
  - `ساخته‌شده و متصل`: دیتابیس + موتور قطعی + API + رابط کاربری + تست خودکار هر پنج لایه کامل و به هم متصل هستند.
  - `ناقص یا جزیره‌ای`: بخشی از چرخه در کد/DB/API ساخته شده، ولی یا رابط کاربری ندارد (`UI_REFS=0`)، یا به گیت بعدی متصل نیست، یا پوشش مقیاس/استاندارد کامل نیست.
  - `موجود نیست`: قابلیت هنوز در کد پیاده‌سازی نشده است.

---

## جدول جامع ممیزی زنجیره ۷گانه ساخت پتروشیمی

### فاز ۱: انتخاب طراح و مهندسی پایه (Pre-EPC & FEED)

| زیرقابلیت | وضعیت فعلی | مدارک واقعی در کد (فایل / جدول / میگریشن) | شکاف دقیق باقی‌مانده |
|---|---|---|---|
| ارزیابی صلاحیت طراح/لیسانسور (PQ) | **ساخته‌شده و متصل** | `160_pre_epc_tendering_pq_avl.sql` (`pq_evaluation`), `lib/db/repos/avl.mjs`, `app/api/avl/route.js`, `app/tenders/page.jsx`, `db/test/pre-epc-tendering.mjs` | فاقد پورتال خارجی Self-Service برای بارگذاری مدارک توسط شرکت‌کنندگان (اکنون ورود داده داخلی است). |
| مناقصه لیسانسور/طراح (ITB / TBE / CBE) | **ساخته‌شده و متصل** | `160` (`service_tender`, `tender_criterion`, `service_bid`, `exchange_rate_table`), `lib/tendering/scoring.mjs`, `lib/db/repos/service-tender.mjs`, `app/api/tenders/services/route.js`, `app/tenders/page.jsx` | عدم استخراج خودکار (Document-to-Data) جدول پیشنهادهای فنی/مالی (BOQ / Compliance Matrix) از PDF پیشنهادها به `service_bid`. |
| پورتال طراح و کنترل مدارک پایه (MDR / Transmittal / Squad Check) | **ساخته‌شده و متصل** | `app/documents/designer/page.jsx`, `app/api/doc-control/designer/route.js`, `lib/documents/{control,review}.mjs`, `lib/db/repos/doc-control.mjs` | اتصال خودکار رد/تایید Squad Check به `domain_outbox` و قفل صدور IWP در صورت رویژن منقضی نیاز به یکپارچه‌سازی کامل دارد. |
| استخراج ساختاریافته P&ID (Line List / Equipment List / Instrument Index) | **ناقص یا جزیره‌ای** | `lib/pid/{ocr-parse,graph,registers,dexpi-parser,review}.mjs`, `app/pid/page.jsx`, `app/api/pid/publish/route.js`, `eval/pid/` | ۱) ایمپورت `DEXPI` در Backend (`lib/pid/dexpi-parser.mjs`) ساخته شده ولی به UI `/pid` متصل نیست (`UI_REFS=0`). ۲) تبدیل خودکار خروجی تاییدشده P&ID به MR و Tag Spine نیاز به جریان تک‌کلیک دارد. |

---

### فاز ۲: خرید، تدارکات و زنجیره تأمین (Procurement & Warehouse)

| زیرقابلیت | وضعیت فعلی | مدارک واقعی در کد (فایل / جدول / میگریشن) | شکاف دقیق باقی‌مانده |
|---|---|---|---|
| MR، ارزیابی وندور (AVL) و مناقصه وندور | **ساخته‌شده و متصل** | `160` (`avl_entry`), `lib/db/repos/avl.mjs` (گیت سخت AVL قبل از صدور PO در `procurement.mjs`), `lib/procurement/{procurement,tender}.mjs`, `app/procurement/page.jsx`, `app/tenders/page.jsx` | گیت AVL روی صدور PO فعال است؛ اما امتیازدهی پویا از عملکرد تحویل واقعی وندور (Vendor Slip Score) هنوز به‌طور خودکار در رتبه AVL بازخورد نمی‌شود. |
| PO، پیگیری ساخت (Expediting)، FAT و TPI | **ناقص یا جزیره‌ای** | `162_expediting_tpi_and_preservation.sql` (`po_milestone`), `lib/db/repos/preservation-loto.mjs` (جریان خودکار FAT→Punch), `app/api/preservation/route.js`, `db/test/preservation-loto.mjs` | **۰ ارجاع در UI** برای مدیریت `po_milestone`، ثبت گزارش بازدید TPI و اتصال مستقیم به صفحه `/procurement`. |
| کنترل مدارک وندور (VDRL) | **ناقص یا جزیره‌ای** | `lib/db/repos/doc-control.mjs`, `app/documents/page.jsx` | ارتباط ساختاری بین ردیف‌های PO/MR و فهرست اجباری VDRL (گیت آزادسازی پیش‌پرداخت/تولید تا تأیید مدارک کلیدی وندور) هنوز صریح نیست. |
| انبار MESC، قرنطینه MIR/MTC و اتصال به ITP/IR | **ساخته‌شده و متصل** | `lib/warehouse/{mesc,mto,reserve,stock}.mjs`, `lib/db/repos/{warehouse,incoming,material-inspection}.mjs`, `app/warehouse/page.jsx`, `db/test/{material-atomic,material-concurrency}.mjs` | استخراج خودکار جدول شیمیایی/مکانیکی و `Heat Number` از PDF گواهینامه MTC (EN 10204 3.1) در صف بازبینی هنوز به صورت دستی یا الگویی محدود است. |
| ردیابی کامل `Heat Number` تا سرجوش و Recall Impact | **ناقص یا جزیره‌ای** | `161_weld_heat_traceability_and_cfihos.sql` (`weld_execution.heat_no_a/b`, `consumable_heat_no`), `lib/db/repos/cfihos.mjs`, `db/test/weld-heat-cfihos.mjs` | لایه دیتابیس و کوئری Recall Impact ساخته و تست شده، اما نمایش گرافیکی «گزارش فراخوان شماره ذوب (Heat Recall)» و قفل خودکار اسپول‌های متأثر در UI هنوز اضافه نشده است. |

---

### فاز ۳: انتخاب پیمانکار EPC و مدیریت قرارداد

| زیرقابلیت | وضعیت فعلی | مدارک واقعی در کد (فایل / جدول / میگریشن) | شکاف دقیق باقی‌مانده |
|---|---|---|---|
| مناقصه EPC، TBE/CBE چندارزی، LOA→قرارداد خودکار | **ساخته‌شده و متصل** | `160` (`service_tender`, `service_bid`, `exchange_rate_table`), `lib/db/repos/service-tender.mjs`, `app/tenders/page.jsx`, `db/test/pre-epc-tendering.mjs` | تکمیل شده؛ تنها اتصال خروجی PDF قرارداد و آرشیو پاکت‌های مهروموم‌شده در MinIO باقی است. |
| قرارداد، الحاقیه‌ها، ضمانت‌نامه‌ها (Bonds) و ادعاها (Claims) | **ساخته‌شده و متصل** | `160` (`contract_bond`, `contract_claim`), `lib/db/repos/{contracts,contract-claims}.mjs`, `app/contracts/page.jsx`, `lib/contracts/{metrics,statement}.mjs` | اتصال خودکار ادعای تأخیر (EOT Claim) به خروجی موتور CPM / Delay Analysis در `/eps/activities` (تب `overall`) تکمیل شود. |
| ساختار EPS/PMS/WBS/Activities/Planning و P6 `.xer` | **ناقص یا جزیره‌ای** | `lib/eps/{wbs,activities,planning,calendar,xer}.mjs`, `app/eps/*`, `app/api/eps/xer/route.js`, `db/test/{eps,planning,eps-xer}.mjs` | **ایمپورت/اکسپورت Primavera P6 `.xer`** در Backend کامل و تست شده، اما دکمه انتخاب فرمت `.xer` در `app/eps/page.jsx` (`ImportPlan`) هنوز وصل نشده (`UI_REFS=0`). |
| صورت‌وضعیت (IPC) و کارکرد تاییدشده | **ساخته‌شده و متصل** | `lib/contracts/statement.mjs`, `lib/db/repos/claims.mjs`, `app/work-approval/page.jsx`, `lib/agents/commercial-ipc-auditor.mjs` | پیوند سه‌طرفه کارکرد تاییدشده (QC Accepted) ← گزارش روزانه ← صورت‌وضعیت وجود دارد؛ نمایش مغایرت لحظه‌ای با بودجه WBS قابل غنی‌سازی است. |

---

### فاز ۴: مهندسی تفصیلی و تبدیل اسناد به داده دیجیتال (Document-to-Data)

| زیرقابلیت | وضعیت فعلی | مدارک واقعی در کد (فایل / جدول / میگریشن) | شکاف دقیق باقی‌مانده |
|---|---|---|---|
| پوشش دیسیپلین‌ها (سیویل، استراکچر، تجهیزات، پایپینگ، رنگ، برق، ابزاردقیق) | **ساخته‌شده و متصل** | `lib/{civil,structural,equipment,engine,coating,electrical,instrumentation}/`, `app/{civil,structural,equipment,piping,coating,electrical,instrumentation}/page.jsx` | مدل داده و موتور قواعد هر ۷ دیسیپلین فعال است؛ اما پایپ‌لاین OCR/VLM عمدتاً برای ایزومتریک و P&ID/SLD بلوغ بالا دارد و برای دیتاشیت برق/ابزاردقیق و نقشه فونداسیون سیویل در سطح intake اولیه (`lib/intake/`) است. |
| ایمپورت Native مهندسی (`PCF/IDF/DEXPI`) در کنار OCR و VLM | **ناقص یا جزیره‌ای** | `lib/piping/pcf-parser.mjs`, `lib/pid/dexpi-parser.mjs`, `lib/db/repos/native-engineering.mjs`, `app/api/piping/pcf/route.js`, `db/test/native-engineering.mjs` | پارسرهای PCF/IDF و DEXPI ساخته و تست شده‌اند ولی **به رابط کاربری `/piping` و `/pid` متصل نیستند (`UI_REFS=0`)** و ایمپورت `ISO 15926 / SmartPlant SPI / ETAP` هنوز وجود ندارد. |
| موتور مقایسه رویژن (`Revision Delta`) با حفظ تاریخچه جوش/تست و هشدار دوباره‌کاری | **ساخته‌شده و متصل** | `lib/revision/revision-diff.mjs`, `lib/register/{diff,match}.mjs`, `lib/db/repos/revisions.mjs`, `db/test/{revisions,revision-lifecycle}.mjs` | برای پایپینگ کاملاً متصل است؛ تعمیم Revision Delta خودکار به P&ID (تغییر تگ/خط)، SLD (تغییر کابل/پانل) و Loop Diagram نیاز به تکمیل دارد. |
| صف بازبینی ریسک‌محور و حلقه بازخورد `edit-hotspots` | **ساخته‌شده و متصل** | `app/api/review-queue/route.js`, `app/api/reports/edit-hotspots/route.js`, `lib/review/{payload-diff,payload-hash}.mjs` | محدود به `extraction_run` ایزومتریک است؛ باید به صف استخراج یکپارچه تمام اسناد (MTC، NDT، دیتاشیت، پیشنهاد مناقصه) تعمیم یابد. |

---

### فاز ۵: ساخت، نصب، کیفیت و ایمنی (Construction, QA/QC, HSE)

| زیرقابلیت | وضعیت فعلی | مدارک واقعی در کد (فایل / جدول / میگریشن) | شکاف دقیق باقی‌مانده |
|---|---|---|---|
| ITP (H/W/R/S)، صلاحیت جوشکار (WQT/WPS)، NDT تدریجی B31.3 | **ساخته‌شده و متصل** | `lib/inspection/itp.mjs`, `lib/qualification/{asme-ix,check}.mjs`, `lib/ndt/{b31-3,compliance,joints,sampling}.mjs`, `app/{inspection,ndt-joints,piping/welding}/page.jsx` | کنترل کامل در سطح DB و UI؛ افزودن OCR خودکار گزارش RT/UT (فایل PDF شرکت بازرسی NDT) به `ndt_record` به حذف ورود دستی کمک بزرگ می‌کند. |
| NCR، پانچ و گزارش روزانه کارگاه متصل به PMS | **ساخته‌شده و متصل** | `lib/quality/quality.mjs`, `app/quality/page.jsx`, `app/contract-reports/page.jsx`, `app/eps/progress/page.jsx`, `165` | کاملاً متصل است (از جمله نمایش دوگانه احجام مرحله ۱ و مراحل بعدی با رنگ مرحله در `3f96c92`). |
| ایمنی (e-PTW، تست گاز، JSA، SIMOPS، LOTO) | **ناقص یا جزیره‌ای** | `lib/hse/{hse,safework}.mjs`, `app/hse/page.jsx`, `162` (`loto_certificate`, `loto_point`), `lib/db/repos/preservation-loto.mjs`, `lib/agents/hse-simops-watchdog.mjs` | LOTO در Backend و گیت e-PTW ساخته شده، ولی **رابط کاربری LOTO و نقشه مکانی SIMOPS** در `app/hse/page.jsx` هنوز متصل نیست (`UI_REFS=0`). |
| کار میدانی آفلاین (Offline-First PWA + QR) | **ناقص یا جزیره‌ای** | `app/field/page.jsx`, `lib/field/{ops,qr}.mjs`, `lib/client/offline-store.mjs`, `04ceed0` (`weld_assign`, `ndt_shot`, `ptw_gas_test`), `db/test/{field,field-extended}.mjs` | عملیات اصلی جوش/NDT/تست گاز آفلاین اضافه شده، اما **همگام‌سازی آفلاین عکس/پیوست حجیم (Chunked IndexedDB)**، چک‌لیست آفلاین ITP/Preservation/Loop-Check و چاپ دسته‌ای برچسب QR روی کل تگ‌ها هنوز کامل نیست. |

---

### فاز ۶: پیش‌راه‌اندازی و راه‌اندازی (Pre-Comm & Comm)

| زیرقابلیت | وضعیت فعلی | مدارک واقعی در کد (فایل / جدول / میگریشن) | شکاف دقیق باقی‌مانده |
|---|---|---|---|
| سیستم‌بندی (Systemization) و Test Pack | **ساخته‌شده و متصل** | `app/subsystems/page.jsx`, `app/precom/page.jsx`, `lib/completions/precom.mjs`, `lib/db/repos/precom.mjs` | کامل؛ قابلیت نمایش گرافیکی نقشه Test Pack روی ایزو/P&ID قابل ارتقاست. |
| حفاظت تجهیزات (`Preservation`) و گیت MC | **ناقص یا جزیره‌ای** | `162` (`preservation_plan`, `preservation_record`), `lib/db/repos/preservation-loto.mjs`, `app/api/preservation/route.js`, `db/test/preservation-loto.mjs` | گیت MC در Backend پیاده‌سازی و تست شده، ولی **UI مدیریت برنامه و رکوردهای Preservation** در `/precom` پیاده‌سازی نشده (`UI_REFS=0`). |
| Loop Check و گواهی‌های MC / RFC / RFSU / Performance Test | **ساخته‌شده و متصل** | `lib/completions/{completions,performance}.mjs`, `lib/db/repos/completions.mjs`, `app/completions/page.jsx`, `app/instrumentation/page.jsx` | گیت‌های سخت مهندسی MC/RFC/RFSU برقرارند؛ اتصال دکمه «صدور خودکار کتابچه کیفیت (Dossier)» در لحظه MC و نمایش اثر تاخیر تا RFSU (Blast Radius UI) در `/completions` باقی است. |

---

### فاز ۷: تحویل به بهره‌برداری و تعمیرات (Handover & O&M)

| زیرقابلیت | وضعیت فعلی | مدارک واقعی در کد (فایل / جدول / میگریشن) | شکاف دقیق باقی‌مانده |
|---|---|---|---|
| هم‌راستایی `CFIHOS 1.5` و `ISO 14224` + دیتاشیت و `SPIR` | **ساخته‌شده و متصل** | `161` (`cfihos_class`, `cfihos_property`, `asset_property_value`), `lib/cmms/{cfihos-export,handover}.mjs`, `app/handover/page.jsx`, `app/maintenance/page.jsx`, `db/test/{weld-heat-cfihos,cmms-cfihos}.mjs` | هسته مدل داده و خروجی JSON/CSV استاندارد CFIHOS 1.5 ساخته شده؛ اما تکمیل خودکار SPIR از PO/Vendor Docs و اتصال تگ‌های DCS/Historian هنوز وجود ندارد. |
| تگ‌های DCS / Historian (پایش زنده پس از RFSU) | **موجود نیست** | — (فقط جدول `instrument` و Loop Check وجود دارد) | نبود نگاشت `DCS Point / OPC-UA / PI Tag` و Ingestion داده تله‌متری برای پایش کارکرد تجهیزات دوار پس از راه‌اندازی. |
| کتابچه نهایی کیفیت (`Automated Final QC Dossier` با PDF/A و QR) | **ناقص یا جزیره‌ای** | `163_digital_attestation_and_dossier.sql`, `lib/dossier/compiler.mjs`, `lib/security/attestation.mjs`, `app/api/dossier/route.js`, `app/verify/[code]/page.jsx` | ۱) **فقدان UI تولید/مشاهده کتابچه (`UI_REFS=0`)**. ۲) خروجی فعلی Manifest JSON امضاشده با Ed25519 است، نه فایل باینری **PDF/A-2b** با فونت تعبیه‌شده، QR چاپی و ادغام فایل‌های MTC/RT. ۳) راستی‌آزمایی QR بدون لاگین (Public Verify Token) هنوز فعال نیست. |
| تصمیم معماری CMMS (اتصال به SAP PM/Maximo یا اجرای بومی WO/PM/Overhaul/RBI) | **ناقص یا جزیره‌ای** | `164_cmms_operations_optional.sql` (`cmms_work_order`, `cmms_failure_report`, `turnaround_event`, `rbi_assessment`, `cmms_sync_log`), `lib/cmms/{connector,maintenance}.mjs`, `lib/db/repos/cmms-ops.mjs`, `app/maintenance/page.jsx` | **معماری دوگانه (Hybrid)** پیاده شده (اجرای بومی WO/PM/TAR/RBI + آداپتور JSON برای SAP PM و Maximo)، اما آداپتورها فاقد اتصال احراز هویت‌شده OAuth2/OData/IDoc و مدیریت Retry از طریق `job_queue` هستند. |

---

## جمع‌بندی کمی وضعیت ۷ فاز (در کامیت `3f96c92`)

| فاز | ساخته‌شده و متصل | ناقص یا جزیره‌ای (عمدتاً شکاف UI/PDF/Cutover) | موجود نیست |
|---|---:|---:|---:|
| ۱. Pre-EPC و FEED | 3 | 1 | 0 |
| ۲. خرید، تدارکات و انبار | 2 | 3 | 0 |
| ۳. پیمانکار EPC و قرارداد | 3 | 1 | 0 |
| ۴. مهندسی تفصیلی (Doc-to-Data) | 2 | 2 | 0 |
| ۵. ساخت، کیفیت و ایمنی | 2 | 2 | 0 |
| ۶. پیش‌راه‌اندازی و راه‌اندازی | 2 | 1 | 0 |
| ۷. تحویل به بهره‌برداری و O&M | 1 | 2 | 1 (DCS/Historian) |
| **جمع کل (۲۸ زیرقابلیت)** | **۱۵ (۵۴٪)** | **۱۲ (۴۳٪)** | **۱ (۳٪)** |
