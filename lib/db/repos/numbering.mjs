/**
 * Issuing form numbers (lib/numbering.mjs holds the forms).
 *
 * The counter moves with one UPSERT, so two saves at the same moment never
 * get the same number. A candidate that already exists — someone typed it
 * by hand — is skipped, not issued twice.
 *
 * Also supports hierarchical custom Form Codes (parent_id, title, description,
 * version, seq) used in Project -> Form Codes & Auto-Numbering and linked
 * from workflow / form header fields.
 */
import { FORMS, CODE_RE, formatNumber } from "../../numbering.mjs";
import { logEvent } from "./log.mjs";

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_INPUT" });

const keyOf = (form, scope) => (FORMS[form]?.scoped ? `${form}:${scope}` : form);

async function codeRowOf(db, projectId, form) {
  const { rows: [r] } = await db.query(
    "SELECT * FROM form_code WHERE project_id = $1 AND (form = $2 OR id::text = $2) LIMIT 1",
    [projectId, form]
  );
  return r || null;
}

async function codeOf(db, projectId, form) {
  const r = await codeRowOf(db, projectId, form);
  return r?.code || FORMS[form]?.code || null;
}

async function taken(db, projectId, form, no) {
  const f = FORMS[form];
  if (!f) return false;
  const { rows } = await db.query(`SELECT 1 FROM ${f.table} WHERE project_id = $1 AND ${f.column} = $2 LIMIT 1`, [projectId, no]);
  return rows.length > 0;
}

const formatAny = (form, code, n, scope) => (
  FORMS[form]
    ? formatNumber(form, code, n, scope)
    : `${code}-${String(n).padStart(4, "0")}`
);

/** The next number of a form (built-in or custom code), issued: the counter moves. */
export async function nextNumber(db, { projectId, form, scope = null }) {
  const f = FORMS[form];
  const custom = !f ? await codeRowOf(db, projectId, form) : null;
  if (!f && !custom) throw new Error(`unknown form ${form}`);
  if (f?.scoped && !scope) throw new Error(`form ${form} is numbered per scope`);
  const effectiveForm = f ? form : custom.form;
  const code = f ? await codeOf(db, projectId, form) : custom.code;
  for (;;) {
    const { rows: [c] } = await db.query(
      `INSERT INTO form_counter (project_id, form, last_no) VALUES ($1, $2, 1)
       ON CONFLICT (project_id, form) DO UPDATE SET last_no = form_counter.last_no + 1 RETURNING last_no`,
      [projectId, keyOf(effectiveForm, scope)]);
    const no = formatAny(effectiveForm, code, c.last_no, scope);
    if (!(await taken(db, projectId, effectiveForm, no))) return no;
  }
}

/** What the next number would be, without issuing it — for a form to show. */
export async function peekNumber(db, { projectId, form, scope = null }) {
  const f = FORMS[form];
  const custom = !f ? await codeRowOf(db, projectId, form) : null;
  if (!f && !custom) return null;
  if (f?.scoped && !scope) return null;
  const effectiveForm = f ? form : custom.form;
  const code = f ? await codeOf(db, projectId, form) : custom.code;
  const { rows: [c] } = await db.query("SELECT last_no FROM form_counter WHERE project_id = $1 AND form = $2",
    [projectId, keyOf(effectiveForm, scope)]);
  for (let n = (c?.last_no || 0) + 1; ; n++) {
    const no = formatAny(effectiveForm, code, n, scope);
    if (!(await taken(db, projectId, effectiveForm, no))) return no;
  }
}

/** The number to use: the one typed, or the form's next. */
export async function numberOr(db, { projectId, form, typed, scope = null }) {
  const t = String(typed ?? "").trim();
  return t || nextNumber(db, { projectId, form, scope });
}

