# گزارش ۲: ماتریس تحلیل شکاف ۷ فاز چرخه عمر ساخت پتروشیمی (End-to-End Gap Matrix)

> **وضعیت‌دهی مبتنی بر کد واقعی:**
> - **ساخته‌شده و متصل**: جداول DB، موتور قطعی دامنه، API، UI و تست واحد واقعی دارد و به سایر ماژول‌ها وصل است.
> - **ناقص یا جزیره‌ای**: بخشی از قابلیت پیاده‌سازی شده اما حلقهٔ اتصال به چرخه کامل قطع است یا الزامات کلیدی مگاپروژه پتروشیمی را پوشش نمی‌دهد.
> - **موجود نیست**: در کدبیس فعلی هیچ پیاده‌سازی واقعی وجود ندارد.

---

## خلاصه اجرایی امتیاز بلوغ ۷ فاز پتروشیمی

| فاز چرخه عمر | وضعیت کلی | برآورد پوشش واقعی | مهم‌ترین نقطه قوت فعلی | مهم‌ترین شکاف بحرانی |
|---|---|---|---|---|
| **۱. انتخاب طراح و مهندسی پایه (Pre-EPC & FEED)** | ناقص یا جزیره‌ای | **~۳۵٪** | کنترل مدارک MDR/CRS و پرتال طراح | نبود کامل PQ امتیازدار و مناقصه لایسنسور/طراح (ITB/TBE/CBE)؛ گسستگی P&ID وب از رجیسترها |
| **۲. خرید، تدارکات و انبار (Procurement & Warehouse)** | ناقص یا جزیره‌ای | **~۶۰٪** | کاتالوگ MESC، قرنطینه MIR/MTC متصل به ITP، رزرو اسپول و VDRL/VDT | نبود AVL واقعی، نبود مایلستون‌های Expediting/گمرک، گسستگی FAT از ITP، و **قطع ردیابی Heat No پیش از سرجوش** |
| **۳. انتخاب پیمانکار EPC، قرارداد و کنترل پروژه** | ناقص یا جزیره‌ای | **~۵۵٪** | EPS/WBS/PMS، قرارداد/صورت‌وضعیت/تغییرات VO، EVM و تقویم کاری | نبود مناقصه پیمانکار EPC، **نبود Primavera P6 `.xer`**، **نبود موتور CPM/Total Float محاسباتی**، نبود Claims/EOT و تضامین بانکی |
| **۴. مهندسی تفصیلی و Document-to-Data** | ناقص یا جزیره‌ای | **~۵۵٪** | موتور قطعی پایپینگ + Revision Delta + خواننده بدون مدل + سبک نقشه | **نبود ایمپورت Native مهندسی (`PCF/IDF/DEXPI`)**، خواندن نقشه ۶ رشته در وضعیت `planned`، خامی ماژول SLD |
| **۵. ساخت، نصب، کیفیت، ایمنی و میدانی** | ساخته‌شده (با شکاف AWP) | **~۷۸٪** | ASME IX WQT، B31.3 Progressive NDT، ITP H/W/R/S، e-PTW/JSA/SIMOPS، PWA آفلاین | **Workfront فقط ۲ گیت از ۷ گیت AWP (بدون CWP/IWP)**؛ نبود LOTO کامل و نبود ثبت آفلاین جوش/NDT/PTW |
| **۶. پیش‌راه‌اندازی و راه‌اندازی (Pre-Comm & Comm)** | ساخته‌شده و متصل | **~۷۵٪** | Test Pack B31.3، Loop Check و دروازه‌های سخت MC → RFC → RFSU → Performance | **نبود Preservation Schedules**، نبود Tie-in Package/Shutdown و نبود ITRهای اندازه‌گیری ساختاریافته |
| **۷. تحویل به بهره‌برداری و تعمیرات (Handover & O&M)** | ناقص یا جزیره‌ای | **~۵۰٪** | ISO 14224 Asset Master، دیتاشیت طراحی، PM Plan، SPIR و DCS Tag | **نبود Automated Final QC Dossier (PDF/A + QR)**، نبود بسته CFIHOS و نبود اجرای CMMS (WO/TAR/RBI) |

---

## فاز ۱: انتخاب طراح و مهندسی پایه (Pre-EPC & FEED)

