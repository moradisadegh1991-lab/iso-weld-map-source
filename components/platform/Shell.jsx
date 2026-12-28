"use client";
import { rowNavigation } from "../../lib/client/row-navigation.mjs";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { usePlatform } from "../../lib/client/platform.mjs";
import { navigationFor, formsForContract, activeTab, tileAllowed } from "../../lib/platform/navigation.mjs";
import { AREAS } from "../../lib/platform/areas.mjs";
import { can } from "../../lib/authz.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";
import { localizeNav } from "../../lib/i18n/nav.mjs";
import SignIn from "./SignIn";
import ErrorBoundary from "./ErrorBoundary";
import { Icon, SectionIcon } from "../ui/Icon";

/**
 * The frame every page sits in.
 *
 * It is also the authentication gate: a signed-out visitor gets the login
 * form and nothing else, so no page has to remember to check. The one page
 * outside the gate is /setup, which a new account opens from its one-time
 * link before it has a password.
 *
 * The menu is the member's: the sections their role may open, within the
 * work areas their membership names (lib/platform/areas.mjs). A section's
 * pages are tabs across the top of the page, not separate menu entries.
 * The menu searches every tab (Ctrl+K), its groups fold and remember it, it
 * narrows to icons, and on a phone it is a drawer.
 */
