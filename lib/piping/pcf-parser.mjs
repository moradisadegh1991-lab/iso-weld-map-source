/**
 * Deterministic Alias / ISOGEN Piping Component File (`.pcf` / `.idf`) Parser (Tier 0 — PR-2.3, PR-3.1, PR-4.1).
 *
 * Pure function — zero LLM, zero OCR, 100% deterministic engineering extraction.
 * Implements:
 *   - Full 4-letter ISOGEN SKEY decoding (component family + end connection: ELBW, TEBW, REBW, FLWN, VBFL, VBBW, ...)
 *   - Explicit FABRICATION-ITEM vs ERECTION-ITEM / OFFSHORE-ITEM separation
 *   - IDF / PCF `-55` weld & spool-split records (`WS` Shop, `WF` Field, `WO` Field-Fit / FFW, `WW` Weld)
 *   - `UNIQUE-COMPONENT-IDENTIFIER` (`UCI`) parsing & revision repeatability preservation
 *   - Exact 3D pipe cut lengths (mm), Spools, Welds (Shop/Field), Bolted Flanges, and BOM aggregation
 */

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_PCF" });

const COMPONENT_TYPES = new Set([
  "PIPE", "ELBOW", "BEND", "TEE", "CROSS", "FLANGE", "FLANGE-BLIND",
  "VALVE", "VALVE-ANGLE", "REDUCER-CONCENTRIC", "REDUCER-ECCENTRIC",
  "CAP", "OLET", "COUPLING", "UNION", "GASKET", "BOLT", "SUPPORT",
  "INSTRUMENT", "MISCELLANEOUS-COMPONENT", "WELD", "LAPJOINT-STUBEND",
  "FILTER", "TRAP", "PENETRATION-PLATE", "BOLT-SET",
]);

/** Standard ISOGEN 2-letter component prefixes for 4-letter SKEYs. */
const SKEY_COMPONENT_MAP = Object.freeze({
  EL: "ELBOW",
  PB: "BEND",
  BE: "BEND",
  TE: "TEE",
  CR: "CROSS",
  RC: "REDUCER-CONCENTRIC",
  RE: "REDUCER-ECCENTRIC",
  FL: "FLANGE",
  BL: "FLANGE-BLIND",
  VB: "VALVE-BALL",
  VG: "VALVE-GATE",
  VL: "VALVE-GLOBE",
  VC: "VALVE-CHECK",
  VY: "VALVE-BUTTERFLY",
  VP: "VALVE-PLUG",
  VD: "VALVE-DIAPHRAGM",
  VR: "VALVE-RELIEF",
  VN: "VALVE-NEEDLE",
  VA: "VALVE-ANGLE",
  CP: "CAP",
  CO: "COUPLING",
  UN: "UNION",
  OL: "OLET",
  WT: "WELDOLET",
  ST: "SOCKOLET",
  LT: "LATROLET",
  TH: "THREDOLET",
  SP: "SPECTACLE-BLIND",
  STUB: "LAPJOINT-STUBEND",
});

/** Standard ISOGEN 2-letter end-connection suffixes for 4-letter SKEYs. */
const SKEY_END_MAP = Object.freeze({
  BW: { endType: "BW", welded: true, bolted: false, label: "Butt Weld" },
  SW: { endType: "SW", welded: true, bolted: false, label: "Socket Weld" },
  SC: { endType: "TH", welded: false, bolted: false, label: "Screwed/Threaded" },
  TH: { endType: "TH", welded: false, bolted: false, label: "Threaded" },
  FL: { endType: "FL", welded: false, bolted: true, label: "Flanged" },
  WN: { endType: "BW", welded: true, bolted: true, label: "Weld Neck Flange" },
  SO: { endType: "SW", welded: true, bolted: true, label: "Slip-On Flange" },
  BL: { endType: "BL", welded: false, bolted: true, label: "Blind Flange" },
  LJ: { endType: "LJ", welded: false, bolted: true, label: "Lap Joint Flange" },
  PL: { endType: "PL", welded: false, bolted: false, label: "Plain End" },
  CL: { endType: "CL", welded: false, bolted: true, label: "Clamped" },
  CP: { endType: "CP", welded: false, bolted: false, label: "Compression" },
});

