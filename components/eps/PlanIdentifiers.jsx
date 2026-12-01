"use client";
import { useMemo, useRef, useState } from "react";
import { usePrefs } from "../../lib/client/prefs.mjs";
import FormDialog from "../ui/FormDialog";

const ROW_HEIGHT = 28;
const VIEW_HEIGHT = 252;
const OVERSCAN = 6;

function filterTree(nodes, query) {
  const q = query.trim().toLowerCase();
  if (!q) return nodes;
  const matchText = (item) => `${item.code || ""} ${item.activity_no || item.activityNo || ""} ${item.name || ""}`.toLowerCase().includes(q);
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

/** Build an index of activityId -> { activity, path: [{ code, name }, ...] } for breadcrumbs and current activity display. */
function indexActivities(nodes) {
  const map = new Map();
  const walk = (n, trail) => {
    const nextTrail = [...trail, { id: n.id, code: n.code, name: n.name }];
    for (const a of n.activities || []) {
      map.set(a.id, { activity: a, path: nextTrail });
    }
    for (const c of n.children || []) walk(c, nextTrail);
  };
  for (const r of nodes || []) walk(r, []);
  return map;
}

/** Flatten visible WBS + Activity rows for windowed virtualization. */
function flattenVisible(nodes, expanded, forceOpen) {
  const rows = [];
  const walk = (n, depth) => {
    const hasKids = (n.children?.length || 0) > 0 || (n.activities?.length || 0) > 0;
    const isOpen = forceOpen ? true : expanded.has(n.id);
    rows.push({ kind: "wbs", key: `w:${n.id}`, id: n.id, node: n, depth, hasKids, isOpen });
    if (isOpen && hasKids) {
      for (const c of n.children || []) walk(c, depth + 1);
      for (const a of n.activities || []) {
        rows.push({ kind: "act", key: `a:${a.id}`, id: a.id, act: a, depth: depth + 1 });
      }
    }
  };
  for (const r of nodes || []) walk(r, 0);
  return rows;
}

/**
 * Reusable PMS WBS/Activity tree selector with search, parent-path retention,
 * activity-only selection highlight, breadcrumb preview, and windowed virtualization.
 */
export function PmsActivitySelector({ roots = [], selectedActivityId = null, currentActivityId = null, onPick }) {
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(() => new Set(collectWbsIds(roots)));
  const [scrollTop, setScrollTop] = useState(0);
  const scrollerRef = useRef(null);

  const actIndex = useMemo(() => indexActivities(roots), [roots]);
  const filteredRoots = useMemo(() => filterTree(roots, query), [roots, query]);
  const forceOpen = query.trim().length > 0;
  const visibleRows = useMemo(
    () => flattenVisible(filteredRoots, expanded, forceOpen),
    [filteredRoots, expanded, forceOpen]
  );

  const toggle = (id) => setExpanded((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const totalHeight = visibleRows.length * ROW_HEIGHT;
  const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const endIdx = Math.min(visibleRows.length, Math.ceil((scrollTop + VIEW_HEIGHT) / ROW_HEIGHT) + OVERSCAN);
  const windowRows = visibleRows.slice(startIdx, endIdx);

  const selectedMeta = selectedActivityId ? actIndex.get(selectedActivityId) : null;
  const currentMeta = currentActivityId ? actIndex.get(currentActivityId) : null;

  return (
    <fieldset style={{ marginTop: 8 }} data-pms-activity-selector>
      <legend>ساختار درختی PMS (انتخاب فعالیت)</legend>
      {currentMeta && (
        <div className="sm muted" style={{ marginBottom: 4 }} data-current-activity>
          <span>فعالیت فعلی: </span>
          <b className="mono" dir="ltr">{currentMeta.activity.code}</b>
          {currentMeta.activity.activity_no ? <span className="mono" dir="ltr"> ({currentMeta.activity.activity_no})</span> : null}
          {" — "}{currentMeta.activity.name}
        </div>
      )}
      {selectedMeta && (
        <div className="sm" style={{ marginBottom: 6, padding: "4px 8px", borderRadius: 4, background: "var(--surface-2, rgba(128,128,128,0.08))" }} data-selected-path>
          <span className="muted">مسیر فعالیت انتخاب‌شده: </span>
          {selectedMeta.path.map((p, idx) => (
            <span key={p.id}>
              {idx > 0 && " › "}
              <span className="mono" dir="ltr">{p.code}</span> {p.name}
            </span>
          ))}
          {" › "}
          <b className="mono" dir="ltr">{selectedMeta.activity.code}</b>
          {selectedMeta.activity.activity_no ? <span className="mono" dir="ltr"> ({selectedMeta.activity.activity_no})</span> : null}
        </div>
      )}
      <div className="row" style={{ gap: 6, marginBottom: 6, alignItems: "center" }}>
        <input
          type="search"
          placeholder="جستجو در WBS، Sub-WBS، Activity Code، Activity ID یا نام فعالیت…"
          aria-label="جستجو در ساختار درختی PMS"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setScrollTop(0); if (scrollerRef.current) scrollerRef.current.scrollTop = 0; }}
          style={{ flex: 1 }}
        />
        <button type="button" className="btn ghost sm" onClick={() => setExpanded(new Set(collectWbsIds(roots)))}>باز کردن همه</button>
        <button type="button" className="btn ghost sm" onClick={() => setExpanded(new Set())}>بستن همه</button>
      </div>
      <div
        ref={scrollerRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        style={{ height: VIEW_HEIGHT, overflow: "auto", border: "1px solid var(--rule)", borderRadius: 4, position: "relative" }}
      >
        {visibleRows.length === 0 ? (
          <p className="sm muted" style={{ padding: 8 }}>موردی یافت نشد.</p>
        ) : (
          <div style={{ height: totalHeight, position: "relative" }}>
            {windowRows.map((row, idx) => {
              const top = (startIdx + idx) * ROW_HEIGHT;
              if (row.kind === "wbs") {
                return (
                  <div
                    key={row.key}
                    data-wbs-node={row.node.code}
                    style={{
                      position: "absolute", top, left: 0, right: 0, height: ROW_HEIGHT,
                      display: "flex", alignItems: "center", gap: 6,
                      paddingInlineStart: 6 + row.depth * 16, paddingInlineEnd: 8,
                      cursor: row.hasKids ? "pointer" : "default",
                      whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                    }}
                    onClick={() => row.hasKids && toggle(row.id)}
                  >
                    {row.hasKids ? (
                      <button
                        type="button"
                        className="btn ghost sm"
                        style={{ padding: "0 4px", minWidth: 20, height: 20 }}
                        aria-expanded={row.isOpen}
                        onClick={(e) => { e.stopPropagation(); toggle(row.id); }}
                      >
                        {row.isOpen ? "▾" : "▸"}
                      </button>
                    ) : <span style={{ display: "inline-block", width: 20 }} />}
                    <span className="mono sm muted" dir="ltr">{row.node.code}</span>
                    <span className="sm" style={{ fontWeight: 600 }}>{row.node.name}</span>
                  </div>
                );
              }
              const picked = selectedActivityId === row.act.id;
              return (
                <div
                  key={row.key}
                  style={{
                    position: "absolute", top, left: 0, right: 0, height: ROW_HEIGHT,
                    display: "flex", alignItems: "center",
                    paddingInlineStart: 26 + row.depth * 16, paddingInlineEnd: 8,
                    background: picked ? "var(--sel, rgba(37, 99, 235, 0.14))" : undefined,
                  }}
                >
                  <button
                    type="button"
                    data-pms-activity={row.act.code}
                    aria-pressed={picked}
                    className={`linkbtn sm${picked ? " on" : ""}`}
                    style={{
                      fontWeight: picked ? 700 : 400,
                      textAlign: "start",
                      width: "100%",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                    onClick={() => onPick?.(row.act)}
                  >
                    <span className="mono" dir="ltr">{row.act.code}</span>
                    {row.act.activity_no ? <span className="muted mono" dir="ltr"> ({row.act.activity_no})</span> : null}
                    {" — "}{row.act.name}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </fieldset>
  );
}

export default function PlanIdentifiers({ activity, planId, roots = [], save, onClose }) {
  const { t } = usePrefs();
  const initialActivityId = activity.activity_id || activity.id || null;
  const [draft, setDraft] = useState(() => ({
    targetActivityId: initialActivityId,
    code: activity.code || "",
    activityNo: activity.activity_no ?? activity.activityNo ?? "",
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    setBusy(true);
    setError("");
    try {
      const payload = {
        kind: "plan-identifiers",
        id: planId,
        code: draft.code,
        activityNo: draft.activityNo,
      };
      if (draft.targetActivityId && draft.targetActivityId !== initialActivityId) {
        payload.targetActivityId = draft.targetActivityId;
      }
      if (await save(payload)) onClose();
      else setError(t("ep.identifiers.error"));
    } finally { setBusy(false); }
  }

  return (
    <FormDialog
      mode="edit"
      title={t("ep.identifiers.title")}
      saveLabel="اعمال تغییر"
      subtitle={t("ep.identifiers.scope")}
      saving={busy}
      error={error}
      onSave={submit}
      onClose={() => { if (!busy) onClose(); }}
    >
      <label>
        Activity Code
        <input
          dir="ltr"
          value={draft.code}
          required
          onChange={(e) => setDraft({ ...draft, targetActivityId: initialActivityId, code: e.target.value })}
        />
      </label>
      <label>
        Activity ID (Activity NO)
        <input
          dir="ltr"
          value={draft.activityNo}
          onChange={(e) => setDraft({ ...draft, activityNo: e.target.value })}
        />
      </label>
      {roots.length > 0 && (
        <PmsActivitySelector
          roots={roots}
          currentActivityId={initialActivityId}
          selectedActivityId={draft.targetActivityId}
          onPick={(act) => setDraft({
            targetActivityId: act.id,
            code: act.code,
            activityNo: act.activity_no ?? "",
          })}
        />
      )}
    </FormDialog>
  );
}
