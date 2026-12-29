/**
 * Deterministic Conditional Field & Arithmetic/Concat Formula Engine.
 *
 * Zero `eval()` / zero `new Function()`. Pure functions only.
 * Supports:
 *   - Comparison operators: `<`, `<=`, `>`, `>=`, `=`, `<>`, `between`
 *   - Unlimited chained logical operators: `IF` / `AND` / `OR` / `ELSE` (else-if or fallback)
 *   - Result modes:
 *       1. `constant`: fixed string/number value
 *       2. `concat`: fixed text and field references joined with `&`
 *       3. `formula`: safe recursive-descent arithmetic parser supporting `+`, `-`, `*`, `/`,
 *          unary sign, decimals, field references (`{key}` or `[key]`), and full parentheses precedence.
 */

export const CONDITIONAL_OPERATORS = [
  { key: "=", label: "برابر (=)" },
  { key: "<>", label: "نامساوی (<>)" },
  { key: "<", label: "کوچک‌تر (<)" },
  { key: "<=", label: "کوچک‌تر یا مساوی (<=)" },
  { key: ">", label: "بزرگ‌تر (>)" },
  { key: ">=", label: "بزرگ‌تر یا مساوی (>=)" },
  { key: "between", label: "بین دو مقدار (between)" },
];

export const LOGIC_OPERATORS = [
  { key: "AND", label: "AND (و)" },
  { key: "OR", label: "OR (یا)" },
  { key: "ELSE", label: "ELSE (در غیر این صورت)" },
];

export const RESULT_MODES = [
  { key: "constant", label: "مقدار ثابت" },
  { key: "concat", label: "ترکیبی (با &)" },
  { key: "formula", label: "محاسباتی (+ - * / ())" },
];

function toNum(v) {
  if (v === null || v === undefined || v === "") return NaN;
  const n = Number(String(v).replace(/[٬,]/g, "").trim());
  return Number.isFinite(n) ? n : NaN;
}

/** Resolve a field reference from flat context or tile-qualified context (`tile::field`). */
export function resolveContextValue(ctx = {}, fieldKey, sourceTile = null) {
  if (!fieldKey) return undefined;
  if (sourceTile && ctx?.byTile?.[sourceTile] && fieldKey in ctx.byTile[sourceTile]) {
    return ctx.byTile[sourceTile][fieldKey];
  }
  const qualified = sourceTile ? `${sourceTile}.${fieldKey}` : null;
  if (qualified && ctx && qualified in ctx) return ctx[qualified];
  if (ctx?.fields && fieldKey in ctx.fields) return ctx.fields[fieldKey];
  if (ctx && fieldKey in ctx) return ctx[fieldKey];
  return undefined;
}

/** Evaluate a single atomic comparison condition. */
export function testCondition(cond, ctx = {}) {
  if (!cond || !cond.sourceField) return true; // fallback ELSE row with no condition
  const leftRaw = resolveContextValue(ctx, cond.sourceField, cond.sourceTile);
  const op = String(cond.operator || "=").trim().toLowerCase();
  const v1 = cond.value1;
  const v2 = cond.value2;

  const ln = toNum(leftRaw);
  const n1 = toNum(v1);
  const n2 = toNum(v2);
  const numeric = Number.isFinite(ln) && Number.isFinite(n1);

  if (op === "between") {
    if (numeric && Number.isFinite(n2)) {
      const lo = Math.min(n1, n2), hi = Math.max(n1, n2);
      return ln >= lo && ln <= hi;
    }
    const ls = String(leftRaw ?? "").trim();
    const s1 = String(v1 ?? "").trim();
    const s2 = String(v2 ?? "").trim();
    return ls >= s1 && ls <= s2;
  }

  if (numeric) {
    if (op === "=") return ln === n1;
    if (op === "<>" || op === "!=") return ln !== n1;
    if (op === "<") return ln < n1;
    if (op === "<=") return ln <= n1;
    if (op === ">") return ln > n1;
    if (op === ">=") return ln >= n1;
    return false;
  }

  const ls = String(leftRaw ?? "").trim();
  const rs = String(v1 ?? "").trim();
  if (op === "=") return ls === rs;
  if (op === "<>" || op === "!=") return ls !== rs;
  if (op === "<") return ls < rs;
  if (op === "<=") return ls <= rs;
  if (op === ">") return ls > rs;
  if (op === ">=") return ls >= rs;
  return false;
}

/**
 * Evaluate a concatenation expression joined by `&`.
 * Field tokens can be `{fieldKey}`, `[fieldKey]`, or bare field keys found in `ctx`.
 * Quoted literals (`"..."` or `'...'`) stay literal.
 */
export function evaluateConcat(expr, ctx = {}) {
  const parts = String(expr ?? "").split("&");
  return parts.map((raw) => {
    const s = raw.trim();
    if (!s) return "";
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
      return s.slice(1, -1);
    }
    const braced = /^[\{\[]([^\}\]]+)[\}\]]$/.exec(s);
    if (braced) {
      const val = resolveContextValue(ctx, braced[1].trim());
      return val === undefined || val === null ? "" : String(val);
    }
    const val = resolveContextValue(ctx, s);
    return val !== undefined && val !== null ? String(val) : s;
  }).join("");
}