/** IDF Record -55 & PCF WELD SKEY weld/spool-split codes. */
export const IDF_WELD_CODES = Object.freeze({
  WS: { code: "WS", shopField: "Shop", weldKind: "BW", isFieldFit: false, isSpoolSplit: false, label: "Shop Weld" },
  WF: { code: "WF", shopField: "Field", weldKind: "FW", isFieldFit: false, isSpoolSplit: true, label: "Field Weld" },
  WO: { code: "WO", shopField: "Field", weldKind: "FFW", isFieldFit: true, isSpoolSplit: true, label: "Field Fit Weld (FFW)" },
  WW: { code: "WW", shopField: "Shop", weldKind: "BW", isFieldFit: false, isSpoolSplit: false, label: "General Weld" },
});

/**
 * Decode a 2- or 4-letter ISOGEN SKEY (e.g. ELBW, TEBW, REBW, FLWN, VBFL, VBBW, WS, WF, WO).
 */
export function decodeSkey(rawSkey) {
  const code = String(rawSkey || "").trim().toUpperCase();
  if (!code) return null;
  if (IDF_WELD_CODES[code]) {
    const w = IDF_WELD_CODES[code];
    return {
      raw: code,
      componentFamily: "WELD",
      endType: w.weldKind,
      welded: true,
      bolted: false,
      shopFieldHint: w.shopField,
      isFieldFit: w.isFieldFit,
      isSpoolSplit: w.isSpoolSplit,
      label: w.label,
    };
  }
  const prefix = code.slice(0, 2);
  const suffix = code.length >= 4 ? code.slice(2, 4) : "";
  const compFamily = SKEY_COMPONENT_MAP[prefix] || "UNKNOWN";
  const endInfo = SKEY_END_MAP[suffix] || null;
  const isBlind = code === "FLBL" || prefix === "BL";
  return {
    raw: code,
    componentFamily: isBlind ? "FLANGE-BLIND" : compFamily,
    endType: endInfo?.endType || (suffix || null),
    welded: endInfo ? endInfo.welded : /BW|SW|WN|SO/.test(suffix),
    bolted: endInfo ? endInfo.bolted : /FL|BL|WN|SO|LJ/.test(suffix),
    shopFieldHint: null,
    isFieldFit: false,
    isSpoolSplit: false,
    label: `${isBlind ? "FLANGE-BLIND" : compFamily}${endInfo ? ` (${endInfo.label})` : ""}`,
  };
}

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
 * Parse an IDF `-55` weld/spool-split record line:
 *   -55 <E> <N> <EL> [<bore>] <WS|WF|WO|WW> [<spoolNo>] [<weldNo>] [<UCI>]
 */
function parseIdfRecord55(val) {
  const tokens = val.trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 3) return null;
  const nums = tokens.slice(0, 3).map(Number);
  if (nums.some((n) => !Number.isFinite(n))) return null;
  let idx = 3;
  let bore = null;
  if (tokens[idx] !== undefined && Number.isFinite(Number(tokens[idx])) && !IDF_WELD_CODES[tokens[idx].toUpperCase()]) {
    bore = Number(tokens[idx]);
    idx++;
  }
  let code = "WS";
  if (tokens[idx] && IDF_WELD_CODES[tokens[idx].toUpperCase()]) {
    code = tokens[idx].toUpperCase();
    idx++;
  }
  const meta = IDF_WELD_CODES[code];
  const remaining = tokens.slice(idx);
  const uciTok = remaining.find((t) => /^UCI[:=]/i.test(t));
  const nonUci = remaining.filter((t) => t !== uciTok);
  return {
    type: "WELD",
    recordCode: -55,
    endPoints: [{ e: nums[0], n: nums[1], el: nums[2], bore }],
    centrePoint: null,
    branchPoint: null,
    skey: code,
    skeyInfo: decodeSkey(code),
    itemCode: null,
    spoolNo: nonUci[0] || null,
    category: meta.shopField === "Field" ? "ERECTION" : "FABRICATION",
    itemScope: meta.shopField === "Field" ? "ERECTION" : "FABRICATION",
    weight: null,
    weldNo: nonUci[1] || null,
    uci: uciTok ? uciTok.replace(/^UCI[:=]/i, "") : null,
    continuationRef: null,
    socketGapMm: null,
    seamRotationDeg: null,
    isFieldFit: meta.isFieldFit,
    fieldTrimMm: meta.isFieldFit ? 75 : null,
    weldSpec: null,
  };
}

