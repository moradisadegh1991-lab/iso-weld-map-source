/**
 * Agentic AI Registry — Catalog of specialized Oil & Gas EPC/EPS agents
 * and the 4-tier Human-on-the-Loop (HITL) Autonomy Governance Matrix.
 */

export const AUTONOMY_LEVELS = {
  L0: {
    code: "L0",
    label: "فقط رصد (Observe)",
    description: "پایش پیوسته و محاسبه شاخص سلامت بدون ایجاد پیشنهاد اقدام.",
  },
  L1: {
    code: "L1",
    label: "هشدار و تحلیل (Alert)",
    description: "تحلیل ریشه‌ای با شواهد دقیق و ثبت هشدار برای نظارت انسانی.",
  },
  L2: {
    code: "L2",
    label: "پیشنهاد و پیش‌نویس با تأیید انسان (HITL — پیش‌فرض)",
    description: "ساخت پیش‌نویس کامل اقدام و انتظار در صف نظارت برای تأیید یک‌کلیکی انسان.",
  },
  L3: {
    code: "L3",
    label: "اجرای خودکار کنترل‌شده (Guarded Auto)",
    description: "اجرای خودکار اقدامات کم‌ریسک و قابل ممیزی (مانند یادآوری و ثبت پیگیری) با ثبت کامل لاگ.",
  },
};

