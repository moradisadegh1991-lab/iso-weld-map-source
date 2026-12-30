#!/usr/bin/env node
/**
 * Evaluation runner for the deterministic weld engine.
 *
 *   npm run eval                    run everything, print a report
 *   npm run eval:check              same, but exit non-zero on regression  (CI)
 *   npm run eval:update             re-record the baseline
 *   node --import ./eval/register.mjs eval/run.mjs --only SW-265022A
 *   ... --json eval/results/run.json
 *
 * The engine is deterministic, so this needs no API key, no GPU and no
 * network. That is the whole point: accuracy of the part that decides what
 * gets welded is measurable on every commit, for free.
 */
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildModel } from "../lib/engine.js";
import { weldListFromMarks } from "../lib/register/weld-marks.mjs";
import { parsePcf } from "../lib/piping/pcf-parser.mjs";
import { resolveDimensionTouchpoints, extractBomTable } from "../lib/piping/raster-geometry.mjs";
import { solveIrls3D } from "../lib/piping/solver-3d-irls.mjs";
import { evaluateCase, aggregate } from "./lib/metrics.mjs";
import { printResults, printSummary, compareToBaseline, printGate } from "./lib/report.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CASES_DIR = path.join(HERE, "cases");
const BASELINE = path.join(HERE, "baseline.json");

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const value = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : null;
};

async function loadCases() {
  const cases = [];
  for (const kind of ["golden", "rules"]) {
    const dir = path.join(CASES_DIR, kind);
    if (!existsSync(dir)) continue;
    for (const file of (await readdir(dir)).sort()) {
      if (!file.endsWith(".json") || file.startsWith("_")) continue;
      const def = JSON.parse(await readFile(path.join(dir, file), "utf8"));
      def.kind = def.kind || (kind === "golden" ? "golden" : "rule");
      def.id = def.id || path.basename(file, ".json");
      def.__file = path.relative(process.cwd(), path.join(dir, file));
      cases.push(def);
    }
  }
  return cases;
}

/**
 * A sheet whose designer printed every joint: the register is what the rules
 * make of the markers (lib/register/weld-marks.mjs) under the project's
 * declared `legend`. A blank the rules leave for a person is `null` here, and
 * metrics.mjs counts it as undecided, not as wrong.
 */
function modelFromMarks(def) {
  const conv = weldListFromMarks(def.input, def.legend || {});
  return {
    printed: true,
    register: conv.weldList.map((w) => ({ no: w.no, loc: w.loc || null, kind: w.kind || null,
      nps: w.nps ? Number(w.nps) : null, spool: w.spool || null, role: w.ref || null })),
    spoolIds: [...new Set(conv.weldList.map((w) => w.spool).filter(Boolean))],
    checks: conv.problems.map((p) => ({ label: p, status: "warn" })),
  };
}

function modelFromPcf(def) {
  const p = parsePcf(def.input.pcfText);
  return {
    register: p.welds.map((w) => ({
      no: w.weldNo,
      loc: w.shopField,
      kind: w.weldKind,
      nps: w.nps,
      spool: w.spoolNo,
      role: w.isSpoolSplit ? "Field" : "Shop",
    })),
    spoolIds: p.spools.map((s) => s.spoolNo),
    checks: [],
  };
}

function modelFromTier2(def) {
  const sc = def.input.tier2Scenario;
  const resolved = resolveDimensionTouchpoints(sc.dimensions || [], sc.pipeSegments || [], sc.thinLines || []);
  const bom = extractBomTable(sc.bomItems || [], null);
  const checks = [];
  if (resolved[0]?.pipeId !== "P-HORIZONTAL" || resolved[0]?.dimensionType !== "TYPE_1_DIRECT") {
    checks.push({ label: "touchpoint_junction_trap", status: "warn" });
  }
  if (!bom.length || bom[0].qty !== 3.5 || !bom[0].mescCode) {
    checks.push({ label: "bom_decimal_or_mesc_loss", status: "warn" });
  }
  return {
    register: resolved.map((r, i) => ({ no: `D${i + 1}`, loc: "Shop", kind: "BW", nps: 6, spool: "SP1", role: r.pipeId })),
    spoolIds: ["SP1"],
    checks,
  };
}

function modelFromIrls(def) {
  const res = solveIrls3D(def.input.irlsScenario, { cauchyScaleMm: 5.0, residualThresholdMm: 5.0 });
  const checks = res.outlierEdges.map((o) => ({ label: `IRLS_OUTLIER:${o.id}:${o.residualMm}`, status: "warn" }));
  if (!res.converged || res.outlierEdges.length !== 1 || res.outlierEdges[0].id !== "SEG-1"
    || Math.abs(res.outlierEdges[0].residualMm - 1800) > 0.1) {
    checks.push({ label: "irls_localization_failed", status: "warn" }, { label: "irls_extra_fail", status: "warn" });
  }
  return {
    register: res.edges.map((e, i) => ({ no: `W${i + 1}`, loc: "Shop", kind: "BW", nps: 6, spool: "SP1", role: e.id })),
    spoolIds: ["SP1"],
    checks,
  };
}

async function main() {
  let cases = await loadCases();
  const only = value("only");
  if (only) cases = cases.filter((c) => c.id.includes(only));
  if (!cases.length) {
    console.error("no cases found — did you point --only at something that exists?");
    process.exit(2);
  }

  const results = cases.map((def) => {
    let model;
    try {
      model = def.input?.irlsScenario
        ? modelFromIrls(def)
        : def.input?.tier2Scenario
          ? modelFromTier2(def)
          : def.input?.pcfText
            ? modelFromPcf(def)
            : def.input?.weldMarks
              ? modelFromMarks(def)
              : buildModel(def.input, def.options || {});
    } catch (e) {
      model = { error: `threw: ${e.message}` };
    }
    return { ...evaluateCase(def, model), file: def.__file };
  });

  const summary = aggregate(results);
  printResults(results);
  printSummary(summary);

  const run = {
    recordedAt: new Date().toISOString(),
    engine: "lib/engine.js",
    summary,
    cases: results.map((r) => ({
      id: r.id, kind: r.kind, status: r.status, file: r.file,
      failed: r.assertions.filter((a) => !a.ok).map((a) => a.name),
    })),
  };

  const jsonOut = value("json");
  if (jsonOut) {
    await mkdir(path.dirname(jsonOut), { recursive: true });
    await writeFile(jsonOut, JSON.stringify(run, null, 2) + "\n");
    console.log(`\nwrote ${jsonOut}`);
  }

  if (flag("update-baseline")) {
    await writeFile(BASELINE, JSON.stringify(run, null, 2) + "\n");
    console.log(`\nbaseline recorded in ${path.relative(process.cwd(), BASELINE)}`);
    console.log("commit it — it is the reference every later run is judged against.");
    return;
  }

  if (flag("check")) {
    const baseline = existsSync(BASELINE)
      ? JSON.parse(await readFile(BASELINE, "utf8")) : null;
    const gate = compareToBaseline(summary, results, baseline);
    printGate(gate);
    if (gate.problems.length) process.exit(1);
  }

  // A plain run still fails on an outright broken case, so `npm run eval`
  // is useful on its own during development.
  if (summary.fail > 0 && !flag("check")) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(2); });
