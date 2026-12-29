"use client";
import { useMemo, useState } from "react";
import { useProjectData } from "../../lib/client/platform.mjs";
import { AttachmentFieldInput } from "../ui/FileAttachments";
import { evaluateConditionalRules } from "../../lib/forms/conditional-engine.mjs";

/**
 * Rich multi-column ComboBox / ListBox input supporting:
 *   - default_list (value + help column)
 *   - current_field (recorded values + sibling guide columns)
 *   - external_table (live rows from target tile + guide columns)
 */
function MultiColPicker({ f, value, onChange, projectId, contractId, history = [], siblingRows = [], id }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ds = f.dataSource || { mode: "default_list" };
  const isExt = ds.mode === "external_table" && ds.sourceTile;

  const { data: extData } = useProjectData(
    (pid) => (isExt
      ? `/api/forms/lookup?projectId=${pid}&tile=${encodeURIComponent(ds.sourceTile)}&valueField=${encodeURIComponent(ds.valueField || "")}&guideFields=${encodeURIComponent((ds.guideFields || []).join(","))}${contractId ? `&contractId=${contractId}` : ""}`
      : null),
    [isExt, ds.sourceTile, ds.valueField, (ds.guideFields || []).join(","), contractId],
  );

  const items = useMemo(() => {
    if (isExt) {
      return (extData?.items || []).map((it) => ({
        value: it.value,
        guides: (it.guides || []).map((g) => g.value),
      }));
    }
    if (ds.mode === "current_field") {
      const guideKeys = ds.guideFields || [];
      const seen = new Map();
      for (const row of siblingRows || []) {
        const v = String(row?.[f.key] ?? "").trim();
        if (!v || seen.has(v)) continue;
        seen.set(v, guideKeys.map((gk) => String(row?.[gk] ?? "")));
      }
      for (const h of history || []) {
        const v = String(h ?? "").trim();
        if (v && !seen.has(v)) seen.set(v, guideKeys.map(() => ""));
      }
      return [...seen.entries()].map(([v, guides]) => ({ value: v, guides }));
    }
    const defItems = Array.isArray(ds.defaultItems) && ds.defaultItems.length
      ? ds.defaultItems
      : (f.options || []).map((o) => ({ value: String(o), help: "" }));
    const merged = new Map(defItems.map((it) => [it.value, [it.help || ""]]));
    for (const h of history || []) {
      const v = String(h ?? "").trim();
      if (v && !merged.has(v)) merged.set(v, [""]);
    }
    return [...merged.entries()].map(([v, guides]) => ({ value: v, guides }));
  }, [isExt, extData, ds, f.key, f.options, history, siblingRows]);

  const q = query.trim().toLowerCase();
  const visible = useMemo(
    () => items.filter((it) => !q || it.value.toLowerCase().includes(q) || it.guides.some((g) => g.toLowerCase().includes(q))),
    [items, q],
  );

  const isCombo = f.type === "combobox";
  const hasGuides = items.some((it) => it.guides.some(Boolean));

  if (!hasGuides && !isExt) {
    if (isCombo) {
      const dlId = `${id}-dl`;
      return (
        <>
          <input id={id} list={dlId} required={!!f.required} value={value ?? ""} onChange={(e) => onChange(e.target.value)} placeholder="انتخاب یا تایپ…" />
          <datalist id={dlId}>{items.map((it) => <option key={it.value} value={it.value} />)}</datalist>
        </>
      );
    }
    return (
      <select id={id} required={!!f.required} value={value ?? ""} onChange={(e) => onChange(e.target.value)}>
        <option value="">— انتخاب —</option>
        {items.map((it) => <option key={it.value} value={it.value}>{it.value}</option>)}
      </select>
    );
  }

  return (
    <div style={{ position: "relative" }}>
      <div className="row" style={{ gap: 4 }}>
        <input
          id={id}
          readOnly={!isCombo}
          required={!!f.required}
          value={value ?? ""}
          placeholder={isCombo ? "تایپ یا انتخاب…" : "انتخاب از لیست…"}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            if (isCombo) {
              onChange(e.target.value);
              setQuery(e.target.value);
              setOpen(true);
            }
          }}
          style={{ flex: 1 }}
        />
        <button type="button" className="btn ghost sm" onClick={() => setOpen((o) => !o)} aria-label="باز کردن لیست">▾</button>
      </div>
      {open && (
        <div
          className="card"
          style={{
            position: "absolute", top: "100%", insetInlineStart: 0, zIndex: 70,
            minWidth: 300, maxWidth: 520, maxHeight: 240, overflowY: "auto", padding: 6,
            boxShadow: "0 8px 24px rgba(0,0,0,.22)",
          }}
        >
          <div className="row" style={{ gap: 4, marginBottom: 4 }}>
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="جستجو در ستون‌ها…"
              style={{ flex: 1, fontSize: 12 }}
            />
            <button type="button" className="btn ghost sm" onClick={() => setOpen(false)}>✕</button>
          </div>
          {visible.length === 0 ? (
            <div className="sm muted" style={{ padding: 6 }}>موردی یافت نشد.</div>
          ) : (
            <table className="dtable" style={{ fontSize: 12 }}>
              <tbody>
                {visible.slice(0, 80).map((it) => (
                  <tr
                    key={it.value}
                    style={{ cursor: "pointer", background: value === it.value ? "var(--cy-soft)" : undefined }}
                    onClick={() => { onChange(it.value); setOpen(false); setQuery(""); }}
                  >
                    <td><strong>{it.value}</strong></td>
                    {it.guides.map((g, gi) => <td key={gi} className="muted">{g || "—"}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Unified input renderer for all field types in workflow requests, custom forms, and subforms.
 */
export default function RichFieldInput({
  f,
  value,
  onChange,
  projectId,
  contractId = null,
  history = [],
  siblingRows = [],
  contextValues = {},
  idPrefix = "rf",
  onUploadFile,
  fileUrl,
}) {
  const id = `${idPrefix}-${f.key}`;

  if (f.type === "attachment") {
    return <AttachmentFieldInput value={Array.isArray(value) ? value : []} onChange={onChange} onUploadFile={onUploadFile} fileUrl={fileUrl} />;
  }

  if (f.type === "conditional") {
    const computed = evaluateConditionalRules(f.conditionalRules || [], { fields: contextValues, ...contextValues });
    return (
      <input
        id={id}
        readOnly
        value={computed === "" || computed === null || computed === undefined ? "—" : String(computed)}
        style={{ background: "var(--bg-soft, rgba(128,128,128,.08))", fontWeight: 600 }}
        title="محاسبه‌شده به‌صورت خودکار بر اساس قوانین فیلد شرطی"
      />
    );
  }

  if (f.autoNumberCode) {
    return (
      <input
        id={id}
        dir="ltr"
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value)}
        placeholder={`شماره‌گذاری خودکار (${f.autoNumberCode})`}
      />
    );
  }

  if (["select", "listbox", "combobox"].includes(f.type)) {
    return (
      <MultiColPicker
        f={f}
        value={value}
        onChange={onChange}
        projectId={projectId}
        contractId={contractId}
        history={history}
        siblingRows={siblingRows}
        id={id}
      />
    );
  }

  if (f.type === "check") {
    return <input id={id} type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} />;
  }

  if (f.type === "long_text") {
    return (
      <textarea
        id={id}
        rows={2}
        required={!!f.required}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value)}
        style={{ width: "100%", resize: "both", minWidth: 160 }}
      />
    );
  }

  if (f.type === "decimal") {
    return (
      <input
        id={id}
        type="number"
        step={f.decimals ? String(1 / Math.pow(10, Math.min(6, f.decimals))) : "0.01"}
        dir="ltr"
        inputMode="decimal"
        required={!!f.required}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }

  return (
    <input
      id={id}
      type={f.type === "date" ? "date" : "text"}
      dir={f.type === "number" || f.type === "date" ? "ltr" : undefined}
      inputMode={f.type === "number" ? "numeric" : undefined}
      required={!!f.required}
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