| زیرقابلیت | وضعیت | فایل‌ها، جداول و میگریشن‌های واقعی | شکاف دقیق فنی و عملیاتی |
|---|---|---|---|
| ثبت شرکت‌ها، ذی‌نفعان، ارزها و بودجه | **ساخته‌شده و متصل** | `lib/db/repos/org.mjs`, `app/organization/page.jsx`, `/api/org`; جداول `company`, `company_logo`, `project_stakeholder`, `project_currency`, `project_budget` (`067`, `076`) | پوشش کامل سطح سازمان؛ فاقد ساختار Holding/Consortium برای پیمانکاران مشارکتی (JV). |
| ارزیابی صلاحیت (PQ) طراح / لایسنسور / پیمانکار | **ناقص یا جزیره‌ای** | `lib/db/repos/contractors.mjs` (`prequalifiedOn`, `prequalifiedUntil`, `lapsedWithWork`), جدول `contractor`, ویو `reporting.dim_contractor` (`009`) | صرفاً ۲ تاریخ انقضا ذخیره می‌شود؛ فاقد پرسشنامه ارزیابی فنی/مالی/HSE، امتیازدهی وزنی، کمیته PQ، فهرست کوتاه (Shortlist) و مدارک پیوست صلاحیت. |
| مناقصه لایسنسور و طراح FEED (ITB / TBE / CBE / Award) | **موجود نیست** | — (`lib/db/repos/tender.mjs` فقط برای MR کالا/تجهیز است و خطای `item_id`/`tag_id` می‌دهد) | نبود بسته ITB خدمات مهندسی، مقایسه وزنی TBE/CBE (در `lib/procurement/tender.mjs` صراحتاً «No weighted scoring» و بدون تسعیر ارز)، مدیریت PDP، لایسنس و Process Guarantees. |
| کنترل مدارک FEED (MDR، رویژن، ترانسمیتال، CRS) | **ساخته‌شده و متصل** | `lib/db/repos/doc-control.mjs`, `lib/db/repos/incoming.mjs`, `lib/db/repos/intake.mjs`, `app/documents/*`; جداول `mdr_document`, `mdr_revision`, `transmittal`, `doc_review`, `doc_comment`, `intake_*` (`026`, `041`, `063`–`066`) | `mdr_document` فاقد فاز مدرک (`Basic/FEED` vs `Detail`)، وزن پیشرفت مدرک (برای S-Curve مهندسی) و Stage-Gateهای FEED (HAZOP، SIL، 3D Model Review 30/60/90%، H&MB). |
| پرتال طراح (Designer Portal) | **ساخته‌شده و متصل** | `app/documents/designer/page.jsx`, `app/api/doc-control/designer/route.js`, `lib/db/repos/incoming.mjs` (`designerBoard`), `lib/db/repos/changes.mjs` (`052`, `056`) | `designerBoard` کل `mdr_document` پروژه را به هر دارنده مجوز `SUBMIT_DESIGN` نمایش می‌دهد و تفکیک چند-طراحه (جداسازی بر اساس شرکت طراح / قرارداد) ندارد. |
| استخراج ساختاریافته P&ID (Line / Equipment / Instrument) | **ناقص یا جزیره‌ای** | وب: `lib/db/repos/pid.mjs`, `lib/pid/{review,registers,ocr-parse}.mjs`, `app/pid/page.jsx`؛ CLI: `lib/pid/load.mjs`, `lib/pid/legend-k110.mjs`, `tools/load-pid.mjs` | دو مسیر کاملاً گسسته: (۱) محیط وب `/pid` فقط پیش‌نویس و `linkProposals` تولید می‌کند و به جداول اصلی `tag/line/instrument` منتشر نمی‌شود + نیاز به آپلود دستی JSON خروجی OCR دارد؛ (۲) اسکریپت CLI به لجند سخت‌کدشده `K110` وابسته است و از جدول عمومی `legend_code` (`063`) نمی‌خواند. |

---

## فاز ۲: خرید، تدارکات و زنجیره تامین (Procurement & Warehouse)

