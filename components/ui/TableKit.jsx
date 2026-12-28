"use client";
import { rowNavigation } from "../../lib/client/row-navigation.mjs";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useConfirm } from "./ConfirmDialog";
import { createPortal } from "react-dom";
import { usePrefs } from "../../lib/client/prefs.mjs";
import { usePlatformMaybe } from "../../lib/client/platform.mjs";
import { useFloat, FloatBox, rowEdgeHover, rowEdgeDown } from "./float";
import { useCustomColumns, CustomColumns, showCustom } from "./customColumns";
import { Icon } from "./Icon";
import { ChipsBar, StatsBar, PagerBar, ExportPop, ViewsPop, InspectorDrawer } from "./tableKitPanels";

/**
 * Search, filter, sort, export — and three ways to look at any table on the
 * platform: the page's own table, a data grid, or cards.
 *
 *   <TableKit name="punch"><table className="dtable">…</table></TableKit>
 *
 * It works on the rendered rows rather than on the page's data, so every
 * table gets it without each page re-plumbing its state — and a page keeps
 * rendering its rows exactly as before.
 *
 * Rows are grouped: a row whose only cell spans columns (an "action" panel
 * opened under a row) belongs to the row above it, and is shown, hidden and
 * moved with it.
 *
 * Filtering hides rows with the `hidden` attribute, which React never
 * writes. Sorting moves rows, which React does not expect: so the order
 * React believes in is tracked from the mutation records (each insertion
 * names the node it went before), restored before React's next change is
 * read, and the sort applied again after. React never sees an order it did
 * not make at the moment it makes a change.
 *
 * Searching ignores the Arabic/Persian letter variants (ي/ی, ك/ک), the
 * zero-width non-joiner and Persian digits, so «۱۲۰۳» finds «1203».
 *
 * The views (the person's default is a setting; each table remembers its
 * own, per browser, under `epc.tk.<name>`):
 *
 *   table  the page's table as designed: search, filter, sort (Shift+click
 *          for several columns), export.
 *   grid   a data grid. Columns are hidden, pinned, moved (drag a heading)
 *          and resized (drag its edge) without touching the cells React
 *          owns: the table becomes a CSS grid whose rows are subgrids, and
 *          each column's place, width and visibility is a rule in a style
 *          sheet scoped to this table. Each heading's menu (⋮, or a right
 *          click) sorts, filters by value, text or range, totals (sum,
 *          average, min, max, count), pins, hides and groups. Groups are
 *          rows this kit adds and folds; totals are a footer it adds;
 *          pages hide the rest with `data-tk-off`.
 *   cards  one card per row, each value beside its column's heading, with
 *          the same columns, groups, totals and pages as the grid.
 *
 * Row actions. A click on a row selects it (clicks on its own buttons,
 * links and fields do not); the bar then offers:
 *   - «مشاهده» on every table: the row as a card, each column's heading
 *     beside its value (`view(key)` may add more below);
 *   - «ویرایش» when the page passes `onEdit(key)`;
 *   - «حذف» when the page passes `onDelete(key)`, asked for confirmation
 *     first.
 * The key is the row's `data-key`. `canEdit(key)` / `canDelete(key)` return
 * true or the reason the action is not open for that row — a signed or
 * evidence record is revised or revoked, never deleted, and the disabled
 * button says so rather than disappearing.
 *
 * Several rows (owner's requirements 2026-10-18, items 4, 7, 15). Every row
 * has a box at the start of its first cell (and the heading one for all the
 * rows shown); Ctrl- or Shift-click picks too. The picked rows are copied
 * (tab-separated, as Excel pastes), cut or deleted together — cut and delete
 * when the page passes `onDelete`, paste when it passes `onPaste(rows)` — or,
 * when it adds rows (`rowEdit.onAdd`), as new rows (see `pasteAsNew`). A
 * right click on a row opens the same actions for it.
 *
 * Columns the project adds (owner's requirements 2026-10-22, item 7;
 * lib/db/repos/custom-fields.mjs): every table whose rows carry a
 * `data-key` can take more columns — a heading and a type (text, number,
 * date, yes/no, a list) — defined by the project's admin under «+ ستون»,
 * seen by every member. They are cells this kit adds at the end of each row
 * (kept last whatever React renders), so they sort, filter, export and show
 * in the grid and the cards like the page's own; a click on one opens it for
 * its value, saved on Enter or on leaving it.
 *
 * Editing a row in place, when the page passes `rowEdit`:
 *   { fields: [{ col: heading text, name, type: text|number|date|select, options: [[value, label]] }],
 *     value(key) → { name: value }, onSave(key, values) → truthy, onAdd(values) → truthy (optional) }
 * A click on a row opens it for editing where it stands — framed and written
 * in blue, its editable cells as fields, with save, cancel and delete; no
 * dialog opens. Leaving it changed asks whether to save or discard. With
 * `onAdd`, a «+» under the last row opens a new row the same way.
 */
