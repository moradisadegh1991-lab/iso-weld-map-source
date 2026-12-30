"use client";
import { useEffect, useMemo, useState } from "react";
import { usePlatform, useProjectData } from "../../lib/client/platform.mjs";
import { can, ACTIONS } from "../../lib/authz.mjs";
import { ERECTION_STANDARDS } from "../../lib/structural/steel.mjs";
import TableKit from "../../components/ui/TableKit";
import { RequestSelector } from "../../components/eps/RequestSelector";
import ChangeRequestHistoryTable from "../../components/eps/ChangeRequestHistoryTable";
import Tabs from "../../components/ui/Tabs";
import StakeholderRoles from "../../components/contracts/StakeholderRoles";
import PipingAiSettingsPanel from "../../components/settings/PipingAiSettingsPanel";

/**
 * The project's particulars.
 *
 * Every field is optional and the form saves whatever is filled in, because
 * a project exists before its contract is signed and a form that refuses to
 * save until everything is known is a form people keep in Excel instead.
 *
 * A viewer sees the same screen with the inputs disabled rather than a
 * different read-only one: two layouts for one set of facts drift apart.
 */
const FIELDS = [
  ["name", "نام پروژه", "text"],
  ["site_location", "محل اجرا", "text"],
  ["start_date", "تاریخ شروع", "date"],
  ["planned_end_date", "پایان برنامه‌ای", "date"],
];

/** The frame shapes a weld number is printed in (migration 057). */
const WELD_SYMBOLS = { circle: "دایره", square: "مربع", diamond: "لوزی", hexagon: "شش‌ضلعی" };

/**
 * Where the plant is on the earth, and where its ground is.
 *
 * Isometrics print coordinates in the plant grid (E, N, EL in mm), not in
 * latitude and longitude. These fields tie that grid to a real place — and
 * grade elevation is the one that changes engineering output: every weld
 * below it is buried. None of them is defaulted; a grade assumed wrongly
 * would bury every pipe rack or unbury every trench.
 */
const SITING = [
  ["origin_latitude", "عرض جغرافیایی نقطهٔ صفر (WGS84)", "number", "0.000001", "مثلاً 27.4912"],
  ["origin_longitude", "طول جغرافیایی نقطهٔ صفر (WGS84)", "number", "0.000001", "مثلاً 52.6078"],
  ["grid_origin_e_mm", "مختصات شرقی (E) نقطهٔ صفر در گرید پلنت — mm", "number", "0.1",
    "معمولاً 0؛ اگر گرید از عدد دیگری شروع شود همان را وارد کنید"],
  ["grid_origin_n_mm", "مختصات شمالی (N) نقطهٔ صفر در گرید پلنت — mm", "number", "0.1", ""],
  ["plant_north_deg", "زاویهٔ شمال پلنت از شمال حقیقی (درجه، ساعتگرد)", "number", "0.01",
    "روی plot plan با دو فلش PN و TN نشان داده می‌شود"],
  ["elevation_datum", "مبنای ارتفاع", "text", null, "مثلاً MSL یا «گرید ±0.00 = EL 100000»"],
  ["grade_elevation_mm", "تراز گرید تمام‌شده — EL در واحد نقشه (mm)", "number", "0.1",
    "هر جوش پایین‌تر از این تراز، زیرزمینی حساب می‌شود"],
  ["min_cover_mm", "حداقل عمق پوشش لولهٔ مدفون — mm", "number", "1", "طبق spec پروژه"],
];

/**
 * The concrete specification. Curing days is not defaulted: it decides when
 * every foundation's curing step completes, and it is the spec's number.
 */
const CONCRETE = [
  ["concrete_curing_days", "مدت عمل‌آوری بتن (روز)", "number", "1",
    "تا ثبت نشود، مرحلهٔ عمل‌آوری هیچ فونداسیونی حکم نمی‌گیرد"],
  ["concrete_sample_per_m3", "حجم بتن به ازای هر نمونهٔ آزمون (m³)", "number", "0.1",
    "خالی = معیار ACI 318 (۱۵۰ یارد مکعب ≈ ۱۱۵ m³)"],
];

/**
 * The electrical spec. The LV circuit voltage picks the IEC 60364-6 test
 * voltage and limit when a cable schedule does not say; MV acceptance is the
 * commissioning spec's number, and without it no MV cable gets an IR verdict.
 */
const ELECTRICAL = [
  ["lv_system_voltage_v", "ولتاژ نامی مدارهای فشار ضعیف (V)", "1",
    "مثلاً 400 — آزمون 500 V DC و حداقل 1 MΩ طبق IEC 60364-6"],
  ["mv_ir_test_voltage_v", "ولتاژ تست IR کابل فشار متوسط (V DC)", "1", "طبق مشخصات راه‌اندازی، مثلاً 5000"],
  ["mv_ir_min_mohm", "حداقل مقاومت عایقی کابل فشار متوسط (MΩ)", "0.1",
    "IEC 60364-6 فشار متوسط را پوشش نمی‌دهد — عدد پروژه"],
];

/** Painting application limits. The margin defaults to 3 °C only when empty. */
const COATING = [
  ["coating_dewpoint_margin_c", "فاصلهٔ دمای فولاد از نقطهٔ شبنم (°C)", "0.1", "خالی = 3 °C (ISO 8502-4)"],
  ["coating_max_rh_pct", "حداکثر رطوبت نسبی هنگام رنگ (%)", "0.1", "خالی = رطوبت سنجیده نمی‌شود؛ طبق دیتاشیت رنگ"],
];

