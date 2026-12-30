"use client";
/**
 * Who is signed in, and which project they are looking at.
 *
 * One context for the whole shell. Every page needs the same three facts —
 * the user, the project list, the selected project — and a page that keeps
 * its own copy is how a UI ends up saving into one project while listing
 * another.
 *
 * None of this is a trust boundary. Every route re-resolves the session
 * cookie and re-checks membership server-side; this is convenience, and it
 * is allowed to be this simple only because of that.
 */
import { createContext, useContext, useCallback, useEffect, useMemo, useRef, useState } from "react";

const Ctx = createContext(null);

const LAST_PROJECT = "epc.lastProject";
const LAST_CONTRACT = "epc.lastContract";
// Who was last confirmed signed in, and to which projects — so the field
// page opens with no network. Display only: every request is still checked
// by the server, and nothing is sent until it can be.
const IDENTITY = "epc.identity";

const readIdentity = () => {
  try {
    const raw = JSON.parse(localStorage.getItem(IDENTITY) || "null");
    if (!raw || typeof raw !== "object" || !raw.user) return null;
    return { ...raw, projects: Array.isArray(raw.projects) ? raw.projects : [] };
  } catch { return null; }
};
const writeIdentity = (v) => { try { v ? localStorage.setItem(IDENTITY, JSON.stringify(v)) : localStorage.removeItem(IDENTITY); } catch { /* ignore */ } };

