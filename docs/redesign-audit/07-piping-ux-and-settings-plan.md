# Wave 4 (PR-4.6 & PR-4.7) — ممیزی UX/UI بخش پایپینگ و طرح مرکز تنظیمات پروژه

- **تاریخ ممیزی:** 2026-12-30
- **نقطه شروع مخزن:** `master` @ `635df54` (میگریشن نهایی: `172_hybrid_ai_routing_and_audit.sql`، ۱۶۰ سوئیت `db:test`، ۳۹/۳۹ `db:test:pg`، ۹۶/۹۶ `eval:check`)
- **فضای آزاد دیسک:** `16GB` روی `/` (بالای گیت سخت `10GB`).

---

## ۱. ممیزی صفحات فعلی پایپینگ و تنظیمات (Zero Duplication)

| مسیر فعلی | وضعیت فعلی | اقدام در PR-4.6 و PR-4.7 |
|---|---|---|
| `app/project/page.jsx` | صفحه «تنظیمات / مشخصات پروژه» با `<Tabs name="project">` (مشخصات، واحدها، کد فرم‌ها، نقش ذی‌نفعان) | افزودن تب اختصاصی **`piping-ai`** (`/project#piping-ai`) شامل ۶ کارت یکپارچه تنظیمات AI Router، حریم خصوصی/سانسور، OCR/IRLS، استانداردهای پایپینگ، موتور ۳D و تست سلامت زنده (**PR-4.6**) |
| `lib/server/secret-box.mjs` + `db/migrations/172_hybrid_ai_routing_and_audit.sql` + `project_piping_standards` | رمزنگاری `AES-256-GCM` در `secret-box.mjs` موجود است؛ `ai_routing_profile` و `project_piping_standards` فاقد کلیدهای رمزنگاری‌شده AvalAI/vLLM، تنظیمات ناحیه سانسور، آستانه عبور OCR بدون VLM، ابعاد پاکت حمل سه‌بعدی، تنظیمات WebGPU/LOD و جدول ممیزی Append-Only تغییرات تنظیمات هستند | ساخت `lib/security/secret-vault.mjs` (با `APP_ENCRYPTION_KEY \|\| SECRETS_KEY \|\| SESSION_SECRET` + ماسک‌کردن امن + گارد SSRF) و میگریشن **`173_project_piping_ai_settings.sql`** با `ENABLE+FORCE RLS`، `RESTRICTIVE contract_isolation` و جدول Append-Only `project_ai_settings_audit` (**PR-4.6**) |
| `app/piping/page.jsx` | میزکار اصلی ایزومتریک + `PcfImportPanel` + `IfcGateAndStandardsPanel` + `HybridRoutingPanel` + `Iso3DViewer` | ارتقا به **Unified Piping Workbench** با هدر/ناوبری ۶ ایستگاهی (`PipingShellHeader`)، ناحیه ورود هوشمند یکپارچه (تشخیص خودکار `PCF/PDF/IMG` + نوار آبشاری `T0→T4`)، نمای دوقسمتی هوشمند **2D + 3D (`Iso3DViewer`) + Register/Diff/Geometry/IFC Gate/MESC** و حفظ ۱۰۰٪ قابلیت‌ها و URLها (**PR-4.7**) |
| `app/piping/welding/page.jsx` + `WeldingGovernancePanel.jsx` | صفحه جوشکاری با جدول پایه + تب جداگانه حاکمیت تعمیرات/متالورژی | ادغام منسجم جدول سرجوش‌ها با نمایش دوجوشکاره (ریشه/پرکن + انقضای WQT)، درخت تعمیرات `R1/R2/C1` با قفل سقف ۲ تعمیر، چیپ‌های زنده `PWHT/Hardness/PMI/Ferrite`، نوار ناوبری یکپارچه و لینک به ۳D و `/piping/joint` (**PR-4.7**) |
| `app/ndt-joints/page.jsx` + `FlangeIntegrityPanel.jsx` + `NonMetallicQcPanel.jsx` | صفحه NDT جوش‌ها بدون تب‌های یکپارچه فلنج `PCC-1` و غیرفلزی `GRE/HDPE` | تجمیع ۳ تب هماهنگ QC در `/ndt-joints` (همراه با `PipingShellHeader`): ۱) **NDT و نمونه‌برداری تدریجی B31.3**، ۲) **یکپارچگی فلنج‌ها (`ASME PCC-1`)**، ۳) **پایپینگ غیرفلزی (`GRE/GRP & HDPE`)** (**PR-4.7**) |
| `app/piping/overview/page.jsx` | داشبورد پایپینگ | افزودن `PipingShellHeader` یکپارچه و اتصال به ایستگاه ۱ چرخه ۶مرحله‌ای پایپینگ (**PR-4.7**) |

---

## ۲. معماری اطلاعات ۶ ایستگاهی چرخه پایپینگ (Unified Pipeline Stepper)

1. **ایستگاه ۱ — داشبورد و صف بازبینی:** `/piping/overview`
2. **ایستگاه ۲ — ورود نقشه، استخراج ۵ سطحی و مدل ۳D:** `/piping` (Split-Screen Workbench)
3. **ایستگاه ۳ — مهندسی، گیت IFC، اسپول و متریال:** `/piping#engineering` / `/piping/execution`
4. **ایستگاه ۴ — اجرا، جوشکاری، تعمیرات و متالورژی:** `/piping/welding`
5. **ایستگاه ۵ — NDT، فلنج `PCC-1` و غیرفلزی:** `/ndt-joints`
6. **ایستگاه ۶ — تست‌پک `IPS-350`، جوش طلایی و تحویل:** `/precom` ← `/completions` ← `/dossier`

---

## ۳. امنیت کلیدهای API و سلسله‌مراتب خوانش
- **رمزنگاری:** `AES-256-GCM` با IV تصادفی ۱۲ بایتی، `AuthTag` و `AAD = "<projectId>:<secretSlot>"` در `lib/security/secret-vault.mjs` (مشتق‌شده با `HKDF-SHA256` از `APP_ENCRYPTION_KEY || SECRETS_KEY || SESSION_SECRET`).
- **عدم نشت کلید در GET:** هرگز متن ساده به مرورگر برنمی‌گردد؛ صرفاً `{ hasKey, maskedKey: "••••a9f2", source: "db" | "env" | "none" }`.
- **اولویت اجرا:** تنظیم رمزنگاری‌شده سطح پروژه در DB ← فال‌بک خودکار به متغیر محیطی سرور (`AVALAI_API_KEY`, `VLLM_BASE_URL`, `VLLM_API_KEY`) بدون نیاز به ری‌استارت سرویس.
- **گارد SSRF:** مسدودسازی `169.254.0.0/16`، `metadata.google.internal`، `fd00:ec2::254` و پروتکل‌های غیر `http/https`، در عین مجاز بودن آدرس‌های داخلی/لوکال برای `Local vLLM` و `RapidOCR`.
- **ممیزی تغییر تنظیمات:** هر ذخیره در `PUT /api/settings/piping-ai` فقط برای `Project Admin / Developer` مجاز است و نام فیلدهای تغییریافته (بدون مقدار کلید!) در جدول Append-Only `project_ai_settings_audit` ثبت می‌شود.