/** HSE gas-test limits and permit duration. None has a default. */
const HSE = [
  ["hse_o2_min_pct", "حداقل O2 (%)", "0.1", "مثلاً 19.5 — طبق دستورالعمل PTW کارفرما"],
  ["hse_o2_max_pct", "حداکثر O2 (%)", "0.1", "مثلاً 23.5"],
  ["hse_lel_max_pct", "حداکثر LEL برای کار گرم (%)", "0.1", "بسیاری از دستورالعمل‌ها 0"],
  ["hse_h2s_max_ppm", "حداکثر H2S (ppm)", "0.1", ""],
  ["hse_co_max_ppm", "حداکثر CO (ppm)", "0.1", ""],
  ["hse_gas_test_validity_min", "اعتبار تست گاز (دقیقه)", "1", "تست قدیمی‌تر از این، صدور را متوقف می‌کند"],
  ["hse_permit_max_hours", "حداکثر مدت مجوز (ساعت)", "0.5", "مثلاً یک شیفت"],
  ["hse_scaffold_inspection_days", "فاصلهٔ بازرسی داربست (روز)", "1", "طبق دستورالعمل کارفرما؛ مثلاً ۷"],
  ["hse_crane_inspection_days", "فاصلهٔ بازرسی جرثقیل / بالابر (روز)", "1", "اعتبار گواهی بازرسی (Thorough examination)"],
  ["hse_risk_max_residual", "حداکثر ریسک باقیماندهٔ پذیرفتنی JSA (احتمال × شدت، ۱ تا ۲۵)", "1", "بالاتر از این، JSA تأیید نمی‌شود"],
];

/** Quality: when an overdue NCR goes to the project manager. No default. */
const QUALITY = [
  ["ncr_escalation_days", "مهلت تشدید NCR معوق (روز)", "1", "بعد از این تعداد روز تأخیر، NCR به مدیر پروژه می‌رود"],
  ["vdrl_resubmit_days", "مهلت ارسال مجدد مدرک فروشندهٔ کد ۳ (روز)", "1", "طبق قرارداد خرید؛ بعد از آن مدرک معوق است"],
  ["doc_review_days", "مهلت بررسی مدارک طراح (روز)", "1", "طبق قرارداد مهندسی؛ مهلت پاسخ هر ترانسمیتال ورودی از روی آن حساب می‌شود"],
];

/** Handover to maintenance: the CMMS's own conventions. Text; no defaults. */
const CMMS = [
  ["cmms_plant_code", "کد کارخانه در CMMS", "مثلاً KPC-OLF"],
  ["floc_template", "الگوی Functional Location", "نشانه‌ها: {plant} {unit} {system} {subsystem} {tag} — مثلاً {plant}-{unit}-{tag}"],
  ["criticality_levels", "سطوح Criticality (سیاست شرکت)", "با ویرگول، مثلاً A, B, C"],
];

/** Instrument calibration tolerance, used where a datasheet gives none. */
const INSTRUMENTS = [
  ["calibration_tolerance_pct", "تلورانس کالیبراسیون (% اسپن)", "0.001",
    "وقتی دیتاشیت ابزار تلورانس ندارد؛ مثلاً 0.25"],
];

export default function ProjectPage() {
  const {projectId} = usePlatform();
  return <ProjectDetails key={projectId} />;
}

