/**
 * Deterministic BOM-to-Graph Lock, Non-Metallic Line Classification, and
 * 4-Gate Mathematical Reconciliation Report (P0 High-Accuracy Weld Mapping).
 *
 * 100% deterministic — NEVER delegates counting, length balance, coordinate
 * closure, or material/joint classification to an LLM.
 */
import { fittingTypeOf, familyOf, FITTING_TYPES, FA } from "../bom.js";

const NON_METALLIC_GRE_RE = /\b(GRE|GRP|FRP|RTRP|RTR|FIBERGLASS|GLASS[\s-]*REINFORCED|EPOXY[\s-]*PIPE|BONDED|LAMINATED|TAPER[\s-]*BELL)\b/i;
const NON_METALLIC_HDPE_RE = /\b(HDPE|PE[\s-]*100|PE[\s-]*80|POLYETHYLENE|BUTT[\s-]*FUSION|ELECTRO[\s-]*FUSION|THERMOFUSION)\b/i;
const NON_METALLIC_PP_RE = /\b(PP-?R|PVDF|CPVC|UPVC|PVC-U)\b/i;

/**
 * Deterministically classify whether a line is metallic or non-metallic (GRE/GRP/HDPE)
 * strictly from material specifications (`meta.materialClass`, `meta.pipeSpec`,
 * `meta.fittingSpec`, and BOM item descriptions/endTypes) — NEVER from plant/project names.
 */
export function detectLineMaterialFamily(meta = {}, bom = []) {
  const specText = [
    meta?.materialClass,
    meta?.pipeSpec,
    meta?.fittingSpec,
    ...(Array.isArray(bom) ? bom.map((b) => `${b?.materialClass || ""} ${b?.endType || ""} ${b?.description || ""}`) : []),
  ].filter(Boolean).join(" ");

  const hasElectro = /ELECTRO[\s-]*FUSION|\bEF\b/i.test(specText);
  const hasLaminated = /\bLAMINAT/i.test(specText);

  if (NON_METALLIC_GRE_RE.test(specText)) {
    return {
      isNonMetallic: true,
      family: /\bGRP\b/i.test(specText) ? "GRP" : "GRE",
      defaultJointKind: hasLaminated ? "LAMINATED" : "BONDED",
      labelFa: hasLaminated ? "غیرفلزی GRE/GRP (اتصال لمینیتی)" : "غیرفلزی GRE/GRP (اتصال چسبی BONDED)",
    };
  }
  if (NON_METALLIC_HDPE_RE.test(specText)) {
    return {
      isNonMetallic: true,
      family: "HDPE",
      defaultJointKind: hasElectro ? "ELECTROFUSION" : "BUTT-FUSION",
      labelFa: hasElectro ? "غیرفلزی HDPE (الکتروفیوژن)" : "غیرفلزی HDPE (جوش لب‌به‌لب فیوژنی BUTT-FUSION)",
    };
  }
  if (NON_METALLIC_PP_RE.test(specText)) {
    return {
      isNonMetallic: true,
      family: "THERMOPLASTIC",
      defaultJointKind: hasElectro ? "ELECTROFUSION" : "BUTT-FUSION",
      labelFa: "غیرفلزی ترموپلاستیک (فیوژنی)",
    };
  }

  return {
    isNonMetallic: false,
    family: "METALLIC",
    defaultJointKind: "BW",
    labelFa: "فلزی (جوشکاری ASME B31.3)",
  };
}

/** Map rich Stage-1 BOM `category` strings onto engine fitting families. */
export function normalizeBomCategory(row) {
  const cat = String(row?.category || "").trim().toLowerCase();
  if (cat) {
    if (cat === "pipe") return "pipe";
    if (["gasket", "bolt", "bolts", "stud", "nut", "fastener"].includes(cat)) return "non_welded";
    if (cat === "elbow90" || cat === "elbow_90") return "elbow90";
    if (cat === "elbow45" || cat === "elbow_45") return "elbow45";
    if (cat === "tee" || cat === "tee_red") return "tee";
    if (cat === "reducer" || cat === "reducer_conc" || cat === "reducer_ecc") return "reducer";
    if (cat.startsWith("flange") || cat === "stub_end") return "flange";
    if (cat.startsWith("valve")) return "valve";
    if (cat === "olet" || cat === "weldolet" || cat === "sockolet" || cat === "threadolet") return "olet";
    if (cat === "spacer" || cat === "spectacle") return "spacer";
    if (cat === "cap") return "cap";
    if (cat === "coupling" || cat === "union") return "coupling";
  }
  const txt = `${row?.group || ""} ${row?.description || ""}`;
  if (/\b(gasket|stud\s*bolt|bolt|nut|washer|fastener)\b/i.test(txt)) return "non_welded";
  if (/^\s*pipe\b/i.test(row?.group || "") || (/\bpipe\b/i.test(txt) && !fittingTypeOf(row))) return "pipe";
  return fittingTypeOf(row) || "other";
}

