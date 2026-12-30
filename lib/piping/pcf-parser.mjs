/**
 * Deterministic Alias / ISOGEN Piping Component File (`.pcf` / `.idf`) Parser (PR-2.3).
 *
 * Pure function — zero LLM, zero OCR, 100% deterministic engineering extraction.
 * Parses PIPELINE-REFERENCE, PIPING-SPEC, MATERIALS, PIPE/FITTING/VALVE/FLANGE/WELD
 * blocks with 3D END-POINT coordinates, computes exact pipe cut lengths (mm),
 * aggregates Spools, Welds (Shop/Field), and BOM lines.
 */

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_PCF" });

const COMPONENT_TYPES = new Set([
  "PIPE", "ELBOW", "BEND", "TEE", "CROSS", "FLANGE", "FLANGE-BLIND",
  "VALVE", "VALVE-ANGLE", "REDUCER-CONCENTRIC", "REDUCER-ECCENTRIC",
  "CAP", "OLET", "COUPLING", "UNION", "GASKET", "BOLT", "SUPPORT",
  "INSTRUMENT", "MISCELLANEOUS-COMPONENT", "WELD",
]);

function distMm(a, b) {
  if (!a || !b) return 0;
  const dx = (b.e - a.e);
  const dy = (b.n - a.n);
  const dz = (b.el - a.el);
  return Math.round(Math.sqrt(dx * dx + dy * dy + dz * dz) * 100) / 100;
}

function parsePoint(rest) {
  const parts = rest.trim().split(/\s+/).map(Number);
  if (parts.length < 3 || parts.slice(0, 3).some((n) => !Number.isFinite(n))) return null;
  return {
    e: parts[0],
    n: parts[1],
    el: parts[2],
    bore: Number.isFinite(parts[3]) ? parts[3] : null,
  };
}

/**
 * Parse a standard `.pcf` file text into deterministic piping engineering data.
 */
