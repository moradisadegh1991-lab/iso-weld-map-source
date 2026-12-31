/**
 * Tri-lingual dictionary (fa, en, ar) for Wave 4 (PR-4.4 .. PR-4.7):
 *   - PR-4.4: Iran Dual-Mode AI Routing (AvalAI + Air-Gapped Local vLLM), Title-Block Redaction & T0-T5 Efficiency
 *   - PR-4.5: Interactive 3D WebGPU/WebGL2 Isometric Viewer (BatchedMesh + BVH + LOD) & PCF / GLB / IFC 4.3 Exports
 *   - PR-4.6: Project Piping, AI Router, OCR & 3D Settings Center (6 Cards + Live Diagnostics)
 *   - PR-4.7: Unified Piping Workbench, 6-Station Stepper Header, Welding Governance & Unified QC Tabs
 */
const ROWS = {
  // ── PR-4.4: Iran Dual-Mode AI Routing & Efficiency ────────────────────────
  "w4.ai.mode": ["پروفایل مسیریابی", "Routing Profile", "ملف التوجيه"],
  "w4.ai.modeOnline": ["آنلاین ترکیبی AvalAI (با Failover خودکار به Local vLLM)", "Hybrid Online AvalAI (Auto Failover to Local vLLM)", "متصل هجين AvalAI (تحويل تلقائي إلى vLLM محلي)"],
  "w4.ai.modeAirGap": ["کاملاً آفلاین / محرمانه (فقط Air-Gapped Local vLLM)", "Air-Gapped Confidential (Local vLLM Only)", "معزول بالكامل (vLLM محلي فقط)"],
  "w4.ai.modeNoModel": ["فقط محلی بدون مدل (PCF + بردار + RapidOCR بدون LLM)", "No-Model Local Only (PCF + Vector + RapidOCR, zero LLM)", "محلي فقط بدون نماذج (PCF + متجهات + RapidOCR بدون LLM)"],
  "w4.ai.budget": ["سقف بودجه ماهانه (USD)", "Monthly Budget Cap (USD)", "سقف الميزانية الشهري (دولار)"],
  "w4.ai.irlsTol": ["تلرانس باقیمانده IRLS کوشی (mm)", "Cauchy IRLS Residual Tolerance (mm)", "تسامح متبقي IRLS كوشي (مم)"],
  "w4.ai.redact": ["سانسور خودکار تایتل‌بلاک (ماسک سیاه + هش SHA-256 پیش از ارسال)", "Auto Title-Block Redaction (Black Mask + SHA-256 Pre-Send)", "حجب تلقائي لكتلة العنوان (قناع أسود + SHA-256 قبل الإرسال)"],
  "w4.ai.flex": ["استفاده از Flex Tier برای پردازش پس‌زمینه (با فال‌بک خودکار به Default)", "Use Flex Tier for background jobs (auto fallback to default)", "استخدام Flex Tier للمهام الخلفية (تراجع تلقائي إلى الافتراضي)"],
  "w4.ai.savings": ["صرفه‌جویی برآوردی توکن", "Est. Token Savings", "توفير الرموز المقدر"],
  "w4.ai.zeroTok": ["اجراهای بدون توکن (T0–T2)", "Zero-Token Runs (T0–T2)", "عمليات بدون رموز (T0–T2)"],
  "w4.ai.cost": ["هزینه برآوردی (USD)", "Est. Cost (USD)", "التكلفة المقدرة (دولار)"],

  // ── PR-4.5: Interactive 3D WebGPU Viewer & Engineering Exports ───────────
  "w4.v3d.title": ["دوقلوی سه‌بعدی تعاملی پایپینگ (WebGPU / WebGL2)", "Interactive Piping 3D Twin (WebGPU / WebGL2)", "التوأم ثلاثي الأبعاد للأنابيب (WebGPU / WebGL2)"],
  "w4.v3d.colorSpool": ["رنگ: اسپول", "Color: Spool", "اللون: سبول"],
  "w4.v3d.colorNdt": ["رنگ: جوش / NDT / طلایی", "Color: Weld / NDT / Golden", "اللون: اللحام / NDT / ذهبي"],
  "w4.v3d.colorHold": ["رنگ: PWHT / PMI / عایق", "Color: PWHT / PMI / Insulation", "اللون: PWHT / PMI / العزل"],
  "w4.v3d.colorTestpack": ["رنگ: تست‌پک / بلایند / AWP", "Color: Test Pack / Blind / AWP", "اللون: حزمة الاختبار / بلايند / AWP"],
  "w4.v3d.clip": ["صفحه برش (Clipping Plane)", "Clipping Plane", "مستوى القطع"],
  "w4.v3d.measure": ["اندازه‌گیری (Vertex Snap)", "Measure (Vertex Snap)", "القياس (التقاط النقاط)"],
  "w4.v3d.exportPcf": ["دانلود PCF استاندارد", "Export PCF", "تصدير PCF"],
  "w4.v3d.exportGlb": ["دانلود GLB (Meshopt)", "Export GLB (Meshopt)", "تصدير GLB (Meshopt)"],
  "w4.v3d.exportIfc": ["دانلود IFC 4.3 (CFIHOS)", "Export IFC 4.3 (CFIHOS)", "تصدير IFC 4.3 (CFIHOS)"],
  "w4.v3d.drawCalls": ["Draw Calls", "Draw Calls", "استدعاءات الرسم"],
  "w4.v3d.backend": ["موتور رندر", "Renderer", "محرك العرض"],
  "w4.v3d.parts": ["قطعات / سرجوش‌ها", "Parts / Welds", "القطع / اللحامات"],
  "w4.v3d.spoolsToggle": ["نمایش / مخفی‌سازی اسپول‌ها", "Toggle Spools", "إظهار / إخفاء السبول"],
  "w4.v3d.weldPassport": ["شناسنامه سرجوش انتخاب‌شده", "Selected Weld Passport", "بطاقة اللحام المحدد"],

  // ── PR-4.6: Project Piping & AI Settings Center (6 Cards) ────────────────
  "w4.set.tabTitle": ["تنظیمات پایپینگ و هوش مصنوعی", "Piping & AI Settings", "إعدادات الأنابيب والذكاء الاصطناعي"],
  "w4.set.sub": ["مدیریت امن کلیدهای API (رمزنگاری AES-256-GCM)، روتر دوحالته ایران، سانسور تایتل‌بلاک، RapidOCR، استانداردهای پایپینگ و موتور سه‌بعدی", "Secure AES-256-GCM API vault, Iran Dual-Router, title-block redaction, RapidOCR, piping standards & 3D engine settings", "إدارة آمنة لمفاتيح API بتشفير AES-256-GCM، التوجيه المزدوج، حجب العنوان، RapidOCR، معايير الأنابيب والمحرك ثلاثي الأبعاد"],
  "w4.set.readOnly": ["فقط مدیر پروژه یا توسعه‌دهنده مجاز به ویرایش کلیدها و تنظیمات پایپینگ است.", "Only Project Admin or Developer may modify API keys and piping settings.", "يُسمح فقط لمدير المشروع أو المطور بتعديل مفاتيح API وإعدادات الأنابيب."],
  "w4.set.saveAll": ["ذخیره تنظیمات پروژه", "Save Project Settings", "حفظ إعدادات المشروع"],
  "w4.set.savedOk": ["تنظیمات پایپینگ و هوش مصنوعی با رمزنگاری امن ذخیره و در Audit Log ثبت شد.", "Piping & AI settings encrypted, saved, and recorded in Audit Log.", "تم تشفير وحفظ إعدادات الأنابيب والذكاء الاصطناعي وتسجيلها في سجل التدقيق."],
  "w4.set.card1": ["۱. حالت مسیریابی و کلیدهای AI (Iran Dual-Router)", "1. AI Routing Mode & API Keys (Iran Dual-Router)", "1. وضع التوجيه ومفاتيح AI (الموجه المزدوج)"],
  "w4.set.card2": ["۲. حریم خصوصی و سانسور اسناد (Data Sovereignty)", "2. Privacy & Title-Block Redaction (Data Sovereignty)", "2. الخصوصية وحجب كتلة العنوان (سيادة البيانات)"],
  "w4.set.card3": ["۳. موتور OCR، بردار PDF.js و حل‌کننده IRLS", "3. OCR Engine, PDF.js Vector & IRLS Math Solver", "3. محرك OCR والمتجهات وحلّال IRLS الرياضي"],
  "w4.set.card4": ["۴. استانداردهای مهندسی پایپینگ پروژه (IPS + NACE / ASME)", "4. Project Piping Engineering Standards (IPS + NACE / ASME)", "4. معايير هندسة الأنابيب للمشروع (IPS + NACE / ASME)"],
  "w4.set.card5": ["۵. تنظیمات موتور سه‌بعدی (WebGPU) و صادرات", "5. 3D Engine (WebGPU / LOD) & Export Defaults", "5. إعدادات المحرك ثلاثي الأبعاد (WebGPU) والتصدير"],
  "w4.set.card6": ["۶. تشخیص سلامت زنده و ممیزی (Diagnostics & Audit)", "6. Live Diagnostics & Token Efficiency Audit", "6. التشخيص المباشر وسجل التدقيق والكفاءة"],
  "w4.set.srcDb": ["ذخیره‌شده در پروژه (AES-256-GCM)", "Configured (DB Vault)", "مضبوط (خزنة المشروع)"],
  "w4.set.srcEnv": ["فال‌بک از ENV سرور", "Env Fallback", "بديل متغيرات الخادم"],
  "w4.set.srcNone": ["تنظیم نشده", "Not Set", "غير مضبوط"],
  "w4.set.keyPlaceholder": ["کلید جدید را وارد کنید (فقط-نوشتنی؛ هرگز نمایش داده نمی‌شود)", "Enter new API key (write-only; never shown back)", "أدخل مفتاح API جديد (كتابة فقط؛ لا يُعرض أبداً)"],
  "w4.set.clearKey": ["حذف کلید ذخیره‌شده", "Clear Stored Key", "حذف المفتاح المحفوظ"],
  "w4.set.avalaiUrl": ["آدرس پایه AvalAI", "AvalAI Base URL", "عنوان AvalAI الأساسي"],
  "w4.set.avalaiKey": ["کلید API AvalAI", "AvalAI API Key", "مفتاح AvalAI API"],
  "w4.set.avalaiT3": ["مدل سطح ۳ (ROI سریع)", "Tier 3 Model (Fast ROI)", "نموذج المستوى 3 (ROI سريع)"],
  "w4.set.avalaiT4": ["مدل سطح ۴ (اجماع دومدله)", "Tier 4 Model (Consensus)", "نموذج المستوى 4 (الإجماع)"],
  "w4.set.reasoning": ["تلاش استدلال (reasoning.effort)", "Reasoning Effort", "جهد الاستدلال"],
  "w4.set.qualityProfile": ["پروفایل دقت استخراج", "Extraction Quality Profile", "ملف دقة الاستخراج"],
  "w4.set.qualityMax": ["حداکثر دقت سرجوش‌گذاری (MAX_ACCURACY — Frontier VLM + قفل BOM + اصلاح خودکار)", "Maximum Weld-Mapping Accuracy (MAX_ACCURACY — Frontier VLM + BOM Lock + Auto-Repair)", "أقصى دقة للحام (MAX_ACCURACY — Frontier VLM + قفل BOM + إصلاح تلقائي)"],
  "w4.set.qualityBalanced": ["متعادل (BALANCED — سریع‌تر با توکن کمتر)", "Balanced (BALANCED — faster, lower tokens)", "متوازن (BALANCED — أسرع وبرموز أقل)"],
  "w4.set.visionDetail": ["کیفیت بینایی تصویر (detail)", "Vision Image Detail", "دقة الرؤية للصورة"],
  "w4.set.maxTokens": ["سقف توکن خروجی JSON", "Max JSON Output Tokens", "الحد الأقصى لرموز JSON"],
  "w4.set.reqTimeout": ["تایم‌اوت هر فراخوانی مدل (ثانیه — پیش‌فرض ۲۴۰ برای MAX_ACCURACY و ۹۰ برای عادی)", "Per-Call Model Timeout (sec — default 240s MAX_ACCURACY, 90s normal)", "مهلة استدعاء النموذج (ثانية — الافتراضي 240 لـ MAX_ACCURACY و 90 للعادي)"],
  "w4.set.autoRepair": ["حداکثر دور اصلاح خودکار (Auto-Repair)", "Max Server Auto-Repair Rounds", "الحد الأقصى لجولات الإصلاح التلقائي"],
  "w4.set.redactLogoOnly": ["سانسور فقط لوگو و نام کارفرما (حفظ ۱۰۰٪ Line No / Class / Rev / CL Length)", "Redact Logo & Employer Stamp Only (preserve Line No / Class / Rev / CL Length)", "حجب الشعار واسم المالك فقط (الحفاظ على رقم الخط والصنف والطول)"],
  "w4.set.vllmUrl": ["آدرس سرور داخلی Local vLLM", "Air-Gapped Local vLLM URL", "عنوان خادم vLLM المحلي"],
  "w4.set.vllmKey": ["کلید اختیاری Local vLLM", "Optional Local vLLM Key", "مفتاح vLLM المحلي الاختياري"],
  "w4.set.vllmT3": ["مدل vLLM سطح ۳", "Local vLLM Tier 3 Model", "نموذج vLLM للمستوى 3"],
  "w4.set.vllmT4": ["مدل vLLM سطح ۴", "Local vLLM Tier 4 Model", "نموذج vLLM للمستوى 4"],
  "w4.set.breakerThr": ["آستانه خطای Circuit Breaker", "Circuit Breaker Threshold", "حد أخطاء قاطع الدائرة"],
  "w4.set.breakerCool": ["زمان بازیابی Cooldown (ثانیه)", "Cooldown Window (sec)", "فترة التعافي (ثانية)"],
  "w4.set.breakerReset": ["ریست دستی مدار به CLOSED", "Reset Breaker to CLOSED", "إعادة ضبط القاطع إلى CLOSED"],
  "w4.set.tbWidth": ["عرض ناحیه تایتل‌بلاک (%)", "Title-Block Width (%)", "عرض كتلة العنوان (%)"],
  "w4.set.tbHeight": ["ارتفاع ناحیه تایتل‌بلاک (%)", "Title-Block Height (%)", "ارتفاع كتلة العنوان (%)"],
  "w4.set.ocrMode": ["موتور OCR سطح ۲", "Tier 2 OCR Engine", "محرك OCR للمستوى 2"],
  "w4.set.vecFirst": ["فعال‌سازی استخراج برداری PDF.js Vector-First", "Enable PDF.js Vector-First Extraction", "تفعيل استخراج المتجهات PDF.js"],
  "w4.set.shxClust": ["خوشه‌بندی فونت برداری .SHX و خوانش PDFSHX", "Enable .SHX Clustering & PDFSHX Layer", "تفعيل تجميع خطوط .SHX وطبقة PDFSHX"],
  "w4.set.ocrBypass": ["آستانه اطمینان عبور بدون VLM", "OCR Confidence Bypass Threshold", "عتبة ثقة OCR للتجاوز بدون VLM"],
  "w4.set.maxRois": ["حداکثر تعداد برش ROI برای سطح ۳", "Max ROI Crops to Tier 3", "الحد الأقصى لمقتطفات ROI للمستوى 3"],
  "w4.set.irlsScale": ["مقیاس کوشی IRLS (c, mm)", "Cauchy IRLS Scale (c, mm)", "مقياس كوشي IRLS (مم)"],
  "w4.set.maxRepairs": ["سقف تعمیر در یک موضع ساعتی", "Max Repairs per Clock Spot", "الحد الأقصى للإصلاحات في نفس الموضع"],
  "w4.set.envLen": ["طول پاکت حمل اسپول (m)", "Spool Transport Length (m)", "طول حزمة نقل السبول (م)"],
  "w4.set.envWid": ["عرض پاکت حمل اسپول (m)", "Spool Transport Width (m)", "عرض حزمة نقل السبول (م)"],
  "w4.set.envHgt": ["ارتفاع پاکت حمل اسپول (m)", "Spool Transport Height (m)", "ارتفاع حزمة نقل السبول (م)"],
  "w4.set.renderer": ["حالت موتور رندر سه‌بعدی", "3D Renderer Mode", "وضع محرك العرض ثلاثي الأبعاد"],
  "w4.set.maxDpr": ["سقف DPR", "Max DPR", "الحد الأقصى DPR"],
  "w4.set.lodNear": ["آستانه LOD نزدیک (m)", "LOD Near Distance (m)", "مسافة LOD القريبة (م)"],
  "w4.set.lodFar": ["آستانه LOD دور (m)", "LOD Far Distance (m)", "مسافة LOD البعيدة (م)"],
  "w4.set.defExport": ["قالب پیش‌فرض صادرات", "Default Export Format", "تنسيق التصدير الافتراضي"],
  "w4.set.defColor": ["رنگ‌بندی پیش‌فرض سه‌بعدی", "Default 3D Color Mode", "وضع الألوان الافتراضي"],
  "w4.set.runDiag": ["تست کامل زیرساخت پایپینگ و AI", "Run Full Piping & AI Diagnostics", "تشغيل فحص البنية التحتية للأنابيب والذكاء الاصطناعي"],
  "w4.set.auditTitle": ["تاریخچه تغییرات تنظیمات (Append-Only — بدون ثبت مقدار کلید)", "Settings Change Audit (Append-Only — Zero Secret Values)", "سجل تغييرات الإعدادات (للقراءة فقط — بدون قيم المفاتيح)"],

  // ── Unified Piping Workbench, Welding Governance & QC ────────────────────
  "w4.wb.view2d": ["نمای شیت ۲D", "2D Sheet View", "عرض المخطط 2D"],
  "w4.wb.view3d": ["دوقلوی ۳D (WebGPU)", "3D Twin (WebGPU)", "التوأم 3D (WebGPU)"],
  "w4.wb.viewSplit": ["نمای هم‌زمان ۲D + ۳D", "Split 2D + 3D", "عرض مزدوج 2D + 3D"],
  "w4.wb.qcTabFlange": ["یکپارچگی فلنج‌ها (ASME PCC-1)", "Flange Integrity (ASME PCC-1)", "سلامة الفلنجات (ASME PCC-1)"],
  "w4.wb.qcTabNonMet": ["پایپینگ غیرفلزی (GRE/GRP & HDPE)", "Non-Metallic Piping (GRE/GRP & HDPE)", "الأنابيب غير المعدنية (GRE/GRP & HDPE)"],
  "w4.wb.wdRootFill": ["جوشکار ریشه / پرکن", "Root / Fill-Cap Welder", "لحّام الجذر / التغطية"],
  "w4.wb.wdRepairMet": ["تعمیرات (R1/R2/C1) و متالورژی", "Repairs (R1/R2/C1) & Metallurgy", "الإصلاحات (R1/R2/C1) والمعادن"],
  "w4.wb.viewIn3d": ["نمایش در ۳D", "View in 3D", "عرض في 3D"],
};

const fa = {}, en = {}, ar = {};
for (const [k, [f, e, a]] of Object.entries(ROWS)) {
  fa[k] = f;
  en[k] = e;
  ar[k] = a;
}
export default { fa, en, ar };