export default function TableKit({ children, name = "table", min = 1, onEdit, onDelete, canEdit, canDelete, checkDelete, view, editLabel, deleteLabel, onPaste, rowEdit, onRowNavigate }) {
  const { t, num, prefs, dir } = usePrefs();
  editLabel = editLabel || t("tk.edit");
  deleteLabel = deleteLabel || t("tk.delete");
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const rootRef = useRef(null);
  const box = useRef(null);
  const st = useRef({ orig: [], tbody: null, observer: null, grp: new Map(), foot: null, groupKeys: [] });
  const [lay, setLay, resetLay] = useLayout(name);
  const { views, saveView, deleteView } = useSavedViews(name);
  const mode = lay.mode || prefs.grid || "table";
  const density = lay.density || prefs.density || "comfortable";
  const rich = mode !== "table";
  const [q, setQ] = useState("");
  const [col, setCol] = useState("");
  const [val, setVal] = useState("");
  const [filters, setFilters] = useState({});            // column key → { vals?, text?, from?, to? }
  const [collapsed, setCollapsed] = useState(() => new Set());
  const [page, setPage] = useState(0);
  const [meta, setMeta] = useState({ heads: [], total: 0, shown: 0, values: [], pages: 1, pg: 0 });
  const [pinOff, setPinOff] = useState({});
  const [live, setLive] = useState(null);                 // a column being resized: { key, w }
  const [menu, setMenu] = useState(null);                 // a column's menu: { key, rect }
  const [chooser, setChooser] = useState(null);           // the columns panel: { rect }
  const [exportPop, setExportPop] = useState(null);       // export & print popover: { rect }
  const [viewsPop, setViewsPop] = useState(null);         // saved views popover: { rect }
  const [statsOpen, setStatsOpen] = useState(false);      // quick numeric analytics bar
  const [statsTick, setStatsTick] = useState(0);
  const [full, setFull] = useState(false);                // fullscreen focus workspace
  const [sel, setSel] = useState(null);                   // { row, key } — the selected main row
  const [confirm, confirmation] = useConfirm();
  const confirmAction = (title) => confirm({ title, badge: "", confirmLabel: t("tk.yes"), cancelLabel: t("common.cancel") });
  const [dialog, setDialog] = useState(null);             // "view" | "delete"
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [probe, setProbe] = useState(null);               // null | "…" | true | "why not"
  const [picks, setPicks] = useState(0);                  // how many rows are picked (the rows: st.current.picks)
  const [rowMenu, setRowMenu] = useState(null);           // a row's right-click menu: { x, y, row }
  const [clip, setClip] = useState(null);                 // rows copied or cut: [[cell…]…]
  const [ed, setEd] = useState(null);                     // a row open for editing: { row|null (new), key, values, orig, tr }
  const [leave, setLeave] = useState(null);               // leaving a changed row: { next }
  const platform = usePlatformMaybe();
  const { custom, reload: loadCustom, saveValue } = useCustomColumns(name);   // the project's columns for this table: { fields, values: Map, may }
  const [colDlg, setColDlg] = useState(null);             // the «+ ستون» panel: { label, dataType, options }
  // what a custom cell needs to save itself, read when it is clicked
  st.current.custom = custom && {
    ...custom, yes: t("tk.yes"), no: t("tk.no"),
    save: async (field, rowKey, value) => {
      try { await saveValue(field, rowKey, value); setErr(""); return true; } catch (e) { setErr(e.message); return false; }
    },
  };

  const heads = meta.heads;
  // a table whose rows carry keys can take the project's columns
  const keyed = !!box.current?.querySelector("tbody tr[data-key]") || meta.total > 0 && !!st.current.orig.some((r) => r.dataset?.key);
  const disp = useMemo(() => displayOrder(heads, lay), [heads, lay]);

  const apply = useCallback(() => {
    const table = box.current?.querySelector("table");
    const tbody = table?.tBodies?.[0];
    if (!tbody) { setMeta((m) => (m.total ? { heads: [], total: 0, shown: 0, values: [], pages: 1, pg: 0 } : m)); return; }
    const s = st.current;
    const obs = s.observer;
    // Records first: disconnect() drops whatever is still queued.
    if (obs) { absorb(s, obs.takeRecords()); obs.disconnect(); }
    if (s.tbody !== tbody) { s.tbody = tbody; s.orig = [...tbody.rows].filter(own); s.grp = new Map(); s.foot = null; }
    // Keep the tracked order to the rows that exist (a re-render may have
    // replaced some without a record we saw).
    const inDom = new Set(tbody.rows);
    s.orig = s.orig.filter((r) => inDom.has(r));
    if (s.picks) for (const r of [...s.picks]) if (!inDom.has(r)) s.picks.delete(r);
    const have = new Set(s.orig);
    for (const r of tbody.rows) if (own(r) && !have.has(r)) s.orig.push(r);
    syncCustom(table, s);

    const headCells = [...(table.tHead?.rows?.[0]?.cells || [])];
    const used = new Set();
    const hs = headCells.map((c, i) => {
      const label = c.textContent.replace(/\s+/g, " ").trim();
      let key = label || `#${i + 1}`;
      if (used.has(key)) key = `${key}#${i + 1}`;
      used.add(key);
      return { i, key, label };
    });
    const idx = new Map(hs.map((h) => [h.key, h.i]));
    const order = rich ? displayOrder(hs, lay) : hs.map((h) => h.key);
    setSel((cur) => (cur && !inDom.has(cur.row) ? null : cur));

    const groups = [];
    for (const r of s.orig) {
      const detail = isDetail(r);
      flag(r, "tkDetail", detail);
      if (detail && groups.length) groups[groups.length - 1].rest.push(r);
      else groups.push({ main: r, rest: [] });
    }
    if (mode === "cards") {
      for (const g of groups) [...g.main.cells].forEach((c, k) => { const l = hs[k]?.label || ""; if (c.dataset.tkLabel !== l) c.dataset.tkLabel = l; });
    }

    // Read each requested cell at most once per pass. In particular, sorting
    // must not query the DOM or parse the same value for every comparison.
    const textFor = (group, i) => {
      const cells = group.text ??= [];
      return cells[i] ??= cellOf(group.main, i);
    };

    // Filter: the search, the quick column filter, and each column's own.
    const needle = norm(q);
    const ci = col === "" ? -1 : Number(col);
    const fl = Object.entries(filters).map(([k, f]) => [idx.get(k), f]).filter(([i, f]) => i !== undefined && active(f));
    let shown = 0;
    for (const g of groups) {
      const ok = (!needle || norm([...g.main.cells].map(cellText).join(" ")).includes(needle))
        && (ci < 0 || val === "" || textFor(g, ci) === val)
        && fl.every(([i, f]) => passes(textFor(g, i), f));
      g.ok = ok;
      if (g.main.hidden === ok) g.main.hidden = !ok;
      for (const r of g.rest) if (r.hidden === ok) r.hidden = !ok;
      if (ok) shown++;
    }

    // Order: React's, or sorted on one or more columns — groups move whole.
    const sorts = (lay.sort || []).map((x) => ({ i: idx.get(x.k), dir: x.dir })).filter((x) => x.i !== undefined);
    let ordered = groups;
    if (sorts.length) {
      const prepared = groups.map((g) => ({ g, keys: sorts.map(({ i }) => sortKey(textFor(g, i))) }));
      prepared.sort((a, b) => {
        for (let i = 0; i < sorts.length; i++) {
          const c = compareKeys(a.keys[i], b.keys[i]);
          if (c) return sorts[i].dir * c;
        }
        return 0;
      });
      ordered = prepared.map(({ g }) => g);
    }

    // Groups by a column's value (grid and cards).
    const gi = rich && lay.group ? idx.get(lay.group) : undefined;
    let buckets;
    if (gi !== undefined) {
      const m = new Map();
      for (const g of ordered) { const v = textFor(g, gi); (m.get(v) || m.set(v, []).get(v)).push(g); }
      const gdir = sorts[0]?.i === gi ? sorts[0].dir : 1;
      buckets = [...m.entries()].sort((a, b) => gdir * compare(a[0], b[0])).map(([v, gs]) => ({ v, gs }));
      s.groupKeys = buckets.map((b) => b.v);
    } else {
      buckets = [{ v: null, gs: ordered }];
      s.groupKeys = [];
    }

    // Pages (table, grid and cards): rows off the page carry data-tk-off.
    const size = Number(lay.size) || 0;
    const visible = buckets.flatMap((b) => b.gs.filter((g) => g.ok && !(gi !== undefined && collapsed.has(b.v))));
    const pages = size ? Math.max(1, Math.ceil(visible.length / size)) : 1;
    const pg = Math.min(page, pages - 1);
    const onPage = new Set(size ? visible.slice(pg * size, pg * size + size) : visible);
    for (const b of buckets) for (const g of b.gs) {
      const off = g.ok && !onPage.has(g);
      flag(g.main, "tkOff", off);
      for (const r of g.rest) flag(r, "tkOff", off);
    }

    // Totals: each column's chosen figure over the filtered rows (works in all modes).
    const aggs = Object.entries(lay.aggs || {}).filter(([k, f]) => idx.has(k) && f && f !== "none");
    const figure = (rows, i, f) => aggregate(rows.map((g) => textFor(g, i)), f, (v) => num(v, { maximumFractionDigits: 2 }));
    const firstShown = order[0] !== undefined ? idx.get(order[0]) : 0;

    const want = [];
    const keepGrp = new Set();
    for (const b of buckets) {
      if (gi !== undefined) {
        const tr = groupRow(s, b.v, hs.length);
        keepGrp.add(tr);
        const okRows = b.gs.filter((g) => g.ok);
        const shut = collapsed.has(b.v);
        tr.hidden = !okRows.length || (!shut && !okRows.some((g) => onPage.has(g)));
        tr.dataset.tkShut = shut ? "1" : "0";
        const cells = [...tr.cells];
        cells.forEach((c, k) => {
          const f = lay.aggs?.[hs[k]?.key];
          const text = k === firstShown
            ? `${shut ? "▸" : "▾"} ${hs[gi].label || hs[gi].key}: ${b.v || t("tk.empty")} · ${t("tk.groupRows", { n: num(okRows.length) })}`
            : f && f !== "none" ? figure(okRows, k, f) : "";
          if (c.textContent !== text) c.textContent = text;
        });
        want.push(tr);
      }
      for (const g of b.gs) { want.push(g.main, ...g.rest); if (s.editTr && s.editFor === g.main) want.push(s.editTr); }
    }
    if (s.editTr && !s.editFor) want.push(s.editTr);           // a new row: last
    for (const [v, tr] of s.grp) if (!keepGrp.has(tr)) { tr.remove(); s.grp.delete(v); }
    let anchor = tbody.firstElementChild;
    for (const row of want) {
      if (row === anchor) anchor = anchor.nextElementSibling;
      else tbody.insertBefore(row, anchor);
    }

    if (aggs.length) {
      const foot = footRow(s, table, hs.length);
      const okRows = groups.filter((g) => g.ok);
      [...foot.rows[0].cells].forEach((c, k) => {
        const f = lay.aggs?.[hs[k]?.key];
        const text = f && f !== "none" ? figure(okRows, k, f) : k === firstShown ? t("tk.totals") : "";
        if (c.textContent !== text) c.textContent = text;
        const l = f && f !== "none" ? `${hs[k]?.label || ""} · ${t(`tk.agg.${f}`)}` : "";
        if (c.dataset.tkLabel !== l) c.dataset.tkLabel = l;
      });
    } else if (s.foot) { s.foot.remove(); s.foot = null; }

    // Headings: sort state, filters, and in the grid a drag handle.
    headCells.forEach((th, k) => {
      if (!hs[k].label) return;
      th.classList.add("tk-sort");
      const si = sorts.findIndex((x) => x.i === k);
      th.classList.toggle("asc", si >= 0 && sorts[si].dir === 1);
      th.classList.toggle("desc", si >= 0 && sorts[si].dir === -1);
      if (sorts.length > 1 && si >= 0) th.dataset.tkSortN = String(si + 1); else delete th.dataset.tkSortN;
      th.classList.toggle("tk-filtered", fl.some(([i]) => i === k));
      const drag = mode === "grid";
      if (th.draggable !== drag) th.draggable = drag;
    });
    const values = ci >= 0
      ? [...new Set(groups.map((g) => textFor(g, ci)).filter(Boolean))].sort((a, b) => compare(a, b)).slice(0, 80)
      : [];
    setMeta((m) => (m.total === groups.length && m.shown === shown && m.pages === pages && m.pg === pg
      && m.heads.map((h) => h.key).join("|") === hs.map((h) => h.key).join("|") && m.values.join("|") === values.join("|")
      ? m : { heads: hs, total: groups.length, shown, values, pages, pg }));
    setStatsTick((x) => x + 1);

    // Pinned columns: each one's offset is the width of the pinned ones before it.
    if (mode === "grid" && lay.pinned?.length) {
      const offs = {};
      let x = 0;
      for (const k of order) {
        if (!lay.pinned.includes(k)) break;
        offs[k] = Math.round(x);
        x += headCells[idx.get(k)].getBoundingClientRect().width;
      }
      setPinOff((p) => (JSON.stringify(p) === JSON.stringify(offs) ? p : offs));
    }
    if (obs) {
      obs.takeRecords();
      obs.observe(box.current, { childList: true, subtree: true, characterData: true });
    }
  }, [q, col, val, filters, lay, mode, rich, collapsed, page, t, num, custom]);

  useEffect(() => {
    const s = st.current;
    let frame = 0;
    const obs = new MutationObserver((records) => {
      absorb(s, records);
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(apply);
    });
    s.observer = obs;
    obs.observe(box.current, { childList: true, subtree: true, characterData: true });
    apply();
    return () => { cancelAnimationFrame(frame); obs.disconnect(); s.observer = null; };
  }, [apply]);

  // Back to the first page when what is shown changes.
  useEffect(() => { setPage(0); }, [q, col, val, filters, lay.group, lay.size]);

  // Escape exits fullscreen workspace when no modal/popover is open
  useEffect(() => {
    if (!full) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape" && !dialog && !menu && !chooser && !exportPop && !viewsPop && !rowMenu && !colDlg && !leave) {
        setFull(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full, dialog, menu, chooser, exportPop, viewsPop, rowMenu, colDlg, leave]);

  // ── sorting, a column's menu, resizing, moving ─────────────────────────
  const sortBy = (key, dir, add) => setLay((l) => {
    const cur = l.sort || [];
    if (dir === 0) return { ...l, sort: cur.filter((x) => x.k !== key) };
    if (dir) return { ...l, sort: add ? [...cur.filter((x) => x.k !== key), { k: key, dir }] : [{ k: key, dir }] };
    const was = cur.find((x) => x.k === key);
    const next = !was ? 1 : was.dir === 1 ? -1 : 0;
    const rest = add ? cur.filter((x) => x.k !== key) : [];
    if (!next) return { ...l, sort: rest };
    return { ...l, sort: add && was ? cur.map((x) => (x.k === key ? { k: key, dir: next } : x)) : [...rest, { k: key, dir: next }] };
  });

  const headOf = (e) => {
    const th = e.target.closest("th");
    if (!th || !box.current?.contains(th) || !th.closest("thead") || th.closest("table") !== box.current.querySelector("table")) return null;
    const h = heads[th.cellIndex];
    return h ? { th, h } : null;
  };
  // Where in a heading the pointer is: its far edge resizes, the ⋮ beside it opens the menu.
  const zone = (th, x) => {
    const r = th.getBoundingClientRect();
    const d = dir === "rtl" ? x - r.left : r.right - x;
    return d <= 6 ? "edge" : d <= 26 ? "menu" : "sort";
  };

  function onHeadClick(e) {
    const hit = headOf(e);
    if (hit && hit.th.cellIndex === 0 && inBox(hit.th, e.clientX, dir)) { pickAll(); return; }
    if (!hit || !hit.h.label) return;
    if (mode === "grid") {
      const z = zone(hit.th, e.clientX);
      if (z === "edge") {
        if (e.detail >= 2) {
          setLay((l) => { const widths = { ...(l.widths || {}) }; delete widths[hit.h.key]; return { ...l, widths }; });
        }
        return;
      }
      if (z === "menu") { setMenu({ key: hit.h.key, rect: hit.th.getBoundingClientRect() }); return; }
    }
    sortBy(hit.h.key, null, e.shiftKey);
  }
  function onContext(e) {
    const tr = e.target.closest?.("tbody tr");
    if (tr && box.current?.contains(tr) && !tr.classList.contains("tk-grp") && !tr.classList.contains("tk-edit") && !isDetail(tr)
      && tr.closest("table") === box.current.querySelector("table")) {
      e.preventDefault();
      setRowMenu({ x: e.clientX, y: e.clientY, row: tr });
      return;
    }
    if (mode !== "grid") return;
    const hit = headOf(e);
    if (!hit) return;
    e.preventDefault();
    setMenu({ key: hit.h.key, rect: hit.th.getBoundingClientRect() });
  }
  function onDown(e) {
    if (rowEdgeDown(e)) return;                         // a row's lower edge: its height
    if (mode !== "grid" || e.button !== 0) return;
    const hit = headOf(e);
    if (!hit || zone(hit.th, e.clientX) !== "edge") return;
    e.preventDefault();                                  // no text selection
    st.current.resizing = true;                          // and no column drag (onDragStart)
    const x0 = e.clientX, w0 = hit.th.getBoundingClientRect().width, key = hit.h.key, sign = dir === "rtl" ? -1 : 1;
    let w = w0;
    const move = (m) => { w = Math.max(48, Math.min(900, w0 + sign * (m.clientX - x0))); setLive({ key, w }); };
    const up = () => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
      st.current.resizing = false;
      setLive(null);
      setLay((l) => ({ ...l, widths: { ...l.widths, [key]: Math.round(w) } }));
    };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  }
  function onDragStart(e) {
    const hit = headOf(e);
    if (!hit || mode !== "grid") return;
    if (st.current.resizing) { e.preventDefault(); return; }
    e.dataTransfer.setData("text/x-tk-col", hit.h.key);
    e.dataTransfer.effectAllowed = "move";
  }
  function onDragOver(e) {
    const hit = headOf(e);
    if (!hit || ![...e.dataTransfer.types].includes("text/x-tk-col")) return;
    e.preventDefault();
    box.current.querySelectorAll("th.tk-drop").forEach((x) => x !== hit.th && x.classList.remove("tk-drop"));
    hit.th.classList.add("tk-drop");
  }
  function onDrop(e) {
    const hit = headOf(e);
    box.current?.querySelectorAll("th.tk-drop").forEach((x) => x.classList.remove("tk-drop"));
    const from = e.dataTransfer.getData("text/x-tk-col");
    if (!hit || !from || from === hit.h.key) return;
    e.preventDefault();
    moveCol(from, hit.h.key);
  }
  const moveCol = (from, before) => setLay((l) => {
    const keys = fullOrder(heads, l).filter((k) => k !== from);
    const at = keys.indexOf(before);
    keys.splice(at < 0 ? keys.length : at, 0, from);
    return { ...l, order: keys };
  });
  const stepCol = (key, by) => setLay((l) => {
    const keys = fullOrder(heads, l);
    const i = keys.indexOf(key), j = i + by;
    if (i < 0 || j < 0 || j >= keys.length) return l;
    [keys[i], keys[j]] = [keys[j], keys[i]];
    return { ...l, order: keys };
  });
  const toggleIn = (field, key, on) => setLay((l) => {
    const cur = l[field] || [];
    const has = cur.includes(key);
    const want = on === undefined ? !has : on;
    return { ...l, [field]: want ? (has ? cur : [...cur, key]) : cur.filter((k) => k !== key) };
  });

  const valuesOf = (key) => {
    const i = heads.find((h) => h.key === key)?.i;
    if (i === undefined) return [];
    const m = new Map();
    for (const r of st.current.orig) if (!isDetail(r)) { const v = cellOf(r, i); m.set(v, (m.get(v) || 0) + 1); }
    return [...m.entries()].sort((a, b) => compare(a[0], b[0])).slice(0, 400);
  };

  // ── selecting a row: a click or a double click on it, not on what it holds ──
  function pick(e) {
    const tr = e.target.closest("tr");
    if (!tr || !box.current?.contains(tr) || !tr.closest("tbody") || tr.closest("table") !== box.current.querySelector("table")) return;
    if (tr.classList.contains("tk-grp")) {
      const v = tr.dataset.tkGrp;
      setCollapsed((c) => { const n = new Set(c); n.has(v) ? n.delete(v) : n.add(v); return n; });
      return;
    }
    if (tr.classList.contains("tk-edit")) return;
    if (e.target.closest("button, a, input, select, textarea, label, summary, details, [contenteditable]")) return;
    const row = tr;
    if (isDetail(row)) return;                          // an opened panel belongs to its row
    if (e.type === "click" && (e.ctrlKey || e.metaKey || e.shiftKey || (row.cells[0] && inBox(row.cells[0], e.clientX, dir)))) {
      togglePick(row, e.shiftKey);
      return;
    }
    const click = e.type === "click";
    const single = e.detail === 1;
    const selectRow = () => {
      if (rowEdit && click && mayEditRow(row)) openEdit(row);
      const current = st.current.selRow;
      if (current && current !== row) delete current.dataset.tkSel;
      if (!rowEdit && current === row && click && single) {
        delete row.dataset.tkSel;
        st.current.selRow = null;
        setSel(null);
        return;
      }
      row.dataset.tkSel = "";
      st.current.selRow = row;
      setSel({ row, key: row.dataset.key || null });
      onRowNavigate?.(row.dataset.key);
      if (click) box.current?.closest(".tk")?.focus({ preventScroll: true });
      setErr("");
      if (!click) setDialog("view");
    };
    if (rowEdit && click && ed?.row !== row) guard(selectRow);
    else if (!rowEdit || !click || !ed) selectRow();
  }
  // ── several rows: pick, copy, cut, delete, paste ─────────────────────────
  const picksOf = () => { const s = st.current; if (!s.picks) s.picks = new Set(); return s.picks; };
  const mainRows = () => (st.current.orig || []).filter((r) => !isDetail(r) && !r.hidden);
  function togglePick(row, range) {
    const set = picksOf();
    const rows = mainRows();
    const last = st.current.lastPick;
    const span = range && last && rows.includes(last) ? rows.slice(Math.min(rows.indexOf(last), rows.indexOf(row)), Math.max(rows.indexOf(last), rows.indexOf(row)) + 1) : [row];
    const on = !set.has(row);
    for (const r of span) { if (on) set.add(r); else set.delete(r); flag(r, "tkPick", on); }
    st.current.lastPick = row;
    setPicks(set.size);
  }
  function pickAll() {
    const set = picksOf();
    const rows = mainRows();
    const on = !(rows.length && rows.every((r) => set.has(r)));
    for (const r of rows) { if (on) set.add(r); else set.delete(r); flag(r, "tkPick", on); }
    flag(box.current?.querySelector("thead tr") || document.createElement("tr"), "tkPickAll", on);
    setPicks(set.size);
  }
  function clearPicks() {
    for (const r of picksOf()) flag(r, "tkPick", false);
    picksOf().clear();
    const hr = box.current?.querySelector("thead tr"); if (hr) flag(hr, "tkPickAll", false);
    setPicks(0);
  }
  const rowsText = (rows) => rows.map((r) => [...r.cells].map(cellText));
  function copyRows(rows) {
    const data = rowsText(rows);
    // copied from a table that edits its rows: each row's own field values too, so a paste here takes them exactly
    data.from = name;
    data.values = rows.map((r) => (r.dataset.key && rowEdit?.value ? rowEdit.value(r.dataset.key) : null));
    setClip(data);
    try { navigator.clipboard?.writeText(data.map((x) => x.join("\t")).join("\n")); } catch { /* not allowed here */ }
  }
  async function deleteRows(rows, ask = true) {
    const keyed = rows.filter((r) => r.dataset.key);
    if (!onDelete || !keyed.length) return false;
    const refused = keyed.map((r) => [r, canDelete ? canDelete(r.dataset.key) : true]).filter(([, v]) => !(v === true || v === undefined || v === null));
    if (refused.length) { setErr(`${deleteLabel}: ${String(refused[0][1] || t("tk.notOpen"))}`); return false; }
    if (ask && !(await confirmAction(t("tk.deleteMany", { n: num(keyed.length) })))) return false;
    setBusy(true); setErr("");
    try { for (const r of keyed) { if (await onDelete(r.dataset.key) === false) throw new Error(t("tk.deleteFailed")); } clearPicks(); return true; }
    catch (e) { setErr(e?.message || t("tk.deleteError")); return false; }
    finally { setBusy(false); }
  }
  const cutRows = async (rows) => { copyRows(rows); await deleteRows(rows); };
  /**
   * Paste where the page has none of its own but adds rows (owner's
   * requirements 2026-10-22, item 4: paste in every form that edits): each
   * row copied becomes a new row — its field values as they were when it
   * came from this table, else its cells matched to the fields by heading.
   * A cell a field cannot read (a date not written yyyy-mm-dd, a number that
   * is not one, a choice not in the list) is left empty, never guessed.
   */
  const fromCells = (cells) => Object.fromEntries(rowEdit.fields.map((f) => {
    const h = meta.heads.find((x) => x.key === f.col || x.label === f.col);
    const v = h ? String(cells[h.i] ?? "").trim() : "";
    if (!v) return [f.name, ""];
    if (f.type === "number") { const n = Number(v.replace(/[\u066C,]/g, "")); return [f.name, Number.isFinite(n) ? String(n) : ""]; }
    if (f.type === "date") return [f.name, /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : ""];
    if (f.type === "select") { const o = (f.options || []).find(([ov, l]) => String(l) === v || String(ov) === v); return [f.name, o ? o[0] : ""]; }
    return [f.name, v];
  }));
  async function pasteAsNew(data) {
    if (!(await confirmAction(t("tk.pasteAsk", { n: num(data.length) })))) return false;
    setBusy(true); setErr("");
    try {
      for (let k = 0; k < data.length; k++) {
        const same = data.from === name && data.values?.[k];
        const v = same ? Object.fromEntries(Object.entries(data.values[k]).map(([x, y]) => [x, y ?? ""])) : fromCells(data[k]);
        if (!(await rowEdit.onAdd(v))) throw new Error(t("tk.pasteStopped", { n: num(k), all: num(data.length) }));
      }
      clearPicks();
      return true;
    } catch (e) { setErr(e?.message || t("tk.saveError")); return false; }
    finally { setBusy(false); }
  }
  const paste = onPaste || (rowEdit?.onAdd ? pasteAsNew : null);
  const picked = () => [...picksOf()].filter((r) => box.current?.contains(r));

  // ── editing a row where it stands ───────────────────────────────────────
  const edDirty = !!ed && JSON.stringify(ed.values) !== JSON.stringify(ed.orig);
  const guard = (next) => (edDirty ? setLeave({ next }) : next());
  function closeEdit() {
    const s = st.current;
    if (s.editFor) flag(s.editFor, "tkEditing", false);
    s.editTr?.remove();
    s.editTr = null; s.editFor = null;
    setEd(null);
  }
  // a row a page says is not open for editing (signed, evidence, no right) only selects
  const mayEditRow = (row) => { const k = row?.dataset.key; return !!k && (!canEdit || canEdit(k) === true); };
  function openEdit(row) {
    closeEdit();
    const key = row ? row.dataset.key : null;
    if (row && !key) return;
    const tr = document.createElement("tr");
    tr.className = "tk-edit";
    const s = st.current;
    s.editTr = tr; s.editFor = row || null;
    if (row) { flag(row, "tkEditing", true); row.after(tr); } else box.current?.querySelector("tbody")?.appendChild(tr);
    const v = row ? (rowEdit.value ? rowEdit.value(key) : {}) : Object.fromEntries(rowEdit.fields.map((f) => [f.name, ""]));
    setEd({ row, key, values: v || {}, orig: v || {}, tr });
  }
  // owner's requirements 2026-10-22, item 7: a row is written only once the person says so
  async function saveEdit(ask = true) {
    if (!ed) return true;
    if ((ask || !ed.row) && !(await confirmAction(t(ed.row ? "tk.saveAsk" : "tk.addAsk")))) return false;
    setBusy(true); setErr("");
    try {
      const ok = ed.row ? await rowEdit.onSave(ed.key, ed.values) : await rowEdit.onAdd(ed.values);
      if (ok) { closeEdit(); return true; }
      return false;
    } catch (e) { setErr(e?.message || t("tk.saveError")); return false; }
    finally { setBusy(false); }
  }
  // a click outside the row being edited, when it has changed, asks first
  useEffect(() => {
    if (!ed) return undefined;
    const away = (e) => {
      if (confirmation || !edDirty || e.target.closest?.(".tk-edit, .tk-leave, .tk-rowmenu, [data-confirm]")) return;
      if (box.current?.contains(e.target) && e.target.closest("tbody tr")) return;   // another row: the row click asks
      e.preventDefault(); e.stopPropagation();
      setLeave({ next: () => {} });
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [ed, edDirty, confirmation]);

  useEffect(() => {
    // A row React replaced takes the selection with it.
    if (!sel && st.current.selRow) { delete st.current.selRow.dataset.tkSel; st.current.selRow = null; }
  }, [sel]);

  const gate = (fn, key) => {
    if (!sel) return t("tk.pickFirst");
    if (!key) return t("tk.noKey");
    if (!fn) return true;
    const r = fn(key);
    return r === true || r === undefined || r === null ? true : String(r || t("tk.notOpen"));
  };
  const editGate = onEdit ? gate(canEdit, sel?.key) : null;
  const delGate = onDelete ? gate(canDelete, sel?.key) : null;

  async function openDelete() {
    setErr(""); setDialog("delete");
    if (!checkDelete) { setProbe(true); return; }
    setProbe("…");
    try { setProbe(await checkDelete(sel.key)); } catch (e) { setProbe(e?.message || t("tk.notChecked")); }
  }

  async function doDelete() {
    if (delGate !== true || probe !== true) return;
    setBusy(true); setErr("");
    try {
      const ok = await onDelete(sel.key);
      if (ok === false) setErr(t("tk.deleteFailed"));
      else { setDialog(null); setSel(null); }
    } catch (e) { setErr(e?.message || t("tk.deleteError")); }
    setBusy(false);
  }

  // ── export: the filtered rows (every page), the columns as shown ────────
  function exportRows() {
    const table = box.current?.querySelector("table");
    if (!table) return null;
    const cols = disp.map((k) => heads.find((h) => h.key === k)).filter(Boolean);
    const activeCols = cols.length ? cols : heads;
    const rows = [];
    for (const r of table.tBodies[0]?.rows || []) {
      if (r.hidden || r.classList.contains("tk-grp") || r.classList.contains("tk-edit") || isDetail(r)) continue;
      rows.push(activeCols.map((h) => cellText(r.cells[h.i])));
    }
    let foot = null;
    const footTr = table.tFoot?.rows?.[0];
    if (footTr) foot = activeCols.map((h) => cellText(footTr.cells[h.i]));
    return { head: activeCols.map((h) => h.label), rows, foot };
  }
  const stamp = () => `${name}-${new Date().toISOString().slice(0, 10)}`;
  function exportCsv() {
    const x = exportRows();
    if (!x) return;
    const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const all = x.foot ? [x.head, ...x.rows, x.foot] : [x.head, ...x.rows];
    const lines = all.map((r) => r.map(esc).join(","));
    // BOM: Excel opens UTF-8 Persian correctly only with it.
    download(new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" }), `${stamp()}.csv`);
  }
  async function exportXlsx() {
    const x = exportRows();
    if (!x) return;
    const XLSX = await import("xlsx");
    const aoa = [x.head, ...x.rows.map((r) => r.map(asCell))];
    if (x.foot) aoa.push(x.foot.map(asCell));
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!cols"] = x.head.map((h, k) => ({ wch: Math.min(50, Math.max(6, ...[h, ...x.rows.slice(0, 300).map((r) => r[k])].map((v) => String(v).length + 2))) }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, name.replace(/[[\]:*?/\\]/g, " ").slice(0, 31) || "Sheet1");
    if (dir === "rtl") wb.Workbook = { Views: [{ RTL: true }] };
    XLSX.writeFile(wb, `${stamp()}.xlsx`);
  }
  function exportJson() {
    const x = exportRows();
    if (!x) return;
    const records = x.rows.map((r) => Object.fromEntries(x.head.map((h, i) => [h || `col_${i + 1}`, asCell(r[i])])));
    download(new Blob([JSON.stringify(records, null, 2)], { type: "application/json;charset=utf-8" }), `${stamp()}.json`);
  }
  function copyTsv() {
    const x = exportRows();
    if (!x) return;
    const text = [x.head.join("\t"), ...x.rows.map((r) => r.join("\t"))].join("\n");
    try { navigator.clipboard?.writeText(text); } catch {}
  }
  function copyMd() {
    const x = exportRows();
    if (!x) return;
    const esc = (v) => String(v).replace(/\|/g, "\\|").replace(/\n/g, " ");
    const lines = [
      `| ${x.head.map(esc).join(" | ")} |`,
      `| ${x.head.map(() => "---").join(" | ")} |`,
      ...x.rows.map((r) => `| ${r.map(esc).join(" | ")} |`),
    ];
    try { navigator.clipboard?.writeText(lines.join("\n")); } catch {}
  }
  function printTable() {
    const el = rootRef.current;
    if (!el || typeof window === "undefined") return;
    document.body.dataset.tkPrinting = "1";
    el.dataset.tkPrintThis = "1";
    const done = () => {
      delete document.body.dataset.tkPrinting;
      delete el.dataset.tkPrintThis;
      window.removeEventListener("afterprint", done);
    };
    window.addEventListener("afterprint", done);
    window.print();
    setTimeout(done, 1500);
  }

  // Live numeric analytics across picked rows (when >= 2) or all filtered rows
  const quickStats = useMemo(() => {
    if (!statsOpen || !heads.length) return [];
    const chosen = picks >= 2 ? picked() : mainRows();
    if (!chosen.length) return [];
    const out = [];
    const visibleKeys = new Set(disp);
    for (const h of heads) {
      if (!h.label || (visibleKeys.size && !visibleKeys.has(h.key))) continue;
      let nonBlank = 0;
      const nums = [];
      for (const r of chosen) {
        const raw = cellOf(r, h.i);
        if (isBlank(raw)) continue;
        nonBlank++;
        const n = toNum(raw);
        if (Number.isFinite(n)) nums.push(n);
      }
      if (nonBlank > 0 && nums.length / nonBlank >= 0.6 && nums.length >= 1) {
        const sum = nums.reduce((a, b) => a + b, 0);
        out.push({
          key: h.key,
          label: h.label,
          count: nums.length,
          sum,
          avg: sum / nums.length,
          min: Math.min(...nums),
          max: Math.max(...nums),
        });
      }
    }
    return out;
  }, [statsOpen, statsTick, picks, heads, disp]);

  const anyFilter = Object.values(filters).some(active);
  const filtering = q || (col !== "" && val !== "") || (lay.sort || []).length || anyFilter || !!lay.group;
  const clearAll = () => { setQ(""); setCol(""); setVal(""); setFilters({}); setCollapsed(new Set()); setLay((l) => ({ ...l, sort: [], group: null })); };
  const visibleRowsList = useMemo(() => mainRows(), [statsTick, meta.shown]);
  const selRowIndex = sel?.row ? visibleRowsList.indexOf(sel.row) : -1;
  const stepSelectedRow = (delta) => {
    if (selRowIndex < 0) return;
    const next = visibleRowsList[selRowIndex + delta];
    if (!next) return;
    if (st.current.selRow) delete st.current.selRow.dataset.tkSel;
    next.dataset.tkSel = "";
    st.current.selRow = next;
    setSel({ row: next, key: next.dataset.key || null });
    onRowNavigate?.(next.dataset.key);
    next.scrollIntoView({ block: "nearest" });
  };
  // A table with row actions always shows its bar: the actions live there.
  const showBar = meta.total >= min || (meta.total > 0 && !!(onEdit || onDelete)) || filtering;
  const cells = sel ? [...sel.row.cells]
    .map((c, i) => {
      const h = heads[i]?.label || "";
      // Skip pure action columns (no heading and contains only buttons/links)
      if (!h && c.querySelector("button, a")) return null;
      return [h, cellText(c)];
    })
    .filter((pair) => pair && (pair[0] || pair[1])) : [];
  const title = cells.find(([, v]) => v)?.[1] || t("tk.row");
  const tableKeys = (e) => {
    if (e.defaultPrevented || e.repeat || e.nativeEvent.isComposing || busy || confirmation || dialog || leave) return;
    const direction = rowNavigation(e);
    if (direction) {
      const rows = [...(box.current?.querySelector("table")?.tBodies[0]?.rows || [])]
        .filter((r) => !r.hidden && !r.classList.contains("tk-grp") && !r.classList.contains("tk-edit") && !isDetail(r) &&
          (r === ed?.row ? ed.tr : r).getClientRects().length);
      const current = e.target.closest("tbody tr:not(.tk-edit)") || ed?.row || sel?.row;
      const index = rows.indexOf(current);
      if (index === -1) return;
      e.preventDefault();
      const next = rows[index + direction];
      if (next) guard(() => {
        if (st.current.selRow) delete st.current.selRow.dataset.tkSel;
        next.dataset.tkSel = "";
        st.current.selRow = next;
        setSel({ row: next, key: next.dataset.key || null });
        if (rowEdit && mayEditRow(next)) openEdit(next);
        onRowNavigate?.(next.dataset.key);
        box.current?.closest(".tk")?.focus({ preventScroll: true });
        next.scrollIntoView({ block: "nearest" });
      });
      return;
    }
    if (e.target.closest("input, textarea, select, [contenteditable=true]") || edDirty) return;
    const targets = picked();
    if (!targets.length && sel?.row && mainRows().includes(sel.row)) targets.push(sel.row);
    const control = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (!control && key === "delete" && onDelete && targets.length) { e.preventDefault(); deleteRows(targets); }
    else if (control && key === "c" && targets.length && !window.getSelection()?.toString()) { e.preventDefault(); copyRows(targets); }
    else if (control && key === "x" && onDelete && targets.length) { e.preventDefault(); cutRows(targets); }
    else if (control && key === "v" && paste && clip?.length) { e.preventDefault(); paste(clip); }
  };
  const css = useMemo(() => layoutCss(`.tk[data-tk-id="${uid}"]`, mode, heads, disp, lay, pinOff, live), [uid, mode, heads, disp, lay, pinOff, live]);
  const MODES = [["table", "table"], ["grid", "grid"], ["cards", "cards"]];
  const DENSITIES = ["compact", "comfortable", "relaxed"];
  const nextDensity = () => {
    const i = DENSITIES.indexOf(density);
    setLay((l) => ({ ...l, density: DENSITIES[(i + 1) % DENSITIES.length] }));
  };
  const hiddenCount = (lay.hidden || []).filter((k) => heads.some((h) => h.key === k)).length;
  return (
    <div ref={rootRef} className={full ? "tk tk-full" : "tk"} data-tk-id={uid} data-tk-mode={mode} data-tk-density={density} data-tk-wrap={lay.wrap ? "wrap" : "nowrap"} tabIndex={0} onKeyDown={tableKeys}>
      {confirmation}
      {css && <style>{css}</style>}
      {showBar && (
        <div className="tk-bar no-print">
          <div className="tk-bar-zone tk-bar-search">
            <span className="tk-search-box">
              <Icon name="search" size={14} className="tk-search-ic" />
              <input className="tk-q" type="search" placeholder={t("tk.search")} aria-label={t("tk.search")}
                     value={q} onChange={(e) => setQ(e.target.value)} />
              {q && (
                <button type="button" className="tk-search-x" aria-label={t("tk.clearSearch")} onClick={() => setQ("")}>
                  <Icon name="x" size={12} />
                </button>
              )}
            </span>
            <select className="tk-sel-col" aria-label={t("tk.colFilter")} value={col} onChange={(e) => { setCol(e.target.value); setVal(""); }}>
              <option value="">{t("tk.colFilterPick")}</option>
              {heads.map((h) => h.label && <option key={h.i} value={h.i}>{h.label}</option>)}
            </select>
            {col !== "" && (
              <select className="tk-sel-val" aria-label={t("tk.filterValue")} value={val} onChange={(e) => setVal(e.target.value)}>
                <option value="">{t("tk.filterAll")}</option>
                {meta.values.map((v) => <option key={v} value={v}>{v.length > 40 ? v.slice(0, 40) + "…" : v}</option>)}
              </select>
            )}
            <span className="tk-n">{meta.shown === meta.total ? t("tk.rows", { n: num(meta.total) }) : t("tk.rowsOf", { shown: num(meta.shown), total: num(meta.total) })}</span>
          </div>

          <div className="tk-bar-zone tk-bar-tools">
            <span className="tk-modes" role="radiogroup" aria-label={t("tk.mode")}>
              {MODES.map(([m, ic]) => (
                <button key={m} type="button" role="radio" aria-checked={mode === m} className={mode === m ? "on" : ""} data-mode={m}
                        title={t(`tk.mode.${m}`)} onClick={() => setLay((l) => ({ ...l, mode: m }))}>
                  <Icon name={ic} size={14} /><span>{t(`tk.mode.${m}`)}</span>
                </button>
              ))}
            </span>

            {rich && (
              <select className="tk-sel-grp" aria-label={t("tk.groupBy")} value={lay.group || ""} onChange={(e) => { setCollapsed(new Set()); setLay((l) => ({ ...l, group: e.target.value || null })); }}>
                <option value="">{t("tk.noGroup")}</option>
                {heads.map((h) => h.label && <option key={h.key} value={h.key}>{t("tk.groupBy")}: {h.label}</option>)}
              </select>
            )}

            <button type="button" className={`tk-tbtn${hiddenCount > 0 ? " on" : ""}`} aria-haspopup="dialog"
                    title={t("tk.columns")} onClick={(e) => setChooser({ rect: e.currentTarget.getBoundingClientRect() })}>
              <Icon name="columns" size={14} /><span>{t("tk.columns")}</span>
              {hiddenCount > 0 && <em className="tk-badge">{num(heads.length - hiddenCount)}/{num(heads.length)}</em>}
            </button>

            <button type="button" className="tk-tbtn tk-tbtn-ic" title={`${t("tk.densityMode")}: ${t(`tk.density.${density}`)}`}
                    aria-label={`${t("tk.densityMode")}: ${t(`tk.density.${density}`)}`} onClick={nextDensity}>
              <Icon name="density" size={14} /><span className="tk-hide-sm">{t(`tk.density.${density}`)}</span>
            </button>

            {mode !== "cards" && (
              <button type="button" className={`tk-tbtn tk-tbtn-ic${lay.wrap ? " on" : ""}`}
                      title={lay.wrap ? t("tk.wrap") : t("tk.nowrap")} aria-pressed={!!lay.wrap}
                      onClick={() => setLay((l) => ({ ...l, wrap: !l.wrap }))}>
                <Icon name="wrapText" size={14} />
              </button>
            )}

            <button type="button" className={`tk-tbtn tk-tbtn-ic${statsOpen ? " on" : ""}`}
                    title={t("tk.statsTitle")} aria-pressed={statsOpen}
                    onClick={() => setStatsOpen((x) => !x)}>
              <Icon name="sigma" size={14} /><span className="tk-hide-md">{t("tk.stats")}</span>
            </button>

            <button type="button" className={`tk-tbtn tk-tbtn-ic${views.length ? " has" : ""}`} aria-haspopup="dialog"
                    title={t("tk.views")} onClick={(e) => setViewsPop({ rect: e.currentTarget.getBoundingClientRect() })}>
              <Icon name="bookmark" size={14} />
              {views.length > 0 && <em className="tk-badge">{num(views.length)}</em>}
            </button>

            {custom?.may?.define && keyed && (
              <button type="button" className="tk-tbtn" data-tk-addcol onClick={() => setColDlg({ label: "", dataType: "text", options: "" })}>
                <Icon name="plus" size={14} /><span>{t("tk.addColumn").replace(/^\+\s*/, "")}</span>
              </button>
            )}

            <button type="button" className="tk-tbtn" aria-haspopup="dialog" title={t("tk.exportTitle")}
                    onClick={(e) => setExportPop({ rect: e.currentTarget.getBoundingClientRect() })}>
              <Icon name="download" size={14} /><span>{t("tk.export")}</span>
            </button>

            <button type="button" className={`tk-tbtn tk-tbtn-ic${full ? " on" : ""}`}
                    title={full ? t("tk.exitFullscreen") : t("tk.fullscreen")}
                    aria-label={full ? t("tk.exitFullscreen") : t("tk.fullscreen")}
                    aria-pressed={full}
                    onClick={() => setFull((x) => !x)}>
              <Icon name={full ? "compress" : "expand"} size={14} />
            </button>
          </div>

          {(picks > 0 || (paste && clip) || true) && (
            <div className="tk-bar-zone tk-bar-right">
              {picks > 0 && (
                <span className="tk-bulk" data-tk-bulk>
                  <b>{t("tk.picked", { n: num(picks) })}</b>
                  <button type="button" onClick={() => copyRows(picked())}><Icon name="copy" size={12} /> {t("tk.copy")}</button>
                  {onDelete && <button type="button" onClick={() => cutRows(picked())}>{t("tk.cut")}</button>}
                  {onDelete && <button type="button" className="danger" data-tk-bulk-delete disabled={busy} onClick={() => deleteRows(picked())}><Icon name="trash" size={12} /> {deleteLabel}</button>}
                  <button type="button" onClick={clearPicks} title={t("tk.unpick")}><Icon name="x" size={12} /></button>
                </span>
              )}
              {paste && clip && (
                <button type="button" className="tk-tbtn on" data-tk-paste onClick={async () => { if (await paste(clip)) setClip(null); }}>
                  {t("tk.paste", { n: num(clip.length) })}
                </button>
              )}
              <span className="tk-acts">
                <button type="button" disabled={!sel} onClick={() => setDialog("view")}
                        title={sel ? t("tk.viewTitle") : t("tk.pickFirst")}>
                  <Icon name="eye" size={13} /><span>{t("tk.view")}</span>
                </button>
                {onEdit && (
                  <button type="button" disabled={editGate !== true} title={editGate === true ? undefined : editGate}
                          onClick={() => editGate === true && onEdit(sel.key)}>
                    <Icon name="edit" size={13} /><span>{editLabel}</span>
                  </button>
                )}
                {onDelete && (
                  <button type="button" className="danger" disabled={delGate !== true} title={delGate === true ? undefined : delGate}
                          onClick={() => openDelete()}>
                    <Icon name="trash" size={13} /><span>{deleteLabel}</span>
                  </button>
                )}
              </span>
            </div>
          )}
        </div>
      )}
      {showBar && (
        <ChipsBar
          t={t} num={num} q={q} setQ={setQ} col={col} val={val} setCol={setCol} setVal={setVal}
          heads={heads} filters={filters} setFilters={setFilters} lay={lay} setLay={setLay}
          collapsed={collapsed} setCollapsed={setCollapsed}
          onExpandAll={() => setCollapsed(new Set())}
          onCollapseAll={() => setCollapsed(new Set(st.current.groupKeys || []))}
          onClearAll={clearAll}
          onOpenCols={(e) => setChooser({ rect: e.currentTarget.getBoundingClientRect() })}
        />
      )}
      {statsOpen && (
        <StatsBar
          t={t} num={num} stats={quickStats} pickedCount={picks} shownCount={meta.shown}
          aggs={lay.aggs}
          onToggleFooterAgg={(key, fn) => setLay((l) => ({ ...l, aggs: { ...(l.aggs || {}), [key]: fn } }))}
          onClose={() => setStatsOpen(false)}
        />
      )}
      {sel && (editGate && editGate !== true || delGate && delGate !== true) && (
        <p className="muted sm tk-why no-print">{[editGate !== true && editGate && `${editLabel}: ${editGate}`, delGate !== true && delGate && `${deleteLabel}: ${delGate}`].filter(Boolean).join(" · ")}</p>
      )}
      {showBar && meta.total > 0 && meta.shown === 0 && <p className="empty-note">{t("tk.noMatch")}</p>}
      <div className="wrap" ref={box} onClick={(e) => { onHeadClick(e); pick(e); }} onDoubleClick={pick} onContextMenu={onContext}
           onPointerDown={onDown} onPointerMove={rowEdgeHover} onDragStart={onDragStart} onDragOver={onDragOver} onDrop={onDrop}
           onDragEnd={() => box.current?.querySelectorAll("th.tk-drop").forEach((x) => x.classList.remove("tk-drop"))}>{children}</div>
      {rowEdit?.onAdd && !(ed && !ed.row) && (
        <button type="button" className="tk-add no-print" data-tk-add onClick={() => guard(() => openEdit(null))}>{t("tk.addRow")}</button>)}
      {err && !dialog && <p className="err sm no-print" role="alert">{err}</p>}
      {colDlg && <CustomColumns custom={custom} dlg={colDlg} setDlg={setColDlg} platform={platform} name={name} reload={loadCustom} />}
      {ed && createPortal(heads.map((h, k) => {
        const f = rowEdit.fields.find((x) => x.col === h.key || x.col === h.label);
        const last = k === heads.length - 1;
        const set = (v) => setEd((x) => ({ ...x, values: { ...x.values, [f.name]: v } }));
        return (
          <td key={h.key}>
            {f ? (f.readOnly
              ? <input aria-label={h.label} dir="ltr" value={f.readOnly(ed.values)} readOnly />
              : f.type === "select"
              ? <select aria-label={h.label} value={ed.values[f.name] ?? ""} onChange={(e) => set(e.target.value)}>
                  <option value="">—</option>{(f.options || []).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              : <input aria-label={h.label} type={f.type === "number" ? "number" : f.type === "date" ? "date" : "text"} step="any"
                  dir={f.type === "text" ? "auto" : "ltr"} value={ed.values[f.name] ?? ""} onChange={(e) => set(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") saveEdit(); if (e.key === "Escape") closeEdit(); }} />)
              : ed.row ? <span className="tk-ed-ro">{ed.row.cells[h.i]?.textContent || ""}</span> : null}
            {last && (
              <span className="tk-ed-btns">
                <button type="button" className="btn sm" data-tk-save disabled={busy} onClick={saveEdit}>{t("common.save")}</button>
                <button type="button" className="btn ghost sm" onClick={closeEdit}>{t("common.cancel")}</button>
                {ed.row && onDelete && <button type="button" className="btn ghost sm danger" onClick={async () => { if (await deleteRows([ed.row])) closeEdit(); }}>{deleteLabel}</button>}
              </span>)}
          </td>);
      }), ed.tr)}
      {leave && createPortal(
        <div className="tk-leave card" role="alertdialog" aria-label={t("tk.leaveTitle")} data-tk-leave>
          <b>{t("tk.leaveTitle")}</b>
          <p style={{ display: "flex", gap: 6, marginTop: 8 }}>
            <button type="button" className="btn sm" onClick={async () => { const nx = leave.next; setLeave(null); if (await saveEdit(false)) nx(); }}>{t("tk.leaveSave")}</button>
            <button type="button" className="btn ghost sm" onClick={() => { const nx = leave.next; setLeave(null); closeEdit(); nx(); }}>{t("tk.leaveDrop")}</button></p>
        </div>, document.body)}
      {rowMenu && createPortal(
        <RowMenu x={rowMenu.x} y={rowMenu.y} label={t("tk.rowMenu")} onClose={() => setRowMenu(null)}>
          {(() => {
            const r = rowMenu.row, k = r.dataset.key || null;
            const many = picksOf().has(r) ? picked() : [r];
            const done = () => setRowMenu(null);
            return <>
              <button type="button" role="menuitem" onClick={() => { done(); pick({ target: r.cells[0] || r, type: "dblclick" }); }}>{t("tk.view")}</button>
              {rowEdit && k && mayEditRow(r) && <button type="button" role="menuitem" onClick={() => { done(); guard(() => openEdit(r)); }}>{t("tk.edit")}</button>}
              {!rowEdit && onEdit && k && <button type="button" role="menuitem" onClick={() => { done(); onEdit(k); }}>{editLabel}</button>}
              {rowEdit?.onAdd && <button type="button" role="menuitem" onClick={() => { done(); guard(() => openEdit(null)); }}>{t("tk.add")}</button>}
              <button type="button" role="menuitem" onClick={() => { done(); copyRows(many); }}>{t("tk.copy")}</button>
              {onDelete && <button type="button" role="menuitem" onClick={() => { done(); cutRows(many); }}>{t("tk.cut")}</button>}
              {paste && <button type="button" role="menuitem" disabled={!clip} onClick={async () => { done(); if (await paste(clip)) setClip(null); }}>{t("tk.pasteShort")}</button>}
              {onDelete && <button type="button" role="menuitem" className="danger" onClick={() => { done(); deleteRows(many); }}>{deleteLabel}</button>}
            </>;
          })()}
        </RowMenu>, document.body)}
      {showBar && (
        <PagerBar
          t={t} num={num} meta={meta} size={lay.size || 0}
          onSize={(n) => setLay((l) => ({ ...l, size: n }))}
          onPage={(p) => setPage(p)}
        />
      )}
      {exportPop && createPortal(
        <ExportPop
          Pop={Pop} rect={exportPop.rect} dir={dir} t={t}
          onClose={() => setExportPop(null)}
          onXlsx={exportXlsx} onCsv={exportCsv} onJson={exportJson}
          onCopyTsv={copyTsv} onCopyMd={copyMd} onPrint={printTable}
        />, document.body)}
      {viewsPop && createPortal(
        <ViewsPop
          Pop={Pop} rect={viewsPop.rect} dir={dir} t={t} views={views}
          onClose={() => setViewsPop(null)}
          onSave={(label) => saveView(label, { lay, filters, q })}
          onApply={(v) => {
            if (v.lay) setLay({ ...EMPTY, ...v.lay });
            setFilters(v.filters || {});
            setQ(v.q || "");
            setCollapsed(new Set());
          }}
          onDelete={deleteView}
        />, document.body)}
      {menu && createPortal(
        <ColumnMenu h={heads.find((x) => x.key === menu.key)} rect={menu.rect} dir={dir} t={t} num={num} lay={lay}
                    filter={filters[menu.key] || {}} values={valuesOf(menu.key)}
                    onClose={() => setMenu(null)}
                    onSort={(d) => sortBy(menu.key, d, false)}
                    onFilter={(f) => setFilters((all) => ({ ...all, [menu.key]: f }))}
                    onAgg={(f) => setLay((l) => ({ ...l, aggs: { ...l.aggs, [menu.key]: f } }))}
                    onPin={() => toggleIn("pinned", menu.key)}
                    onHide={() => { toggleIn("hidden", menu.key, true); setMenu(null); }}
                    onGroup={() => { setCollapsed(new Set()); setLay((l) => ({ ...l, group: l.group === menu.key ? null : menu.key })); setMenu(null); }} />,
        document.body)}
      {chooser && createPortal(
        <Chooser rect={chooser.rect} dir={dir} t={t} num={num} heads={heads} order={fullOrder(heads, lay)} lay={lay}
                 onClose={() => setChooser(null)}
                 onShow={(k, on) => toggleIn("hidden", k, !on)}
                 onPin={(k) => toggleIn("pinned", k)}
                 onStep={stepCol}
                 onAutoFit={() => setLay((l) => ({ ...l, widths: {} }))}
                 onShowAll={() => setLay((l) => ({ ...l, hidden: [] }))}
                 onReset={() => { resetLay(); setFilters({}); setCollapsed(new Set()); setChooser(null); }} />,
        document.body)}
      {dialog === "view" && sel && createPortal(
        <InspectorDrawer
          t={t} num={num} title={title} cells={cells}
          rowIndex={selRowIndex} totalRows={visibleRowsList.length}
          onPrev={selRowIndex > 0 ? () => stepSelectedRow(-1) : null}
          onNext={selRowIndex >= 0 && selRowIndex < visibleRowsList.length - 1 ? () => stepSelectedRow(1) : null}
          canEditAction={!!(onEdit && editGate === true)}
          onEditAction={() => { setDialog(null); onEdit(sel.key); }}
          editLabel={editLabel}
          canDeleteAction={!!(onDelete && delGate === true)}
          onDeleteAction={() => openDelete()}
          deleteLabel={deleteLabel}
          extra={view && sel.key ? view(sel.key) : null}
          onClose={() => setDialog(null)}
        />, document.body)}
      {dialog === "delete" && sel && createPortal(
        <div className="tk-view" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) setDialog(null); }}
             onKeyDown={(e) => { if (e.key === "Escape") setDialog(null); }}>
          <div role="dialog" aria-modal="true" aria-label={`${deleteLabel} ${title}`}>
            <header><b>{t("tk.deleteQ", { label: deleteLabel })}</b><span className="muted sm">{title}</span>
              <button type="button" autoFocus onClick={() => setDialog(null)}><Icon name="x" size={13} /> {t("common.close")}</button></header>
            <dl>{cells.map(([h, v], i) => <FragmentPair key={i} h={h} v={v} />)}</dl>
            <div className="tk-extra">
              {probe === "…" ? <p className="muted">{t("tk.checking")}</p>
                : probe === true ? <p>{t("tk.deleteSure")}</p>
                : <p className="err tk-blocked">{probe}</p>}
              {err && <p className="err">{err}</p>}
              <div style={{ display: "flex", gap: 8 }}>
                {probe === true && <button type="button" className="btn danger" disabled={busy || delGate !== true} onClick={doDelete}>{busy ? "…" : t("tk.deleteFinal", { label: deleteLabel })}</button>}
                <button type="button" className="btn ghost" onClick={() => setDialog(null)}>{t("common.cancel")}</button>
              </div>
            </div>
          </div>
        </div>, document.body)}
    </div>
  );
}

function FragmentPair({ h, v }) {
  return <><dt>{h || "—"}</dt><dd>{v || <span className="muted">—</span>}</dd></>;
}

/** A popover beside a heading or a button, kept inside the window, closed by Escape or a click elsewhere. */
/** The right-click menu: a floating panel, closed on a click outside it or Escape (not on a scroll or on dragging it by its grip). */
function RowMenu({ x, y, label, onClose, children }) {
  return (
    <FloatBox className="tk-rowmenu card" role="menu" aria-label={label} style={{ left: x, top: y }} onClose={onClose} onClick={(e) => e.stopPropagation()} data-tk-rowmenu>
      {children}
    </FloatBox>);
}

function Pop({ rect, dir, width = 280, onClose, label, children }) {
  const f = useFloat();
  const ref = f.ref;
  useEffect(() => {
    const down = (e) => { if (ref.current && !ref.current.contains(e.target)) onClose(); };
    const key = (e) => { if (e.key === "Escape") onClose(); };
    const t = setTimeout(() => document.addEventListener("pointerdown", down), 0);
    document.addEventListener("keydown", key);
    return () => { clearTimeout(t); document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key); };
  }, [onClose]);
  const vw = typeof window === "undefined" ? 1200 : window.innerWidth;
  const left = Math.max(8, Math.min(vw - width - 8, dir === "rtl" ? rect.left : rect.right - width));
  return (
    <div ref={ref} className="tk-pop float-panel" role="dialog" aria-label={label} dir={dir}
         style={{ left, top: Math.min(rect.bottom + 4, (typeof window === "undefined" ? 800 : window.innerHeight) - 120), width, ...f.style }}>
      {f.grip}{children}
    </div>
  );
}

function ColumnMenu({ h, rect, dir, t, num, lay, filter, values, onClose, onSort, onFilter, onAgg, onPin, onHide, onGroup }) {
  const [find, setFind] = useState("");
  if (!h) return null;
  const s = (lay.sort || []).find((x) => x.k === h.key);
  const allowed = filter.vals ? new Set(filter.vals) : null;
  const shownValues = find ? values.filter(([v]) => norm(v).includes(norm(find))) : values;
  const setVals = (next) => onFilter({ ...filter, vals: next && next.length === values.length ? undefined : next });
  return (
    <Pop rect={rect} dir={dir} width={300} onClose={onClose} label={t("tk.colMenu", { name: h.label })}>
      <div className="tk-pop-h">{h.label}</div>
      <div className="tk-pop-row">
        <button type="button" className={s?.dir === 1 ? "on" : ""} onClick={() => onSort(1)}>▲ {t("tk.sortAsc")}</button>
        <button type="button" className={s?.dir === -1 ? "on" : ""} onClick={() => onSort(-1)}>▼ {t("tk.sortDesc")}</button>
        {s && <button type="button" onClick={() => onSort(0)}>{t("tk.unsort")}</button>}
      </div>
      <p className="tk-pop-hint">{t("tk.sortAdd")}</p>
      <fieldset>
        <legend>{t("tk.filter")}</legend>
        <input type="search" placeholder={t("tk.filterText")} aria-label={t("tk.filterText")} value={filter.text || ""}
               onChange={(e) => onFilter({ ...filter, text: e.target.value })} />
        <div className="tk-pop-row">
          <input placeholder={t("tk.filterFrom")} aria-label={t("tk.filterFrom")} value={filter.from || ""} onChange={(e) => onFilter({ ...filter, from: e.target.value })} />
          <input placeholder={t("tk.filterTo")} aria-label={t("tk.filterTo")} value={filter.to || ""} onChange={(e) => onFilter({ ...filter, to: e.target.value })} />
        </div>
        <div className="tk-pop-row tk-pop-vals-h">
          <span>{t("tk.filterValues")}</span>
          <button type="button" onClick={() => setVals(undefined)}>{t("tk.filterAll")}</button>
          <button type="button" onClick={() => setVals([])}>{t("tk.filterNone")}</button>
        </div>
        {values.length > 8 && <input type="search" placeholder="…" aria-label={t("tk.filterValues")} value={find} onChange={(e) => setFind(e.target.value)} />}
        <div className="tk-pop-vals">
          {shownValues.map(([v, n]) => (
            <label key={v}>
              <input type="checkbox" checked={!allowed || allowed.has(v)}
                     onChange={(e) => {
                       const cur = allowed ? [...allowed] : values.map(([x]) => x);
                       setVals(e.target.checked ? [...new Set([...cur, v])] : cur.filter((x) => x !== v));
                     }} />
              <span className="v">{v || t("tk.empty")}</span><span className="n">{num(n)}</span>
            </label>
          ))}
        </div>
        {active(filter) && <button type="button" onClick={() => onFilter({})}>{t("tk.filterClear")}</button>}
      </fieldset>
      <label className="tk-pop-agg">{t("tk.agg")}
        <select value={lay.aggs?.[h.key] || "none"} onChange={(e) => onAgg(e.target.value)}>
          {["none", "sum", "avg", "min", "max", "count"].map((f) => <option key={f} value={f}>{t(`tk.agg.${f}`)}</option>)}
        </select>
      </label>
      <div className="tk-pop-row">
        <button type="button" onClick={onPin}><Icon name="pin" size={12} /> {(lay.pinned || []).includes(h.key) ? t("tk.unpin") : t("tk.pin")}</button>
        <button type="button" onClick={onGroup}><Icon name="layers" size={12} /> {lay.group === h.key ? t("tk.noGroup") : t("tk.groupHere")}</button>
        <button type="button" onClick={onHide}><Icon name="x" size={12} /> {t("tk.hide")}</button>
      </div>
    </Pop>
  );
}

function Chooser({ rect, dir, t, num, heads, order, lay, onClose, onShow, onPin, onStep, onAutoFit, onShowAll, onReset }) {
  const [find, setFind] = useState("");
  const byKey = new Map(heads.map((h) => [h.key, h]));
  const hidden = new Set(lay.hidden || []);
  const pinned = new Set(lay.pinned || []);
  const visibleN = order.filter((k) => byKey.has(k) && !hidden.has(k)).length;
  const shownOrder = find ? order.filter((k) => norm(byKey.get(k)?.label || k).includes(norm(find))) : order;
  return (
    <Pop rect={rect} dir={dir} width={330} onClose={onClose} label={t("tk.columns")}>
      <div className="tk-pop-h">
        <span>{t("tk.columns")}</span>
        <span className="muted sm">{num(visibleN)} / {num(order.length)}</span>
      </div>
      <p className="tk-pop-hint">{t("tk.dragHint")}</p>
      {order.length > 6 && (
        <input type="search" value={find} placeholder={t("tk.searchCols")} aria-label={t("tk.searchCols")} onChange={(e) => setFind(e.target.value)} />
      )}
      <ol className="tk-chooser">
        {shownOrder.map((k) => {
          const h = byKey.get(k);
          if (!h) return null;
          const n = order.indexOf(k);
          return (
            <li key={k}>
              <label><input type="checkbox" checked={!hidden.has(k)} onChange={(e) => onShow(k, e.target.checked)} /> {h.label || `#${h.i + 1}`}</label>
              <button type="button" className={pinned.has(k) ? "on" : ""} title={pinned.has(k) ? t("tk.unpin") : t("tk.pin")} aria-pressed={pinned.has(k)} onClick={() => onPin(k)}><Icon name="pin" size={12} /></button>
              <button type="button" title={t("tk.moveUp")} aria-label={`${t("tk.moveUp")}: ${h.label}`} disabled={n === 0} onClick={() => onStep(k, -1)}><Icon name="chevronUp" size={12} /></button>
              <button type="button" title={t("tk.moveDown")} aria-label={`${t("tk.moveDown")}: ${h.label}`} disabled={n === order.length - 1} onClick={() => onStep(k, 1)}><Icon name="chevronDown" size={12} /></button>
            </li>
          );
        })}
      </ol>
      <div className="tk-pop-row">
        <button type="button" onClick={onShowAll}>{t("tk.showAll")}</button>
        {Object.keys(lay.widths || {}).length > 0 && <button type="button" onClick={onAutoFit}>{t("tk.autoFit")}</button>}
        <button type="button" title={t("tk.resetTitle")} onClick={onReset}><Icon name="rotateCcw" size={12} /> {t("tk.reset")}</button>
      </div>
    </Pop>
  );
}

// ── the layout a table remembers ─────────────────────────────────────────
const EMPTY = { mode: null, hidden: [], order: [], widths: {}, pinned: [], group: null, aggs: {}, size: 0, sort: [], density: null, wrap: false };
function useLayout(name) {
  const key = `epc.tk.${name}`;
  const [lay, setRaw] = useState(EMPTY);
  useEffect(() => {
    try { const v = JSON.parse(localStorage.getItem(key) || "null"); if (v && typeof v === "object") setRaw({ ...EMPTY, ...v }); } catch { /* private mode */ }
  }, [key]);
  const setLay = useCallback((fn) => setRaw((cur) => {
    const next = typeof fn === "function" ? fn(cur) : { ...cur, ...fn };
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* private mode */ }
    return next;
  }), [key]);
  const reset = useCallback(() => setRaw((cur) => {
    const next = { ...EMPTY, mode: cur.mode };
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* private mode */ }
    return next;
  }), [key]);
  return [lay, setLay, reset];
}

function useSavedViews(name) {
  const key = `epc.tk.views.${name}`;
  const [views, setViews] = useState([]);
  useEffect(() => {
    try { const v = JSON.parse(localStorage.getItem(key) || "[]"); if (Array.isArray(v)) setViews(v); } catch {}
  }, [key]);
  const persist = useCallback((next) => {
    setViews(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch {}
  }, [key]);
  const saveView = useCallback((label, snapshot) => {
    const entry = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, name: label, ...snapshot };
    persist([entry, ...views.filter((v) => v.name !== label)].slice(0, 15));
  }, [views, persist]);
  const deleteView = useCallback((id) => {
    persist(views.filter((v) => v.id !== id));
  }, [views, persist]);
  return { views, saveView, deleteView };
}

/** Every column in the order the person set (new columns at the end). */
function fullOrder(heads, lay) {
  const all = heads.map((h) => h.key);
  const known = new Set(all);
  const set = (lay.order || []).filter((k) => known.has(k));
  return [...set, ...all.filter((k) => !set.includes(k))];
}
/** The columns shown, in their order: pinned ones first. */
function displayOrder(heads, lay) {
  const hidden = new Set(lay.hidden || []);
  const pinned = new Set(lay.pinned || []);
  const o = fullOrder(heads, lay).filter((k) => !hidden.has(k));
  return [...o.filter((k) => pinned.has(k)), ...o.filter((k) => !pinned.has(k))];
}

/** This table's columns as CSS: each one's place and visibility, and in the grid its width and pin. */
function layoutCss(sel, mode, heads, disp, lay, pinOff, live) {
  if (!heads.length) return "";
  const pos = new Map(disp.map((k, n) => [k, n]));
  const nth = (h, part = "") => `${sel} .dtable ${part}tr > :nth-child(${h.i + 1})`;
  if (mode === "table") {
    const hiddenRules = heads.filter((h) => !pos.has(h.key)).map((h) => `${nth(h)}{display:none}`);
    return hiddenRules.join("\n");
  }
  const out = [];
  for (const h of heads) out.push(pos.has(h.key) ? `${nth(h)}{order:${pos.get(h.key)}}` : `${nth(h)}{display:none}`);
  const byKey = new Map(heads.map((h) => [h.key, h]));
  if (mode === "grid") {
    const w = (k) => { const v = live?.key === k ? live.w : lay.widths?.[k]; return v ? `${Math.round(v)}px` : "fit-content(340px)"; };
    out.push(`${sel} .dtable{grid-template-columns:${disp.map(w).join(" ")} minmax(0,1fr)}`);
    const pins = disp.filter((k) => (lay.pinned || []).includes(k) && pinOff[k] !== undefined);
    for (const k of pins) {
      const h = byKey.get(k);
      out.push(`${nth(h)}{position:sticky;inset-inline-start:${pinOff[k]}px;z-index:2}`);
      out.push(`${nth(h, "thead ")}{z-index:5}`);
    }
    if (pins.length) out.push(`${nth(byKey.get(pins[pins.length - 1]))}{box-shadow:var(--pin-edge)}`);
  }
  if (mode === "cards" && disp.length) {
    const h = byKey.get(disp[0]);
    out.push(`${sel} .dtable tbody tr:not(.tk-grp):not([data-tk-detail]) > :nth-child(${h.i + 1}){grid-template-columns:1fr;font-weight:600;font-size:13.5px;padding-bottom:6px;margin-bottom:4px;border-bottom:1px solid var(--rule-soft)}`);
    out.push(`${sel} .dtable tbody tr:not(.tk-grp):not([data-tk-detail]) > :nth-child(${h.i + 1})::before{display:none}`);
  }
  return out.join("\n");
}

/** Fold React's own insertions and removals into the order it believes in. */
function absorb(s, records) {
  for (const rec of records) {
    if (rec.type !== "childList" || rec.target !== s.tbody) continue;
    const added = [...rec.addedNodes].filter((n) => n.nodeName === "TR" && own(n));
    const replaced = new Set([...rec.removedNodes, ...added]);
    if (replaced.size) s.orig = s.orig.filter((r) => !replaced.has(r));
    if (!added.length) continue;
    const at = rec.nextSibling ? s.orig.indexOf(rec.nextSibling) : -1;
    if (at < 0) s.orig.push(...added);
    else s.orig.splice(at, 0, ...added);
  }
}

/** A group's heading row: this kit's own, one cell per column so it lines up with the grid. */
function groupRow(s, v, n) {
  let tr = s.grp.get(v);
  if (!tr || tr.cells.length !== n) {
    tr?.remove();
    tr = document.createElement("tr");
    tr.className = "tk-grp";
    tr.dataset.tkGrp = v;
    for (let k = 0; k < n; k++) tr.appendChild(document.createElement("td"));
    s.grp.set(v, tr);
  }
  return tr;
}
/** The totals footer: this kit's own <tfoot>, one cell per column. */
function footRow(s, table, n) {
  if (!s.foot || s.foot.rows[0]?.cells.length !== n || s.foot.parentNode !== table) {
    s.foot?.remove();
    const f = document.createElement("tfoot");
    f.className = "tk-foot";
    const tr = f.appendChild(document.createElement("tr"));
    for (let k = 0; k < n; k++) tr.appendChild(document.createElement("td"));
    table.appendChild(f);
    s.foot = f;
  }
  return s.foot;
}

const own = (r) => !r.classList?.contains("tk-grp") && !r.classList?.contains("tk-edit");
// the box drawn at the start of a row's first cell: a click within this many pixels of the cell's start picks the row
const BOX = 24;
const inBox = (cell, x, dir) => { const r = cell.getBoundingClientRect(); return dir === "rtl" ? r.right - x <= BOX : x - r.left <= BOX; };
const isDetail = (r) => r.cells.length === 1 && r.cells[0].colSpan > 1;
// A cell's text as a person reads it: what is typed or picked in its field when it holds one (a table that
// edits its rows in place has inputs and selects, whose textContent is empty), else its text.
const cellText = (c) => {
  const f = c?.querySelector?.("input:not([type=checkbox]):not([type=radio]):not([type=hidden]),select,textarea");
  const v = f ? (f.tagName === "SELECT" ? (f.selectedOptions?.[0]?.textContent ?? "") : f.value) : (c?.textContent || "");
  return String(v).replace(/\s+/g, " ").trim();
};
const cellOf = (r, i) => cellText(r.cells[i]);
const flag = (el, k, on) => { if (on) { if (!(k in el.dataset)) el.dataset[k] = ""; } else if (k in el.dataset) delete el.dataset[k]; };
const DIGITS = { "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4", "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",   // i18n: letters and digits the search and sort normalise, not text shown
  "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9" };   // i18n: letters and digits the search and sort normalise, not text shown
const latin = (t) => String(t).replace(/[۰-۹٠-٩]/g, (d) => DIGITS[d]);   // i18n: letters and digits the search and sort normalise, not text shown
function norm(t) {
  return latin(t).replace(/ي/g, "ی").replace(/ك/g, "ک").replace(/[‌‏‎]/g, "").replace(/\s+/g, " ").toLowerCase().trim();   // i18n: letters and digits the search and sort normalise, not text shown
}
const isBlank = (t) => /^[—–\-]?$/.test(String(t).trim());
const sortLocale = new Intl.Collator("fa", { numeric: true });

function sortKey(value) {
  const clean = latin(value).replace(/[,٬]/g, "");   // i18n: normalise the thousands separator for sorting
  const text = isBlank(clean) ? "" : clean;
  const number = /^-?\d+(\.\d+)?%?$/.test(text.trim()) ? parseFloat(text) : NaN;
  return { text, number };
}

function compareKeys(a, b) {
  if (Number.isFinite(a.number) && Number.isFinite(b.number)) return a.number - b.number;
  if (!a.text || !b.text) return Number(!a.text) - Number(!b.text);
  return sortLocale.compare(a.text, b.text);
}

function compare(a, b) {
  return compareKeys(sortKey(a), sortKey(b));
}
/** A cell as a number, when it is one ("1,234.5", "۱۲٫۵", "40%"); otherwise NaN. */
function toNum(v) {
  const x = latin(v).replace(/٫/g, ".").replace(/[,٬\s]/g, "").replace(/%$/, "");   // i18n: letters and digits the search and sort normalise, not text shown
  return /^-?\d+(\.\d+)?$/.test(x) ? parseFloat(x) : NaN;
}
const active = (f) => !!f && (f.vals !== undefined || !!f.text || !!f.from || !!f.to);
function passes(v, f) {
  if (f.vals && !f.vals.includes(v)) return false;
  if (f.text && !norm(v).includes(norm(f.text))) return false;
  if ((f.from || f.to) && isBlank(v)) return false;
  if (f.from && compare(v, f.from) < 0) return false;
  if (f.to && compare(v, f.to) > 0) return false;
  return true;
}
function aggregate(cells, f, fmt) {
  if (f === "count") return fmt(cells.filter((v) => !isBlank(v)).length);
  const ns = cells.map(toNum).filter(Number.isFinite);
  if (!ns.length) return "—";
  const sum = ns.reduce((a, b) => a + b, 0);
  const v = f === "sum" ? sum : f === "avg" ? sum / ns.length : f === "min" ? Math.min(...ns) : f === "max" ? Math.max(...ns) : NaN;
  return Number.isFinite(v) ? fmt(Math.round(v * 100) / 100) : "";
}
/** A cell for Excel: a number stays a number, unless it is a code with leading zeros. */
function asCell(v) {
  const n = toNum(v);
  return Number.isFinite(n) && !/^0\d/.test(latin(v).trim()) ? n : v;
}
function download(blob, file) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = file;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ── the project's columns (custom_field, migration 085) ─────────────────


/**
 * The project's columns as cells at the end of the heading and of every keyed
 * row, in their order, and nowhere else (a detail row keeps its one cell).
 * Runs inside `apply`, with the observer off, so moving them back to the end
 * after React added a cell is not taken for a change of the page's own.
 */
function syncCustom(table, s) {
  const c = s.custom;
  if (!c?.fields.length && !s.hasCustomCells) return;
  const want = c?.fields.length && s.orig.some((r) => r.dataset.key) ? c.fields : [];
  s.hasCustomCells = want.length > 0;
  const place = (row, make, fill) => {
    for (const x of [...row.cells]) if (x.dataset.tkCustom && !want.some((f) => f.id === x.dataset.tkCustom)) x.remove();
    const cells = want.map((f) => {
      let x = [...row.cells].find((y) => y.dataset.tkCustom === f.id);
      if (!x) { x = make(); x.dataset.tkCustom = f.id; }
      fill(x, f);
      return x;
    });
    // kept last and in order: moved only when they are not
    const tail = [...row.cells].slice(row.cells.length - cells.length);
    if (cells.some((x, k) => tail[k] !== x)) for (const x of cells) row.appendChild(x);
  };
  const head = table.tHead?.rows?.[0];
  if (head) place(head, () => document.createElement("th"), (th, f) => { if (th.textContent !== f.label) th.textContent = f.label; th.dataset.tkType = f.data_type; });
  for (const r of s.orig) {
    if (isDetail(r) || r.classList.contains("tk-grp")) continue;
    const key = r.dataset.key;
    place(r, () => { const td = document.createElement("td"); td.className = "tk-custom"; return td; }, (td, f) => {
      if (!td.dataset.tkWired) { td.dataset.tkWired = "1"; wireCustom(td, s); }
      td.dataset.tkRow = key || "";
      if (td.dataset.tkEditing) return;
      const text = key ? showCustom(c, f, c.values.get(`${f.id}|${key}`)) : "";
      if (td.textContent !== text) td.textContent = text;
    });
  }
}

/** A custom cell, clicked: its value in a field of its type; Enter or leaving saves, Escape cancels. Nothing of the click reaches the row. */
function wireCustom(td, s) {
  const stop = (e) => e.stopPropagation();
  td.addEventListener("dblclick", stop);
  td.addEventListener("pointerdown", stop);
  td.addEventListener("click", (e) => {
    e.stopPropagation();
    const c = s.custom;
    const f = c?.fields.find((x) => x.id === td.dataset.tkCustom);
    const key = td.dataset.tkRow;
    if (!f || !key || !c.may?.fill || td.dataset.tkEditing) return;
    const now = c.values.get(`${f.id}|${key}`) ?? "";
    let input;
    if (f.data_type === "list" || f.data_type === "bool") {
      input = document.createElement("select");
      const opts = f.data_type === "bool" ? [["", "—"], ["true", c.yes], ["false", c.no]] : [["", "—"], ...f.options.map((o) => [o, o])];
      for (const [v, l] of opts) { const o = document.createElement("option"); o.value = v; o.textContent = l; input.appendChild(o); }
    } else {
      input = document.createElement("input");
      input.type = f.data_type === "number" ? "number" : f.data_type === "date" ? "date" : "text";
      if (f.data_type === "number") input.step = "any";
    }
    input.value = now;
    input.setAttribute("aria-label", f.label);
    input.className = "tk-custom-input";
    td.dataset.tkEditing = "1";
    td.textContent = "";
    td.appendChild(input);
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      const v = input.value;
      if (save && v !== now) await c.save(f, key, v);
      delete td.dataset.tkEditing;
      td.textContent = showCustom(s.custom || c, f, (s.custom || c).values.get(`${f.id}|${key}`));
    };
    input.addEventListener("keydown", (k) => { k.stopPropagation(); if (k.key === "Enter") finish(true); if (k.key === "Escape") finish(false); });
    input.addEventListener("blur", () => finish(true));
    if (input.tagName === "SELECT") input.addEventListener("change", () => input.blur());
    input.focus();
  });
}