/** Every form (built-in + custom tree nodes) with its code, description, version, hierarchy, and next number. */
export async function formCodes(db, { projectId }) {
  const { rows: codes } = await db.query(
    `SELECT fc.id, fc.form, fc.code, fc.parent_id, fc.title, fc.description, fc.version, fc.seq, fc.is_custom,
            fc.created_by, fc.set_by, fc.set_at,
            COALESCE(u.display_name, u.email) AS created_by_name
       FROM form_code fc
       LEFT JOIN app_user u ON u.id = COALESCE(fc.created_by, fc.set_by)
      WHERE fc.project_id = $1
      ORDER BY fc.seq ASC, fc.form ASC`,
    [projectId]
  );
  const { rows: counters } = await db.query("SELECT form, last_no FROM form_counter WHERE project_id = $1", [projectId]);
  const byForm = new Map(codes.map((r) => [r.form, r]));
  const out = [];
  let idx = 0;

  for (const [form, f] of Object.entries(FORMS)) {
    idx += 1;
    const saved = byForm.get(form);
    const last = counters.filter((c) => c.form === form || c.form.startsWith(`${form}:`)).reduce((s, c) => s + c.last_no, 0);
    out.push({
      id: saved?.id || `builtin:${form}`,
      dbId: saved?.id || null,
      parentId: saved?.parent_id || null,
      form,
      title: saved?.title || f.title,
      code: saved?.code || f.code,
      defaultCode: f.code,
      own: !!saved && saved.code !== f.code,
      description: saved?.description || "",
      version: saved?.version || "Rev.00",
      seq: saved?.seq ?? idx,
      isCustom: false,
      createdByName: saved?.created_by_name || null,
      issued: last,
      next: f.scoped ? null : await peekNumber(db, { projectId, form }),
      scoped: !!f.scoped,
    });
  }

  for (const r of codes) {
    if (FORMS[r.form]) continue;
    const last = counters.filter((c) => c.form === r.form).reduce((s, c) => s + c.last_no, 0);
    out.push({
      id: r.id,
      dbId: r.id,
      parentId: r.parent_id || null,
      form: r.form,
      title: r.title || r.code,
      code: r.code,
      defaultCode: r.code,
      own: true,
      description: r.description || "",
      version: r.version || "Rev.00",
      seq: r.seq ?? (++idx),
      isCustom: true,
      createdByName: r.created_by_name || null,
      issued: last,
      next: await peekNumber(db, { projectId, form: r.form }),
      scoped: false,
    });
  }

  return out;
}