/**
 * Parse a standard `.pcf` / `.idf` file text into deterministic piping engineering data.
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
  const idfRecord55Splits = [];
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

    // Support top-level or indented IDF `-55` weld / spool-split record
    if (key === "-55" || key === "RECORD-55") {
      const rec = parseIdfRecord55(val);
      if (rec) {
        components.push(rec);
        idfRecord55Splits.push({
          code: rec.skey,
          shopField: rec.skeyInfo?.shopFieldHint || "Shop",
          isFieldFit: rec.isFieldFit,
          spoolNo: rec.spoolNo,
          weldNo: rec.weldNo,
          uci: rec.uci,
          e: rec.endPoints[0].e,
          n: rec.endPoints[0].n,
          el: rec.endPoints[0].el,
        });
        curComp = rec;
        inMaterials = false;
      }
      continue;
    }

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
          recordCode: null,
          endPoints: [],
          centrePoint: null,
          branchPoint: null,
          skey: null,
          skeyInfo: null,
          itemCode: null,
          spoolNo: null,
          category: "FABRICATION",
          itemScope: "FABRICATION", // explicitly tracks FABRICATION-ITEM vs ERECTION-ITEM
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
      curComp.skey = val.toUpperCase();
      curComp.skeyInfo = decodeSkey(curComp.skey);
      if (curComp.skeyInfo?.isFieldFit) {
        curComp.isFieldFit = true;
        curComp.category = "ERECTION";
        curComp.itemScope = "ERECTION";
      } else if (curComp.skeyInfo?.shopFieldHint === "Field") {
        curComp.category = "ERECTION";
        curComp.itemScope = "ERECTION";
      }
    } else if (key === "ITEM-CODE") {
      curComp.itemCode = val;
    } else if (key === "SPOOL-IDENTIFIER") {
      curComp.spoolNo = val;
    } else if (key === "CATEGORY") {
      const cat = val.toUpperCase();
      curComp.category = cat;
      curComp.itemScope = /ERECTION|FIELD|OFFSHORE/.test(cat) ? "ERECTION" : "FABRICATION";
    } else if (key === "ERECTION-ITEM" || key === "FIELD-WELD" || key === "OFFSHORE-ITEM") {
      curComp.category = "ERECTION";
      curComp.itemScope = "ERECTION";
    } else if (key === "FABRICATION-ITEM") {
      curComp.category = "FABRICATION";
      curComp.itemScope = "FABRICATION";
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
      curComp.itemScope = "ERECTION";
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

  // Normalize spools, BOM, welds, bolted flanges, and fabrication vs erection split
  const spoolMap = new Map();
  const bomMap = new Map();
  const welds = [];
  const flanges = [];
  const fabricationItems = [];
  const erectionItems = [];
  const defaultSpool = `${header.pipelineReference}-SP01`;

  let explicitWeldIdx = 0;
  let flangeIdx = 0;
  for (const c of components) {
    const spoolNo = c.spoolNo || defaultSpool;
    const maxBore = Math.max(0, ...c.endPoints.map((p) => p.bore || 0));
    const lenMm = c.type === "PIPE" && c.endPoints.length >= 2 ? distMm(c.endPoints[0], c.endPoints[1]) : 0;
    c.lengthMm = lenMm;
    c.nps = maxBore || null;
    c.isFabricationItem = c.itemScope !== "ERECTION";
    c.isErectionItem = c.itemScope === "ERECTION";
    if (!c.skeyInfo && c.skey) c.skeyInfo = decodeSkey(c.skey);

    if (c.type !== "WELD") {
      if (c.isErectionItem) erectionItems.push(c);
      else fabricationItems.push(c);
    }

    if (c.type === "FLANGE" || c.type === "FLANGE-BLIND" || c.skeyInfo?.componentFamily === "FLANGE-BLIND") {
      flangeIdx++;
      const pt = c.endPoints[0] || { e: 0, n: 0, el: 0, bore: maxBore };
      flanges.push({
        flangeTag: c.uci || `${header.pipelineReference}-FL${String(flangeIdx).padStart(3, "0")}`,
        uci: c.uci || null,
        spoolNo,
        flangeType: c.type,
        skey: c.skey || null,
        skeyInfo: c.skeyInfo || null,
        itemCode: c.itemCode || null,
        itemScope: c.itemScope,
        nps: pt.bore || maxBore || null,
        posE: pt.e,
        posN: pt.n,
        posEl: pt.el,
      });
    }

    if (c.type === "WELD") {
      explicitWeldIdx++;
      const pt = c.endPoints[0] || { e: 0, n: 0, el: 0, bore: maxBore };
      const idfMeta = c.skey ? IDF_WELD_CODES[c.skey] : null;
      const isField = idfMeta
        ? idfMeta.shopField === "Field"
        : (/ERECTION|FIELD/i.test(c.category) || c.isFieldFit);
      const shopField = isField ? "Field" : "Shop";
      const weldNo = c.weldNo || `W${explicitWeldIdx}`;
      const isSw = c.socketGapMm != null || c.skeyInfo?.endType === "SW" || /SW$/i.test(String(c.skey || ""));
      const isFfw = Boolean(c.isFieldFit || idfMeta?.isFieldFit || c.skey === "WO");
      const weldKind = isSw ? "SW" : isFfw ? "FFW" : (idfMeta?.weldKind || (shopField === "Field" ? "FW" : "BW"));
      welds.push({
        weldNo,
        uci: c.uci || null,
        weldUid: c.uci ? `${header.pipelineReference}|UCI:${c.uci}` : `${header.pipelineReference}|${spoolNo}|${weldNo}`,
        spoolNo,
        weldKind,
        shopField,
        skey: c.skey || (isFfw ? "WO" : isField ? "WF" : "WS"),
        recordCode: c.recordCode || null,
        isSpoolSplit: Boolean(idfMeta?.isSpoolSplit || isField),
        nps: pt.bore || maxBore || null,
        posE: pt.e,
        posN: pt.n,
        posEl: pt.el,
        continuationRef: c.continuationRef || null,
        socketGapMm: c.socketGapMm,
        seamRotationDeg: c.seamRotationDeg,
        fieldTrimMm: isFfw ? (c.fieldTrimMm || 75) : c.fieldTrimMm,
      });
      continue;
    }

    // Track spool metrics (bolted ERECTION-ITEM components without an explicit SPOOL-IDENTIFIER do not create a phantom shop spool)
    if (c.spoolNo || c.isFabricationItem) {
      if (!spoolMap.has(spoolNo)) {
        spoolMap.set(spoolNo, { spoolNo, lengthMm: 0, npsMax: 0, componentCount: 0, fabricationCount: 0, erectionCount: 0 });
      }
      const sp = spoolMap.get(spoolNo);
      sp.lengthMm = Math.round((sp.lengthMm + lenMm) * 100) / 100;
      sp.npsMax = Math.max(sp.npsMax, maxBore);
      sp.componentCount++;
      if (c.isErectionItem) sp.erectionCount++;
      else sp.fabricationCount++;
    }

    // Aggregate BOM by itemCode + type + nps (preserving total length/qty while also tracking fabrication vs erection breakdown)
    const code = c.itemCode || `${c.type}-${maxBore || "NA"}`;
    const bomKey = `${code}|${c.type}|${maxBore}`;
    const existing = bomMap.get(bomKey) || {
      itemCode: code,
      componentType: c.type,
      skey: c.skey || null,
      endType: c.skeyInfo?.endType || null,
      itemScope: c.itemScope,
      description: materials.get(code) || `${c.type} ${maxBore ? `${maxBore}"` : ""}`.trim(),
      nps: maxBore || null,
      uom: c.type === "PIPE" ? "m" : "EA",
      qty: 0,
      lengthMm: 0,
      fabricationLengthMm: 0,
      erectionLengthMm: 0,
      fabricationQty: 0,
      erectionQty: 0,
    };
    if (c.type === "PIPE") {
      existing.lengthMm = Math.round((existing.lengthMm + lenMm) * 100) / 100;
      existing.qty = Math.round((existing.lengthMm / 1000) * 1000) / 1000;
      if (c.isErectionItem) {
        existing.erectionLengthMm = Math.round((existing.erectionLengthMm + lenMm) * 100) / 100;
        existing.erectionQty = Math.round((existing.erectionLengthMm / 1000) * 1000) / 1000;
      } else {
        existing.fabricationLengthMm = Math.round((existing.fabricationLengthMm + lenMm) * 100) / 100;
        existing.fabricationQty = Math.round((existing.fabricationLengthMm / 1000) * 1000) / 1000;
      }
    } else {
      existing.qty += 1;
      if (c.isErectionItem) existing.erectionQty += 1;
      else existing.fabricationQty += 1;
    }
    if (existing.fabricationQty > 0 && existing.erectionQty > 0) existing.itemScope = "MIXED";
    bomMap.set(bomKey, existing);
  }

  // If PCF had no explicit WELD records, derive welds deterministically at coincident component endpoints
  if (welds.length === 0) {
    const pointMap = new Map();
    for (const c of components) {
      if (["GASKET", "BOLT", "BOLT-SET", "SUPPORT", "WELD"].includes(c.type)) continue;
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
      // Skip bolted flange-to-flange/valve joints (not welded): check both type and SKEY end connection
      const allBoltedEnds = entries.every((x) => {
        if (x.comp.skeyInfo?.endType === "FL" || x.comp.skeyInfo?.endType === "BL") return true;
        if (x.comp.type.startsWith("FLANGE")) return true;
        if (x.comp.type.startsWith("VALVE") && x.comp.skeyInfo?.endType !== "BW" && x.comp.skeyInfo?.endType !== "SW") return true;
        return false;
      });
      if (allBoltedEnds && types.some((t) => t.startsWith("FLANGE") || t.startsWith("VALVE"))) continue;
      // Skip purely threaded joints if both sides are threaded (SC/TH)
      if (entries.every((x) => x.comp.skeyInfo?.endType === "TH")) continue;

      idx++;
      const first = entries[0];
      const isField = entries.some((x) => x.comp.isErectionItem)
        || new Set(entries.map((x) => x.comp.spoolNo || defaultSpool)).size > 1;
      const spoolNo = first.comp.spoolNo || defaultSpool;
      const weldNo = `W${idx}`;
      const isSw = entries.some((x) => x.comp.skeyInfo?.endType === "SW" || /SW$/i.test(String(x.comp.skey || "")));
      const isFfw = entries.some((x) => x.comp.isFieldFit);
      const uci = entries.map((x) => x.comp.uci).find(Boolean) || null;
      const continuationRef = entries.map((x) => x.comp.continuationRef).find(Boolean) || null;
      const socketGapMm = entries.map((x) => x.comp.socketGapMm).find((v) => v != null) ?? null;
      const seamRotationDeg = entries.map((x) => x.comp.seamRotationDeg).find((v) => v != null) ?? null;
      const fieldTrimMm = isFfw ? (entries.map((x) => x.comp.fieldTrimMm).find((v) => v != null) ?? 75) : null;
      welds.push({
        weldNo,
        uci,
        weldUid: uci ? `${header.pipelineReference}|UCI:${uci}` : `${header.pipelineReference}|${spoolNo}|${weldNo}`,
        spoolNo,
        weldKind: isSw ? "SW" : isFfw ? "FFW" : isField ? "FW" : "BW",
        shopField: isField ? "Field" : "Shop",
        skey: isFfw ? "WO" : isField ? "WF" : "WS",
        recordCode: null,
        isSpoolSplit: isField,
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
    fabricationSummary: {
      fabricationCount: fabricationItems.length,
      erectionCount: erectionItems.length,
      idfRecord55Count: idfRecord55Splits.length,
      idfRecord55Splits,
    },
  };
}