export function PlatformProvider({ children }) {
  const [state, setState] = useState({ status: "loading", user: null, projects: [] });
  const [projectId, setProjectIdRaw] = useState("");
  // The contract picked in the top bar ("" = the project as a whole). Its
  // project is always `projectId`.
  const [contractId, setContractIdRaw] = useState("");
  const [online, setOnline] = useState(true);
  const pendingReads = useRef(new Map());
  const readAbort = useRef(null);
  const dirtyGuards = useRef(new Set());

  const abortPendingReads = useCallback(() => {
    if (readAbort.current) {
      try { readAbort.current.abort(); } catch { /* ignore */ }
      readAbort.current = null;
    }
    pendingReads.current.clear();
  }, []);

  const registerDirtyGuard = useCallback((fn) => {
    if (typeof fn !== "function") return () => {};
    dirtyGuards.current.add(fn);
    return () => { dirtyGuards.current.delete(fn); };
  }, []);

  const canSwitchContext = useCallback(() => {
    for (const guard of dirtyGuards.current) {
      try {
        if (guard()) {
          if (typeof window !== "undefined" && !window.confirm("تغییرات ذخیره‌نشده دارید؛ آیا از تغییر قرارداد مطمئن هستید؟")) {
            return false;
          }
          break;
        }
      } catch { /* ignore */ }
    }
    return true;
  }, []);


  const load = useCallback(async () => {
    let res;
    try {
      res = await fetch("/api/auth/me", { credentials: "same-origin" });
    } catch (e) {
      // No network at all. With an identity confirmed earlier on this
      // device, open in offline mode; without one there is nothing to show.
      const known = readIdentity();
      if (known) return setState({ status: "in", offline: true, user: known.user, projects: known.projects, confirmedAt: known.at });
      return setState({ status: "error", user: null, projects: [], error: e.message });
    }
    try {
      const body = await res.json();
      if (res.status === 401) {
        writeIdentity(null);
        return setState({ status: "anon", user: null, projects: [], error: body?.code === "ACCOUNT_DISABLED" ? body.error : null });
      }
      if (!res.ok) throw new Error(body?.error || `پاسخ ${res.status}`);
      if (!body || typeof body !== "object" || !body.user) throw new Error("پاسخ نامعتبر از سرور دریافت شد.");
      const projects = Array.isArray(body.projects) ? body.projects : [];
      writeIdentity({ user: body.user, projects, at: new Date().toISOString() });
      setState({ status: "in", user: body.user, projects, authMode: body.authMode });
    } catch (e) {
      // A failed /me is NOT treated as signed out: showing the login form
      // when the server is merely unreachable makes people type a password
      // into a page that cannot check it.
      setState({ status: "error", user: null, projects: [], error: e.message });
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // The network coming back is the moment to re-confirm who this is.
  useEffect(() => {
    const up = () => { setOnline(true); load(); };
    const down = () => setOnline(false);
    setOnline(typeof navigator === "undefined" ? true : navigator.onLine !== false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, [load]);

  // Remember the last project across reloads. localStorage can throw in a
  // private window, so every access is guarded and the app works without it.
  useEffect(() => {
    const projects = Array.isArray(state.projects) ? state.projects : [];
    if (state.status !== "in" || !projects.length) return;
    let remembered = null;
    try { remembered = localStorage.getItem(LAST_PROJECT); } catch { /* ignore */ }
    let rememberedContract = null;
    try { rememberedContract = localStorage.getItem(LAST_CONTRACT); } catch { /* ignore */ }
    const known = projects.find((p) => p?.id === remembered);
    // One project is the normal case on site; an unselected dropdown there
    // is just a step to forget.
    const proj = known || projects[0];
    if (!proj?.id) return;
    setProjectIdRaw(proj.id);
    const cs = Array.isArray(proj.contracts) ? proj.contracts : [];
    // A remembered contract this person still sees; else, for someone who sees
    // contracts only (no project-wide role over them), their first one.
    const keep = cs.find((c) => c?.id === rememberedContract);
    setContractIdRaw(keep ? keep.id : rememberedContract === "" ? "" : cs[0]?.id || "");
  }, [state.status, state.projects]);

  const setProjectId = useCallback((id) => {
    if (!canSwitchContext()) return;
    abortPendingReads();
    setProjectIdRaw(id);
    setContractIdRaw("");
    try { localStorage.setItem(LAST_PROJECT, id); localStorage.setItem(LAST_CONTRACT, ""); } catch { /* ignore */ }
  }, [abortPendingReads, canSwitchContext]);

  /** The top bar's pick: a contract (and so its project), or a project as a whole (contractId ""). */
  const setContract = useCallback((pid, cid = "") => {
    if (pid === projectId && (cid || "") === contractId) return;
    if (!canSwitchContext()) return;
    abortPendingReads();
    setProjectIdRaw(pid);
    setContractIdRaw(cid || "");
    try { localStorage.setItem(LAST_PROJECT, pid); localStorage.setItem(LAST_CONTRACT, cid || ""); } catch { /* ignore */ }
    load();
  }, [load, projectId, contractId, abortPendingReads, canSwitchContext]);

  const call = useCallback(async (url, init = {}) => {
    let res;
    const isForm = typeof FormData !== "undefined" && init.body instanceof FormData;
    const headers = isForm
      ? { ...(init.headers || {}) }
      : { "Content-Type": "application/json", ...(init.headers || {}) };
    try {
      res = await fetch(url, {
        ...init,
        credentials: "same-origin",
        headers,
      });
    } catch (e) {
      if (e?.name === "AbortError") throw Object.assign(new Error("aborted"), { aborted: true, cause: e });
      // fetch itself failed — no answer came at all (the server is down or restarting, the connection dropped,
      // a proxy cut a large body): the browser's own text, «Failed to fetch», says nothing a person can act on
      throw Object.assign(new Error(`ارتباط با سرور برقرار نشد (${String(url).split("?")[0]}) — اتصال شبکه قطع شده یا پاسخ پیش از تکمیل قطع شد. اطلاعات همین صفحه حفظ شده؛ چند لحظه بعد دوباره امتحان کنید.`), { network: true, cause: e });
    }
    const raw = await res.text().catch(() => "");
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch {
      const snippet = raw.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
      body = { error: `پاسخ HTTP ${res.status}${snippet ? `: ${snippet}` : ""}` };
    }
    if (body.code === "ACCOUNT_DISABLED") {
      writeIdentity(null);
      setState({ status: "anon", user: null, projects: [], error: body.error });
    }
    if (!res.ok) throw Object.assign(new Error(body.error || `پاسخ ${res.status}`), { body, res });
    if (!["GET", "HEAD"].includes(String(init.method || "GET").toUpperCase())) pendingReads.current.clear();
    return body;
  }, []);

  // Share simultaneous reads without caching completed data or sharing across sessions.
  const read = useCallback((url) => {
    const reads = pendingReads.current;
    const existing = reads.get(url);
    if (existing) return existing;
    if (!readAbort.current || readAbort.current.signal.aborted) {
      readAbort.current = typeof AbortController !== "undefined" ? new AbortController() : null;
    }
    const signal = readAbort.current?.signal;
    const request = call(url, signal ? { signal } : {}).finally(() => {
      if (reads.get(url) === request) reads.delete(url);
    });
    reads.set(url, request);
    return request;
  }, [call]);

  const signOut = useCallback(async ({ everywhere = false } = {}) => {
    writeIdentity(null);
    abortPendingReads();
    try {
      await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ everywhere }) });
    } catch { /* offline: the cookie expires on its own; this device forgets now */ }
    setState({ status: "anon", user: null, projects: [] });
  }, [abortPendingReads]);

  const projects = useMemo(
    () => (Array.isArray(state.projects) ? state.projects : []),
    [state.projects]);

  const project = useMemo(
    () => projects.find((p) => p?.id === projectId) || null,
    [projects, projectId]);

  const contract = useMemo(
    () => (Array.isArray(project?.contracts) ? project.contracts : []).find((c) => c?.id === contractId) || null,
    [project, contractId]);

  const value = useMemo(() => ({
    ...state, projects, projectId, setProjectId, project, online,
    contractId: contract ? contract.id : "", contract, setContract,
    role: project?.role || null,
    call, read, signOut, reload: load, registerDirtyGuard,
  }), [state, projects, projectId, project, setProjectId, contract, setContract, call, read, signOut, load, online, registerDirtyGuard]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The platform's context where there is one, else null (a component that may be shown outside a project). */
export function usePlatformMaybe() {
  return useContext(Ctx);
}

export function usePlatform() {
  const v = useContext(Ctx);
  if (!v) throw new Error("usePlatform must be used inside <PlatformProvider>");
  return v;
}

/**
 * Load something from the API whenever the project changes.
 *
 * Every section page does exactly this, and each one hand-rolling it is how
 * you get five different loading states and two forgotten error paths.
 * Returns `{data, error, busy, reload}` — never throws into render.
 */
export function useProjectData(makeUrl, deps = []) {
  const { call, read, projectId } = usePlatform();
  const url = projectId ? makeUrl(projectId) : null;
  const [out, setOut] = useState({ url: null, data: null, error: null, busy: false });
  const latest = useRef(0);

  const load = useCallback(async (request) => {
    const ticket = ++latest.current;
    if (!url) return;
    setOut((previous) => ({
      url, data: previous.url === url ? previous.data : null, busy: true, error: null,
    }));
    try {
      const data = await request(url);
      if (ticket === latest.current) setOut({ url, data, error: null, busy: false });
    } catch (e) {
      if (e?.aborted) return;
      if (ticket === latest.current) setOut({ url, data: null, error: e.message, busy: false });
    }
  }, [url]);

  useEffect(() => {
    load(read);
    return () => { latest.current++; };
    // Some callers explicitly refresh on a dependency even when the URL stays the same.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, read, ...deps]);

  // Explicit refreshes usually follow a mutation. Never join an older read.
  const reload = useCallback(() => load(call), [load, call]);
  return out.url === url ? { data: out.data, error: out.error, busy: out.busy, reload }
    : { data: null, error: null, busy: !!url, reload };
}
