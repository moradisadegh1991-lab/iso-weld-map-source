/**
 * Unified Rich Field Types, Combo/List Data Sources, Auto-Numbering Link,
 * and Conditional Rule Schema shared by Workflow Setup, Form Builder, and Request Views.
 */

export const RICH_FIELD_TYPES = [
  { key: "short_text", label: "متن کوتاه" },
  { key: "long_text", label: "متن بلند (قابل تغییر اندازه)" },
  { key: "number", label: "عدد صحیح" },
  { key: "decimal", label: "عدد اعشاری" },
  { key: "date", label: "تاریخ" },
  { key: "check", label: "تیک (بله/خیر)" },
  { key: "listbox", label: "لیست‌باکس" },
  { key: "combobox", label: "کمبوباکس" },
  { key: "attachment", label: "پیوست (تصویر / فایل)" },
  { key: "conditional", label: "شرطی (قواعد / فرمول)" },
];

export const VALID_FIELD_TYPES = new Set([
  "text", "short_text", "long_text", "number", "decimal", "date",
  "check", "select", "listbox", "combobox", "attachment", "conditional",
]);

export const DATA_SOURCE_MODES = [
  { key: "default_list", label: "پیش‌فرض (آیتم + راهنما)" },
  { key: "current_field", label: "فیلد جاری (+ ستون‌های راهنما)" },
  { key: "external_table", label: "ورودی از جدول خارجی (تایل دیگر)" },
];

/**
 * Hierarchical catalog of platform tiles & their queryable fields
 * for External Table Combo/List sources and Conditional Rule builders.
 */
export const LOOKUP_TILE_TREE = [
  {
    id: "grp-eps",
    label: "برنامه‌ریزی و کنترل پروژه (EPS / PMS)",
    children: [
      {
        id: "/eps",
        label: "PMS و EPS",
        fields: [
          { key: "code", label: "کد PMS" },
          { key: "title", label: "عنوان PMS" },
          { key: "pms_type", label: "نوع PMS" },
          { key: "plan_start", label: "شروع برنامه‌ای" },
          { key: "plan_end", label: "پایان برنامه‌ای" },
          { key: "budget_plan", label: "بودجه برنامه‌ای" },
          { key: "budget_actual", label: "بودجه واقعی" },
        ],
      },
      {
        id: "/eps/wbs",
        label: "ساختار شکست کار (WBS)",
        fields: [
          { key: "code", label: "کد WBS" },
          { key: "name", label: "نام گره WBS" },
          { key: "wf", label: "وزن (W.F)" },
          { key: "level", label: "سطح" },
        ],
      },
      {
        id: "/eps/activities",
        label: "فعالیت‌ها (نمای P6)",
        fields: [
          { key: "code", label: "کد فعالیت" },
          { key: "name", label: "نام فعالیت" },
          { key: "unit", label: "واحد" },
          { key: "wf", label: "وزن (W.F)" },
          { key: "volume_plan", label: "حجم برنامه‌ای" },
          { key: "volume_actual", label: "حجم واقعی" },
          { key: "plan_start", label: "شروع برنامه‌ای" },
          { key: "plan_end", label: "پایان برنامه‌ای" },
          { key: "total_float_hr_cnt", label: "شناوری کل (ساعت)" },
        ],
      },
      {
        id: "/eps/planning",
        label: "Planning — برنامهٔ نسخه",
        fields: [
          { key: "code", label: "کد فعالیت" },
          { key: "name", label: "نام فعالیت" },
          { key: "start_on", label: "تاریخ شروع" },
          { key: "end_on", label: "تاریخ پایان" },
          { key: "days", label: "مدت (روز)" },
          { key: "done_before", label: "انجام‌شده قبلی" },
          { key: "volume_plan", label: "حجم برنامه‌ای" },
          { key: "description", label: "توضیحات" },
        ],
      },
      {
        id: "/eps/progress",
        label: "ثبت کار روزانه",
        fields: [
          { key: "code", label: "کد فعالیت" },
          { key: "name", label: "نام فعالیت" },
          { key: "qty", label: "حجم کارکرد" },
          { key: "date", label: "تاریخ گزارش" },
          { key: "area_text", label: "محدوده / پیمانکار" },
        ],
      },
    ],
  },
  {
    id: "grp-project",
    label: "پروژه، قرارداد و سازمان",
    children: [
      {
        id: "/project",
        label: "کد فرم‌ها و شماره‌گذاری خودکار",
        fields: [
          { key: "form", label: "شناسه فرم" },
          { key: "code", label: "کد فرم" },
          { key: "title", label: "عنوان فرم" },
          { key: "version", label: "نسخه" },
          { key: "description", label: "توضیحات" },
        ],
      },
      {
        id: "/contracts",
        label: "قراردادها و پیمان‌ها",
        fields: [
          { key: "contract_no", label: "شماره قرارداد" },
          { key: "title", label: "عنوان قرارداد" },
          { key: "currency", label: "ارز" },
          { key: "value", label: "مبلغ قرارداد" },
          { key: "status", label: "وضعیت" },
        ],
      },
      {
        id: "/subsystems",
        label: "سیستم و ساب‌سیستم",
        fields: [
          { key: "code", label: "کد ساب‌سیستم" },
          { key: "name", label: "نام ساب‌سیستم" },
          { key: "system_code", label: "کد سیستم" },
          { key: "handover_seq", label: "اولویت تحویل" },
        ],
      },
      {
        id: "/contractors",
        label: "پیمانکاران",
        fields: [
          { key: "code", label: "کد پیمانکار" },
          { key: "name", label: "نام پیمانکار" },
        ],
      },
    ],
  },
  {
    id: "grp-eng",
    label: "مهندسی، خرید و انبار",
    children: [
      {
        id: "/equipment",
        label: "تگ‌ها و تجهیزات",
        fields: [
          { key: "tag_no", label: "شماره تگ" },
          { key: "discipline", label: "رشته" },
          { key: "kind", label: "نوع" },
          { key: "description", label: "شرح" },
        ],
      },
      {
        id: "/piping",
        label: "خطوط و پایپینگ",
        fields: [
          { key: "line_no", label: "شماره خط" },
          { key: "piping_class", label: "کلاس پایپینگ" },
          { key: "service", label: "سرویس" },
          { key: "schedule", label: "ضخامت (Schedule)" },
        ],
      },
      {
        id: "/warehouse",
        label: "انبار و کالا (MESC)",
        fields: [
          { key: "code", label: "کد کالا" },
          { key: "mesc_code", label: "کد MESC" },
          { key: "description", label: "شرح کالا" },
          { key: "uom", label: "واحد" },
          { key: "category", label: "دسته" },
        ],
      },
      {
        id: "/procurement",
        label: "خرید و سفارشات (PO)",
        fields: [
          { key: "po_no", label: "شماره PO" },
          { key: "title", label: "عنوان PO" },
          { key: "currency", label: "ارز" },
          { key: "status", label: "وضعیت" },
        ],
      },
    ],
  },
];

