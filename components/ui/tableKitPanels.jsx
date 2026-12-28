"use client";
import { useEffect, useMemo, useState } from "react";
import { Icon } from "./Icon";

/**
 * Modular smart UI panels for TableKit:
 *  - ChipsBar: interactive active search/filter/sort/group/hidden-column chips
 *  - StatsBar: automatic numeric column analytics for picked or visible rows
 *  - PagerBar: full range + first/prev/numbered/next/last + page-size bar
 *  - ExportPop: Excel, CSV, JSON, Copy TSV, Copy Markdown, Print Table
 *  - ViewsPop: saved local view presets per table
 *  - InspectorDrawer: slide-over row inspector with field search, copy & row nav
 */

export function ChipsBar({
  t, num, q, setQ, col, val, setCol, setVal, heads, filters, setFilters,
  lay, setLay, collapsed, setCollapsed, onExpandAll, onCollapseAll, onClearAll, onOpenCols,
}) {
  const byKey = useMemo(() => new Map(heads.map((h) => [h.key, h])), [heads]);
  const chips = [];

  if (q) {
    chips.push({
      id: "q",
      tone: "cy",
      label: t("tk.searchChip", { q: q.length > 24 ? `${q.slice(0, 24)}…` : q }),
      onRemove: () => setQ(""),
    });
  }
  if (col !== "" && val !== "") {
    const h = heads[Number(col)];
    chips.push({
      id: "quick",
      tone: "cy",
      label: `${h?.label || t("tk.filter")}: ${val.length > 24 ? `${val.slice(0, 24)}…` : val}`,
      onRemove: () => { setCol(""); setVal(""); },
    });
  }
  for (const [k, f] of Object.entries(filters || {})) {
    if (!f || (f.vals === undefined && !f.text && !f.from && !f.to)) continue;
    const h = byKey.get(k);
    const parts = [];
    if (f.text) parts.push(`“${f.text}”`);
    if (f.from || f.to) parts.push(`${f.from || "…"}–${f.to || "…"}`);
    if (f.vals) parts.push(num(f.vals.length));
    chips.push({
      id: `f:${k}`,
      tone: "cy",
      label: `${t("tk.filterChip", { col: h?.label || k })}${parts.length ? ` (${parts.join(" · ")})` : ""}`,
      onRemove: () => setFilters((all) => { const next = { ...all }; delete next[k]; return next; }),
    });
  }
  for (const s of lay.sort || []) {
    const h = byKey.get(s.k);
    chips.push({
      id: `s:${s.k}`,
      tone: "neutral",
      label: `${t("tk.sortChip", { col: h?.label || s.k })} ${s.dir === 1 ? "↑" : "↓"}`,
      onRemove: () => setLay((l) => ({ ...l, sort: (l.sort || []).filter((x) => x.k !== s.k) })),
    });
  }
  if (lay.group) {
    const h = byKey.get(lay.group);
    chips.push({
      id: "grp",
      tone: "ok",
      label: t("tk.groupChip", { col: h?.label || lay.group }),
      onRemove: () => { setCollapsed(new Set()); setLay((l) => ({ ...l, group: null })); },
    });
  }
  const hiddenN = (lay.hidden || []).filter((k) => byKey.has(k)).length;

  if (!chips.length && !hiddenN) return null;

  return (
    <div className="tk-chips no-print" role="region" aria-label={t("tk.filtered")}>
      {chips.map((c) => (
        <span key={c.id} className={`tk-chip tk-chip-${c.tone}`}>
          <span>{c.label}</span>
          <button type="button" aria-label={t("tk.clear")} onClick={c.onRemove}>
            <Icon name="x" size={12} />
          </button>
        </span>
      ))}
      {hiddenN > 0 && (
        <button type="button" className="tk-chip tk-chip-muted" onClick={onOpenCols}>
          <Icon name="columns" size={12} />
          <span>{t("tk.hiddenCount", { n: num(hiddenN) })}</span>
        </button>
      )}
      {lay.group && (
        <span className="tk-chip-grp-btns">
          <button type="button" className="tk-chip-act" onClick={onExpandAll}>{t("tk.expandAll")}</button>
          <button type="button" className="tk-chip-act" onClick={onCollapseAll}>{t("tk.collapseAll")}</button>
        </span>
      )}
      {chips.length > 1 && (
        <button type="button" className="tk-chip-clear" onClick={onClearAll}>
          <Icon name="rotateCcw" size={12} />
          <span>{t("tk.clear")}</span>
        </button>
      )}
    </div>
  );
}

