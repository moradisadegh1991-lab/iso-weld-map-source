/**
 * Tri-lingual dictionary (fa, en, ar) for Wave 4:
 *   - PR-4.4: Iran Dual-Mode AI Routing (AvalAI + Air-Gapped Local vLLM), Title-Block Redaction & T0-T5 Efficiency
 *   - PR-4.5: Interactive 3D WebGPU/WebGL2 Isometric Viewer (BatchedMesh + BVH + LOD) & PCF / GLB / IFC 4.3 Exports
 */
const ROWS = {
  // ── PR-4.4: Hybrid 5-Tier AI Routing & Efficiency ────────────────────────
  "w4.ai.title": ["مسیریابی دوحالته هوش مصنوعی (AvalAI + Local vLLM) و کارایی ۵ سطحی", "Iran Dual-Mode AI Routing (AvalAI + Local vLLM) & 5-Tier Efficiency", "التوجيه المزدوج للذكاء الاصطناعي (AvalAI + vLLM محلي) وكفاءة 5 مستويات"],
  "w4.ai.sub": ["ارکستراسیون آبشاری T0 (PCF) ← T1 (Vector PDF) ← T2 (RapidOCR/LSD) ← قاضی IRLS ← T3/T4 (فقط ROI سانسورشده) بدون LiteLLM", "Cascading T0 (PCF) -> T1 (Vector PDF) -> T2 (RapidOCR/LSD) -> IRLS Judge -> T3/T4 (redacted ROI only), zero LiteLLM", "تنسيق متدرج T0 ← T1 ← T2 ← محكم IRLS ← T3/T4 (مقتطفات محجوبة فقط) بدون LiteLLM"],
  "w4.ai.mode": ["پروفایل مسیریابی", "Routing Profile", "ملف التوجيه"],
  "w4.ai.modeOnline": ["آنلاین ترکیبی AvalAI (با Failover خودکار به Local vLLM)", "Hybrid Online AvalAI (Auto Failover to Local vLLM)", "متصل هجين AvalAI (تحويل تلقائي إلى vLLM محلي)"],
  "w4.ai.modeAirGap": ["کاملاً آفلاین / محرمانه (فقط Air-Gapped Local vLLM)", "Air-Gapped Confidential (Local vLLM Only)", "معزول بالكامل (vLLM محلي فقط)"],
  "w4.ai.budget": ["سقف بودجه ماهانه (USD)", "Monthly Budget Cap (USD)", "سقف الميزانية الشهري (دولار)"],
  "w4.ai.irlsTol": ["تلرانس باقیمانده IRLS کوشی (mm)", "Cauchy IRLS Residual Tolerance (mm)", "تسامح متبقي IRLS كوشي (مم)"],
  "w4.ai.redact": ["سانسور خودکار تایتل‌بلاک (ماسک سیاه + هش SHA-256 پیش از ارسال)", "Auto Title-Block Redaction (Black Mask + SHA-256 Pre-Send)", "حجب تلقائي لكتلة العنوان (قناع أسود + SHA-256 قبل الإرسال)"],
  "w4.ai.flex": ["استفاده از Flex Tier برای پردازش پس‌زمینه (با فال‌بک خودکار به Default)", "Use Flex Tier for background jobs (auto fallback to default)", "استخدام Flex Tier للمهام الخلفية (تراجع تلقائي إلى الافتراضي)"],
  "w4.ai.save": ["ذخیره پروفایل مسیریابی", "Save Routing Profile", "حفظ ملف التوجيه"],
  "w4.ai.saved": ["پروفایل مسیریابی دوحالته ذخیره شد.", "Dual-mode routing profile saved.", "تم حفظ ملف التوجيه المزدوج."],
  "w4.ai.savings": ["صرفه‌جویی برآوردی توکن", "Est. Token Savings", "توفير الرموز المقدر"],
  "w4.ai.zeroTok": ["اجراهای بدون توکن (T0–T2)", "Zero-Token Runs (T0–T2)", "عمليات بدون رموز (T0–T2)"],
  "w4.ai.cached": ["توکن کش ضمنی", "Implicit Cached Tokens", "رموز التخزين المؤقت"],
  "w4.ai.failovers": ["تعداد Failover / HITL", "Failovers / HITL", "عمليات التحويل / HITL"],
  "w4.ai.cost": ["هزینه برآوردی (USD)", "Est. Cost (USD)", "التكلفة المقدرة (دولار)"],
  "w4.ai.colTier": ["سطح", "Tier", "المستوى"],
  "w4.ai.colProv": ["ارائه‌دهنده", "Provider", "المزود"],
  "w4.ai.colRuns": ["تعداد اجرا", "Runs", "التشغيلات"],
  "w4.ai.colRois": ["تعداد ROI", "ROIs", "المقتطفات"],
  "w4.ai.colTokens": ["توکن (ورودی / کش)", "Tokens (In / Cached)", "الرموز (إدخال / مخبأة)"],
  "w4.ai.colStatus": ["سانسور / Failover", "Redacted / Failover", "محجوب / تحويل"],
  "w4.ai.empty": ["هنوز رکورد ممیزی ۵ سطحی ثبت نشده است.", "No 5-tier extraction audits recorded yet.", "لم تُسجل سجلات تدقيق 5 مستويات بعد."],

  // ── PR-4.5: Interactive 3D WebGPU Viewer & Engineering Exports ───────────
  "w4.v3d.title": ["دوقلوی سه‌بعدی تعاملی پایپینگ (WebGPU / WebGL2)", "Interactive Piping 3D Twin (WebGPU / WebGL2)", "التوأم ثلاثي الأبعاد للأنابيب (WebGPU / WebGL2)"],
  "w4.v3d.colorSpool": ["رنگ: اسپول", "Color: Spool", "اللون: سبول"],
  "w4.v3d.colorNdt": ["رنگ: جوش / NDT / طلایی", "Color: Weld / NDT / Golden", "اللون: اللحام / NDT / ذهبي"],
  "w4.v3d.colorHold": ["رنگ: PWHT / PMI / عایق", "Color: PWHT / PMI / Insulation", "اللون: PWHT / PMI / العزل"],
  "w4.v3d.colorTestpack": ["رنگ: تست‌پک / بلایند / AWP", "Color: Test Pack / Blind / AWP", "اللون: حزمة الاختبار / بلايند / AWP"],
  "w4.v3d.clip": ["صفحه برش (Clipping Plane)", "Clipping Plane", "مستوى القطع"],
  "w4.v3d.measure": ["اندازه‌گیری (Vertex Snap)", "Measure (Vertex Snap)", "القياس (التقاط النقاط)"],
  "w4.v3d.explode": ["اسپول باز", "Explode Spools", "تفكيك السبول"],
  "w4.v3d.reset": ["نمای ایزو", "Reset Iso View", "إعادة العرض"],
  "w4.v3d.exportPcf": ["دانلود PCF استاندارد", "Export PCF", "تصدير PCF"],
  "w4.v3d.exportGlb": ["دانلود GLB (Meshopt)", "Export GLB (Meshopt)", "تصدير GLB (Meshopt)"],
  "w4.v3d.exportIfc": ["دانلود IFC 4.3 (CFIHOS)", "Export IFC 4.3 (CFIHOS)", "تصدير IFC 4.3 (CFIHOS)"],
  "w4.v3d.drawCalls": ["Draw Calls", "Draw Calls", "استدعاءات الرسم"],
  "w4.v3d.backend": ["موتور رندر", "Renderer", "محرك العرض"],
  "w4.v3d.parts": ["قطعات / سرجوش‌ها", "Parts / Welds", "القطع / اللحامات"],
  "w4.v3d.spoolsToggle": ["نمایش / مخفی‌سازی اسپول‌ها", "Toggle Spools", "إظهار / إخفاء السبول"],
  "w4.v3d.weldPassport": ["شناسنامه سرجوش انتخاب‌شده", "Selected Weld Passport", "بطاقة اللحام المحدد"],
};

const fa = {}, en = {}, ar = {};
for (const [k, [f, e, a]] of Object.entries(ROWS)) {
  fa[k] = f;
  en[k] = e;
  ar[k] = a;
}
export default { fa, en, ar };
