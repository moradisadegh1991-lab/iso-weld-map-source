/**
 * Deterministic Critical Path Method (CPM) Engine (PR-1.3).
 *
 * Pure mathematical Forward & Backward Pass supporting FS, SS, FF, SF
 * relationships and positive/negative lags. Computes exact ES, EF, LS, LF,
 * Total Float, Free Float, and Critical Path with zero LLM involvement.
 */

const DAY_MS = 86400000;

function addDaysIso(baseIso, days) {
  const d = new Date(`${baseIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Math.round(days));
  return d.toISOString().slice(0, 10);
}

function diffDays(startIso, endIso) {
  if (!startIso || !endIso) return null;
  const a = Date.parse(`${String(startIso).slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${String(endIso).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.round((b - a) / DAY_MS));
}

/**
 * Solve CPM over a directed acyclic graph of nodes and edges.
 * @param {Array<{id: string, durationDays?: number, startDate?: string, endDate?: string}>} nodes
 * @param {Array<{from: string, to: string, type?: string, lag?: number}>} edges
 * @param {{ projectStart?: string }} opts
 */
export function solveCpm(nodes = [], edges = [], { projectStart = null } = {}) {
  if (!nodes.length) {
    return { projectStart: projectStart || new Date().toISOString().slice(0, 10), projectDurationDays: 0, results: new Map(), criticalIds: [], hasCycle: false };
  }

  const startDates = nodes.map((n) => n.startDate).filter(Boolean).sort();
  const baseStart = projectStart || startDates[0] || new Date().toISOString().slice(0, 10);

  const byId = new Map();
  const preds = new Map();
  const succs = new Map();
  const inDeg = new Map();

  for (const n of nodes) {
    const dur = n.durationDays != null
      ? Math.max(0, Math.round(Number(n.durationDays)))
      : (diffDays(n.startDate, n.endDate) ?? 1);
    const minStartOffset = n.startDate ? Math.max(0, diffDays(baseStart, n.startDate) ?? 0) : 0;
    byId.set(n.id, { ...n, dur, minStartOffset });
    preds.set(n.id, []);
    succs.set(n.id, []);
    inDeg.set(n.id, 0);
  }

  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to) || e.from === e.to) continue;
    const rel = { from: e.from, to: e.to, type: ["FS", "SS", "FF", "SF"].includes(e.type) ? e.type : "FS", lag: Math.round(Number(e.lag || 0)) };
    succs.get(e.from).push(rel);
    preds.get(e.to).push(rel);
    inDeg.set(e.to, inDeg.get(e.to) + 1);
  }

  // Kahn's topological sort
  const queue = [];
  for (const [id, deg] of inDeg.entries()) if (deg === 0) queue.push(id);
  const topo = [];
  while (queue.length) {
    const u = queue.shift();
    topo.push(u);
    for (const rel of succs.get(u)) {
      const next = inDeg.get(rel.to) - 1;
      inDeg.set(rel.to, next);
      if (next === 0) queue.push(rel.to);
    }
  }
  const hasCycle = topo.length !== nodes.length;
  // Include any cycle nodes at the tail so callers still receive safe partial output
  if (hasCycle) {
    const seen = new Set(topo);
    for (const n of nodes) if (!seen.has(n.id)) topo.push(n.id);
  }

  // Forward pass: ES & EF
  const es = new Map();
  const ef = new Map();
  for (const id of topo) {
    const n = byId.get(id);
    let earlyStart = n.minStartOffset;
    for (const rel of preds.get(id)) {
      const pEs = es.get(rel.from) ?? 0;
      const pEf = ef.get(rel.from) ?? 0;
      let req = 0;
      if (rel.type === "FS") req = pEf + rel.lag;
      else if (rel.type === "SS") req = pEs + rel.lag;
      else if (rel.type === "FF") req = pEf + rel.lag - n.dur;
      else if (rel.type === "SF") req = pEs + rel.lag - n.dur;
      if (req > earlyStart) earlyStart = req;
    }
    es.set(id, earlyStart);
    ef.set(id, earlyStart + n.dur);
  }

  const projectDurationDays = Math.max(0, ...[...ef.values()]);

  // Backward pass: LF & LS
  const ls = new Map();
  const lf = new Map();
  for (let i = topo.length - 1; i >= 0; i--) {
    const id = topo[i];
    const n = byId.get(id);
    let lateFinish = projectDurationDays;
    for (const rel of succs.get(id)) {
      const sLs = ls.get(rel.to) ?? projectDurationDays;
      const sLf = lf.get(rel.to) ?? projectDurationDays;
      let allowed = projectDurationDays;
      if (rel.type === "FS") allowed = sLs - rel.lag;
      else if (rel.type === "SS") allowed = sLs - rel.lag + n.dur;
      else if (rel.type === "FF") allowed = sLf - rel.lag;
      else if (rel.type === "SF") allowed = sLf - rel.lag + n.dur;
      if (allowed < lateFinish) lateFinish = allowed;
    }
    lf.set(id, lateFinish);
    ls.set(id, lateFinish - n.dur);
  }

  const results = new Map();
  const criticalIds = [];
  for (const id of topo) {
    const n = byId.get(id);
    const eStart = es.get(id);
    const eFinish = ef.get(id);
    const lStart = ls.get(id);
    const lFinish = lf.get(id);
    const totalFloatDays = lStart - eStart;

    let freeFloatDays = totalFloatDays;
    const out = succs.get(id);
    if (out.length) {
      let minSlack = Infinity;
      for (const rel of out) {
        const sEs = es.get(rel.to);
        const sEf = ef.get(rel.to);
        let slack = totalFloatDays;
        if (rel.type === "FS") slack = sEs - eFinish - rel.lag;
        else if (rel.type === "SS") slack = sEs - eStart - rel.lag;
        else if (rel.type === "FF") slack = sEf - eFinish - rel.lag;
        else if (rel.type === "SF") slack = sEf - eStart - rel.lag;
        if (slack < minSlack) minSlack = slack;
      }
      freeFloatDays = Number.isFinite(minSlack) ? Math.max(0, minSlack) : totalFloatDays;
    }

    const isCritical = totalFloatDays <= 0;
    if (isCritical) criticalIds.push(id);

    results.set(id, {
      id,
      durationDays: n.dur,
      esDay: eStart,
      efDay: eFinish,
      lsDay: lStart,
      lfDay: lFinish,
      esDate: addDaysIso(baseStart, eStart),
      efDate: addDaysIso(baseStart, eFinish),
      lsDate: addDaysIso(baseStart, lStart),
      lfDate: addDaysIso(baseStart, lFinish),
      totalFloatDays,
      freeFloatDays,
      isCritical,
    });
  }

  return { projectStart: baseStart, projectDurationDays, results, criticalIds, hasCycle };
}
