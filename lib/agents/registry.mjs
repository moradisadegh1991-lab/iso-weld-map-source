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
];

export const AGENT_MAP = Object.fromEntries(AGENT_CATALOG.map((a) => [a.code, a]));