| زیرقابلیت | وضعیت | فایل‌ها، جداول و میگریشن‌های واقعی | شکاف دقیق فنی و عملیاتی |
|---|---|---|---|
| فهرست سازندگان مجاز (AVL) | **موجود نیست** | `lib/db/repos/procurement.mjs` (`upsertVendor`), `app/procurement/Vendors.jsx`, جدول `vendor` (`051`) | جدول `vendor` فقط دفترچه تماس است؛ هیچ وضعیت تأیید (`approved/conditional/suspended/blacklisted`)، ارتباط با کلاس MESC/تجهیز، انقضای تأییدیه یا قفل منع صدور RFQ/PO ندارد. |
| MR، بازنگری، RFQ، TBE/CBE و Award → PO | **ناقص یا جزیره‌ای** | `lib/db/repos/tender.mjs`, `lib/procurement/tender.mjs`, `app/procurement/Tender.jsx`; جداول `material_requisition`, `mr_line`, `mr_revision`, `bid`, `mr_award` (`038`, `050`) | نبود پرتال وندور؛ مقایسه قیمت فقط روی `total_price` کل (نه ردیف‌به‌ردیف/Line-item CBE)، بدون تسعیر ارز، بدون جدول انحراف فنی (TBE Clarification/Deviation) و بدون شرایط تجاری (Incoterms/Payment/Warranty). |
| PO، تسریع (Expediting)، حمل و رسید | **ناقص یا جزیره‌ای** | `lib/db/repos/procurement.mjs`, `app/procurement/page.jsx`; جداول `purchase_order`, `po_line`, `po_forecast`, `shipment`, `shipment_line` (`025`, `100`) | فقط یک تاریخ `forecast_on` دارد؛ فاقد مایلستون‌های ساخت (KOM، خرید مواد اولیه، ساخت، رنگ، بسته‌بندی، Ex-Works)، لجستیک و گمرک (B/L، ترخیص، LC/تضامین) و تطبیق سه‌جانبه (3-Way Match: PO / MRR / Invoice). |
| FAT و بازرسی ثالث (TPI) | **ناقص یا جزیره‌ای** | `lib/db/repos/procurement.mjs` (`recordFat`), جدول `fat_record` (`025`, `050`) | قفل حمل پیش از FAT و VDRL خوب است، اما `fat_record.inspector` متن آزاد است و به `itp`/`inspection_request` (که نقش `tpi` را دارد!)، فراخوان TPI (Call-Off)، نفر-روز TPI و انتقال FAT Punch به `punch_item` وصل نیست. |
| VDRL و VDT (داده سازنده ISO 14224) | **ساخته‌شده و متصل** | `lib/db/repos/procurement.mjs`, `lib/db/repos/tender.mjs`; جداول `vendor_document`, `vendor_doc_submission`, `vdt_template`, `vdt_submission` (`025`, `038`) | `vendor_doc_submission` فاقد پیوست فایل واقعی (`file_uri`/`sha256`) است و ثبت آن توسط وندور از طریق پرتال خارجی ممکن نیست. |
| کاتالوگ MESC، انبار، قرنطینه MIR/MTC، رزرو و ITP/IR | **ساخته‌شده و متصل** | `lib/db/repos/{mesc,warehouse,reserve,spool-material,bom-allocation}.mjs`, `app/warehouse/*`; جداول `mesc_*`, `material_item/lot/movement/requirement/reservation`, `stock_count*`, `bom_allocation*` (`019`, `034`, `039`, `040`, `044`, `044b`, `045`, `097`, `100`–`104`) | اتصال MIR/MTC به ITP/IR و قفل `material_override` عالی است؛ اما `material_lot` فقط متن `mtc_ref` دارد (بدون فایل PDF گواهی MTC و رکورد PMI)، فاقد انبار چندمکانه (Warehouse Transfer) و کنترل تاریخ انقضا/Shelf-Life (رنگ/الکترود) است. |
| ردیابی کامل `Heat Number` از MTC تا سرجوش | **ناقص یا جزیره‌ای** | `lib/db/repos/warehouse.mjs` (`heatTrace`), `lib/db/repos/joint.mjs` (`jointHistory`) | ردیابی در سطح `material_lot.heat_no` ← `material_movement.spool_id` متوقف می‌شود! جداول `weld` و `weld_execution` ستون `heat_no_1` / `heat_no_2` (طرف A/B جوش) و `consumable_heat_no` (الکترود/فیلر) ندارند و `bom_allocation` به `material_lot` وصل نیست. |