export const ROLE_FA = { viewer: "بیننده", qc: "کنترل کیفیت", engineer: "مهندس", admin: "مدیر پروژه", designer: "طراح", contracts: "امور قراردادها", finance: "مالی", hr: "منابع انسانی", developer: "توسعه‌دهنده" };   // i18n: kept for /admin until that page is translated
const store = {
  get: (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

/** The light/dark switch of the top bar: the person's theme setting (lib/client/prefs.mjs), "match system" resolved to what shows. */
export function useTheme() {
  const { prefs, setPref } = usePrefs();
  const [shown, setShown] = useState("dark");
  useEffect(() => { setShown(document.documentElement.dataset.theme === "light" ? "light" : "dark"); }, [prefs.theme]);
  const toggle = () => setPref("theme", shown === "light" ? "dark" : "light");
  return [shown, toggle];
}

export default function Shell({ children }) {
  const p = usePlatform();
  const { t } = usePrefs();
  const pathname = usePathname() || "/";
  if (pathname.startsWith("/setup")) return <>{children}</>;

  if (p.status === "loading") {
    return <div className="signin"><p className="muted">{t("common.loading")}</p></div>;
  }
  if (p.status === "error") {
    // Deliberately NOT the login form: asking for a password when the server
    // is merely unreachable invites people to type it into a page that
    // cannot check it.
    return (
      <div className="signin">
        <div className="card" style={{ maxWidth: 420 }}>
          <h2>{t("common.unavailable")}</h2>
          <p className="muted sm">{p.error}</p>
          <button className="btn ghost" onClick={p.reload}>{t("common.retry")}</button>
        </div>
      </div>
    );
  }
  if (p.status === "anon") return <SignIn />;
  return <Frame p={p} pathname={pathname}>{children}</Frame>;
}

function Frame({ p, pathname, children }) {
  const router = useRouter();
  const { t, lang, locale, setPref } = usePrefs();
  const [theme, toggleTheme] = useTheme();
  const roleName = (r) => (r ? t(`role.${r}`) : "—");
  const [rail, setRail] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [openGroup, setOpenGroup] = useState(undefined);
  const [openSection, setOpenSection] = useState(undefined);
  const activeRow = useRef(null);
  const [q, setQ] = useState("");
  const [menu, setMenu] = useState(false);
  const search = useRef(null);

  useEffect(() => { setRail(store.get("epc.nav.rail", false)); }, []);
  useEffect(() => { setDrawer(false); setMenu(false); }, [pathname]);
  // Ctrl/⌘+K: the menu's search, from anywhere.
  useEffect(() => {
    const k = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (window.matchMedia("(max-width: 900px)").matches) setDrawer(true);
        if (rail) { setRail(false); store.set("epc.nav.rail", false); setTimeout(() => search.current?.focus(), 0); }
        else search.current?.focus();
      }
      if (e.key === "Escape") { setMenu(false); setDrawer(false); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [rail]);

  const planningHeader = /^\/eps\/(wbs(?:\/preview)?|activities(?:\/preview)?|planning(?:\/preview)?|progress(?:\/(?:preview|days))?)\/?$/.test(pathname);
  const areas = Array.isArray(p.project?.areas) ? p.project.areas : [];
  const rawTiles = p.project?.contractTiles?.[p.contractId] ?? p.project?.tiles ?? [];
  const membership = { role: p.role, areas, tiles: Array.isArray(rawTiles) ? rawTiles : [], party: p.project?.inspection_party || null };
  const forms = Array.isArray(p.project?.forms) ? p.project.forms : [];
  const projects = Array.isArray(p.projects) ? p.projects : [];
  const nav = localizeNav(navigationFor(membership, can, { forms: formsForContract(forms, p.contractId) }), lang);
  const tab = activeTab(pathname, forms);
  const here = tab && { ...tab, title: nav.flatMap((g) => g.items.flatMap((s) => s.tabs)).find((x) => x.href === tab.href)?.title || tab.title };
  const section = nav.flatMap((g) => g.items).find((s) => s.key === here?.section) || null;
  // A page this person's role does not open (a designer on the launchpad)
  // sends them to the first page it does, instead of a page of refusals.
  const allowed = nav.flatMap((g) => g.items.flatMap((s) => s.tabs.map((t) => t.href)));
  const firstAllowed = nav[0]?.items[0]?.href || null;
  const openingReport = typeof window !== "undefined"
    && (new URLSearchParams(window.location.search).has("report") || new URLSearchParams(window.location.search).has("id"))
    && (/^\/forms\/[^/]+(\/print)?$/.test(pathname) || pathname === "/contract-reports" || pathname === "/contract-reports/print"
      || pathname === "/daily-reports" || pathname === "/daily-reports/print")
    && (!here || tileAllowed(membership, here.href));
  const blocked = !!(p.projectId && p.role && here && firstAllowed && !allowed.includes(here.href) && !openingReport);
  useEffect(() => { if (blocked) router.replace(firstAllowed); }, [blocked, firstAllowed, router]);
  // Search finds a page by its tab, its section or its group.
  const found = useMemo(() => {
    const n = q.trim().toLowerCase();
    if (!n) return null;
    return nav.flatMap((g) => g.items.flatMap((s) => s.tabs
      .filter((x) => `${x.title} ${s.title} ${s.desc || ""} ${g.label}`.toLowerCase().includes(n))
      .map((x) => ({ ...x, key: x.href, icon: s.icon, title: s.tabs.length > 1 ? `${s.title} › ${x.title}` : s.title, desc: s.desc, status: "live" }))));
  }, [q, nav]);

  const toggleRail = () => { const v = !rail; setRail(v); store.set("epc.nav.rail", v); };
  const name = p.user?.displayName || p.user?.email || "";
  const initials = name.trim().charAt(0).toUpperCase() || "?";
  const groupOf = nav.find((g) => g.items.some((i) => i.key === here?.section));

  return (
    <div className={`shell ${rail ? "rail" : ""} ${drawer ? "drawer" : ""}`}>
      <header className="topbar">
        <button className="hamb" aria-label={t("shell.menu")} onClick={() => setDrawer(!drawer)}>
          <Icon name="menu" size={16} />
        </button>
        <span className="brand">
          <span className="logo" aria-hidden="true">E</span>
          <span className="t" dir="ltr">EPC Platform</span>
        </span>
        {planningHeader && <div className="pms-languages" dir="ltr">
          {["fa", "en", "ar"].map((code) => <button type="button" key={code} lang={code}
            aria-pressed={lang === code} onClick={() => setPref("lang", code)}>{code}</button>)}
        </div>}
        {projects.length > 0 ? <ContractPicker p={p} projects={projects} /> : <span className="crumb">{t("shell.noProjects")}</span>}
        {planningHeader && <div id="pms-header-selectors" />}
        {section && !planningHeader && <span className="crumb">{groupOf ? `${groupOf.label} ›` : ""} {section.tabs.length > 1 ? `${section.title} ›` : ""} <b style={{ color: "var(--ink)", fontWeight: 500 }}>{here.title}</b></span>}
        <span className="grow" />
        <button className="iconbtn" onClick={toggleTheme} title={theme === "light" ? t("shell.themeDark") : t("shell.themeLight")} aria-label={t("shell.toggleTheme")}>
          <Icon name={theme === "light" ? "moon" : "sun"} size={16} />
        </button>
        <div className="usermenu">
          <button onClick={() => setMenu(!menu)} aria-haspopup="menu" aria-expanded={menu}>
            <span className="avatar">{initials}</span>
            <span className="t" style={{ maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</span>
            {p.role && <span className={`role-pill role-${p.role}`}>{roleName(p.role)}</span>}
            <Icon name="chevronDown" size={13} style={{ color: "var(--dim)" }} />
          </button>
          {menu && (
            <div className="menu" role="menu">
              <div className="head">
                <b style={{ fontSize: 13 }}>{name}</b>
                <span className="e">{p.user?.email}</span>
                <span className="sm muted">{roleName(p.role)} · {areas.length ? areas.map((a) => AREAS[a]).join(t("c.sep")) : t("shell.allAreas")}</span>
              </div>
              <button role="menuitem" onClick={toggleTheme}>
                <Icon name={theme === "light" ? "moon" : "sun"} size={15} />
                <span>{theme === "light" ? t("shell.themeDark") : t("shell.themeLight")}</span>
              </button>
              {can(membership, "project:members") && (
                <Link role="menuitem" href="/admin">
                  <Icon name="users" size={15} />
                  <span>{t("shell.users")}</span>
                </Link>
              )}
              <Link role="menuitem" href="/account">
                <Icon name="settings" size={15} />
                <span>{t("shell.settings")}</span>
              </Link>
              <button role="menuitem" onClick={() => p.signOut()}>
                <Icon name="logout" size={15} />
                <span>{t("shell.signOut")}</span>
              </button>
              <button role="menuitem" className="danger" title={t("shell.signOutAllTitle")}
                      onClick={() => { if (confirm(t("shell.signOutAllConfirm"))) p.signOut({ everywhere: true }); }}>
                <Icon name="logout" size={15} />
                <span>{t("shell.signOutAll")}</span>
              </button>
            </div>
          )}
        </div>
      </header>

      {(p.offline || !p.online) && (
        <div className="offline-bar" role="status">
          <a href="/field">{t("shell.offline")}</a>
          {p.confirmedAt && ` ${t("shell.offlineConfirmed", { at: new Date(p.confirmedAt).toLocaleString(locale) })}`}
        </div>
      )}

      {drawer && <div className="scrim" onClick={() => setDrawer(false)} />}
      <nav className="sidenav" aria-label={t("shell.navLabel")}>
        <div className="nav-top">
          <div className="nav-search">
            <input ref={search} type="search" placeholder={t("shell.searchSection")} value={q} aria-label={t("shell.searchSection")}
                   onChange={(e) => setQ(e.target.value)}
                   onKeyDown={(e) => { if (e.key === "Enter" && found?.[0]) { router.push(found[0].href); setQ(""); } }} />
            {!q && <span className="k">Ctrl K</span>}
          </div>
        </div>
        <div className="nav-groups">
          {found ? (
            found.length ? found.map((i) => <NavLink key={i.href} i={i} on={here?.href === i.href} onClick={() => setQ("")} />)
              : <p className="nav-empty">{t("shell.noSection", { q })}</p>
          ) : nav.map((g) => {
            const isClosed = (openGroup === undefined ? groupOf?.group || nav[0]?.group : openGroup) !== g.group;
            return (
              <div key={g.group} className={`nav-grp ${isClosed ? "closed" : ""}`}>
                <button className="grp" onClick={() => { setOpenGroup(isClosed ? g.group : null); setOpenSection(null); }} aria-expanded={!isClosed}>
                  <span>{g.label}</span>
                  <Icon name="chevronDown" size={14} className="chev" />
                </button>
                <div className="items">
                  {g.items.map((i) => {
                    const on = i.key === here?.section;
                    const expanded = (openSection === undefined ? here?.section : openSection) === i.key;
                    return <div key={i.key} className="nav-section">
                      {rail ? <NavLink i={i} on={on} /> : <>
                        <button type="button" className={on ? "on" : ""} aria-expanded={expanded}
                          onClick={() => setOpenSection(expanded ? null : i.key)}>
                          <span className="ic" aria-hidden="true"><SectionIcon sectionKey={i.key} isForm={!!i.form} size={16} /></span>
                          <span className="t">{i.title}</span>
                          <Icon name={expanded ? "chevronDown" : (lang === "en" ? "chevronEnd" : "chevronStart")} size={14} className="nav-section-arrow" />
                        </button>
                        {expanded && <div className="nav-section-tiles">
                          {i.tabs.map((x) => <NavLink key={x.href} i={{ ...x, parentKey: i.key, status: "live" }} on={x.href === here?.href} />)}
                        </div>}
                      </>}
                    </div>;
                  })}
                </div>
              </div>
            );
          })}
        </div>
        <div className="nav-foot">
          <button onClick={toggleRail} title={rail ? t("shell.expand") : t("shell.collapse")} aria-label={rail ? t("shell.expand") : t("shell.collapse")}>
            <Icon name={rail ? "panelExpand" : "panelCollapse"} size={16} className="icon-directional" />
            <span className="t">{rail ? "" : t("shell.collapse")}</span>
          </button>
        </div>
      </nav>

      <main className="body"
        onClick={(e) => {
          const row = e.target.closest("tbody tr");
          if (row && !row.closest(".tk, .p6") && plainRow(row)) {
            deleteRowSelection(activeRow.current);
            activeRow.current = row;
            row.dataset.shortcutRow = "";
            if (!e.target.closest("a, button, input, select, textarea, label, [contenteditable=true]")) {
              row.tabIndex = -1;
              row.focus({ preventScroll: true });
            }
          }
        }}
        onKeyDown={(e) => {
          const direction = rowNavigation(e);
          if (!direction || e.defaultPrevented || e.nativeEvent.isComposing
            || e.target.closest(".tk, .p6, [role=dialog]")) return;
          const current = e.target.closest("tbody tr") || activeRow.current;
          if (!current?.isConnected || !plainRow(current)) return;
          const rows = current.parentElement?.rows ? [...current.parentElement.rows].filter(plainRow) : [];
          const next = rows[rows.indexOf(current) + direction];
          e.preventDefault();
          if (next) {
            next.click();
            next.scrollIntoView({ block: "nearest" });
          }
        }}>
        {section && section.tabs.length > 1 && <SectionTabs section={section} here={here} />}
        <ErrorBoundary resetKey={pathname}>{children}</ErrorBoundary>
      </main>
    </div>
  );
}

function plainRow(row) {
  return !row.hidden && row.getClientRects().length && [...row.cells].every((cell) => cell.colSpan === 1);
}

function deleteRowSelection(row) {
  if (row) delete row.dataset.shortcutRow;
}

/**
 * The top bar's pick: a contract, grouped under its project — the contracts
 * this person sees (all of a project's for its managers; otherwise those
 * they are assigned to). Picking a contract opens its project too; «کل پروژه»
 * is the project with no contract picked, for the project-wide sections.
 */
function ContractPicker({ p, projects }) {
  const { t } = usePrefs();
  const list = Array.isArray(projects) ? projects : (Array.isArray(p.projects) ? p.projects : []);
  const value = p.contractId ? `c:${p.contractId}` : `p:${p.projectId}`;
  const pick = (v) => {
    const [kind, id] = v.split(":");
    if (kind === "p") return p.setContract(id, "");
    const proj = list.find((x) => (Array.isArray(x?.contracts) ? x.contracts : []).some((c) => c.id === id));
    if (proj) p.setContract(proj.id, id);
  };
  return (
    <select value={value} onChange={(e) => pick(e.target.value)} aria-label={t("shell.contractPick")} title={t("shell.contractPickTitle")} style={{ maxWidth: 360 }}>
      {list.map((x) => (
        <optgroup key={x.id} label={`${x.code} — ${x.name}`}>
          <option value={`p:${x.id}`}>{x.code} — {t("shell.wholeProject")}</option>
          {(Array.isArray(x?.contracts) ? x.contracts : []).map((c) => (
            <option key={c.id} value={`c:${c.id}`}>{t("shell.contract", { no: c.contract_no, title: c.title })}{c.access && c.access !== "manage" ? ` (${t(`shell.access.${c.access}`)})` : ""}</option>))}
        </optgroup>))}
    </select>
  );
}

/**
 * The section's pages, as tabs. Each is its own address (a link), so a
 * bookmarked or QR-coded page opens on its own tab.
 */
function SectionTabs({ section, here }) {
  return (
    <nav className="section-tabs no-print" aria-label={section.title}>
      <span className="st-title"><SectionIcon sectionKey={section.key} size={16} /> {section.title}</span>
      {/* Links to pages, not ARIA tabs: each is its own address. */}
      <div className="st-list">
        {section.tabs.map((t) => (
          <Link key={t.href} href={t.href}
                aria-current={t.href === here?.href ? "page" : undefined} className={t.href === here?.href ? "on" : ""}>{t.title}</Link>
        ))}
      </div>
    </nav>
  );
}

function NavLink({ i, on, onClick }) {
  const { t } = usePrefs();
  const soon = i.status !== "live";
  const cls = `${on ? "on" : ""} ${soon ? "soon" : ""}`.trim();
  const ic = <span className="ic" aria-hidden="true"><SectionIcon sectionKey={i.parentKey || i.key} isForm={!!i.form} size={16} /></span>;
  // A planned section is a span, not a dead link: a link that goes nowhere
  // is worse than one that is visibly not ready.
  if (soon) {
    return <a className={cls} aria-disabled="true" title={i.title}>{ic}<span className="t">{i.title}</span><span className="tail">{t("shell.soon")}</span></a>;
  }
  return (
    <Link href={i.href} className={cls} aria-current={on ? "page" : undefined} title={i.desc ? `${i.title} — ${i.desc}` : i.title} onClick={onClick}>
      {ic}<span className="t">{i.title}</span>
    </Link>
  );
}
