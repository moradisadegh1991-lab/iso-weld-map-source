/**
 * Wave 3 Piping Engineering Hardening UI translations (PR-3.1..PR-3.5),
 * [fa, en, ar] per key.
 */
const S = {
  // ── PR-3.1: Project Piping Standards Profile & 4-Way IFC Pre-Release Gate
  "w3.std.title": ["پروفایل استاندارد پایپینگ پروژه (IPS + NACE / ASME)", "Project Piping Standards Profile (IPS + NACE / ASME)", "ملف معايير الأنابيب للمشروع (IPS + NACE / ASME)"],
  "w3.std.sub": ["قواعد پارامتریک قطعی هیدروتست، NDT، فاصله سرجوش، گپ ساکت و سقف سختی سرویس ترش", "Parametric deterministic rules for hydrotest, NDT, weld spacing, socket gap, and sour hardness", "القواعد المعلمية الحتمية للاختبار الهيدروستاتيكي وNDT وتباعد اللحام وفجوة السوكيت وصلادة الخدمة الحامضية"],
  "w3.std.profile": ["پروفایل مبنا", "Base profile", "الملف الأساسي"],
  "w3.std.hydroHold": ["نگهداری هیدروتست (دقیقه)", "Hydro hold (min)", "مدة الهيدروتست (دقيقة)"],
  "w3.std.normalRt": ["درصد RT سرویس نرمال (%)", "Normal service RT (%)", "نسبة RT للخدمة العادية (%)"],
  "w3.std.catMRt": ["درصد RT سرویس Category M (%)", "Category M RT (%)", "نسبة RT للفئة M (%)"],
  "w3.std.chloride": ["سقف کلراید آب تست SS (ppm)", "SS test water chloride max (ppm)", "حد الكلوريد لماء الاختبار SS (ppm)"],
  "w3.std.minSpacing": ["حداقل فاصله جوش عمومی (mm)", "Min weld spacing general (mm)", "الحد الأدنى لتباعد اللحام العام (mm)"],
  "w3.std.alloySpacing": ["حداقل فاصله جوش آلیاژی (mm)", "Min weld spacing alloy (mm)", "الحد الأدنى لتباعد اللحام السبائكي (mm)"],
  "w3.std.swGap": ["گپ ساکت هدف (mm)", "Target socket gap (mm)", "فجوة السوكيت المستهدفة (mm)"],
  "w3.std.ffwTrim": ["اضافه طول برش FFW (mm)", "FFW trim allowance (mm)", "سماحية قص FFW (mm)"],
  "w3.std.sourHrc": ["سقف سختی سرویس ترش (HRC)", "Sour max hardness (HRC)", "الحد الأقصى لصلادة الخدمة الحامضية (HRC)"],
  "w3.std.saveBtn": ["ذخیره پروفایل استاندارد", "Save standards profile", "حفظ ملف المعايير"],
  "w3.std.saved": ["پروفایل استاندارد پایپینگ پروژه ذخیره شد.", "Project piping standards profile saved.", "تم حفظ ملف معايير الأنابيب للمشروع."],

  "w3.ifc.title": ["گیت ۴گانه پیش‌ازآزادسازی IFC برای شاپ", "4-Way IFC Pre-Release Gate for Shop", "بوابة التحقق الرباعي IFC قبل الإطلاق للورشة"],
  "w3.ifc.sub": ["آزادسازی ایزومتریک برای ساخت فقط پس از تایید تطبیق با P&ID، Line List، کلاس IPS-E-PI-221 و Stress/GA", "Shop release is hard-gated on P&ID, Line List, IPS-E-PI-221 Piping Class, and Stress/GA verification", "إطلاق الأيزومتري للورشة مقيد بالتحقق من P&ID وLine List وفئة IPS-E-PI-221 وStress/GA"],
  "w3.ifc.pid": ["تطبیق P&ID", "P&ID Check", "مطابقة P&ID"],
  "w3.ifc.lineList": ["تطبیق Line List", "Line List Check", "مطابقة Line List"],
  "w3.ifc.class": ["کلاس IPS-E-PI-221", "IPS-E-PI-221 Class", "فئة IPS-E-PI-221"],
  "w3.ifc.stress": ["تطبیق Stress/GA", "Stress / GA Check", "مطابقة Stress/GA"],
  "w3.ifc.status": ["وضعیت آزادسازی", "Release status", "حالة الإطلاق"],
  "w3.ifc.released": ["آزادشده برای شاپ", "Released for Shop", "مُطلق للورشة"],
  "w3.ifc.ready": ["آماده آزادسازی", "Ready to release", "جاهز للإطلاق"],
  "w3.ifc.blocked": ["مسدود ({n} مورد ناقص)", "Blocked ({n} missing)", "محظور ({n} ناقص)"],
  "w3.ifc.saveRow": ["ثبت تطبیق", "Save checks", "حفظ الفحص"],
  "w3.ifc.releaseBtn": ["آزادسازی برای شاپ", "Release for Shop", "إطلاق للورشة"],
  "w3.ifc.empty": ["هنوز نقشه ایزومتریکی در پروژه ثبت نشده است.", "No isometric drawings registered in this project yet.", "لا توجد رسومات أيزومترية مسجلة في هذا المشروع بعد."],
  "w3.geom.preserved": ["{n} سرجوش دست‌نخورده با شناسه یکتای قبلی حفظ شد", "{n} untouched weld(s) preserved with prior Joint ID", "تم الحفاظ على {n} لحامات غير معدلة بمعرفها السابق"],
  "w3.geom.issues": ["یافته‌های هندسی قطعی ({n})", "Deterministic geometry checks ({n})", "نتائج الفحص الهندسي الحتمي ({n})"],
  "w3.geom.clean": ["کنترل‌های هندسی (گپ ساکت، حداقل فاصله جوش، Rolling Offset) بلامانع است.", "Geometry checks (socket gap, min weld spacing, rolling offset) passed.", "اجتازت الفحوصات الهندسية (فجوة السوكيت وتباعد اللحام والإزاحة ثلاثية الأبعاد)."],
};

export default {
  fa: Object.fromEntries(Object.entries(S).map(([k, v]) => [k, v[0]])),
  en: Object.fromEntries(Object.entries(S).map(([k, v]) => [k, v[1]])),
  ar: Object.fromEntries(Object.entries(S).map(([k, v]) => [k, v[2]])),
};