---

## فاز ۳: انتخاب پیمانکار EPC، قراردادها، EPS/WBS/PMS و کنترل پروژه

| زیرقابلیت | وضعیت | فایل‌ها، جداول و میگریشن‌های واقعی | شکاف دقیق فنی و عملیاتی |
|---|---|---|---|
| مناقصه انتخاب پیمانکار EPC / پیمانکار جزء | **موجود نیست** | — (پیمانکاران مستقیم در `contractors.mjs` و `contracts.mjs` ثبت می‌شوند) | نبود بسته ITB پیمانکاری، BOQ مناقصه، ارزیابی فنی/مالی پیمانکاران (TBE/CBE)، مذاکره و ابلاغ برنده (LOA) متصل به ایجاد خودکار `contract`. |
| قرارداد، الحاقیه، BOQ، صورت‌وضعیت (IPC) و مالی | **ساخته‌شده و متصل** | `lib/db/repos/{contracts,finance,org,changes}.mjs`, `app/contracts/*`, `app/finance/page.jsx`; جداول `contract*`, `pay_statement*`, `work_order` (`053`, `056`, `067`) | (۱) `contract_amendment` به صورت خودکار `contract.value` و `contract_line.qty` را به‌روز نمی‌کند (ریسک خطای هشدار سقف قرارداد)؛ (۲) نبود مدیریت ضمانت‌نامه‌های بانکی (پیش‌پرداخت/حسن انجام کار/کسور)، تعدیل (Escalation) و جرایم تأخیر (LD). |
| ادعاهای قراردادی (Claims / EOT / Prolongation) | **موجود نیست** (جزیره‌ای) | هشدار: `lib/db/repos/claims.mjs` (`055`) مربوط به **اعلام کار اجرایی سایت** است، نه ادعای قراردادی؛ فقط جدول ساده `activity_delay` (`074`) وجود دارد | نبود ماژول رسمی Claim / لایحه تأخیرات (EOT)، تحلیل اثر تأخیر (TIA)، دسته‌بندی تأخیر مجاز/غیرمجاز/هم‌زمان و اتصال حکم نهایی به الحاقیه (`contract_amendment`) و صورت‌وضعیت. |
| ساختار WBS / EPS / PMS و تقویم کاری | **ساخته‌شده و متصل** | `lib/db/repos/{eps,eps-activities,planning,pms,contract-calendars}.mjs`, `app/eps/*`; جداول `eps_pms`, `eps_version`, `wbs_node`, `wbs_activity`, `activity_plan`, `scope_rule` (`062`, `073`–`075`, `083`, `091`–`092`, `124`, `135`, `141`, `150`) | دو ساختار موازی قدیمی (`pms_import`/`schedule_import` در `062`) و جدید (`eps_pms`/`eps_version` در `073`) هنوز هر دو در `kpi.mjs` زنده هستند و باید یکپارچه شوند. |
| ورود/خروج برنامه زمان‌بندی (`MSP XML` و `Primavera P6 .xer`) | **ناقص یا جزیره‌ای** | `lib/controls/mspdi.mjs`, `lib/db/repos/eps-import.mjs`, `lib/eps/import.mjs` | **پشتیبانی از Primavera P6 `.xer` (ورود و خروج) اصلاً وجود ندارد** (فقط MS Project XML و Excel). همچنین هیچ خروجی استاندارد زمان‌بندی (`.xer` یا MSPDI XML) وجود ندارد. |
| موتور CPM، `Total Float` محاسباتی و مسیر بحرانی | **ناقص یا جزیره‌ای** | `lib/eps/activities.mjs` (`freeFloat`), `lib/eps/costs.mjs`, ستون‌های `total_float_hr_cnt`/`free_float_hr_cnt` (`091`) | موتور **Forward/Backward Pass** برای محاسبه `ES/EF/LS/LF`، `Total Float` و مسیر بحرانی (`Critical Path`) وجود ندارد؛ `total_float_hr_cnt` صرفاً عدد دستی/ورودی است و با تغییر تاریخ یا روابط (`FS/SS/FF/SF + lag`) بازمحاسبه نمی‌شود. |
| کنترل پروژه (EVM، ریسک، HR، KPI) | **ساخته‌شده و متصل** | `lib/db/repos/{controls,hr,kpi}.mjs`, `lib/controls/evm.mjs`, `app/controls/page.jsx`, `app/hr/page.jsx`, `app/reports/page.jsx` (`021`, `037`, `053`, `077`) | EVM تک‌ارزی است (تجمیع چندارزی ریال/یورو/دلار با نرخ تسعیر پایه ندارد) و فاقد تحلیل ریسک کمی زمان‌بندی (SRA / Monte Carlo). |