function ProjectDetails() {
  const { projectId, role, call, reload: reloadPlatform } = usePlatform();
  const { data, error, reload } = useProjectData((id) => `/api/project?projectId=${id}`, []);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState(null);
  const [saved, setSaved] = useState(false);

  const editable = can({ role }, ACTIONS.MANAGE_MEMBERS);

  useEffect(() => {
    if (!data?.project) return;
    const p = data.project;
    setForm(Object.fromEntries([...FIELDS, ...SITING, ...CONCRETE].map(([k]) => [k, p[k] ?? ""])
      .concat([["code", p.code], ["description", p.description ?? ""],
               ["steel_erection_standard", p.steel_erection_standard ?? ""],
               ["weld_symbol_shop", p.weld_symbol_shop ?? ""], ["weld_symbol_field", p.weld_symbol_field ?? ""],
               ["weld_thd_labelled", Boolean(p.weld_thd_labelled)],
               ["receipt_needs_shipment", Boolean(p.receipt_needs_shipment)],
               ...[...ELECTRICAL, ...INSTRUMENTS, ...COATING, ...HSE, ...QUALITY, ...CMMS].map(([k]) => [k, p[k] ?? ""])])));
  }, [data]);

  function set(k, v) { setForm((f) => ({ ...f, [k]: v })); setSaved(false); }

  async function save(e) {
    e.preventDefault();
    setSaving(true); setSaveErr(null);
    try {
      await call("/api/project", {
        method: "PATCH",
        body: JSON.stringify({ projectId, patch: form }),
      });
      setSaved(true);
      await reload(); reloadPlatform(); // the start date is project day 0 on every work date
    } catch (e2) {
      setSaveErr(e2.message);
    } finally { setSaving(false); }
  }

  if (!projectId) return <div className="page"><NewProject /></div>;
  if (error) return <p className="err">{error}</p>;
  if (!form || !data?.project) return <p className="muted">در حال بارگذاری…</p>;

  const p = data.project;
  return (
    <div className="page">
      <div className="pagehead">
        <h1>مشخصات پروژه</h1>
        <span className="sub">
          {p.updated_at
            ? `آخرین ویرایش ${new Date(p.updated_at).toLocaleDateString("fa-IR")}`
            : "هنوز ویرایش نشده"}
        </span>
      </div>

      <NewProject />
      {!editable && (
        <p className="muted sm">
          شما دسترسی ویرایش ندارید. مشخصات پروژه را فقط مدیر پروژه تغییر می‌دهد.
        </p>
      )}

      <Tabs name="project">
      <form className="card" data-tab="spec" data-tab-title="مشخصات و قواعد پروژه" onSubmit={save}>
        <h2>پروژه</h2>
        <div className="grid2">
          <label>کد پروژه <input name="project-code" dir="ltr" required disabled={!editable}
            value={form.code} onChange={(e) => set("code", e.target.value)} /></label>
          {FIELDS.map(([k, label, type]) => (
            <div className="field" key={k}>
              <label htmlFor={k}>{label}</label>
              <input id={k} type={type} disabled={!editable}
                     dir={type === "text" ? "auto" : "ltr"}
                     value={form[k] ?? ""} onChange={(e) => set(k, e.target.value)} />
            </div>
          ))}
          <div className="field">
            <label htmlFor="contract_currency">ارز پایهٔ پروژه (کنترل پروژه و گزارش‌ها)</label>
            {data.parties?.currencies?.length ? (
              <select id="contract_currency" disabled={!editable} value={form.contract_currency ?? ""}
                      onChange={(e) => set("contract_currency", e.target.value)}>
                <option value="">—</option>
                {data.parties.currencies.map((c) => <option key={c.code} value={c.code}>{c.code} — {c.name}</option>)}
              </select>
            ) : <input id="contract_currency" readOnly value={form.contract_currency ?? ""} placeholder="—" />}
            <span className="hint">از ارزهای تعریف‌شده در «شرکت‌ها، ذی‌نفعان و بودجه» انتخاب می‌شود.</span>
          </div>
        </div>
        <Parties parties={data.parties} />

        <div className="field">
          <label htmlFor="description">شرح پروژه</label>
          <textarea id="description" disabled={!editable}
                    value={form.description ?? ""} onChange={(e) => set("description", e.target.value)} />
        </div>

        <h2 style={{ marginTop: 8 }}>مبدأ و ترازهای پلنت</h2>
        <div className="grid2">
          {SITING.map(([k, label, type, step, hint]) => (
            <div className="field" key={k}>
              <label htmlFor={k}>{label}</label>
              <input id={k} type={type} step={step || undefined} disabled={!editable}
                     dir={type === "text" ? "auto" : "ltr"}
                     value={form[k] ?? ""} onChange={(e) => set(k, e.target.value)} />
              {hint && <span className="hint">{hint}</span>}
            </div>
          ))}
        </div>
        <GradeNote grade={form.grade_elevation_mm} cover={form.min_cover_mm} />

        <h2 style={{ marginTop: 8 }}>مشخصات بتن</h2>
        <div className="grid2">
          {CONCRETE.map(([k, label, type, step, hint]) => (
            <div className="field" key={k}>
              <label htmlFor={k}>{label}</label>
              <input id={k} type={type} step={step || undefined} disabled={!editable} dir="ltr"
                     value={form[k] ?? ""} onChange={(e) => set(k, e.target.value)} />
              {hint && <span className="hint">{hint}</span>}
            </div>
          ))}
        </div>

        <h2 style={{ marginTop: 8 }}>نماد جوش روی ایزومتریک</h2>
        <div className="grid2">
          {[["weld_symbol_shop", "جوش کارگاهی (Shop) با"], ["weld_symbol_field", "جوش سایت (Field) با"]].map(([k, label]) => (
            <div className="field" key={k}>
              <label htmlFor={k}>{label}</label>
              <select id={k} disabled={!editable} value={form[k] ?? ""} onChange={(e) => set(k, e.target.value)}>
                <option value="">— ثبت نشده —</option>
                {Object.entries(WELD_SYMBOLS).map(([v, t]) => <option key={v} value={v}>{t}</option>)}
              </select>
            </div>
          ))}
        </div>
        <label className="sm" style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" disabled={!editable} checked={Boolean(form.weld_thd_labelled)}
                 onChange={(e) => set("weld_thd_labelled", e.target.checked)} />
          نقشه‌ها کنار <b>همهٔ</b> جوش‌های رزوه‌ای «THD» چاپ می‌کنند
        </label>
        <p className="hint" style={{ marginTop: -4 }}>
          شکل قابی که شمارهٔ هر جوش در آن چاپ شده (مثلاً دایره = کارگاه، مربع = سایت). مدل فقط شکل را می‌خواند؛
          Shop یا Field از همین قرارداد پروژه تعیین می‌شود — تا ثبت نشود، رجیستر خوانده‌شده از نقشه محل جوش ندارد.
        </p>

        <h2 style={{ marginTop: 8 }}>اسکلت فلزی</h2>
        <div className="grid2">
          <div className="field">
            <label htmlFor="steel_erection_standard">استاندارد رواداری نصب اسکلت</label>
            <select id="steel_erection_standard" disabled={!editable}
                    value={form.steel_erection_standard ?? ""}
                    onChange={(e) => set("steel_erection_standard", e.target.value)}>
              <option value="">— ثبت نشده —</option>
              {Object.entries(ERECTION_STANDARDS).map(([k, v]) => (
                <option key={k} value={k}>{v.title}</option>
              ))}
            </select>
            <span className="hint">
              تا ثبت نشود، شاقولی هیچ ستونی حکم نمی‌گیرد — ۱:۵۰۰ و h/300 هر دو درست‌اند، برای قراردادهای متفاوت
            </span>
          </div>
        </div>

        <h2 style={{ marginTop: 8 }}>برق</h2>
        <div className="grid2">
          {ELECTRICAL.map(([k, label, step, hint]) => (
            <div className="field" key={k}>
              <label htmlFor={k}>{label}</label>
              <input id={k} type="number" step={step} disabled={!editable} dir="ltr"
                     value={form[k] ?? ""} onChange={(e) => set(k, e.target.value)} />
              <span className="hint">{hint}</span>
            </div>
          ))}
        </div>

        <h2 style={{ marginTop: 8 }}>رنگ و عایق</h2>
        <div className="grid2">
          {COATING.map(([k, label, step, hint]) => (
            <div className="field" key={k}>
              <label htmlFor={k}>{label}</label>
              <input id={k} type="number" step={step} disabled={!editable} dir="ltr"
                     value={form[k] ?? ""} onChange={(e) => set(k, e.target.value)} />
              <span className="hint">{hint}</span>
            </div>
          ))}
        </div>

        <h2 style={{ marginTop: 8 }}>HSE — حدود تست گاز و مجوز کار</h2>
        <div className="grid2">
          {HSE.map(([k, label, step, hint]) => (
            <div className="field" key={k}>
              <label htmlFor={k}>{label}</label>
              <input id={k} type="number" step={step} disabled={!editable} dir="ltr"
                     value={form[k] ?? ""} onChange={(e) => set(k, e.target.value)} />
              {hint && <span className="hint">{hint}</span>}
            </div>
          ))}
        </div>

        <h2 style={{ marginTop: 8 }}>کیفیت و خرید — مهلت‌ها</h2>
        <div className="grid2">
          {QUALITY.map(([k, label, step, hint]) => (
            <div className="field" key={k}>
              <label htmlFor={k}>{label}</label>
              <input id={k} type="number" step={step} disabled={!editable} dir="ltr"
                     value={form[k] ?? ""} onChange={(e) => set(k, e.target.value)} />
              <span className="hint">{hint}</span>
            </div>
          ))}
        </div>

        <label className="sm" style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 8 }}>
          <input type="checkbox" disabled={!editable} checked={Boolean(form.receipt_needs_shipment)}
                 onChange={(e) => set("receipt_needs_shipment", e.target.checked)} data-receipt-needs-shipment />
          رسید کالای PO <b>فقط</b> از محمولهٔ ثبت‌شده و واردشده پذیرفته شود
        </label>
        <p className="hint" style={{ marginTop: -4 }}>
          خاموش (پیش‌فرض): خرید مستقیم، خرید محلی و کالایی که سایت خودش برمی‌دارد، فقط با مقدار سفارش سنجیده می‌شود.
          روشن: هر رسید به محمولهٔ ثبت‌شده (و تاریخ ورودش) وصل است و از مقدار واردشده بیشتر نمی‌شود.
        </p>

        <h2 style={{ marginTop: 8 }}>تحویل به نگهداری (CMMS)</h2>
        <div className="grid2">
          {CMMS.map(([k, label, hint]) => (
            <div className="field" key={k}>
              <label htmlFor={k}>{label}</label>
              <input id={k} type="text" dir="ltr" disabled={!editable} value={form[k] ?? ""} onChange={(e) => set(k, e.target.value)} />
              <span className="hint">{hint}</span>
            </div>
          ))}
        </div>

        <h2 style={{ marginTop: 8 }}>ابزار دقیق</h2>
        <div className="grid2">
          {INSTRUMENTS.map(([k, label, step, hint]) => (
            <div className="field" key={k}>
              <label htmlFor={k}>{label}</label>
              <input id={k} type="number" step={step} disabled={!editable} dir="ltr"
                     value={form[k] ?? ""} onChange={(e) => set(k, e.target.value)} />
              <span className="hint">{hint}</span>
            </div>
          ))}
        </div>

        {saveErr && <p className="err">{saveErr}</p>}
        {saved && <p className="pill ok">ذخیره شد</p>}

        {editable && (
          <div>
            <button className="btn" type="submit" disabled={saving}>
              {saving ? "در حال ذخیره…" : "ذخیره"}
            </button>
          </div>
        )}
      </form>

      <UnitsCard projectId={projectId} call={call} editable={editable}
                 projectGrade={p.grade_elevation_mm} />

      <FormCodesCard projectId={projectId} call={call} editable={editable} />

      <StakeholderRoles data-tab="stakeholder-roles" data-tab-title="تعریف نقش ذی‌نفعان" />

      <PipingAiSettingsPanel projectId={projectId} data-tab="piping-ai" data-tab-title="تنظیمات پایپینگ و هوش مصنوعی" />
      </Tabs>
    </div>
  );
}

