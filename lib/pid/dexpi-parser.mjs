/**
 * Deterministic ISO 15926 / DEXPI Proteus XML P&ID Parser (PR-2.3).
 *
 * Pure function — zero external XML dependencies, zero LLM calls.
 * Extracts structured Equipment Tags, Piping Lines (Line List), and
 * Instruments (Instrument Index) from DEXPI XML files for direct controlled
 * publishing into `tag`, `line`, and `instrument`.
 */

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_DEXPI" });

function parseAttrs(attrText) {
  const attrs = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(attrText)) !== null) {
    attrs[m[1]] = m[2];
  }
  return attrs;
}

function extractGenericAttrs(block) {
  const out = {};
  const re = /<GenericAttribute\b([^>]*?)\/?>/gi;
  let m;
  while ((m = re.exec(block)) !== null) {
    const a = parseAttrs(m[1]);
    if (a.Name) out[a.Name] = a.Value ?? "";
  }
  return out;
}

function findElements(xml, tagName) {
  const results = [];
  const re = new RegExp(`<${tagName}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${tagName}>)`, "gi");
  let m;
  while ((m = re.exec(xml)) !== null) {
    results.push({ attrs: parseAttrs(m[1] || ""), inner: m[2] || "" });
  }
  return results;
}

function inferInstrumentCategory(tagNo, componentClass) {
  const cls = String(componentClass || "").toLowerCase();
  if (cls.includes("valve") && cls.includes("safety")) return "safety_valve";
  if (cls.includes("valve")) return "valve";
  if (cls.includes("switch")) return "switch";
  if (cls.includes("gauge") || cls.includes("indicator")) return "gauge";
  if (cls.includes("controller")) return "controller";
  if (cls.includes("transmitter")) return "transmitter";
  const prefix = String(tagNo || "").toUpperCase().replace(/[^A-Z]/g, "");
  if (/PSV|PRV|TSV/.test(prefix)) return "safety_valve";
  if (/^[A-Z]V/.test(prefix)) return "valve";
  if (/^[A-Z]T/.test(prefix)) return "transmitter";
  if (/^[A-Z]G|^[A-Z]I/.test(prefix)) return "gauge";
  if (/^[A-Z]S/.test(prefix)) return "switch";
  if (/^[A-Z]C/.test(prefix)) return "controller";
  return "other";
}

/**
 * Parse a DEXPI Proteus XML string into structured P&ID engineering registers.
 */
export function parseDexpi(xml) {
  if (!xml || typeof xml !== "string" || !/<PlantModel\b/i.test(xml)) {
    throw bad("فایل ورودی ساختار استاندارد DEXPI (<PlantModel>) ندارد.");
  }

  const drawing = findElements(xml, "Drawing")[0];
  const docNo = drawing?.attrs?.Name || drawing?.attrs?.Title || "DEXPI-PID";
  const revision = drawing?.attrs?.Revision || "0";

  // 1. Equipment -> tag register
  const equipment = findElements(xml, "Equipment").map(({ attrs, inner }) => {
    const ga = extractGenericAttrs(inner);
    const tagNo = (attrs.TagName || ga.TagName || attrs.ID || "").trim().toUpperCase();
    return {
      tagNo,
      discipline: "equipment",
      kind: attrs.ComponentClass || ga.EquipmentClass || "Equipment",
      description: ga.Description || attrs.ComponentName || attrs.ComponentClass || tagNo,
      service: ga.Service || null,
    };
  }).filter((e) => e.tagNo);

  // 2. PipingNetworkSystem / Segment -> line register
  const linesMap = new Map();
  for (const el of [...findElements(xml, "PipingNetworkSystem"), ...findElements(xml, "PipingNetworkSegment")]) {
    const ga = extractGenericAttrs(el.inner);
    const lineNo = (el.attrs.TagName || ga.LineNumber || ga.TagName || "").trim().toUpperCase();
    if (!lineNo) continue;
    const prev = linesMap.get(lineNo) || {};
    linesMap.set(lineNo, {
      lineNo,
      pipingClass: ga.PipingClass || ga.PipeClass || prev.pipingClass || null,
      service: ga.FluidCode || ga.Service || prev.service || null,
      schedule: ga.Schedule || prev.schedule || null,
      insulation: ga.InsulationClass || prev.insulation || null,
    });
  }

  // 3. ProcessInstrumentationFunction -> instrument register
  const instruments = findElements(xml, "ProcessInstrumentationFunction").map(({ attrs, inner }) => {
    const ga = extractGenericAttrs(inner);
    const tagNo = (attrs.TagName || ga.TagName || "").trim().toUpperCase();
    const loopNo = ga.LoopNumber || (tagNo ? tagNo.replace(/^[A-Z]+-?/, "LOOP-") : null);
    return {
      tagNo,
      service: ga.Service || attrs.ComponentName || null,
      typeText: attrs.ComponentClass || ga.InstrumentType || null,
      category: inferInstrumentCategory(tagNo, attrs.ComponentClass),
      loopNo,
      eqTagNo: ga.EquipmentTag ? ga.EquipmentTag.trim().toUpperCase() : null,
      rangeLo: ga.RangeMin != null && ga.RangeMin !== "" ? Number(ga.RangeMin) : null,
      rangeHi: ga.RangeMax != null && ga.RangeMax !== "" ? Number(ga.RangeMax) : null,
      rangeUnit: ga.RangeUnit || null,
    };
  }).filter((i) => i.tagNo);

  return {
    docNo,
    revision,
    equipment,
    lines: [...linesMap.values()],
    instruments,
  };
}