---

## فاز ۴: مهندسی تفصیلی و تبدیل اسناد به داده دیجیتال (Document-to-Data)

| زیرقابلیت | وضعیت | فایل‌ها، جداول و میگریشن‌های واقعی | شکاف دقیق فنی و عملیاتی |
|---|---|---|---|
| رشته پایپینگ (ایزومتریک، BOM، برش، اسپول، ساپورت، سرجوش) | **ساخته‌شده و متصل** | `lib/engine.js`, `lib/standards.js`, `lib/register/*`, `lib/db/repos/piping-*.mjs`, `app/piping/*`, `tools/iso-read.py`, `lib/db/repos/drawing-styles.mjs` (`001`–`005`, `094`–`098`, `105`–`106`, `120`–`121`) | کامل‌ترین رشته پلتفرم؛ شکاف باز: هویت پایدار اسپول با UID سراسری بین رویژن‌ها (`EPC-04`) و نبود نمونه طلایی خطوط فرایندی آلیاژی/PWHT. |
| ۶ رشته دیگر (سیویل، سازه، تجهیزات، برق، ابزاردقیق، رنگ و عایق) | **ناقص یا جزیره‌ای** (اجرا متصل؛ استخراج نقشه `planned`) | `lib/platform/modules.mjs`, `lib/db/repos/{civil,structural,equipment,electrical,instrumentation,coating}.mjs`, `app/{civil,structural,equipment,electrical,instrumentation,coating}/page.jsx` (`013`–`017`) | موتورهای قواعد قطعی اجرا (ACI 318، AISC 303/360، API 686، IEC 60364-6، ISA 5.1، ISO 19840/B31.3) **همگی ساخته و متصل‌اند**؛ اما استخراج خودکار از نقشه‌های مهندسی (فونداسیون، شاپ سازه، GA تجهیز، Loop/Hook-up، دیاگرام تک‌خطی) در وضعیت `planned` است و ورودی‌ها دستی/اکسل هستند. |
| هوشمندی SLD (برق) | **ناقص یا جزیره‌ای** | `lib/sld/envelope.mjs`, `lib/db/repos/sld.mjs`, `app/api/sld/{route.js,review/route.js}` | صرفاً Intake و نگهداری پاکت خام پیش‌نویس (`pass_name='sld'`) دارد؛ بدون استخراج، بدون تحلیل توپولوژی، بدون صفحه UI (`/sld`) و بدون انتقال به رجیستر کابل/تجهیز. |
| ایمپورت Native فرمت‌های مهندسی (`PCF / IDF / DEXPI / SPI / EPLAN`) | **موجود نیست** | بررسی `lib/import-templates.mjs` و کل `lib/` | **هیچ پارسر فرمت بومی CAD/CAE** (PCF/IDF پایپینگ، DEXPI Proteus XML برای P&ID، خروجی‌های SmartPlant/AVEVA/EPLAN) پیاده‌سازی نشده؛ کل تبدیل اسناد متکی به PDF/OCR/VLM و Excel است. |
| موتور مقایسه رویژن (`Revision Delta`) و بازبینی `edit-hotspots` | **ساخته‌شده و متصل** | `lib/db/repos/{revisions,revision-lifecycle,review}.mjs`, `lib/register/{diff,match}.mjs`, `app/api/revisions/carry/route.js`, `app/api/reports/edit-hotspots/route.js` (`005`, `105`–`106`) | تطبیق جوش‌ها، حفظ تاریخچه جوش/NDT روی `weld_uid`، هشدار دوباره‌کاری اسپول (`rework` vs `safe`) و `Controlled Carry-Forward` پیاده‌سازی شده؛ نیاز به تعمیم الگوی `Revision Delta` به P&ID، کابل، ابزاردقیق و MTO تجهیزات. |

