# طرح ممیزی سطح کد و تعمیق مهندسی پایپینگ مگاپروژه (موج ۳: PR-3.1 تا PR-3.5)

- **مبنای کد:** شاخه `master` @ `c68e8ae` · میگریشن نهایی فعلی `166_rls_and_megaproject_scale_indexes.sql`
- **وضعیت زیرساخت:** دیتابیس زنده PostgreSQL 16 (`epc_live`) + `epc-live.service` (`active`) + `epc-live-worker.service` (`active`) · فضای آزاد دیسک: `17G` (عبور از گیت `>= 10GB`)
- **استانداردهای هدف:** ASME B31.3، ASME IX، ASME B16.9 / B16.5، ASME PCC-1، NACE MR0175، API RP 578، IPS-E-PI-221 / IPS-C-PI-240 / IPS-C-PI-290 / IPS-C-PI-350، و غیرفلزی GRE/GRP (`ISO 14692 Part 4`) و HDPE (`ASTM F2620 / ISO 21307`).

---

## ۱. جدول ممیزی سطح کد (فاز صفر — Zero Duplication)

| PR | قلم مهندسی | وضعیت فعلی در کد | فایل‌ها / جداول موجود مرتبط | شکاف دقیق و اقدام مورد نیاز |
|---|---|---|---|---|
| **PR-3.1** | Repeatability ایمپورت `PCF/IDF` و حفظ `Weld Joint ID` / `UCI` بین رویژن‌ها | **ناقص** | `lib/piping/pcf-parser.mjs`, `lib/db/repos/native-engineering.mjs`, `weld` (`001`) | `parsePcf` مقدار `UNIQUE-COMPONENT-IDENTIFIER` را در `weldNo` بازنویسی می‌کند و در جدول `weld` ستون `uci` ندارد؛ در رویژن ۲ باید `weld_uid` و `spool_no` بخش‌های دست‌نخورده از روی `uci` یا مختصات/جفت اتصال قبلی حفظ شود. |
| **PR-3.1** | کنترل‌های قطعی هندسی (`SW Gap 1.5mm`، حداقل فاصله جوش `4t/50mm` و `5t/100mm`، چرخش درز طولی، `Rolling Offset` سه‌بعدی و `FFW Trim Allowance`، تطبیق `CONTINUATION`) | **مفقود** | `lib/engine.js`, `lib/standards.js`, `lib/register/cut-model.mjs`, `eval/` | افزودن موتور قطعی `lib/piping/geometry-checks.mjs` و اتصال به `buildModel`/`parsePcf` و ثبت موارد آزمون جدید در `eval/cases/rules/` (بدون افت روی ۹۰ کیس پایه). |
| **PR-3.1** | چک‌لیست ۴گانه پیش‌ازآزادسازی IFC (P&ID / Line List / `IPS-E-PI-221` / Stress-GA) + پروفایل پارامتریک `project_piping_standards` | **مفقود** | `document` (`001`), `piping_class` (`004`), `app/piping/page.jsx` | ایجاد جدول `project_piping_standards` (پیش‌فرض `IPS + NACE`) و `document_ifc_checklist` با گیت سخت پیش از آزادسازی شاپ در میگریشن `167`. |
| **PR-3.2** | تفکیک جوشکار ریشه (`Root Welder`) و پرکن/رویه (`Fill/Cap Welder`) و انتساب جریمه `B31.3 §341.3.4` و نرخ ریجکتی هفتگی | **ناقص** | `weld_execution` (`003`), `lib/db/repos/execution.mjs`, `lib/ndt/compliance.mjs`, `app/piping/welding/page.jsx`, `app/field/page.jsx` | فعلاً فقط یک `welder_id` روی `weld_execution` وجود دارد؛ افزودن `root_welder_id`، `fill_cap_welder_id` و `defect_pass` در `ndt_record` تا جریمه `2x→2x→100%` و نرخ ریجکتی به جوشکار مسئول همان پاس منتسب شود. |
| **PR-3.2** | حاکمیت تعمیرات (`R1/R2/C1`)، هم‌پوشانی موقعیت ساعتی (سقف ۲ تعمیر ← اجبار `C1`)، قفل بسته‌شدن تعمیر تا قبولی `§341.3.4`، و تریگر تکرار خودکار PWHT | **مفقود** | `ndt_record` (`003`), `weld_execution` (`003`) | ایجاد جدول `weld_repair` با پسوند قفل‌شده `R1`/`R2`/`C1`، چک هم‌پوشانی بازه ساعتی، قفل بسته شدن تا قبولی بازرسی مجدد و تمام جریمه‌ها، و تریگر DB برای باز کردن مجدد `pwht_status`/`ndt` در تعمیر پس از PWHT. |
| **PR-3.2** | متالورژی (`PWHT B31.3 331.1.1 / Note 4`، سختی `NACE MR0175 ≤ 22 HRC / 248 HV10 / 200 HBW` + الکترود `≤ 1% Ni`، `PMI API RP 578`، فریت `3–10%` / `ISO 17781`) + `IPS-C-PI-290` + بچ/آون/سقف ۲ Re-bake + انتقال `Heat No` به Offcut (`IPS-C-PI-240 §7.1.4`) | **ناقص** | `weld_execution` (`003`, `149`), `wps` (`003`), `material_lot` (`019`) | افزودن ستون‌های متالورژی روی `weld_execution`، متغیرهای ضروری `IPS-C-PI-290` روی `wps`، و جداول `consumable_batch_oven` و `material_offcut` در میگریشن `168` + UI در `/piping/welding`، `/ndt-joints`، `/warehouse` و `/field`. |
| **PR-3.3** | رجیستر یکپارچگی فلنج‌ها (`ASME PCC-1`)، تلورانس‌های آزاد، گیت کالیبراسیون ابزار، توالی ستاره‌ای `30/60/100% + CW`، تگ چندمرحله‌ای QR، هم‌محوری نازل دوار و Slip-on/Orifice (`IPS-C-PI-240 §7.6`) | **مفقود** | `lib/piping/pcf-parser.mjs`, `lib/field/ops.mjs`, `app/field/page.jsx`, `app/precom/page.jsx` | ایجاد جداول `flange_joint`، `flange_tool_calibration` و `flange_torque_record` (Append-Only + FORCE RLS) در میگریشن `169`، موتور قطعی `lib/piping/flange-pcc1.mjs`، عملیات آفلاین QR در `/field` و تب رجیستر فلنج در `/precom`. |
| **PR-3.4** | موتور تست فشار `IPS-C-PI-350` (نگهداری ۱ ساعته، کلراید `<50/30 ppm` برای آستنیتی، رنج گیج `1.5×–4×` و اعتبار کالیبراسیون، مراحل تست پنوماتیک `100 kPa` صابون و ونت `>0°C`) | **ناقص** | `lib/completions/completions.mjs`, `lib/db/repos/completions.mjs`, `test_package` / `test_record` (`023`) | ارتقای موتور `judgeTest` با پروفایل پارامتریک `project_piping_standards` (پیش‌فرض IPS: 60 دقیقه، کلراید، رنج گیج و پنوماتیک مرحله‌ای) بدون شکستن تست‌های قبلی B31.3. |
| **PR-3.4** | لیست کورکن‌ها (`Blind/Spade List`) + چک‌لیست Reinstatement (گسکت دائم نو، عینک کورکن، پین ساپورت فنری، Seal-Weld/PT پلاگ و PMI پس از بازبست) + قفل MC | **مفقود** | `test_package` (`023`), `lib/db/repos/completions.mjs` | جدول `test_blind_item` و `test_reinstatement_check` در میگریشن `170` متصل به گیت سخت `subsystemMc` و `dossierReadiness`. |
| **PR-3.4** | پروتکل جوش طلایی (`ASME B31.3 §345.2.3(c)`): امضای دوگانه Chief Inspector + Designer، هندسه `3D/1000mm` مستقیم-به-مستقیم، Travel Sheet ۱۷ مرحله‌ای و عدم هم‌محوری داخلی، ۱۰۰٪ MT/PT+RT/UT + Target Plate بخارزنی (`DF>1.4`) و حفاظت `N2` (`≤ -40°C`، کورکن فلزی `≥ 5mm`) | **مفقود** | `app/precom/page.jsx`, `app/completions/page.jsx`, `lib/dossier/compiler.mjs` | جداول `golden_weld_record` و `line_cleaning_preservation` در میگریشن `170`، موتور قطعی `lib/piping/golden-weld.mjs` و اتصال به `/precom`، `/completions` و کتابچه نهایی کیفیت. |
| **PR-3.5** | پروفایل‌های QC غیرفلزی `GRE/GRP` (`ISO 14692-4`: Bonder Qual، محیط، Barcol Hardness، هیدروتست ۴ ساعته `1.5×Pd`) و `HDPE` (`ASTM F2620 / ISO 21307`: اپراتور `ASTM F3190`، دیتالاگر اجباری `ASTM F3124`، بید دوگانه / `V-Notch`، تست مخرب Bend/Decohesion) روی `conditional-engine.mjs` | **مفقود** | `lib/forms/conditional-engine.mjs`, `lib/dossier/compiler.mjs`, `app/piping/page.jsx` | جداول سبک `nonmetallic_qualification` و `nonmetallic_joint_qc` در میگریشن `171` (FORCE RLS + Append-Only)، ارزیابی قطعی با `lib/forms/conditional-engine.mjs`، اتصال به `line` / `test_package` / `Final QC Dossier` و تست جامع E2E پایپینگ مگاپروژه. |

