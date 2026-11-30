"use client";
import { useMemo, useState } from "react";
import { usePrefs } from "../../lib/client/prefs.mjs";
import FormDialog from "../ui/FormDialog";

function filterTree(nodes, query) {
  const q = query.trim().toLowerCase();
  if (!q) return nodes;
  const matchText = (item) => `${item.code || ""} ${item.activity_no || ""} ${item.name || ""}`.toLowerCase().includes(q);
  const walk = (n) => {
    const selfMatch = matchText(n);
    if (selfMatch) return n;
    const children = (n.children || []).map(walk).filter(Boolean);
    const activities = (n.activities || []).filter(matchText);
    if (!children.length && !activities.length) return null;
    return { ...n, children, activities };
  };
  return nodes.map(walk).filter(Boolean);
}

function collectWbsIds(nodes) {
  const ids = [];
  const walk = (n) => { ids.push(n.id); (n.children || []).forEach(walk); };
  nodes.forEach(walk);
  return ids;
}

export default function PlanIdentifiers({ activity, planId, roots = [], save, onClose }) {
  const { t } = usePrefs();
  const [draft, setDraft] = useState(() => ({ code: activity.code, activityNo: activity.activity_no ?? activity.activityNo ?? "" }));
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(() => new Set(collectWbsIds(roots)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const filteredRoots = useMemo(() => filterTree(roots, query), [roots, query]);

  async function submit() {
    setBusy(true);
    try {
      if (await save({ kind: "plan-identifiers", id: planId, ...draft })) onClose();
      else setError(t("ep.identifiers.error"));
    } finally { setBusy(false); }
  }

  const toggle = (id) => setExpanded((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  function renderNode(node, depth = 0) {
    const isOpen = query.trim() ? true : expanded.has(node.id);
    const hasKids = (node.children?.length || 0) > 0 || (node.activities?.length || 0) > 0;
    return <li key={node.id} style={{ listStyle: "none", paddingInlineStart: depth ? 16 : 0 }}>
      <div className="row" style={{ alignItems: "center", gap: 6, paddingBlock: 2 }}>
        {hasKids ? <button type="button" className="btn ghost sm" style={{ padding: "0 6px", minWidth: 24 }}
          aria-expanded={isOpen} onClick={() => toggle(node.id)}>{isOpen ? "▾" : "▸"}</button>
          : <span style={{ display: "inline-block", width: 24 }} />}
        <span className="mono sm" dir="ltr">{node.code}</span>
        <span className="sm">{node.name}</span>
      </div>
      {isOpen && hasKids && <ul style={{ margin: 0, padding: 0 }}>
        {(node.children || []).map((child) => renderNode(child, depth + 1))}
        {(node.activities || []).map((act) => {
          const picked = draft.code === act.code;
          return <li key={act.id} style={{ listStyle: "none", paddingInlineStart: 24 + (depth ? 16 : 0), paddingBlock: 2 }}>
            <button type="button" className={`linkbtn sm${picked ? " on" : ""}`}
              style={{ fontWeight: picked ? 700 : 400, textAlign: "start" }}
              onClick={() => setDraft((cur) => ({ ...cur, code: act.code }))}>
              <span className="mono" dir="ltr">{act.code}</span>
              {act.activity_no ? <span className="muted mono" dir="ltr"> ({act.activity_no})</span> : null}
              {" — "}{act.name}
            </button>
          </li>;
        })}
      </ul>}
    </li>;
  }

  return <FormDialog mode="edit" title={t("ep.identifiers.title")} saveLabel="اعمال تغییر"
    subtitle={t("ep.identifiers.scope")} saving={busy} error={error}
    onSave={submit} onClose={() => { if (!busy) onClose(); }}>
    <label>Activity Code <input dir="ltr" value={draft.code} required onChange={(e) => setDraft({ ...draft, code: e.target.value })} /></label>
    <label>Activity ID (Activity NO) <input dir="ltr" value={draft.activityNo} onChange={(e) => setDraft({ ...draft, activityNo: e.target.value })} /></label>
    {roots.length > 0 && <fieldset style={{ marginTop: 8 }}>
      <legend>ساختار درختی PMS (انتخاب Activity Code)</legend>
      <div className="row" style={{ gap: 6, marginBottom: 6, alignItems: "center" }}>
        <input type="search" placeholder="جستجو در کد WBS یا فعالیت…" aria-label="جستجو در ساختار درختی PMS"
          value={query} onChange={(e) => setQuery(e.target.value)} style={{ flex: 1 }} />
        <button type="button" className="btn ghost sm" onClick={() => setExpanded(new Set(collectWbsIds(roots)))}>باز کردن همه</button>
        <button type="button" className="btn ghost sm" onClick={() => setExpanded(new Set())}>بستن همه</button>
      </div>
      <div style={{ maxHeight: 240, overflow: "auto", border: "1px solid var(--rule)", borderRadius: 4, padding: 6 }}>
        {filteredRoots.length ? <ul style={{ margin: 0, padding: 0 }}>{filteredRoots.map((n) => renderNode(n))}</ul>
          : <p className="sm muted">موردی یافت نشد.</p>}
      </div>
    </fieldset>}
  </FormDialog>;
}