export function parsePcf(text) {
  if (!text || typeof text !== "string" || !text.trim()) {
    throw bad("محتوای فایل PCF خالی است.");
  }

  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const header = {
    pipelineReference: null,
    pipingSpec: null,
    revision: "0",
    unitsBore: "INCH",
    unitsCoords: "MM",
    insulation: null,
    service: null,
  };

  const materials = new Map(); // itemCode -> description
  const components = [];
  let inMaterials = false;
  let currentItemCode = null;
  let curComp = null;

  for (const rawLine of lines) {
    if (!rawLine.trim()) continue;
    const indented = /^\s+/.test(rawLine);
    const trimmed = rawLine.trim();
    const spaceIdx = trimmed.search(/\s+/);
    const key = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toUpperCase();
    const val = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx).trim();

    if (!indented) {
      inMaterials = false;
      curComp = null;

      if (key === "MATERIALS") {
        inMaterials = true;
        currentItemCode = null;
      } else if (key === "PIPELINE-REFERENCE") {
        header.pipelineReference = val;
      } else if (key === "PIPING-SPEC") {
        header.pipingSpec = val;
      } else if (key === "REVISION") {
        header.revision = val || "0";
      } else if (key === "UNITS-BORE") {
        header.unitsBore = val.toUpperCase();
      } else if (key === "UNITS-CO-ORDS") {
        header.unitsCoords = val.toUpperCase();
      } else if (key === "INSULATION-SPEC") {
        header.insulation = val;
      } else if (key === "SERVICE") {
        header.service = val;
      } else if (COMPONENT_TYPES.has(key)) {
        curComp = {
          type: key,
          endPoints: [],
          centrePoint: null,
          branchPoint: null,
          skey: null,
          itemCode: null,
          spoolNo: null,
          category: "FABRICATION", // default Shop unless ERECTION
          weight: null,
          weldNo: null,
          uci: null,
          continuationRef: null,
          socketGapMm: null,
          seamRotationDeg: null,
          isFieldFit: false,
          fieldTrimMm: null,
          weldSpec: null,
        };
        components.push(curComp);
      }
      continue;
    }

    // Indented attribute lines
    if (inMaterials) {
      if (key === "ITEM-CODE") {
        currentItemCode = val;
        if (!materials.has(currentItemCode)) materials.set(currentItemCode, currentItemCode);
      } else if (key === "DESCRIPTION" && currentItemCode) {
        materials.set(currentItemCode, val);
      }
      continue;
    }

    if (!curComp) {
      // Header sub-attributes under PIPELINE-REFERENCE
      if (key === "PIPING-SPEC") header.pipingSpec = val;
      else if (key === "REVISION") header.revision = val || "0";
      else if (key === "INSULATION-SPEC") header.insulation = val;
      else if (key === "SERVICE") header.service = val;
      continue;
    }

    if (key === "END-POINT") {
      const pt = parsePoint(val);
      if (pt) curComp.endPoints.push(pt);
    } else if (key === "CENTRE-POINT") {
      curComp.centrePoint = parsePoint(val);
    } else if (key === "BRANCH1-POINT") {
      curComp.branchPoint = parsePoint(val);
    } else if (key === "SKEY") {
      curComp.skey = val;
    } else if (key === "ITEM-CODE") {
      curComp.itemCode = val;
    } else if (key === "SPOOL-IDENTIFIER") {
      curComp.spoolNo = val;
    } else if (key === "CATEGORY") {
      curComp.category = val.toUpperCase();
    } else if (key === "ERECTION-ITEM" || key === "FIELD-WELD") {
      curComp.category = "ERECTION";
    } else if (key === "FABRICATION-ITEM") {
      curComp.category = "FABRICATION";
    } else if (key === "WEIGHT") {
      curComp.weight = Number(val) || null;
    } else if (key === "WELD-IDENTIFIER") {
      curComp.weldNo = val;
    } else if (key === "UNIQUE-COMPONENT-IDENTIFIER" || key === "UCI") {
      curComp.uci = val;
    } else if (key === "CONTINUATION" || key === "CONTINUATION-POINT" || key === "PIPELINE-CONTINUATION") {
      curComp.continuationRef = val || "CONT";
    } else if (key === "SOCKET-GAP" || key === "SOCKET-WELD-GAP") {
      const g = Number(val);
      if (Number.isFinite(g)) curComp.socketGapMm = g;
    } else if (key === "SEAM-ROTATION" || key === "LONGITUDINAL-SEAM-ANGLE") {
      const d = Number(val);
      if (Number.isFinite(d)) curComp.seamRotationDeg = d;
    } else if (key === "FIELD-FIT-WELD" || key === "FFW") {
      curComp.isFieldFit = true;
      curComp.category = "ERECTION";
      const t = Number(val);
      if (Number.isFinite(t) && t > 0) curComp.fieldTrimMm = t;
    } else if (key === "FIELD-TRIM-ALLOWANCE") {
      const t = Number(val);
      if (Number.isFinite(t) && t > 0) curComp.fieldTrimMm = t;
    } else if (key === "WELD-SPEC") {
      curComp.weldSpec = val;
    }
  }

  if (!header.pipelineReference) {
    throw bad("فایل PCF فاقد شناسه خط (PIPELINE-REFERENCE) است.");
  }

  // Normalize spools, BOM, welds, and bolted flanges deterministically
  const spoolMap = new Map();
  const bomMap = new Map();
  const welds = [];
  const flanges = [];
  const defaultSpool = `${header.pipelineReference}-SP01`;

  let explicitWeldIdx = 0;
  let flangeIdx = 0;
  for (const c of components) {
    const spoolNo = c.spoolNo || defaultSpool;
    const maxBore = Math.max(0, ...c.endPoints.map((p) => p.bore || 0));
    const lenMm = c.type === "PIPE" && c.endPoints.length >= 2 ? distMm(c.endPoints[0], c.endPoints[1]) : 0;
    c.lengthMm = lenMm;
    c.nps = maxBore || null;

    if (c.type === "FLANGE" || c.type === "FLANGE-BLIND") {
      flangeIdx++;
      const pt = c.endPoints[0] || { e: 0, n: 0, el: 0, bore: maxBore };
      flanges.push({
        flangeTag: c.uci || `${header.pipelineReference}-FL${String(flangeIdx).padStart(3, "0")}`,
        uci: c.uci || null,
        spoolNo,
        flangeType: c.type,
        skey: c.skey || null,
        itemCode: c.itemCode || null,
        nps: pt.bore || maxBore || null,
        posE: pt.e,
        posN: pt.n,
        posEl: pt.el,
      });
    }

    if (c.type === "WELD") {
      explicitWeldIdx++;
      const pt = c.endPoints[0] || { e: 0, n: 0, el: 0, bore: maxBore };
      const shopField = /ERECTION|FIELD/i.test(c.category) || c.isFieldFit ? "Field" : "Shop";
      const weldNo = c.weldNo || `W${explicitWeldIdx}`;
      const isSw = /SW|WS$/i.test(String(c.skey || ""));
      const weldKind = isSw ? "SW" : (c.isFieldFit || c.skey === "WF" || shopField === "Field" ? (c.isFieldFit ? "FFW" : "FW") : "BW");
      welds.push({
        weldNo,
        uci: c.uci || null,
        weldUid: c.uci ? `${header.pipelineReference}|UCI:${c.uci}` : `${header.pipelineReference}|${spoolNo}|${weldNo}`,
        spoolNo,
        weldKind,
        shopField,
        nps: pt.bore || maxBore || null,
        posE: pt.e,
        posN: pt.n,
        posEl: pt.el,
        continuationRef: c.continuationRef || null,
        socketGapMm: c.socketGapMm,
        seamRotationDeg: c.seamRotationDeg,
        fieldTrimMm: c.isFieldFit ? (c.fieldTrimMm || 75) : c.fieldTrimMm,
      });
      continue;
    }

    // Track spool metrics
    if (!spoolMap.has(spoolNo)) {
      spoolMap.set(spoolNo, { spoolNo, lengthMm: 0, npsMax: 0, componentCount: 0 });
    }
    const sp = spoolMap.get(spoolNo);
    sp.lengthMm = Math.round((sp.lengthMm + lenMm) * 100) / 100;
    sp.npsMax = Math.max(sp.npsMax, maxBore);
    sp.componentCount++;

    // Aggregate BOM by itemCode + type + nps
    const code = c.itemCode || `${c.type}-${maxBore || "NA"}`;
    const bomKey = `${code}|${c.type}|${maxBore}`;
    const existing = bomMap.get(bomKey) || {
      itemCode: code,
      componentType: c.type,
      description: materials.get(code) || `${c.type} ${maxBore ? `${maxBore}"` : ""}`.trim(),
      nps: maxBore || null,
      uom: c.type === "PIPE" ? "m" : "EA",
      qty: 0,
      lengthMm: 0,
    };
    if (c.type === "PIPE") {
      existing.lengthMm = Math.round((existing.lengthMm + lenMm) * 100) / 100;
      existing.qty = Math.round((existing.lengthMm / 1000) * 1000) / 1000;
    } else {
      existing.qty += 1;
    }
    bomMap.set(bomKey, existing);
  }

  // If PCF had no explicit WELD records, derive welds deterministically at coincident component endpoints
  if (welds.length === 0) {
    const pointMap = new Map();
    for (const c of components) {
      if (["GASKET", "BOLT", "SUPPORT", "WELD"].includes(c.type)) continue;
      for (const pt of c.endPoints) {
        const key = `${Math.round(pt.e)},${Math.round(pt.n)},${Math.round(pt.el)}`;
        const arr = pointMap.get(key) || [];
        arr.push({ comp: c, pt });
        pointMap.set(key, arr);
      }
    }
    let idx = 0;
    for (const entries of pointMap.values()) {
      if (entries.length < 2) continue;
      const types = entries.map((x) => x.comp.type);
      // Skip bolted flange-to-flange/valve joints (not welded)
      if (types.every((t) => t.startsWith("FLANGE") || t.startsWith("VALVE"))) continue;
      idx++;
      const first = entries[0];
      const isField = entries.some((x) => /ERECTION|FIELD/i.test(x.comp.category))
        || new Set(entries.map((x) => x.comp.spoolNo || defaultSpool)).size > 1;
      const spoolNo = first.comp.spoolNo || defaultSpool;
      const weldNo = `W${idx}`;
      const isSw = entries.some((x) => /SW|WS$/i.test(String(x.comp.skey || "")));
      const isFfw = entries.some((x) => x.comp.isFieldFit);
      const uci = entries.map((x) => x.comp.uci).find(Boolean) || null;
      const continuationRef = entries.map((x) => x.comp.continuationRef).find(Boolean) || null;
      const socketGapMm = entries.map((x) => x.comp.socketGapMm).find((v) => v != null) ?? null;
      const seamRotationDeg = entries.map((x) => x.comp.seamRotationDeg).find((v) => v != null) ?? null;
      const fieldTrimMm = isFfw ? (entries.map((x) => x.comp.fieldTrimMm).find((v) => v != null) ?? 75) : null;
      welds.push({
        weldNo,
        uci,
        weldUid: `${header.pipelineReference}|${spoolNo}|${weldNo}`,
        spoolNo,
        weldKind: isSw ? "SW" : isFfw ? "FFW" : isField ? "FW" : "BW",
        shopField: isField ? "Field" : "Shop",
        nps: first.pt.bore || first.comp.nps || null,
        posE: first.pt.e,
        posN: first.pt.n,
        posEl: first.pt.el,
        continuationRef,
        socketGapMm,
        seamRotationDeg,
        fieldTrimMm,
      });
    }
  }

  return {
    header,
    spools: [...spoolMap.values()],
    welds,
    flanges,
    bom: [...bomMap.values()],
    components,
  };
}