/**
 * Compute 3D coordinate closure and structural geometry checks over raw nodes/edges + built model.
 */
function checkCoordinateClosure(data, model) {
  const nodes = Array.isArray(data?.nodes) ? data.nodes : [];
  const edges = Array.isArray(data?.edges) ? data.edges : [];
  const issues = [];

  const noCoord = nodes.filter((n) => !n || ![n.E, n.N, n.EL].every((v) => typeof v === "number" && Number.isFinite(v)));
  if (noCoord.length) {
    issues.push(`${noCoord.length} گره بدون مختصات کامل E/N/EL (${noCoord.map((n) => n?.id || "?").join("، ")})`);
  }

  // Check explicit printed segment lengths (if provided by Stage 2) against Euclidean node distances
  const byId = new Map(nodes.map((n) => [String(n?.id), n]));
  const dimMismatches = [];
  for (const e of edges) {
    const a = byId.get(String(e?.from));
    const b = byId.get(String(e?.to));
    const printed = Number(e?.printedLengthMm ?? e?.lengthMm);
    if (!a || !b || !Number.isFinite(printed) || printed <= 0) continue;
    const dE = (Number(b.E) || 0) - (Number(a.E) || 0);
    const dN = (Number(b.N) || 0) - (Number(a.N) || 0);
    const dEL = (Number(b.EL) || 0) - (Number(a.EL) || 0);
    const geomLen = Math.hypot(dE, dN, dEL);
    const diff = Math.round(geomLen - printed);
    if (Math.abs(diff) > 10) {
      dimMismatches.push(`یال ${e.from}→${e.to}: فاصله مختصاتی ${Math.round(geomLen)}mm ولی بُعد چاپی ${Math.round(printed)}mm (اختلاف ${diff > 0 ? "+" : ""}${diff}mm؛ ΔE=${Math.round(dE)}, ΔN=${Math.round(dN)}, ΔEL=${Math.round(dEL)})`);
    }
  }
  if (dimMismatches.length) issues.push(...dimMismatches);

  // Pull deterministic geometry warnings from buildModel()
  const geomWarnLabels = new Set(["تداخل اتصالات", "زاویهٔ زانو", "هندسهٔ سه‌راهی", "مسیر پیوسته نیست", "گره یا یالِ کنارگذاشته"]);
  for (const c of model?.checks || []) {
    if (c.status === "warn" && geomWarnLabels.has(c.label)) {
      issues.push(`${c.label}: ${c.detail}`);
    }
  }
  if (model?.error) issues.unshift(`خطای موتور هندسی: ${model.error}`);

  return {
    ok: issues.length === 0,
    status: issues.length === 0 ? "ok" : "warn",
    issues,
  };
}

/**
 * Build the complete 4-Gate Deterministic Reconciliation Report (`reconciliationReport`)
 * comparing Stage 1 BOM against Stage 2 Graph & `buildModel()` output, plus targeted
 * repair instructions for the Server-Side Auto-Repair Loop.
 */