/**
 * What the grade elevation will do, said before it is saved.
 *
 * The field changes the classification of every weld in the project, so the
 * page states the consequence rather than leaving it to be discovered on the
 * execution screen.
 */
function GradeNote({ grade, cover }) {
  if (grade === "" || grade === null || grade === undefined) {
    return (
      <p className="muted sm">
        تا تراز گرید وارد نشود، سامانه برای هیچ جوشی حکم «زیرزمینی» یا «روزمینی»
        نمی‌دهد — ندانستن را صفر نشان نمی‌دهد.
      </p>
    );
  }
  const g = Number(grade);
  return (
    <p className="sm">
      جوش با EL کمتر از <b className="mono">{g.toLocaleString("en-US")}</b> mm زیرزمینی
      حساب می‌شود
      {cover !== "" && cover != null && (
        <> و بالای لوله باید دست‌کم <b className="mono">{Number(cover).toLocaleString("en-US")}</b> mm
          خاک باشد، یعنی تاج لوله زیر <b className="mono">{(g - Number(cover)).toLocaleString("en-US")}</b></>
      )}.
    </p>
  );
}

/**
 * The plant's units, and the ones that sit on their own ground.
 *
 * One grade for the whole project is right for a flat site and wrong for a
 * terraced one. A unit may override the project grade; leaving the field
 * empty means the unit uses the project's. A drawing is attached to its unit
 * by the unit code printed in its title block, matched exactly — so a code
 * here must be written the way the drawings write it.
 */