/** A project's own code/metadata for a built-in form or a custom hierarchical form code node. */
export async function setFormCode(db, {
  projectId, form = null, id = null, code, title = null, description = null, version = null, parentId = undefined, seq = undefined, isCustom = false, userId = null,
}) {
  const isBuiltin = !!(form && FORMS[form]);
  const c = String(code ?? "").trim();

  // Backward-compatible shortcut: resetting a built-in form code to default when no extra metadata is supplied
  if (isBuiltin && !c && description === null && version === null && parentId === undefined && title === null) {
    await db.query("DELETE FROM form_code WHERE project_id = $1 AND form = $2", [projectId, form]);
    await logEvent(db, {
      projectId, section: "project", entityType: "form_code", label: `کد فرم ${FORMS[form].title}`,
      action: "updated", to: FORMS[form].code, userId,
    });
    return formCodes(db, { projectId });
  }

  const effectiveCode = c || (isBuiltin ? FORMS[form].code : "");
  if (!effectiveCode || !CODE_RE.test(effectiveCode)) {
    throw bad("کد فرم: حرف لاتین یا رقم، و حداکثر ۱۶ نویسه از حروف، ارقام و - _ . /");
  }

  // Resolve parentId if given as `builtin:<form>` by materializing parent row first
  let resolvedParentId = parentId === "" ? null : parentId;
  if (typeof resolvedParentId === "string" && resolvedParentId.startsWith("builtin:")) {
    const pForm = resolvedParentId.slice("builtin:".length);
    if (FORMS[pForm]) {
      const { rows: [pRow] } = await db.query(
        `INSERT INTO form_code (project_id, form, code, title, version, is_custom, set_by, created_by)
         VALUES ($1, $2, $3, $4, 'Rev.00', false, $5, $5)
         ON CONFLICT (project_id, form) DO UPDATE SET form = form_code.form
         RETURNING id`,
        [projectId, pForm, FORMS[pForm].code, FORMS[pForm].title, userId]
      );
      resolvedParentId = pRow?.id || null;
    } else {
      resolvedParentId = null;
    }
  }

  let targetForm = form;
  if (!isBuiltin) {
    if (id && !String(id).startsWith("builtin:")) {
      const { rows: [existing] } = await db.query(
        "SELECT * FROM form_code WHERE project_id = $1 AND id = $2",
        [projectId, id]
      );
      if (!existing) throw bad("ردیف کد فرم یافت نشد.");
      targetForm = existing.form;
    } else if (targetForm && !isCustom) {
      const { rows: [existing] } = await db.query(
        "SELECT * FROM form_code WHERE project_id = $1 AND form = $2",
        [projectId, targetForm]
      );
      if (!existing) throw bad(`فرم «${targetForm}» شناخته نشد.`);
    } else if (!targetForm) {
      const slug = effectiveCode.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "code";
      targetForm = `custom_${slug}_${Date.now().toString(36).slice(-4)}`;
    }
  }

  const cleanTitle = title !== null && title !== undefined && String(title).trim()
    ? String(title).trim()
    : (isBuiltin ? FORMS[form].title : effectiveCode);
  const cleanDesc = description === undefined || description === null ? null : String(description).trim();
  const cleanVer = version === undefined || version === null || !String(version).trim() ? "Rev.00" : String(version).trim();

  await db.query(
    `INSERT INTO form_code (project_id, form, code, parent_id, title, description, version, seq, is_custom, set_by, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, 0), $9, $10, $10)
     ON CONFLICT (project_id, form) DO UPDATE SET
       code = EXCLUDED.code,
       parent_id = CASE WHEN $11::boolean THEN EXCLUDED.parent_id ELSE form_code.parent_id END,
       title = COALESCE(EXCLUDED.title, form_code.title),
       description = CASE WHEN $12::boolean THEN EXCLUDED.description ELSE form_code.description END,
       version = CASE WHEN $13::boolean THEN EXCLUDED.version ELSE form_code.version END,
       seq = CASE WHEN $8::int IS NOT NULL THEN $8::int ELSE form_code.seq END,
       set_by = EXCLUDED.set_by,
       set_at = now()`,
    [
      projectId, targetForm, effectiveCode, resolvedParentId ?? null,
      cleanTitle, cleanDesc, cleanVer,
      seq !== undefined && seq !== null ? Number(seq) : null,
      !isBuiltin || !!isCustom, userId,
      parentId !== undefined, description !== null && description !== undefined, version !== null && version !== undefined,
    ]
  );

  await logEvent(db, {
    projectId, section: "project", entityType: "form_code", label: `کد فرم ${cleanTitle}`,
    action: "updated", to: `${effectiveCode}${cleanVer ? ` (${cleanVer})` : ""}`, userId,
  });
  return formCodes(db, { projectId });
}

/** Delete a custom form code node (or reset a built-in override). */
export async function removeFormCode(db, { projectId, id = null, form = null, userId = null }) {
  const { rows: [existing] } = id && !String(id).startsWith("builtin:")
    ? await db.query("SELECT * FROM form_code WHERE project_id = $1 AND id = $2", [projectId, id])
    : await db.query("SELECT * FROM form_code WHERE project_id = $1 AND form = $2", [projectId, form]);
  if (!existing) return formCodes(db, { projectId });
  // Reparent children to deleted node's parent so tree stays intact
  await db.query(
    "UPDATE form_code SET parent_id = $3 WHERE project_id = $1 AND parent_id = $2",
    [projectId, existing.id, existing.parent_id || null]
  );
  await db.query("DELETE FROM form_code WHERE project_id = $1 AND id = $2", [projectId, existing.id]);
  await logEvent(db, {
    projectId, section: "project", entityType: "form_code", label: `حذف کد فرم ${existing.title || existing.code}`,
    action: "deleted", userId,
  });
  return formCodes(db, { projectId });
}