---

## فاز ۵: ساخت، نصب، کیفیت، ایمنی و عملیات میدانی

| زیرقابلیت | وضعیت | فایل‌ها، جداول و میگریشن‌های واقعی | شکاف دقیق فنی و عملیاتی |
|---|---|---|---|
| ITP (`H/W/R/S`) و Inspection Request (IR) | **ساخته‌شده و متصل** | `lib/inspection/itp.mjs`, `lib/db/repos/inspection.mjs`, `/inspection`; جداول `itp`, `itp_activity`, `inspection_request`, `inspection_result` (`030`, `034`, `044b`, `045`) | قفل سخت `assertStepReleased` روی کل رشته‌ها و انبار فعال است؛ فاقد برنامه نمونه‌برداری نظارتی کارفرما (Owner Surveillance Sampling Plan). |
| صلاحیت جوشکار (WQT/WPS) و NDT تدریجی B31.3 | **ساخته‌شده و متصل** | `lib/qualification/{asme-ix,check}.mjs`, `lib/ndt/{b31-3,requirement,sampling,compliance}.mjs`, `lib/db/repos/{execution,piping-hub,joint-ndt}.mjs` (`003`, `004`, `042`, `043`) | مسدودسازی ASME IX با بند دقیق + تداوم ۶ ماهه QW-322.1 + قرعه‌کشی ثبت‌شده B31.3 §341.3.4 و ماتریس NDT سازه/تجهیز کامل است؛ فاقد ثبت جزئیات فیلر/الکترود و پیش‌گرم/PWHT Chart پیوست. |
| NCR و Punch List (A/B/C) | **ساخته‌شده و متصل** | `lib/quality/quality.mjs`, `lib/db/repos/quality.mjs`, `app/quality/page.jsx`, `app/qc/page.jsx` (`022`, `029`) | تفکیک `verifier ≠ clearer`، تاریخچه تغییر دسته، ارفاق مهندسی، تشدید و عکس میدانی کامل است. |
| گزارش روزانه کارگاه متصل به PMS | **ساخته‌شده و متصل** | `lib/db/repos/{daily-report,contract-reports}.mjs`, `app/daily-reports/page.jsx`, `app/contract-reports/page.jsx`, `app/eps/progress/*` (`070`, `152`–`154`) | ورژن‌بندی مرحله‌ای و تغذیه مستقیم پیشرفت `wbs_activity` در `eps_pms` فعال است. |
| HSE (e-PTW، تست گاز، JSA، SIMOPS، صلاحیت خدمه) | **ساخته‌شده و متصل** | `lib/hse/{hse,safework}.mjs`, `lib/db/repos/{hse,hse-safework}.mjs`, `app/hse/page.jsx` (`020`, `047`) | IOGP، LTIF/TRIR، تست گاز تازه، SIMOPS، JSA و بازرسی داربست/جرثقیل فعال است؛ شکاف: **ماژول مستقل LOTO / Isolation Certificate / Blind List** (فقط رشته متنی `isolation_ref` دارد) و گزارش ماهانه استاندارد IOGP. |
| کار میدانی آفلاین (Offline-First PWA + QR) | **ساخته‌شده و متصل** (دامنه محدود) | `public/sw.js`, `lib/client/offline-store.mjs`, `lib/field/{qr,ops}.mjs`, `lib/db/repos/field.mjs`, `app/field/page.jsx`, `app/labels/page.jsx` (`028`, `029`) | IndexedDB + Sync تکرارپذیر (`op_id` یکتا) + عکس فشرده بدون EXIF کار می‌کند؛ شکاف: **ثبت آفلاین جوش/تخصیص جوشکار، NDT و e-PTW/تست گاز پشتیبانی نمی‌شود** و مدیریت تعارض تعاملی (Merge UI) ندارد. |
| جبهه کار هوشمند (**AWP / CWP / IWP — 7-Gate**) | **ناقص یا جزیره‌ای** | `lib/workfront.mjs`, `lib/db/repos/workfront.mjs`, `app/workfront/page.jsx` | **فقط ۲ دروازه از ۷ دروازه AWP فعال است** (پیش‌نیاز فیزیکی + موجودی/ETA متریال). موجودیت‌های `CWP / EWP / IWP`، سقف نفرساعت IWP، موجودی ۳ هفته کار بدون مانع (3-Week Constraint-Free Backlog) و ۵ گیت دیگر (IFC، ITP/WQT، e-PTW/SIMOPS، اکیپ/تجهیزات، قرارداد/WO) پیاده‌سازی نشده‌اند. |

