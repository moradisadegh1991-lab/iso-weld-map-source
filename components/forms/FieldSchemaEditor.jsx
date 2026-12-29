"use client";
import { useMemo, useState } from "react";
import { useProjectData } from "../../lib/client/platform.mjs";
import { LOOKUP_TILE_TREE, LOOKUP_TILES_FLAT } from "../../lib/forms/field-types.mjs";
import { CONDITIONAL_OPERATORS, LOGIC_OPERATORS, RESULT_MODES } from "../../lib/forms/conditional-engine.mjs";

export const FIELD_TYPE_OPTIONS = [
  ["short_text", "متن کوتاه"],
  ["long_text", "متن بلند (قابل تغییر اندازه)"],
  ["number", "عدد صحیح"],
  ["decimal", "عدد اعشاری"],
  ["date", "تاریخ"],
  ["check", "بله / خیر"],
  ["listbox", "لیست‌باکس"],
  ["combobox", "کمبوباکس"],
  ["attachment", "پیوست (تصویر / فایل)"],
  ["conditional", "شرطی (قواعد / فرمول)"],
];

/** Searchable, expandable Tile Tree picker for External Table & Conditional rules. */
function TileTreePicker({ value, onChange, tileTree = LOOKUP_TILE_TREE }) {
  const [search, setSearch] = useState("");
  const [collapsed, setCollapsed] = useState({});
  const q = search.trim().toLowerCase();

  const filtered = useMemo(() => {
    return tileTree
      .map((grp) => {
        const kids = (grp.children || []).filter(
          (c) => !q || c.label.toLowerCase().includes(q) || c.id.toLowerCase().includes(q),
        );
        if (!q || grp.label.toLowerCase().includes(q) || kids.length) {
          return { ...grp, children: kids.length ? kids : grp.children };
        }
        return null;
      })
      .filter(Boolean);
  }, [tileTree, q]);

  return (
    <div style={{ border: "1px solid var(--rule)", borderRadius: 6, padding: 6, background: "var(--surf)", minWidth: 210 }}>
      <input
        type="text"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="جستجو در درخت تایل‌ها…"
        style={{ width: "100%", marginBottom: 4, fontSize: 12 }}
      />
      <div style={{ maxHeight: 140, overflowY: "auto", fontSize: 12 }}>
        {filtered.map((grp) => {
          const isClosed = !!collapsed[grp.id] && !q;
          return (
            <div key={grp.id} style={{ marginBottom: 3 }}>
              <button
                type="button"
                className="btn ghost sm"
                style={{ padding: "1px 4px", fontWeight: 600 }}
                onClick={() => setCollapsed((c) => ({ ...c, [grp.id]: !c[grp.id] }))}
              >
                {isClosed ? "▸" : "▾"} {grp.label}
              </button>
              {!isClosed && (
                <div style={{ paddingInlineStart: 14, display: "flex", flexDirection: "column", gap: 2 }}>
                  {(grp.children || []).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={`btn ghost sm${value === t.id ? " on" : ""}`}
                      style={{ textAlign: "start", padding: "2px 6px", fontWeight: value === t.id ? 700 : 400 }}
                      onClick={() => onChange(t.id)}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Configurator panel for a single field's advanced settings:
 *   - Auto-Numbering link (Project Form Codes)
 *   - ComboBox / ListBox data source (External Table / Current Field / Default 2-column list)
 *   - Conditional field visual rule subform (unlimited AND / OR / ELSE + constant / concat & / formula)
 */
export function FieldAdvancedConfig({ field, onChange, projectId, siblingFields = [] }) {
  const { data: catalog } = useProjectData(
    (id) => `/api/forms/lookup?projectId=${id}&mode=catalog`,
    [],
  );
  const tileTree = catalog?.tileTree || LOOKUP_TILE_TREE;
  const tilesFlat = catalog?.tiles || LOOKUP_TILES_FLAT;
  const numberingCodes = catalog?.numberingCodes || [];

  const isChoice = ["select", "listbox", "combobox"].includes(field.type);
  const ds = field.dataSource || { mode: "default_list", sourceTile: "", valueField: "", guideFields: [], defaultItems: [] };
  const setDs = (patch) => {
    const next = { ...ds, ...patch };
    const opts = next.mode === "default_list"
      ? (next.defaultItems || []).map((it) => it.value).filter(Boolean)
      : (field.options || []);
    onChange({ ...field, dataSource: next, options: opts });
  };

  const rules = Array.isArray(field.conditionalRules) ? field.conditionalRules : [];
  const setRules = (next) => onChange({ ...field, conditionalRules: next });

  const extTile = tilesFlat.find((t) => t.id === ds.sourceTile) || null;
  const otherSiblings = siblingFields.filter((s) => s.key && s.key !== field.key);

  return (
    <div style={{ display: "grid", gap: 8, padding: 8, marginTop: 6, border: "1px dashed var(--rule)", borderRadius: 6, background: "var(--bg-soft, rgba(128,128,128,.04))" }}>
      {/* Auto-numbering link */}
      {["short_text", "text", "number"].includes(field.type) && (
        <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <label className="sm">اتصال به شماره‌گذاری خودکار (کد فرم‌ها):</label>
          <select
            value={field.autoNumberCode || ""}
            onChange={(e) => onChange({ ...field, autoNumberCode: e.target.value || null })}
            style={{ minWidth: 220 }}
          >
            <option value="">— بدون شماره‌گذاری خودکار —</option>
            {numberingCodes.map((nc) => (
              <option key={nc.form} value={nc.form}>
                {nc.code} — {nc.title} {nc.next ? `(بعدی: ${nc.next})` : ""}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Decimal places */}
      {field.type === "decimal" && (
        <div className="row" style={{ gap: 8, alignItems: "center" }}>
          <label className="sm">تعداد ارقام اعشار:</label>
          <input
            type="number"
            min={1}
            max={6}
            value={field.decimals ?? 2}
            onChange={(e) => onChange({ ...field, decimals: Number(e.target.value) || 2 })}
            style={{ width: 70 }}
          />
        </div>
      )}

      {/* ComboBox / ListBox data source */}
      {isChoice && (
        <div style={{ display: "grid", gap: 8 }}>
          <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <label className="sm">منبع داده‌های لیست/کمبو:</label>
            <select value={ds.mode || "default_list"} onChange={(e) => setDs({ mode: e.target.value })}>
              <option value="default_list">پیش‌فرض (آیتم + توضیحات راهنما)</option>
              <option value="current_field">فیلد جاری (+ ستون‌های راهنمای همین فرم)</option>
              <option value="external_table">ورودی از جدول خارجی (انتخاب تایل)</option>
            </select>
          </div>

          {ds.mode === "default_list" && (
            <div>
              <table className="dtable" style={{ fontSize: 12 }}>
                <thead>
                  <tr><th>آیتم پیش‌فرض (ستون ۱)</th><th>توضیحات / راهنما (ستون ۲)</th><th style={{ width: 50 }} /></tr>
                </thead>
                <tbody>
                  {(ds.defaultItems || []).map((it, idx) => (
                    <tr key={idx}>
                      <td>
                        <input
                          value={it.value}
                          onChange={(e) => {
                            const next = [...(ds.defaultItems || [])];
                            next[idx] = { ...next[idx], value: e.target.value };
                            setDs({ defaultItems: next });
                          }}
                          placeholder="مقدار آیتم"
                        />
                      </td>
                      <td>
                        <input
                          value={it.help || ""}
                          onChange={(e) => {
                            const next = [...(ds.defaultItems || [])];
                            next[idx] = { ...next[idx], help: e.target.value };
                            setDs({ defaultItems: next });
                          }}
                          placeholder="توضیح یا راهنمای آیتم"
                        />
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn ghost sm"
                          onClick={() => setDs({ defaultItems: (ds.defaultItems || []).filter((_, i) => i !== idx) })}
                        >✕</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button
                type="button"
                className="btn ghost sm"
                style={{ marginTop: 4 }}
                onClick={() => setDs({ defaultItems: [...(ds.defaultItems || []), { value: "", help: "" }] })}
              >
                + افزودن آیتم پیش‌فرض
              </button>
            </div>
          )}

          {ds.mode === "current_field" && (
            <div style={{ display: "grid", gap: 4 }}>
              <span className="sm muted">ستون اول: مقادیر ثبت‌شده همین فیلد. ستون‌های راهنمای بعدی را انتخاب کنید:</span>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                {otherSiblings.map((sf) => {
                  const checked = (ds.guideFields || []).includes(sf.key);
                  return (
                    <label key={sf.key} className="sm" style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          const next = checked
                            ? (ds.guideFields || []).filter((k) => k !== sf.key)
                            : [...(ds.guideFields || []), sf.key];
                          setDs({ guideFields: next });
                        }}
                      />
                      {sf.label || sf.key}
                    </label>
                  );
                })}
                {!otherSiblings.length && <span className="sm muted">فیلد هم‌گروه دیگری برای راهنما وجود ندارد.</span>}
              </div>
            </div>
          )}

          {ds.mode === "external_table" && (
            <div className="row" style={{ gap: 10, alignItems: "flex-start", flexWrap: "wrap" }}>
              <div>
                <div className="sm" style={{ marginBottom: 4 }}>۱. انتخاب تایل مرجع:</div>
                <TileTreePicker
                  value={ds.sourceTile || ""}
                  tileTree={tileTree}
                  onChange={(tileId) => {
                    const t = tilesFlat.find((x) => x.id === tileId);
                    setDs({ sourceTile: tileId, valueField: t?.fields?.[0]?.key || "", guideFields: [] });
                  }}
                />
              </div>
              {extTile && (
                <div style={{ display: "grid", gap: 6, flex: 1, minWidth: 200 }}>
                  <div>
                    <label className="sm">۲. فیلد اصلی (ستون اول):</label>
                    <select
                      value={ds.valueField || ""}
                      onChange={(e) => setDs({ valueField: e.target.value })}
                      style={{ width: "100%" }}
                    >
                      {extTile.fields.map((f) => <option key={f.key} value={f.key}>{f.label} ({f.key})</option>)}
                    </select>
                  </div>
                  <div>
                    <span className="sm">۳. فیلدهای راهنما (ستون‌های بعدی):</span>
                    <div className="row" style={{ gap: 8, flexWrap: "wrap", marginTop: 4 }}>
                      {extTile.fields.filter((f) => f.key !== ds.valueField).map((f) => {
                        const checked = (ds.guideFields || []).includes(f.key);
                        return (
                          <label key={f.key} className="sm" style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                const next = checked
                                  ? (ds.guideFields || []).filter((k) => k !== f.key)
                                  : [...(ds.guideFields || []), f.key];
                                setDs({ guideFields: next });
                              }}
                            />
                            {f.label}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Conditional Field Rule Subform */}
      {field.type === "conditional" && (
        <div style={{ display: "grid", gap: 8 }}>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
            <strong className="sm">زیرفرم تعریف شروط و محاسبات فیلد شرطی</strong>
            <button
              type="button"
              className="btn sm"
              onClick={() => setRules([
                ...rules,
                { logicOp: rules.length === 0 ? "IF" : "ELSE", sourceTile: "", sourceField: "", operator: "=", value1: "", value2: "", resultMode: "constant", resultExpr: "" },
              ])}
            >
              + افزودن ردیف شرط
            </button>
          </div>
          {rules.map((r, rIdx) => {
            const tileFields = r.sourceTile
              ? (tilesFlat.find((t) => t.id === r.sourceTile)?.fields || [])
              : siblingFields.map((sf) => ({ key: sf.key, label: sf.label || sf.key }));
            const updateRule = (patch) => {
              const next = [...rules];
              next[rIdx] = { ...next[rIdx], ...patch };
              setRules(next);
            };
            const addNextWith = (logicOp) => {
              const next = [...rules];
              next.splice(rIdx + 1, 0, {
                logicOp,
                sourceTile: r.sourceTile || "",
                sourceField: "",
                operator: "=",
                value1: "",
                value2: "",
                resultMode: "constant",
                resultExpr: "",
              });
              setRules(next);
            };

            return (
              <div key={rIdx} style={{ border: "1px solid var(--rule)", borderRadius: 6, padding: 8, background: "var(--surf)", display: "grid", gap: 6 }}>
                <div className="row" style={{ gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <span className="pill sm">{rIdx === 0 ? "IF" : r.logicOp}</span>
                  <select
                    aria-label="تایل منبع شرط"
                    value={r.sourceTile || ""}
                    onChange={(e) => updateRule({ sourceTile: e.target.value, sourceField: "" })}
                  >
                    <option value="">فرم/درخواست جاری</option>
                    {tilesFlat.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                  </select>
                  <select
                    aria-label="فیلد شرط"
                    value={r.sourceField || ""}
                    onChange={(e) => updateRule({ sourceField: e.target.value })}
                  >
                    <option value="">— انتخاب فیلد (خالی = ELSE نهایی) —</option>
                    {tileFields.map((tf) => <option key={tf.key} value={tf.key}>{tf.label}</option>)}
                  </select>
                  <select
                    aria-label="عملگر مقایسه"
                    value={r.operator || "="}
                    onChange={(e) => updateRule({ operator: e.target.value })}
                  >
                    {CONDITIONAL_OPERATORS.map((op) => <option key={op.key} value={op.key}>{op.label}</option>)}
                  </select>
                  <input
                    value={r.value1 ?? ""}
                    onChange={(e) => updateRule({ value1: e.target.value })}
                    placeholder={r.operator === "between" ? "حد پایین" : "مقدار مقایسه"}
                    style={{ width: 110 }}
                  />
                  {r.operator === "between" && (
                    <input
                      value={r.value2 ?? ""}
                      onChange={(e) => updateRule({ value2: e.target.value })}
                      placeholder="حد بالا"
                      style={{ width: 110 }}
                    />
                  )}
                  <button
                    type="button"
                    className="btn ghost sm"
                    style={{ marginInlineStart: "auto" }}
                    onClick={() => setRules(rules.filter((_, i) => i !== rIdx))}
                  >حذف</button>
                </div>

                <div className="row" style={{ gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <label className="sm">نوع مقدار نتیجه:</label>
                  <select value={r.resultMode || "constant"} onChange={(e) => updateRule({ resultMode: e.target.value })}>
                    {RESULT_MODES.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
                  </select>
                  <input
                    style={{ flex: 1, minWidth: 220 }}
                    dir={r.resultMode === "formula" ? "ltr" : undefined}
                    value={r.resultExpr ?? ""}
                    onChange={(e) => updateRule({ resultExpr: e.target.value })}
                    placeholder={
                      r.resultMode === "formula"
                        ? "مثال: ({qty} * {rate}) + 100"
                        : r.resultMode === "concat"
                          ? "مثال: {code} & '-' & {title}"
                          : "مقدار ثابت نتیجه"
                    }
                  />
                  <span className="row" style={{ gap: 4 }}>
                    {LOGIC_OPERATORS.map((lo) => (
                      <button
                        key={lo.key}
                        type="button"
                        className="btn ghost sm"
                        onClick={() => addNextWith(lo.key)}
                      >
                        + {lo.key}
                      </button>
                    ))}
                  </span>
                </div>
              </div>
            );
          })}
          {!rules.length && <p className="sm muted">هنوز شرطی تعریف نشده است؛ با «+ افزودن ردیف شرط» شروع کنید.</p>}
        </div>
      )}
    </div>
  );
}