export const AGENT_CATALOG = [
  {
    code: "eps-schedule-guardian",
    module: "eps",
    name: "نگهبان برنامه و پیش‌نیازهای EPS/PMS",
    englishName: "EPS Schedule & Hold Guardian",
    description: "پایش فعالیت‌های PMS در افق ۱۴ روزه، تشخیص پیش‌نیازهای آزادنشده (Holds)، انحراف زمانی و پیشنهاد اقدامات رفع مانع و جبران تأخیر.",
    defaultAutonomy: "L2",
    capabilities: [
      "تشخیص پیش‌نیازهای آزادنشده فعالیت‌های پیش‌رو",
      "پایش فعالیت‌های دارای تأخیر زمانی در برنامه",
      "ثبت خودکار پیگیری (Action Item) روی فعالیت PMS پس از تأیید",
    ],
  },
  {
    code: "workflow-sla-watchdog",
    module: "workflow",
    name: "نگهبان گردش‌کار و گلوگاه‌های تأیید",
    englishName: "Workflow SLA & Bottleneck Watchdog",
    description: "پایش درخواست‌های باز قرارداد در میز کار، تشخیص گلوگاه‌های امضا و ددلاین‌های نزدیک، و ارسال یادآوری هدفمند به امضاکنندگان.",
    defaultAutonomy: "L2",
    capabilities: [
      "پایش درخواست‌های راکد یا نزدیک به انقضای مرحله",
      "شناسایی دقیق امضاکنندگان فعلی مرحله",
      "ارسال اعلان پیگیری رسمی با یک کلیک پس از تأیید ناظر",
    ],
  },
  {
    code: "workfront-daily-synthesizer",
    module: "workfront",
    name: "هماهنگ‌ساز جبهه کاری و گزارش روزانه",
    englishName: "Workfront & Daily Report Synthesizer",
    description: "تجمیع وضعیت جبهه کاری آماده/قفل‌شده، ادعاهای کار پیمانکار در انتظار تأیید کارفرما، و تولید پیش‌نویس خلاصه اجرایی روزانه.",
    defaultAutonomy: "L2",
    capabilities: [
      "پایش صف ادعاهای پیمانکار در انتظار تأیید کارفرما",
      "تحلیل نسبت جبهه کاری آماده به کل کارها",
      "تولید پیش‌نویس خلاصه اجرایی روزانه برای نظارت مدیریت",
    ],
  },
  {
    code: "piping-integrity-agent",
    module: "piping",
    name: "نگهبان یکپارچگی پایپینگ، جوشکاری و NDT",
    englishName: "Piping & Welding Integrity Agent",
    description: "پایش نرخ ریجکت جوشکاران (ASME B31.3)، شناسایی سرجوش‌های مردود باز در انتظار تعمیر/تست مجدد و متریال‌های اسپول بدون کد کالا.",
    defaultAutonomy: "L2",
    capabilities: [
      "پایش لحظه‌ای نرخ ریجکت جوشکاران بالای آستانه مجاز",
      "شناسایی سرجوش‌های مردود NDT بدون ری‌شات تأییدشده",
      "تشخیص متریال اسپول بدون کد MESC/انبار",
    ],
  },
  {
    code: "doc-control-gatekeeper",
    module: "documents",
    name: "نگهبان کنترل مدارک و MDR مهندسی",
    englishName: "Document Control & MDR Gatekeeper",
    description: "پایش ترانسمیتال‌های دارای تأخیر پاسخ کارفرما/مشاور و مدارک MDR عقب‌افتاده از تاریخ برنامه‌ای IFC.",
    defaultAutonomy: "L2",
    capabilities: [
      "تشخیص ترانسمیتال‌های بدون کد برگشت پس از سررسید",
      "شناسایی مدارک عقب‌افتاده از تاریخ Planned IFC",
      "ارسال خودکار اعلان پیگیری به ارسال‌کننده ترانسمیتال",
    ],
  },
  {
    code: "material-shortage-predictor",
    module: "procurement",
    name: "پیش‌بین کسری متریال و تسریع خرید",
    englishName: "Supply Chain & Material Shortage Predictor",
    description: "پایش ردیف‌های سفارش خرید (PO) دارای تأخیر حمل و مدارک وندور متوقف‌شده در بررسی مهندسی.",
    defaultAutonomy: "L2",
    capabilities: [
      "تشخیص سفارش‌های خرید عقب‌افتاده از تاریخ پیش‌بینی تحویل",
      "پایش مدارک وندور منتظر بررسی بیش از SLA",
      "پیشنهاد اقدام تسریع (Expediting) با یک کلیک",
    ],
  },
  {
    code: "mc-readiness-compiler",
    module: "completions",
    name: "تحلیل‌گر آمادگی تحویل مکانیکی (MC) و کیفیت",
    englishName: "Completions & MC Readiness Compiler",
    description: "پایش پانچ‌های باز دسته A (موانع قطعی MC) در هر ساب‌سیستم و گزارش‌های عدم‌انطباق عمده (Major NCR) برای تسریع تحویل مکانیکی.",
    defaultAutonomy: "L2",
    capabilities: [
      "شناسایی ساب‌سیستم‌های قفل‌شده توسط پانچ دسته A",
      "پایش عدم‌انطباق‌های عمده (Major NCR) باز و دارای تأخیر",
      "ارزیابی لحظه‌ای آمادگی تحویل مکانیکی (MC)",
    ],
  },
  {
    code: "commercial-ipc-auditor",
    module: "commercial",
    name: "ممیز قرارداد، بودجه و صورت‌وضعیت (IPC)",
    englishName: "Commercial, Claims & Billing Auditor",
    description: "پایش سقف مالی قرارداد (نسبت صورت‌وضعیت تجمعی به مبلغ قرارداد)، نزدیک شدن پایان مدت قرارداد و صورت‌وضعیت‌های منتظر تأیید.",
    defaultAutonomy: "L2",
    capabilities: [
      "هشدار عبور از ۸۵٪ سقف مالی قرارداد (نیاز به الحاقیه)",
      "هشدار انقضا یا نزدیکی تاریخ پایان مدت قرارداد",
      "پایش صف صورت‌وضعیت‌های ارسال‌شده در انتظار تأیید مالی",
    ],
  },
  {
    code: "hse-simops-watchdog",
    module: "hse",
    name: "نگهبان ایمنی HSE، مجوز کار (PTW) و SIMOPS",
    englishName: "HSE & SIMOPS Safety Watchdog",
    description: "تشخیص تداخل هم‌زمان فعالیت‌های پرخطر (SIMOPS مانند رادیوگرافی با سایر مجوزها)، مجوزهای کار منقضیِ باز و گواهینامه‌های ایمنی در آستانه انقضا.",
    defaultAutonomy: "L2",
    capabilities: [
      "تشخیص آنی تداخل بحرانی SIMOPS در یک ناحیه کاری",
      "شناسایی مجوزهای کار (PTW) منقضی که هنوز بسته نشده‌اند",
      "هشدار ۱۴ روزه انقضای گواهینامه‌های صلاحیت ایمنی نفرات",
    ],
  },
];

export const AGENT_MAP = Object.fromEntries(AGENT_CATALOG.map((a) => [a.code, a]));