---

## فاز ۶: پیش‌راه‌اندازی و راه‌اندازی (Pre-Commissioning & Commissioning)

| زیرقابلیت | وضعیت | فایل‌ها، جداول و میگریشن‌های واقعی | شکاف دقیق فنی و عملیاتی |
|---|---|---|---|
| سیستم‌بندی (Systemization) و اولویت تحویل | **ساخته‌شده و متصل** | `lib/db/repos/spine.mjs`, `app/subsystems/page.jsx`; جداول `unit`, `subsystem`, `tag`, `line` (`007`) | مدل `unit → subsystem → tag/line` با `handover_seq` و `target_mc_date` کامل است. |
| Test Packs (B31.3) و Loop Checks | **ساخته‌شده و متصل** | `lib/completions/completions.mjs`, `lib/db/repos/{completions,instrumentation}.mjs` (`016`, `023`) | محاسبه فشار هیدرو/پنوماتیک B31.3، دروازه‌های سخت پیش از تست، پذیرش دونفره و امضای یکباره لوپ فعال است. |
| گواهی‌های MC → RFC → RFSU → Performance Test | **ساخته‌شده و متصل** | `lib/completions/{completions,precom,performance}.mjs`, `lib/db/repos/{completions,precom,performance}.mjs`, `app/completions/page.jsx`, `app/precom/page.jsx` (`023`, `032`, `048`) | دروازه‌های سخت (صفر Punch A/B، صفر NCR، تست‌ها، چک‌لیست‌ها، پذیرش دونفره و بازگشت `reopened`) کامل است؛ شکاف: چک‌لیست‌های `precom_attempt` صرفاً `pass/fail` هستند و فرم ITR با فیلدهای اندازه‌گیری عددی (مثل لرزش/دمای یاتاقان در Solo Run) + گواهی PAC/FAC و Start-up Log ندارند. |
| برنامه حفاظت و نگهداری پیش از راه‌اندازی (**Preservation**) | **موجود نیست** | — | هیچ جدول، برنامه دوره‌ای (تزریق ازت، چرخش شفت، سیلیکاژل، مگر دوره‌ای) یا قفل بررسی وضعیت Preservation پیش از MC/RFC وجود ندارد. |
| مدیریت Tie-in پروژه (Shutdown / Hot-Tap / Cold-Cut) | **ناقص یا جزیره‌ای** | `lib/sheet/tie-in.mjs` (فقط ارجاع بین سرجوش‌های ایزومتریک) | رجیستر Tie-in Package پروژه، پنجره توقف (Shutdown Window)، ایزولاسیون و تاییدیه بهره‌برداری وجود ندارد. |

---

## فاز ۷: تحویل به بهره‌برداری و تعمیرات (Handover & O&M)