function UnitsCard({ projectId, call, editable, projectGrade }) {
  const { data, error, reload } = useProjectData((id) => `/api/units?projectId=${id}`, []);
  const [draft, setDraft] = useState({});
  const [f, setF] = useState({ code: "", name: "", grade: "" });
  const [err, setErr] = useState(null);

  async function save(code, name, grade) {
    setErr(null);
    try {
      await call("/api/units", { method: "POST",
        body: JSON.stringify({ projectId, code, name: name || null, gradeElevationMm: grade }) });
      setDraft({});
      reload();
    } catch (e) { setErr(e.message); }
  }

  if (error) return <p className="err">{error}</p>;
  const units = data?.units || [];

  return (
    <div className="card">
      <h2>واحدها و گرید هر واحد</h2>
      <p className="muted sm">
        اگر همهٔ واحدها روی یک تراز باشند، گرید پروژه کافی است. واحدی که روی
        سکوی دیگری است — مخازن، فلر، یوتیلیتی — گرید خودش را می‌گیرد. کد واحد را
        دقیقاً همان‌طور بنویسید که در title block نقشه‌ها چاپ می‌شود؛ نقشه با همین
        کد به واحد وصل می‌شود.
      </p>
      {units.length === 0 ? (
        <p className="empty-note">هنوز واحدی تعریف نشده است؛ همهٔ جوش‌ها با گرید پروژه سنجیده می‌شوند.</p>
      ) : (
        <TableKit name="project">
          <table className="dtable">
            <thead><tr><th>کد</th><th>نام</th><th>گرید واحد (mm)</th><th>گرید اعمال‌شده</th><th /></tr></thead>
            <tbody>
              {units.map((u) => {
                const own = u.grade_elevation_mm;
                const applied = own ?? projectGrade;
                const editing = draft.code === u.code;
                return (
                  <tr key={u.id}>
                    <td className="mono">{u.code}</td>
                    <td>{u.name || "—"}</td>
                    <td className="mono">
                      {editing ? (
                        <input type="number" step="0.1" dir="ltr" style={{ width: 130 }}
                               value={draft.grade} onChange={(e) => setDraft({ ...draft, grade: e.target.value })} />
                      ) : own == null ? <span className="muted">— (گرید پروژه)</span>
                        : Number(own).toLocaleString("en-US")}
                    </td>
                    <td className="mono">
                      {applied == null ? <span className="muted">ثبت نشده</span>
                        : Number(applied).toLocaleString("en-US")}
                    </td>
                    <td>
                      {editable && (editing ? (
                        <button className="btn" style={{ padding: "3px 10px" }}
                                onClick={() => save(u.code, u.name, draft.grade)}>ذخیره</button>
                      ) : (
                        <button className="btn ghost" style={{ padding: "3px 10px" }}
                                onClick={() => setDraft({ code: u.code, grade: own ?? "" })}>ویرایش گرید</button>
                      ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableKit>
      )}

      {err && <p className="err">{err}</p>}

      {editable && (
        <form className="grid2" style={{ alignItems: "end" }}
              onSubmit={(e) => { e.preventDefault(); save(f.code, f.name, f.grade); setF({ code: "", name: "", grade: "" }); }}>
          <div className="field"><label htmlFor="u-code">کد واحد</label>
            <input id="u-code" dir="ltr" required value={f.code}
                   onChange={(e) => setF({ ...f, code: e.target.value })} /></div>
          <div className="field"><label htmlFor="u-name">نام</label>
            <input id="u-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div className="field"><label htmlFor="u-grade">گرید واحد (اختیاری)</label>
            <input id="u-grade" type="number" step="0.1" dir="ltr" value={f.grade}
                   onChange={(e) => setF({ ...f, grade: e.target.value })} />
            <span className="hint">خالی = همان گرید پروژه</span></div>
          <div><button className="btn" type="submit" disabled={!f.code}>افزودن واحد</button></div>
        </form>
      )}
    </div>
  );
}

function highlightSearch(text, query) {
  const s = String(text ?? "");
  const q = String(query ?? "").trim();
  if (!q) return s;
  const idx = s.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return s;
  return (
    <>
      {s.slice(0, idx)}
      <mark style={{ background: "#fde047", color: "#111", padding: "0 2px", borderRadius: 2 }}>
        {s.slice(idx, idx + q.length)}
      </mark>
      {highlightSearch(s.slice(idx + q.length), q)}
    </>
  );
}

/**
 * Hierarchical Form Codes & Auto-Numbering tree (Item 16):
 * - Tree structure with description & version columns, click any row to edit
 * - Live search with yellow highlight + descendants of matching/selected rows
 * - Dynamic level buttons (سطح ۱..N) & expand/collapse toggles
 * - Workflow-gated via top RequestSelector + bottom ChangeRequestHistoryTable
 */
function FormCodesCard({ projectId, call, editable }) {
  const { data, error, reload } = useProjectData((id) => `/api/numbering?projectId=${id}`, []);
  const [selectedRequest, setSelectedRequest] = useState(null);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState({});
  const [selectedId, setSelectedId] = useState(null);
  const [editing, setEditing] = useState(null); // { mode: 'edit'|'create', id, form, parentId, title, code, version, description }
  const [changeRefresh, setChangeRefresh] = useState(0);
  const [msg, setMsg] = useState(null);
  const [ok, setOk] = useState(null);

  const forms = data?.forms || [];
  const canCreate = !!selectedRequest?.canCreate;
  const canEdit = !!selectedRequest?.canEdit;
  const canDelete = !!selectedRequest?.canDelete;

  // Build tree structure and compute depths
  const { roots, byId, maxDepth } = useMemo(() => {
    const map = new Map();
    for (const f of forms) map.set(f.id, { ...f, children: [], depth: 0 });
    const top = [];
    for (const n of map.values()) {
      if (n.parentId && map.has(n.parentId) && n.parentId !== n.id) {
        map.get(n.parentId).children.push(n);
      } else {
        top.push(n);
      }
    }
    let maxD = 1;
    const assignDepth = (nodes, d) => {
      for (const n of nodes) {
        n.depth = d;
        if (d > maxD) maxD = d;
        assignDepth(n.children, d + 1);
      }
    };
    assignDepth(top, 1);
    return { roots: top, byId: map, maxDepth: maxD };
  }, [forms]);

  const applyLevel = (lvl) => {
    const next = {};
    const walk = (nodes) => {
      for (const n of nodes) {
        if (n.children.length > 0 && n.depth >= lvl) next[n.id] = true;
        walk(n.children);
      }
    };
    walk(roots);
    setCollapsed(next);
  };

  // Flatten tree with search filter (matched nodes + their ancestors + their descendants + selected node's descendants)
  const visibleRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matchText = (n) => `${n.title || ""} ${n.code || ""} ${n.description || ""} ${n.version || ""}`.toLowerCase().includes(q);
    const out = [];
    const walk = (nodes, forceShow = false) => {
      let any = false;
      for (const n of nodes) {
        const directMatch = !q || matchText(n);
        const includeSubtree = forceShow || (q && directMatch) || (selectedId === n.id);
        const childBuf = [];
        const walkChildren = (list, fShow) => {
          let cAny = false;
          for (const ch of list) {
            const cMatch = !q || matchText(ch);
            const cForce = fShow || (q && cMatch) || (selectedId === ch.id);
            const idx = childBuf.length;
            childBuf.push(ch);
            const subHit = walkChildren(ch.children, cForce);
            if (!cForce && !subHit) childBuf.splice(idx, 1);
            else cAny = true;
          }
          return cAny;
        };
        const subHasMatch = !q ? true : walkChildren(n.children, includeSubtree);
        if (directMatch || forceShow || subHasMatch) {
          any = true;
          out.push({ node: n, directMatch: !!(q && directMatch) });
          if (!collapsed[n.id] || q) {
            walk(n.children, includeSubtree);
          }
        }
      }
      return any;
    };
    walk(roots, false);
    return out;
  }, [roots, query, collapsed, selectedId]);

  const selectedNode = selectedId ? byId.get(selectedId) || null : null;

  async function submitEdit(e) {
    e.preventDefault();
    if (!editing) return;
    setMsg(null); setOk(null);
    try {
      await call("/api/numbering", {
        method: "POST",
        body: JSON.stringify({
          projectId,
          kind: editing.mode === "create" ? "create" : "save",
          reportId: selectedRequest?.id || null,
          requireRequest: true,
          id: editing.mode === "edit" ? editing.id : null,
          form: editing.mode === "edit" ? editing.form : null,
          parentId: editing.parentId || null,
          title: editing.title,
          code: editing.code,
          version: editing.version,
          description: editing.description,
        }),
      });
      setOk(editing.mode === "create" ? "کد فرم جدید با موفقیت ایجاد شد." : "تغییرات ذخیره شد.");
      setEditing(null);
      setChangeRefresh((n) => n + 1);
      reload();
    } catch (err) {
      setMsg(err.message);
    }
  }

  async function removeNode(node) {
    if (!window.confirm(`حذف ردیف «${node.title} (${node.code})»؟`)) return;
    setMsg(null); setOk(null);
    try {
      await call("/api/numbering", {
        method: "POST",
        body: JSON.stringify({
          projectId,
          kind: "remove",
          reportId: selectedRequest?.id || null,
          requireRequest: true,
          id: node.dbId || node.id,
          form: node.form,
        }),
      });
      setOk("ردیف حذف شد.");
      if (editing?.id === node.id) setEditing(null);
      setChangeRefresh((n) => n + 1);
      reload();
    } catch (err) {
      setMsg(err.message);
    }
  }

  return (
    <div className="card" data-tab="numbering" data-tab-title="کد فرم‌ها و شماره‌گذاری خودکار">
      <h2>کد فرم‌ها و شماره‌گذاری خودکار</h2>
      <p className="muted sm">
        ساختار درختی کد فرم‌ها و شماره‌گذاری خودکار پروژه. برای ایجاد، ویرایش یا حذف ردیف‌ها ابتدا یک درخواست فعال مرتبط با این صفحه انتخاب کنید.
      </p>

      <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
        <RequestSelector
          projectId={projectId}
          formKey="numbering"
          allowNoContract
          value={selectedRequest?.id || ""}
          onChange={setSelectedRequest}
          label="درخواست‌های ایجاد شده"
        />
        <input
          type="search"
          placeholder="جستجو در عنوان، کد، نسخه یا توضیحات…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ minWidth: 230, flex: "1 1 200px" }}
        />
        <div className="row" style={{ gap: 4, flexWrap: "wrap" }} role="group" aria-label="سطوح درخت">
          {Array.from({ length: maxDepth }, (_, i) => i + 1).map((lvl) => (
            <button key={lvl} type="button" className="btn ghost sm" onClick={() => applyLevel(lvl)}>
              سطح {lvl}
            </button>
          ))}
          <button type="button" className="btn ghost sm" onClick={() => setCollapsed({})}>باز کردن همه</button>
        </div>
        <button
          type="button"
          className="btn sm"
          disabled={!canCreate}
          title={!canCreate ? "برای افزودن ردیف، یک درخواست فعال با مجوز ایجاد انتخاب کنید." : undefined}
          onClick={() => setEditing({ mode: "create", id: null, form: null, parentId: selectedId || "", title: "", code: "", version: "Rev.00", description: "" })}
        >
          + کد فرم جدید
        </button>
      </div>

      {!selectedRequest && (
        <p className="sm muted" style={{ marginBottom: 8 }}>
          نمایش فقط‌خواندنی است؛ برای ویرایش یا افزودن کد فرم، یک درخواست فعال از لیست «درخواست‌های ایجاد شده» انتخاب کنید.
        </p>
      )}
      {error && <p className="err">{error}</p>}
      {msg && <p className="err" role="alert">{msg}</p>}
      {ok && <p className="okmsg" role="status">{ok}</p>}

      {editing && (
        <form onSubmit={submitEdit} style={{ padding: 10, border: "1px solid var(--cy)", borderRadius: 6, marginBottom: 10, background: "var(--panel)" }}>
          <h3 style={{ marginTop: 0 }}>{editing.mode === "create" ? "افزودن کد فرم جدید" : `ویرایش «${editing.title}»`}</h3>
          <div className="grid2">
            <div className="field">
              <label htmlFor="fc-title">عنوان / نام فرم</label>
              <input id="fc-title" required value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="fc-code">کد فرم</label>
              <input id="fc-code" dir="ltr" required value={editing.code} onChange={(e) => setEditing({ ...editing, code: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="fc-ver">نسخه</label>
              <input id="fc-ver" dir="ltr" value={editing.version} onChange={(e) => setEditing({ ...editing, version: e.target.value })} placeholder="Rev.00" />
            </div>
            <div className="field">
              <label htmlFor="fc-parent">گره والد</label>
              <select id="fc-parent" value={editing.parentId || ""} onChange={(e) => setEditing({ ...editing, parentId: e.target.value })}>
                <option value="">— ریشه (سطح ۱) —</option>
                {forms.filter((x) => x.id !== editing.id).map((x) => (
                  <option key={x.id} value={x.id}>{x.code} — {x.title}</option>
                ))}
              </select>
            </div>
            <div className="field" style={{ gridColumn: "1 / -1" }}>
              <label htmlFor="fc-desc">توضیحات</label>
              <input id="fc-desc" value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
            </div>
          </div>
          <div className="row" style={{ gap: 6, marginTop: 8 }}>
            <button type="submit" className="btn sm" disabled={editing.mode === "create" ? !canCreate : !canEdit}>ذخیره</button>
            <button type="button" className="btn ghost sm" onClick={() => setEditing(null)}>انصراف</button>
          </div>
        </form>
      )}

      {data && (
        <div className="tablewrap">
          <table className="dtable sm" data-form-codes-tree>
            <thead>
              <tr>
                <th>فرم / عنوان</th>
                <th>کد</th>
                <th>نسخه</th>
                <th>توضیحات</th>
                <th>صادرشده</th>
                <th>شمارهٔ بعدی</th>
                <th>عملیات</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.length === 0 ? (
                <tr><td colSpan={7} className="muted">ردیفی مطابق جستجو یافت نشد.</td></tr>
              ) : visibleRows.map(({ node: f, directMatch }) => {
                const hasKids = f.children.length > 0;
                const isCol = !!collapsed[f.id];
                const isSel = selectedId === f.id;
                return (
                  <tr
                    key={f.id}
                    data-form={f.form}
                    className={isSel ? "sel" : undefined}
                    style={{ cursor: "pointer", background: directMatch ? "rgba(253, 224, 71, 0.16)" : undefined }}
                    onClick={() => {
                      setSelectedId(f.id);
                      if (canEdit) {
                        setEditing({
                          mode: "edit",
                          id: f.id,
                          form: f.form,
                          parentId: f.parentId || "",
                          title: f.title || "",
                          code: f.code || "",
                          version: f.version || "Rev.00",
                          description: f.description || "",
                        });
                      }
                    }}
                  >
                    <td style={{ paddingInlineStart: 8 + (f.depth - 1) * 20 }}>
                      {hasKids ? (
                        <button
                          type="button"
                          className="btn ghost sm"
                          style={{ padding: "0 4px", marginInlineEnd: 4 }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setCollapsed((prev) => ({ ...prev, [f.id]: !prev[f.id] }));
                          }}
                        >
                          {isCol ? "▸" : "▾"}
                        </button>
                      ) : <span style={{ display: "inline-block", width: 20 }} />}
                      <b>{highlightSearch(f.title, query)}</b>
                    </td>
                    <td className="mono" dir="ltr">
                      {highlightSearch(f.code, query)}
                      {f.own && !f.isCustom && <span className="muted sm"> (پیش‌فرض {f.defaultCode})</span>}
                    </td>
                    <td className="mono" dir="ltr">{highlightSearch(f.version || "Rev.00", query)}</td>
                    <td className="sm">{highlightSearch(f.description || "—", query)}</td>
                    <td className="mono">{f.issued}</td>
                    <td className="mono">{f.scoped ? <span className="muted sm">70-01-{f.code}001</span> : f.next}</td>
                    <td className="row" style={{ gap: 4, whiteSpace: "nowrap" }} onClick={(e) => e.stopPropagation()}>
                      {canCreate && (
                        <button
                          type="button"
                          className="btn ghost sm"
                          onClick={() => setEditing({ mode: "create", id: null, form: null, parentId: f.id, title: "", code: "", version: "Rev.00", description: "" })}
                        >
                          + زیرمجموعه
                        </button>
                      )}
                      {canDelete && (f.isCustom || f.own) && (
                        <button
                          type="button"
                          className="btn ghost sm"
                          style={{ color: "var(--bad)" }}
                          onClick={() => removeNode(f)}
                        >
                          حذف
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ marginTop: 14, paddingTop: 10, borderTop: "1px solid var(--rule)" }}>
        <ChangeRequestHistoryTable
          projectId={projectId}
          formKey="numbering"
          entityId={selectedNode?.dbId || null}
          title="تاریخچهٔ تغییرات کد فرم‌ها و شماره‌گذاری خودکار"
          emptyText={selectedNode ? "برای این کد فرم هنوز تغییر تأییدشده‌ای از طریق گردش کار ثبت نشده است." : "یک ردیف از درخت بالا انتخاب کنید تا تاریخچهٔ تغییرات آن نمایش داده شود."}
          refreshKey={changeRefresh}
        />
      </div>
    </div>
  );
}

/**
 * The parties and the contract, as they are recorded where they belong: the
 * companies and their roles in «شرکت‌ها، ذی‌نفعان و بودجه», the contracts in
 * «قراردادها». Shown here, never typed here a second time.
 */
function Parties({ parties }) {
  if (!parties) return null;
  const row = (label, list, legacy) => (
    <tr><th>{label}</th><td>{list.length ? list.join("، ") : legacy
      ? <span>{legacy} <span className="pill warn sm">متن قدیمی — در شرکت‌ها و ذی‌نفعان ثبت کنید</span></span>
      : <span className="muted">ثبت نشده</span>}</td></tr>);
  const L = parties.legacy || {};
  return (
    <div data-parties style={{ marginTop: 8 }}>
      <h2>طرفین و قرارداد اصلی</h2>
      <p className="muted sm">طرفین از «پروژه ◄ شرکت‌ها، ذی‌نفعان و بودجه» و قرارداد از «قراردادها و پیمان‌ها» خوانده می‌شوند و اینجا دوباره وارد نمی‌شوند.</p>
      <table className="dtable"><tbody>
        {row("کارفرما", parties.employer, L.client_name)}
        {row("مشاور / نظارت", parties.consultant, L.consultant_name)}
        {row("پیمانکار EPC", parties.epc, L.contractor_name)}
        {row("پیمانکاران", parties.contractors)}
        <tr><th>قرارداد اصلی</th><td>{parties.contracts.length ? parties.contracts.map((c) => (
          <div key={c.id}><span className="mono">{c.contract_no}</span> — {c.title}
            {c.value != null && <span className="mono"> · {c.value.toLocaleString("en-US")} {c.currency}</span>}</div>))
          : L.contract_no || L.contract_value
            ? <span>{[L.contract_no, L.contract_value].filter(Boolean).join(" · ")} <span className="pill warn sm">متن قدیمی — قرارداد را در «قراردادها» ثبت کنید</span></span>
            : <span className="muted">قرارداد اصلی (نوع «اصلی») در «قراردادها» ثبت نشده</span>}</td></tr>
      </tbody></table>
    </div>
  );
}

function NewProject() {
  const { call, reload, setProjectId } = usePlatform();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  return <details className="card"><summary>تعریف پروژهٔ جدید</summary>
    <form className="row" onSubmit={async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const values = new FormData(form);
      setSaving(true); setError("");
      try {
        const { project } = await call("/api/projects", { method: "POST", body: JSON.stringify({
          code: values.get("code").trim(), name: values.get("name").trim(),
        }) });
        setProjectId(project.id);
        await reload();
        form.reset();
        const panel = form.closest("details");
        if (panel) panel.open = false;
      } catch (e) { setError(e.message); } finally { setSaving(false); }
    }}>
      <label>کد پروژه <input name="code" dir="ltr" required /></label>
      <label>نام پروژه <input name="name" required /></label>
      <button className="btn" disabled={saving}>ایجاد پروژه</button>
      {error && <span role="alert" className="err">{error}</span>}
    </form></details>;
}