/**
 * Safe recursive-descent arithmetic parser supporting:
 *   +  -  *  /  ( )  unary +/-  decimals  field tokens ({key}, [key], or identifier)
 * Full PEMDAS precedence: parentheses -> unary -> * / -> + -.
 */
export function evaluateFormula(expr, ctx = {}) {
  const src = String(expr ?? "").trim();
  if (!src) return null;

  // Tokenize
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if ("+-*/()".includes(ch)) {
      tokens.push({ type: "op", value: ch });
      i++;
      continue;
    }
    if (ch === "{" || ch === "[") {
      const close = ch === "{" ? "}" : "]";
      const end = src.indexOf(close, i + 1);
      if (end === -1) return null;
      const key = src.slice(i + 1, end).trim();
      const val = toNum(resolveContextValue(ctx, key));
      tokens.push({ type: "num", value: Number.isFinite(val) ? val : 0 });
      i = end + 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j])) j++;
      const num = Number(src.slice(i, j));
      if (!Number.isFinite(num)) return null;
      tokens.push({ type: "num", value: num });
      i = j;
      continue;
    }
    if (/[A-Za-z_\u0600-\u06FF]/.test(ch)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_.\u0600-\u06FF]/.test(src[j])) j++;
      const ident = src.slice(i, j);
      const val = toNum(resolveContextValue(ctx, ident));
      tokens.push({ type: "num", value: Number.isFinite(val) ? val : 0 });
      i = j;
      continue;
    }
    return null; // illegal character
  }

  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseExpr() {
    let left = parseTerm();
    if (left === null) return null;
    while (peek()?.type === "op" && (peek().value === "+" || peek().value === "-")) {
      const op = consume().value;
      const right = parseTerm();
      if (right === null) return null;
      left = op === "+" ? left + right : left - right;
    }
    return left;
  }

  function parseTerm() {
    let left = parseFactor();
    if (left === null) return null;
    while (peek()?.type === "op" && (peek().value === "*" || peek().value === "/")) {
      const op = consume().value;
      const right = parseFactor();
      if (right === null) return null;
      if (op === "/") {
        if (right === 0) return null;
        left = left / right;
      } else {
        left = left * right;
      }
    }
    return left;
  }

  function parseFactor() {
    const t = peek();
    if (!t) return null;
    if (t.type === "op" && (t.value === "+" || t.value === "-")) {
      consume();
      const inner = parseFactor();
      if (inner === null) return null;
      return t.value === "-" ? -inner : inner;
    }
    if (t.type === "op" && t.value === "(") {
      consume();
      const inner = parseExpr();
      if (inner === null || peek()?.type !== "op" || peek().value !== ")") return null;
      consume();
      return inner;
    }
    if (t.type === "num") {
      consume();
      return t.value;
    }
    return null;
  }

  const res = parseExpr();
  if (res === null || pos !== tokens.length || !Number.isFinite(res)) return null;
  return Math.round(res * 1000000) / 1000000;
}

/** Compute the output value for a matched rule branch. */
export function computeBranchValue(branch, ctx = {}) {
  const mode = branch?.resultMode || "constant";
  const expr = branch?.resultExpr ?? "";
  if (mode === "concat") return evaluateConcat(expr, ctx);
  if (mode === "formula") {
    const v = evaluateFormula(expr, ctx);
    return v === null ? "" : v;
  }
  return expr;
}

/**
 * Evaluate a flat list of conditional rule rows grouped into IF / ELSE branches,
 * where `AND` and `OR` chain inside the current branch and `ELSE` starts a new branch.
 *
 * Row shape:
 *   {
 *     logicOp: "IF" | "AND" | "OR" | "ELSE",
 *     sourceTile?: string,
 *     sourceField?: string,
 *     operator?: "<"|"<="|">"|">="|"="|"<>"|"between",
 *     value1?: string|number,
 *     value2?: string|number,
 *     resultMode?: "constant"|"concat"|"formula",
 *     resultExpr?: string,
 *   }
 */
export function evaluateConditionalRules(rules = [], ctx = {}) {
  if (!Array.isArray(rules) || !rules.length) return "";

  // Group flat rows into branches separated by `ELSE`
  const branches = [];
  let cur = null;
  for (let i = 0; i < rules.length; i++) {
    const row = rules[i] || {};
    const op = String(row.logicOp || (i === 0 ? "IF" : "AND")).toUpperCase();
    if (!cur || op === "ELSE" || op === "IF") {
      cur = {
        conditions: [{ ...row, join: "START" }],
        resultMode: row.resultMode || "constant",
        resultExpr: row.resultExpr ?? "",
      };
      branches.push(cur);
    } else {
      cur.conditions.push({ ...row, join: op === "OR" ? "OR" : "AND" });
      if (row.resultExpr !== undefined && row.resultExpr !== "") {
        cur.resultMode = row.resultMode || cur.resultMode;
        cur.resultExpr = row.resultExpr;
      }
    }
  }

  // Evaluate each branch in order; first truthy branch wins
  for (const br of branches) {
    let matched = true;
    for (let i = 0; i < br.conditions.length; i++) {
      const c = br.conditions[i];
      const val = testCondition(c, ctx);
      if (i === 0) matched = val;
      else if (c.join === "OR") matched = matched || val;
      else matched = matched && val;
    }
    if (matched) {
      return computeBranchValue(br, ctx);
    }
  }
  return "";
}