| زیرقابلیت | وضعیت | فایل‌ها، جداول و میگریشن‌های واقعی | شکاف دقیق فنی و عملیاتی |
|---|---|---|---|
| استاندارد ISO 14224، دیتاشیت طراحی، SPIR و نگاشت DCS | **ساخته‌شده و متصل** (بخشی از CFIHOS) | `lib/cmms/{handover,maintenance}.mjs`, `lib/db/repos/{handover,maintenance,asset}.mjs`, `app/handover/page.jsx`, `app/asset/page.jsx` (`027`, `036`, `046`) | کلاس‌های ISO 14224، Functional Location، اتصال دیتاشیت به MDR، PM Plan، SPIR با Interchangeability و جدول استاتیک `asset_dcs_tag` ساخته شده‌اند؛ شکاف‌ها: (۱) در `asset.mjs` هنوز `cmms` و `vendor` به صفحه `/asset` وصل نشده‌اند؛ (۲) `asset_master` فقط `discipline='equipment'` است (ابزاردقیق و ولوهای کنترلی را پوشش نمی‌دهد)؛ (۳) مدل کامل **CFIHOS RDL** و بسته تبادل چندفایلی CFIHOS موجود نیست. |
| کتابچه نهایی کیفیت خودکار (**Automated Final QC Dossier — PDF/A + QR**) | **موجود نیست** | `lib/reports/print.mjs` (`060` — فقط چاپ HTML/مرورگر فرم روزانه/تحویل)؛ `lib/client/pdf.mjs` فقط خواننده PDF است | هیچ موتور سرور-ساید برای تولید خودکار **Final QC / MC / RFC Dossier به فرمت PDF/A-2b** (تجمیع خودکار MDR، رجیستر جوش/NDT، MTC، ITP/IR، Test Pack، گواهی‌ها با فهرست Bookmark) و **QR اصالت‌سنجی رمزنگاری‌شده** وجود ندارد. |
| بهره‌برداری و تعمیرات (CMMS: WO / PM Execution / Overhaul / RBI) | **موجود نیست** (فقط خروجی CSV آماده تحویل) | `lib/db/repos/maintenance.mjs` (تعریف `pm_task`، `spare_part`، `calibration_plan` و خروجی CSV هش‌دار) | اجرای واقعی CMMS شامل دستور کار تعمیرات (WO)، ثبت خرابی بر اساس Failure Mode ISO 14224، برنامه‌ریزی تعمیرات اساسی (**TAR / Overhaul**)، **RBI (API 580/581)** و کانکتور استاندارد REST/IDoc به SAP PM / Maximo وجود ندارد. |

---

## لایه فرابخشی: بدون کاغذ، SLA، امضای حقوقی و برج کنترل هوشمند

| زیرقابلیت | وضعیت | فایل‌ها، جداول و میگریشن‌های واقعی | شکاف دقیق فنی و عملیاتی |
|---|---|---|---|
| میز کار، گردش‌کار، SLA و جانشینی | **ساخته‌شده و متصل** (با نقص اجرایی) | `lib/db/repos/{desk,workflows,reports,notifications}.mjs`, `lib/reports/workflow.mjs` (`058`, `079`, `087`–`088`, `143`–`154`) | (۱) ددلاین‌ها تنبل (Lazy on read) و تقویمی هستند (بدون اتصال به تقویم کاری قرارداد و بدون ایمیل/پیامک هشدار پیش از سررسید)؛ (۲) نبود تفویض اختیار خودخدمت (Self-Service OOO)؛ (۳) عدم اتصال موتور گردش‌کار به MR/PO Award، الحاقیه قرارداد، IPC و NCR. |
| امضای دیجیتال حقوقی (Paperless & Legally Auditable) | **ناقص یا جزیره‌ای** | `lib/db/repos/signatures.mjs` (`059` — تصویر امضا), `report_version.content_hash`, `report.approved_hash` | هش SHA-256 محتوا عالی است، اما **امضای رمزنگاری‌شده نامتقارن (Ed25519/PKI یا PAdES روی PDF/A)**، مهر زمان (RFC 3161 TSA)، احراز هویت دومرحله‌ای (OTP/PIN) هنگام امضای اسناد مالی/تأیید نهایی و صفحه عمومی/داخلی استعلام QR اصالت سند وجود ندارد. |
| برج کنترل هوشمند (`lib/agents/`) و هوشمندی پیش‌بینانه | **ناقص یا جزیره‌ای** | `lib/agents/{registry,orchestrator,executor,eval,events}.mjs` + ۹ عامل (`151`) | (۱) **باگ واقعی در `workflow-sla-watchdog.mjs:41`**: محاسبه رکود از `rep.created_at` به‌جای زمان ورود به مرحله جاری (`arrivedAt`)؛ (۲) `emitAgentEvent` در هیچ مسیر API صدا زده نمی‌شود؛ (۳) سطح `L3` در `agents-cron.mjs` به‌دلیل `userId == null` هرگز اجرا نمی‌شود؛ (۴) اقدامات اجرایی محدود به ۲ مورد (کامنت و اعلان)؛ (۵) **نبود موتور گراف وابستگی (Unified DAG)**، **نبود Blast Radius تا RFSU** و **نبود Smart Material Reservation Swap**. |