export const LOOKUP_TILES_FLAT = LOOKUP_TILE_TREE.flatMap((g) => g.children);

/** Sanitize and normalize a single rich field definition (workflow header, form header, column, or subform field). */
export function normalizeRichField(f, idx = 0) {
  const key = String(f?.key || `f_${idx + 1}`).trim().replace(/[^a-zA-Z0-9_-]/g, "_");
  const label = String(f?.label || "").trim();
  const rawType = String(f?.type || "short_text").trim();
  const type = VALID_FIELD_TYPES.has(rawType) ? rawType : "short_text";

  // Normalize dataSource for listbox / combobox / select
  let dataSource = null;
  if (["select", "listbox", "combobox"].includes(type)) {
    const ds = f?.dataSource && typeof f.dataSource === "object" ? f.dataSource : {};
    const mode = ["external_table", "current_field", "default_list"].includes(ds.mode) ? ds.mode : "default_list";
    const defaultItems = Array.isArray(ds.defaultItems)
      ? ds.defaultItems
        .map((it) => ({ value: String(it?.value ?? "").trim(), help: String(it?.help ?? "").trim() }))
        .filter((it) => it.value)
      : (Array.isArray(f?.options) ? f.options.map((o) => ({ value: String(o).trim(), help: "" })).filter((it) => it.value) : []);
    dataSource = {
      mode,
      sourceTile: mode === "external_table" ? String(ds.sourceTile || "").trim() || null : null,
      valueField: mode === "external_table" ? String(ds.valueField || "").trim() || null : null,
      guideFields: Array.isArray(ds.guideFields) ? ds.guideFields.map((x) => String(x).trim()).filter(Boolean) : [],
      defaultItems,
    };
  }

  // Normalize conditional rules
  const conditionalRules = type === "conditional" && Array.isArray(f?.conditionalRules)
    ? f.conditionalRules.slice(0, 100).map((r, rIdx) => ({
      logicOp: ["IF", "AND", "OR", "ELSE"].includes(String(r?.logicOp || "").toUpperCase())
        ? String(r.logicOp).toUpperCase()
        : (rIdx === 0 ? "IF" : "AND"),
      sourceTile: String(r?.sourceTile || "").trim() || null,
      sourceField: String(r?.sourceField || "").trim() || "",
      operator: ["=", "<>", "<", "<=", ">", ">=", "between"].includes(String(r?.operator || "=")) ? String(r.operator || "=") : "=",
      value1: r?.value1 ?? "",
      value2: r?.value2 ?? "",
      resultMode: ["constant", "concat", "formula"].includes(r?.resultMode) ? r.resultMode : "constant",
      resultExpr: String(r?.resultExpr ?? ""),
    }))
    : [];

  const options = dataSource?.defaultItems?.length
    ? dataSource.defaultItems.map((it) => it.value)
    : (Array.isArray(f?.options) ? f.options.map((o) => String(o).trim()).filter(Boolean) : []);

  return {
    key,
    label,
    type,
    required: !!f?.required,
    options,
    autoNumberCode: f?.autoNumberCode ? String(f.autoNumberCode).trim() : null,
    resizable: type === "long_text" ? true : !!f?.resizable,
    decimals: type === "decimal" ? Math.min(8, Math.max(1, Number(f?.decimals || 2))) : undefined,
    dataSource,
    conditionalRules,
  };
}