export function StatsBar({ t, num, stats, pickedCount, shownCount, aggs, onToggleFooterAgg, onClose }) {
  return (
    <div className="tk-stats no-print" role="region" aria-label={t("tk.statsTitle")}>
      <div className="tk-stats-head">
        <span className="tk-stats-title">
          <Icon name="sigma" size={14} />
          <b>{pickedCount >= 2 ? t("tk.statsPicked", { n: num(pickedCount) }) : t("tk.statsShown", { n: num(shownCount) })}</b>
        </span>
        <button type="button" className="tk-icon-x" aria-label={t("common.close")} onClick={onClose}>
          <Icon name="x" size={14} />
        </button>
      </div>
      {!stats.length ? (
        <p className="tk-stats-empty">{t("tk.statsNone")}</p>
      ) : (
        <div className="tk-stats-grid">
          {stats.map((s) => {
            const pinned = aggs?.[s.key] && aggs[s.key] !== "none";
            return (
              <div key={s.key} className="tk-stat-card">
                <div className="tk-stat-top">
                  <span className="tk-stat-col" title={s.label}>{s.label}</span>
                  <button
                    type="button"
                    className={`tk-stat-pin${pinned ? " on" : ""}`}
                    title={t("tk.pinFooter")}
                    onClick={() => onToggleFooterAgg(s.key, pinned ? "none" : "sum")}
                  >
                    <Icon name="pin" size={11} />
                  </button>
                </div>
                <div className="tk-stat-sum">{num(Math.round(s.sum * 100) / 100, { maximumFractionDigits: 2 })}</div>
                <div className="tk-stat-meta">
                  <span>{t("tk.agg.avg")}: <b>{num(Math.round(s.avg * 100) / 100, { maximumFractionDigits: 2 })}</b></span>
                  <span>{t("tk.agg.min")}: <b>{num(Math.round(s.min * 100) / 100, { maximumFractionDigits: 2 })}</b></span>
                  <span>{t("tk.agg.max")}: <b>{num(Math.round(s.max * 100) / 100, { maximumFractionDigits: 2 })}</b></span>
                  <span>{t("tk.agg.count")}: <b>{num(s.count)}</b></span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function PagerBar({ t, num, meta, size, onSize, onPage }) {
  if (meta.total <= 25 && !size) return null;
  const pageSize = size || meta.shown;
  const from = meta.shown === 0 ? 0 : meta.pg * pageSize + 1;
  const to = meta.shown === 0 ? 0 : Math.min(meta.shown, (meta.pg + 1) * pageSize);

  // Build compact numbered page list with ellipsis
  const pageNums = [];
  if (meta.pages > 1) {
    const p = meta.pg, last = meta.pages - 1;
    const set = new Set([0, last, p - 1, p, p + 1].filter((x) => x >= 0 && x <= last));
    const sorted = [...set].sort((a, b) => a - b);
    for (let i = 0; i < sorted.length; i++) {
      if (i > 0 && sorted[i] - sorted[i - 1] > 1) pageNums.push("…");
      pageNums.push(sorted[i]);
    }
  }

  return (
    <div className="tk-pager no-print">
      <div className="tk-pager-info">
        <span>{t("tk.range", { from: num(from), to: num(to), total: num(meta.shown) })}</span>
        <select aria-label={t("tk.perPage")} value={size || 0} onChange={(e) => onSize(Number(e.target.value))}>
          {[0, 25, 50, 100, 250].map((n) => (
            <option key={n} value={n}>{t("tk.perPage")}: {n ? num(n) : t("tk.allRows")}</option>
          ))}
        </select>
      </div>
      {meta.pages > 1 && (
        <div className="tk-pager-nav">
          <button type="button" title={t("tk.first")} aria-label={t("tk.first")} disabled={meta.pg === 0} onClick={() => onPage(0)}>
            <Icon name="chevronsStart" size={14} className="icon-directional" />
          </button>
          <button type="button" title={t("tk.prev")} aria-label={t("tk.prev")} disabled={meta.pg === 0} onClick={() => onPage(meta.pg - 1)}>
            <Icon name="chevronStart" size={14} className="icon-directional" />
          </button>
          {pageNums.map((item, idx) => item === "…" ? (
            <span key={`e-${idx}`} className="tk-pager-dots">…</span>
          ) : (
            <button
              key={item}
              type="button"
              className={item === meta.pg ? "on" : ""}
              aria-current={item === meta.pg ? "page" : undefined}
              onClick={() => onPage(item)}
            >
              {num(item + 1)}
            </button>
          ))}
          <button type="button" title={t("tk.next")} aria-label={t("tk.next")} disabled={meta.pg >= meta.pages - 1} onClick={() => onPage(meta.pg + 1)}>
            <Icon name="chevronEnd" size={14} className="icon-directional" />
          </button>
          <button type="button" title={t("tk.last")} aria-label={t("tk.last")} disabled={meta.pg >= meta.pages - 1} onClick={() => onPage(meta.pages - 1)}>
            <Icon name="chevronsEnd" size={14} className="icon-directional" />
          </button>
        </div>
      )}
    </div>
  );
}

export function ExportPop({ Pop, rect, dir, t, onClose, onXlsx, onCsv, onJson, onCopyTsv, onCopyMd, onPrint }) {
  const [copied, setCopied] = useState("");
  const runCopy = (kind, fn) => {
    fn();
    setCopied(kind);
    setTimeout(() => { setCopied(""); onClose(); }, 650);
  };
  return (
    <Pop rect={rect} dir={dir} width={236} onClose={onClose} label={t("tk.export")}>
      <div className="tk-pop-h">{t("tk.export")}</div>
      <div className="tk-menu-list">
        <button type="button" onClick={() => { onXlsx(); onClose(); }}>
          <Icon name="download" size={14} /><span>{t("tk.exportXlsx")}</span>
        </button>
        <button type="button" onClick={() => { onCsv(); onClose(); }}>
          <Icon name="download" size={14} /><span>{t("tk.exportCsv")}</span>
        </button>
        <button type="button" onClick={() => { onJson(); onClose(); }}>
          <Icon name="download" size={14} /><span>{t("tk.exportJson")}</span>
        </button>
        <div className="tk-menu-sep" />
        <button type="button" onClick={() => runCopy("tsv", onCopyTsv)}>
          <Icon name={copied === "tsv" ? "check" : "copy"} size={14} />
          <span>{copied === "tsv" ? t("tk.copied") : t("tk.exportTsv")}</span>
        </button>
        <button type="button" onClick={() => runCopy("md", onCopyMd)}>
          <Icon name={copied === "md" ? "check" : "copy"} size={14} />
          <span>{copied === "md" ? t("tk.copied") : t("tk.exportMd")}</span>
        </button>
        <div className="tk-menu-sep" />
        <button type="button" onClick={() => { onClose(); setTimeout(onPrint, 60); }}>
          <Icon name="printer" size={14} /><span>{t("tk.print")}</span>
        </button>
      </div>
    </Pop>
  );
}

export function ViewsPop({ Pop, rect, dir, t, views, onClose, onSave, onApply, onDelete }) {
  const [label, setLabel] = useState("");
  const submit = (e) => {
    e.preventDefault();
    const clean = label.trim();
    if (!clean) return;
    onSave(clean);
    setLabel("");
  };
  return (
    <Pop rect={rect} dir={dir} width={290} onClose={onClose} label={t("tk.views")}>
      <div className="tk-pop-h">{t("tk.views")}</div>
      <form className="tk-pop-row" onSubmit={submit}>
        <input
          type="text"
          value={label}
          placeholder={t("tk.viewName")}
          aria-label={t("tk.viewName")}
          onChange={(e) => setLabel(e.target.value)}
        />
        <button type="submit" className="on" disabled={!label.trim()}>{t("tk.saveView")}</button>
      </form>
      {!views.length ? (
        <p className="tk-pop-hint">{t("tk.noViews")}</p>
      ) : (
        <ul className="tk-views-list">
          {views.map((v) => (
            <li key={v.id}>
              <button type="button" className="tk-view-pick" onClick={() => { onApply(v); onClose(); }}>
                <Icon name="bookmark" size={13} />
                <span>{v.name}</span>
              </button>
              <button type="button" className="tk-view-del" title={t("tk.deleteView")} aria-label={t("tk.deleteView")} onClick={() => onDelete(v.id)}>
                <Icon name="trash" size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Pop>
  );
}

export function InspectorDrawer({
  t, num, title, cells, rowIndex, totalRows, onPrev, onNext,
  canEditAction, onEditAction, editLabel, canDeleteAction, onDeleteAction, deleteLabel,
  extra, onClose,
}) {
  const [q, setQ] = useState("");
  const [copiedIdx, setCopiedIdx] = useState(-1);
  const [copiedJson, setCopiedJson] = useState(false);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
      if (e.target.closest("input, textarea, select")) return;
      if (e.key === "ArrowUp" && onPrev) { e.preventDefault(); onPrev(); }
      if (e.key === "ArrowDown" && onNext) { e.preventDefault(); onNext(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onPrev, onNext]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return cells;
    return cells.filter(([h, v]) => String(h).toLowerCase().includes(needle) || String(v).toLowerCase().includes(needle));
  }, [cells, q]);

  const copyText = (text, idx) => {
    try { navigator.clipboard?.writeText(String(text)); } catch {}
    setCopiedIdx(idx);
    setTimeout(() => setCopiedIdx(-1), 900);
  };
  const copyJson = () => {
    const obj = Object.fromEntries(cells.map(([h, v], i) => [h || `#${i + 1}`, v]));
    try { navigator.clipboard?.writeText(JSON.stringify(obj, null, 2)); } catch {}
    setCopiedJson(true);
    setTimeout(() => setCopiedJson(false), 900);
  };

  return (
    <div className="tk-drawer-scrim" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="tk-drawer" role="dialog" aria-modal="true" aria-label={title}>
        <header className="tk-drawer-head">
          <div className="tk-drawer-title">
            <b><bdi dir="auto">{title}</bdi></b>
            {rowIndex >= 0 && (
              <span className="muted sm">{t("tk.rowIndex", { i: num(rowIndex + 1), n: num(totalRows) })}</span>
            )}
          </div>
          <div className="tk-drawer-nav">
            {onPrev && (
              <button type="button" title={t("tk.prev")} aria-label={t("tk.prev")} onClick={onPrev}>
                <Icon name="chevronUp" size={14} />
              </button>
            )}
            {onNext && (
              <button type="button" title={t("tk.next")} aria-label={t("tk.next")} onClick={onNext}>
                <Icon name="chevronDown" size={14} />
              </button>
            )}
            <button type="button" autoFocus aria-label={t("common.close")} onClick={onClose}>
              <Icon name="x" size={15} />
            </button>
          </div>
        </header>

        <div className="tk-drawer-tools">
          <div className="tk-drawer-search">
            <Icon name="search" size={14} />
            <input
              type="search"
              value={q}
              placeholder={t("tk.inspectorSearch")}
              aria-label={t("tk.inspectorSearch")}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <button type="button" className="tk-drawer-btn" onClick={copyJson}>
            <Icon name={copiedJson ? "check" : "copy"} size={13} />
            <span>{copiedJson ? t("tk.copied") : t("tk.copyJson")}</span>
          </button>
          {canEditAction && (
            <button type="button" className="tk-drawer-btn" onClick={onEditAction}>
              <Icon name="edit" size={13} /><span>{editLabel}</span>
            </button>
          )}
          {canDeleteAction && (
            <button type="button" className="tk-drawer-btn danger" onClick={onDeleteAction}>
              <Icon name="trash" size={13} /><span>{deleteLabel}</span>
            </button>
          )}
        </div>

        <div className="tk-drawer-body">
          <dl className="tk-drawer-dl">
            {filtered.map(([h, v], i) => (
              <div key={`${h}-${i}`} className="tk-drawer-field">
                <dt>{h || "—"}</dt>
                <dd>
                  <span>{v ? <bdi dir="auto">{v}</bdi> : <span className="muted">—</span>}</span>
                  {v && (
                    <button
                      type="button"
                      className="tk-copy-mini"
                      title={t("tk.copyVal")}
                      aria-label={t("tk.copyVal")}
                      onClick={() => copyText(v, i)}
                    >
                      <Icon name={copiedIdx === i ? "check" : "copy"} size={12} />
                    </button>
                  )}
                </dd>
              </div>
            ))}
          </dl>
          {extra && <div className="tk-extra">{extra}</div>}
        </div>
      </aside>
    </div>
  );
}