---

## ۲. نقشه میگریشن‌های موج ۳ (`167` تا `171`) و قوانین امنیتی PG16

تمام میگریشن‌های زیر **Idempotent** بوده و برای هر جدول جدید شامل:
- `ENABLE ROW LEVEL SECURITY` و `FORCE ROW LEVEL SECURITY`
- سیاست `project_isolation` مبتنی بر `current_project_id()` + سیاست `RESTRICTIVE contract_isolation` روی جداول دارای `contract_id`
- تریگر `Append-Only` (`audit_row_immutable()`) روی رکوردهای حقوقی/بازرسی و مهروموم‌شده
- `GRANT` دقیق به نقش‌های `app_rw` و `app_report` + `WITH (security_invoker = true)` برای تمامی Viewها

| شماره میگریشن | نام فایل | PR | جداول / ستون‌های اصلی |
|---|---|---|---|
| **167** | `167_piping_standards_and_ifc_geometry.sql` | PR-3.1 | `project_piping_standards`, `document_ifc_checklist`, ستون‌های `weld.uci` / `weld.continuation_ref` / `weld.socket_gap_mm` / `weld.seam_rotation_deg` / `weld.field_trim_mm` |
| **168** | `168_multi_welder_repairs_metallurgy_consumables.sql` | PR-3.2 | ستون‌های `weld_execution` (دو جوشکار، PWHT، سختی، PMI، فریت)، ستون `ndt_record.defect_pass`، ستون‌های `wps` (`IPS-C-PI-290`)، جداول `weld_repair` (+ تریگر بازگشت خودکار PWHT)، `consumable_batch_oven`، `material_offcut` |
| **169** | `169_flange_integrity_pcc1.sql` | PR-3.3 | `flange_joint`, `flange_tool_calibration`, `flange_torque_record` (Append-Only + QR stage lifecycle) |
| **170** | `170_testpack_ips350_blinds_golden_weld.sql` | PR-3.4 | ستون‌های `IPS-C-PI-350` روی `test_package`/`test_record`، جداول `test_blind_item`, `test_reinstatement_check`, `golden_weld_record`, `line_cleaning_preservation` |
| **171** | `171_nonmetallic_piping_qc.sql` | PR-3.5 | `nonmetallic_qualification`, `nonmetallic_joint_qc` متصل به `line`, `test_package`, `subsystem` و `Final QC Dossier` |

---

## ۳. استراتژی راستی‌آزمایی و استقرار
- هر PR روی شاخه اختصاصی (`feat/pr-3.1-...` تا `feat/pr-3.5-...`) پیاده‌سازی می‌شود و پیش از مرج `--no-ff` به `master` هر ۵ دروازه را پاس می‌کند:
  1. `npm run tiles:map`
  2. کل `npm run db:test` (شامل تست‌های جدید موج ۳ و تست جامع `db/test/piping-megaproject-e2e.mjs`)
  3. کل `npm run db:test:pg` روی PostgreSQL 16 واقعی
  4. `npm run eval:check` (با موارد آزمون جدید `PR-3.1` بدون هیچ افتی روی ۹۰ کیس پایه)
  5. `NEXT_TELEMETRY_DISABLED=1 npm run build`
- در پایان موج ۳: بکاپ سرد فشرده `pg_dump` از `epc_live` ← اجرای میگریشن‌های `167..171` روی `epc_live` ← همگام‌سازی و بیلد `/opt/epc-live/265b44b-next15529` ← ری‌استارت `epc-live.service` و `epc-live-worker.service` ← بررسی `HTTP 200` تمام مسیرهای زنده.