export function buildReconciliationReport(data, model) {
  const bom = Array.isArray(data?.bom) ? data.bom : [];
  const nodes = Array.isArray(data?.nodes) ? data.nodes : [];
  const mat = detectLineMaterialFamily(data?.meta, bom);

  const items = [];
  const bomMismatchLines = [];

  // Index graph fitting nodes by explicit `bomItemNo` (`pt`) AND by family
  const nodesByPt = new Map();
  const nodesByFamily = new Map();
  for (const n of nodes) {
    if (!n || !FITTING_TYPES.includes(n.type)) continue;
    const ptKey = n.bomItemNo ?? n.pt;
    if (ptKey != null && String(ptKey).trim() !== "") {
      const k = String(ptKey).trim();
      nodesByPt.set(k, (nodesByPt.get(k) || 0) + 1);
    }
    const fam = familyOf(n.type);
    nodesByFamily.set(fam, (nodesByFamily.get(fam) || 0) + 1);
  }

  // Count how many BOM rows exist per family (when model didn't tag every node with `pt`, fall back cleanly by family)
  const bomRowsByFamily = new Map();
  for (const row of bom) {
    const fam = normalizeBomCategory(row);
    if (!bomRowsByFamily.has(fam)) bomRowsByFamily.set(fam, []);
    bomRowsByFamily.get(fam).push(row);
  }

  const computedPipeM = model && !model.error ? Number(((model.totals?.pipeLen || 0) + (model.totals?.pupLen || 0)) / 1000) : 0;

  let fittingItemsTotal = 0;
  let fittingItemsMatched = 0;
  let linkedByPtCount = 0;

  for (let i = 0; i < bom.length; i++) {
    const row = bom[i];
    const itemNo = row.pt ?? row.itemNo ?? (i + 1);
    const fam = normalizeBomCategory(row);
    const qty = Number.isFinite(Number(row.qty)) ? Number(row.qty) : null;
    const diam = row.diam ?? row.nps ?? null;

    if (fam === "non_welded") {
      items.push({
        itemNo,
        category: fam,
        description: row.description || "",
        diam,
        bomQty: qty,
        graphQty: null,
        unit: "ea",
        status: "non_welded",
        note: "اقلام غیرجوشی (پیچ/گسکت)",
      });
      continue;
    }

    if (fam === "pipe") {
      const diffM = qty != null ? Math.abs(computedPipeM - qty) : 0;
      const ok = qty == null || diffM <= Math.max(0.25, qty * 0.03);
      items.push({
        itemNo,
        category: "pipe",
        description: row.description || "",
        diam,
        bomQty: qty,
        graphQty: Math.round(computedPipeM * 100) / 100,
        unit: "m",
        status: ok ? "ok" : "mismatch",
        note: ok ? "متراژ لوله منطبق" : `اختلاف متراژ لوله: BOM=${qty}m در برابر گراف=${computedPipeM.toFixed(2)}m`,
      });
      continue;
    }

    if (["elbow90", "elbow45", "tee", "reducer", "flange", "valve", "olet", "spacer", "cap"].includes(fam)) {
      fittingItemsTotal++;
      const ptCount = nodesByPt.get(String(itemNo)) || 0;
      if (ptCount > 0) linkedByPtCount++;
      // If `bomItemNo`/`pt` tags were populated on this item, use exact item count; else if single BOM row for this family, use family count
      const famRows = bomRowsByFamily.get(fam) || [];
      const graphQty = ptCount > 0
        ? ptCount
        : (famRows.length === 1 ? (nodesByFamily.get(fam) || 0) : 0);
      const targetQty = qty != null ? Math.round(qty) : 1;
      const status = graphQty === targetQty ? "ok" : graphQty < targetQty ? "missing" : "excess";
      if (status === "ok") fittingItemsMatched++;
      else {
        bomMismatchLines.push(
          `BOM آیتم #${itemNo} (${FA[fam] || fam}${diam ? ` ${diam}"` : ""}): تعداد در BOM برابر ${targetQty} است ولی در گراف ${graphQty} عدد جانمایی شده.`,
        );
      }
      items.push({
        itemNo,
        category: fam,
        description: row.description || "",
        diam,
        bomQty: targetQty,
        graphQty,
        unit: "ea",
        status,
        note: status === "ok"
          ? "تطبیق ۱۰۰٪"
          : status === "missing"
            ? `${targetQty - graphQty} عدد در گراف جا افتاده`
            : `${graphQty - targetQty} عدد اضافه در گراف`,
      });
    }
  }

  // Also catch any family-level discrepancy from lib/bom.js (e.g. hallucinated fitting not in BOM)
  for (const c of model?.checks || []) {
    if (c.status === "warn" && (/در MTO نیست|تعداد /.test(c.label))) {
      if (!bomMismatchLines.some((l) => l.includes(c.detail))) {
        bomMismatchLines.push(`${c.label}: ${c.detail}`);
      }
    }
  }

  // Gate 1: BOM Fitting Reconciliation
  const gate1Ok = bom.length === 0 ? false : bomMismatchLines.length === 0;
  const gate1 = {
    key: "bom_fitting_reconciliation",
    label: "۱. تطبیق شمارش تک‌تک اتصالات با BOM",
    ok: gate1Ok,
    status: bom.length === 0 ? "skip" : (gate1Ok ? "ok" : "warn"),
    detail: bom.length === 0
      ? "جدول BOM استخراج نشده است"
      : gate1Ok
        ? `${fittingItemsMatched}/${fittingItemsTotal} ردیف اتصال ۱۰۰٪ منطبق (${linkedByPtCount} ردیف با قفل مستقیم bomItemNo)`
        : bomMismatchLines.join(" | "),
  };

  // Gate 2: Pipe Length vs BOM & Cut Pipe Length
  const pipeWarns = (model?.checks || []).filter((c) => c.status === "warn" && c.fromPipeLength);
  const pipeOks = (model?.checks || []).filter((c) => c.status === "ok" && c.fromPipeLength);
  const gate2 = {
    key: "pipe_length_vs_bom",
    label: "۲. تطبیق متراژ لوله و جدول برش با BOM",
    ok: pipeWarns.length === 0 && !model?.error,
    status: model?.error ? "warn" : pipeWarns.length ? "warn" : pipeOks.length ? "ok" : "skip",
    detail: pipeWarns.length
      ? pipeWarns.map((c) => `${c.label}: ${c.detail}`).join(" | ")
      : pipeOks.length
        ? pipeOks.map((c) => `${c.label}: ${c.detail}`).join(" | ")
        : "ردیف متراژ لوله در BOM یافت نشد",
  };

  // Gate 3: 3D Coordinate Closure
  const closure = checkCoordinateClosure(data, model);
  const gate3 = {
    key: "coordinate_closure",
    label: "۳. بسته‌شدن مختصات سه‌بعدی (ΔE / ΔN / ΔEL)",
    ok: closure.ok,
    status: closure.status,
    detail: closure.ok
      ? `مسیر سه‌بعدی پیوسته و بسته (${nodes.length} گره، ${(data?.edges || []).length} یال بدون تداخل)`
      : closure.issues.join(" | "),
  };

  // Gate 4: CL Length + Spool / Material Joint Integrity
  const clCheck = (model?.checks || []).find((c) => c.label.includes("CL Length"));
  const oversizeSpool = (model?.checks || []).find((c) => c.label.includes("اسپول بلندتر"));
  const g4Issues = [];
  if (clCheck?.status === "warn") g4Issues.push(`${clCheck.label}: ${clCheck.detail}`);
  if (oversizeSpool?.status === "warn") g4Issues.push(`${oversizeSpool.label}: ${oversizeSpool.detail}`);
  const gate4 = {
    key: "cl_and_spool_integrity",
    label: "۴. تطبیق CL LENGTH، اسپول و نوع اتصال",
    ok: g4Issues.length === 0 && !model?.error,
    status: g4Issues.length ? "warn" : "ok",
    detail: g4Issues.length
      ? g4Issues.join(" | ")
      : `${mat.labelFa} · ${model?.totals?.welds || 0} اتصال · ${model?.spoolIds?.length || 0} اسپول${clCheck?.status === "ok" ? ` · ${clCheck.detail}` : ""}`,
  };

  const gates = [gate1, gate2, gate3, gate4];
  const needsAutoRepair = (!gate1.ok && gate1.status === "warn") || (!gate2.ok && gate2.status === "warn") || !gate3.ok;
  const repairFeedbackLines = [
    ...bomMismatchLines,
    ...pipeWarns.map((c) => `${c.label}: ${c.detail}`),
    ...closure.issues,
    ...g4Issues,
  ];

  return {
    allPassed: gates.every((g) => g.status === "ok" || g.status === "skip") && !needsAutoRepair,
    needsAutoRepair,
    materialFamily: mat,
    gates,
    items,
    summary: {
      fittingItemsTotal,
      fittingItemsMatched,
      weldCount: model && !model.error ? (model.totals?.welds || 0) : 0,
      spoolCount: model && !model.error ? (model.spoolIds?.length || 0) : 0,
      pipeLengthM: Math.round(computedPipeM * 100) / 100,
    },
    repairFeedbackLines,
  };
}
