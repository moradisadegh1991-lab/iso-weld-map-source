"use client";
import { useEffect, useRef, useState } from "react";
import { usePrefs } from "../../lib/client/prefs.mjs";

/**
 * Horizontal tiles: a row of tile headers; clicking one shows its content below.
 * Every panel stays mounted (hidden when inactive) so unsaved edits survive
 * switching tiles. Optional drag-and-drop (and Alt+Shift+Arrow) reorder.
 * tiles: [{ key, title, badge?, attrs?, content }]
 */
export default function TileTabs({ name, tiles, storageKey, reorderable = false, onReorder, ariaLabel, reorderHint, className = "" }) {
  const { num } = usePrefs();
  const list = (tiles || []).filter(Boolean);
  const [active, setActive] = useState(null);
  const [over, setOver] = useState(null);
  const dragging = useRef(null);
  const tabRefs = useRef({});
  useEffect(() => {
    if (!storageKey) return;
    try { const saved = localStorage.getItem(storageKey); if (saved) setActive(saved); } catch { /* ignore */ }
  }, [storageKey]);
  const current = list.some((t) => t.key === active) ? active : (list[0]?.key ?? null);
  const select = (key) => {
    setActive(key);
    if (storageKey) { try { localStorage.setItem(storageKey, key); } catch { /* ignore */ } }
  };
  const onKeyDown = (e, idx) => {
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const fwd = rtl ? "ArrowLeft" : "ArrowRight";
    const back = rtl ? "ArrowRight" : "ArrowLeft";
    if (![fwd, back, "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    let next = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : idx + (e.key === fwd ? 1 : -1);
    next = Math.max(0, Math.min(list.length - 1, next));
    if (next === idx) return;
    if (reorderable && onReorder && e.altKey && e.shiftKey && (e.key === fwd || e.key === back)) {
      const k = list[idx].key;
      onReorder(k, list[next].key);
      requestAnimationFrame(() => tabRefs.current[k]?.focus());
      return;
    }
    select(list[next].key);
    tabRefs.current[list[next].key]?.focus();
  };
  const id = (part, key) => `tt-${name}-${part}-${String(key).replace(/[^A-Za-z0-9_-]/g, "_")}`;
  if (!list.length) return null;
  return (
    <div className={`tiletabs ${className}`.trim()} data-tiletabs={name}>
      <div className="tiletabs-strip" role="tablist" aria-label={ariaLabel}>
        {list.map((t, i) => {
          const on = t.key === current;
          return (
            <button key={t.key} ref={(el) => { tabRefs.current[t.key] = el; }} type="button" role="tab"
              id={id("tab", t.key)} aria-controls={id("panel", t.key)} aria-selected={on} tabIndex={on ? 0 : -1}
              className={`tiletab${on ? " on" : ""}${over === t.key ? " drag-over" : ""}`} data-tile={t.key}
              title={reorderable ? reorderHint : undefined}
              draggable={reorderable || undefined}
              onClick={() => select(t.key)}
              onKeyDown={(e) => onKeyDown(e, i)}
              onDragStart={reorderable ? (e) => { dragging.current = t.key; e.dataTransfer.setData("text/plain", t.key); e.dataTransfer.effectAllowed = "move"; } : undefined}
              onDragOver={reorderable ? (e) => { if (dragging.current && dragging.current !== t.key) { e.preventDefault(); if (over !== t.key) setOver(t.key); } } : undefined}
              onDragLeave={reorderable ? () => setOver((cur) => (cur === t.key ? null : cur)) : undefined}
              onDrop={reorderable ? (e) => { const src = dragging.current; if (!src) return; e.preventDefault(); dragging.current = null; setOver(null); onReorder?.(src, t.key); } : undefined}
              onDragEnd={reorderable ? () => { dragging.current = null; setOver(null); } : undefined}>
              {reorderable && <span className="tiletab-grip" aria-hidden="true" />}
              <span className="tiletab-title">{t.title}</span>
              {t.badge !== undefined && t.badge !== null && <span className="tiletab-badge">{typeof t.badge === "number" ? num(t.badge) : t.badge}</span>}
            </button>
          );
        })}
      </div>
      {list.map((t) => (
        <section key={t.key} role="tabpanel" id={id("panel", t.key)} aria-labelledby={id("tab", t.key)}
          hidden={t.key !== current} className="card tiletabs-panel" data-tile-panel={t.key} {...(t.attrs || {})}>
          {t.content}
        </section>
      ))}
    </div>
  );
}
