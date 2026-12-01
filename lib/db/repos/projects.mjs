/**
 * Projects, units and membership — the directory a user consults before a
 * project scope exists. These tables sit outside project-scoped RLS for that
 * reason, so access is filtered by USER here instead. Every function that
 * reads them takes a user id and joins membership; none of them accepts a
 * bare project id and trusts it.
 */
import { latestToday } from "../../civil/concrete.mjs";
import { ERECTION_STANDARDS } from "../../structural/steel.mjs";

export async function ensureUser(db, { subject, email = null, displayName = null }) {
  const { rows } = await db.query(
    `INSERT INTO app_user (subject, email, display_name)
     VALUES ($1, $2, $3)
     ON CONFLICT (subject) DO UPDATE
       SET email = COALESCE(EXCLUDED.email, app_user.email),
           display_name = COALESCE(EXCLUDED.display_name, app_user.display_name)
     RETURNING id, subject, email, display_name, is_developer, is_active`,
    [subject, email, displayName]);
  return rows[0];
}

export async function createProject(db, { code, name, ownerUserId }) {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query(
      "INSERT INTO project (code, name) VALUES ($1, $2) RETURNING id, code, name",
      [code, name]);
    const project = rows[0];
    if (ownerUserId) {
      await tx.query(
        "INSERT INTO project_member (project_id, user_id, role) VALUES ($1, $2, 'admin')",
        [project.id, ownerUserId]);
    }
    return project;
  });
}

export async function addMember(db, { projectId, userId, role }) {
  const { rows } = await db.query(
    `INSERT INTO project_member (project_id, user_id, role)
     VALUES ($1, $2, $3)
     ON CONFLICT (project_id, user_id) DO UPDATE SET role = EXCLUDED.role
     RETURNING project_id, user_id, role`,
    [projectId, userId, role]);
  return rows[0];
}

/** The members of a project, with their role and the party they sign inspections for. */
export async function listMembers(db, { projectId }) {
  const { rows } = await db.query(
    `SELECT m.user_id, m.role, m.inspection_party, u.display_name, u.email FROM project_member m
       JOIN app_user u ON u.id = m.user_id WHERE m.project_id = $1 ORDER BY u.display_name NULLS LAST, u.email`, [projectId]);
  return rows;
}

/** Set the party a member signs inspections for (contractor, company, tpi), or none. */
export async function setInspectionParty(db, { projectId, userId, party }) {
  if (party && !["contractor", "company", "tpi"].includes(party)) {
    throw Object.assign(new Error(`طرف بازرسی «${party}» شناخته نشد.`), { status: 400, code: "INVALID_INPUT" });
  }
  const { rows: [row] } = await db.query(
    `UPDATE project_member SET inspection_party = $3 WHERE project_id = $1 AND user_id = $2
     RETURNING project_id, user_id, role, inspection_party`, [projectId, userId, party || null]);
  if (!row) throw Object.assign(new Error("member not found"), { status: 404 });
  return row;
}

/** What this user may see. Never call it with a project id from a request. */
export async function listProjectsForUser(db, userId) {
  // A developer (platform flag) stands in every project as `developer`.
  const { rows } = await db.query(
    `SELECT p.id, p.code, p.name, u.company_id, to_char(p.start_date, 'YYYY-MM-DD') AS start_date,
            CASE WHEN u.is_developer THEN 'developer' ELSE m.role::text END AS role,
            COALESCE(m.areas, '{}') AS areas, m.inspection_party, COALESCE(m.tiles, '{}') AS tiles
       FROM project p
       JOIN app_user u ON u.id = $1 AND u.is_active
       LEFT JOIN project_member m ON m.project_id = p.id AND m.user_id = u.id
      WHERE u.is_developer OR m.user_id IS NOT NULL
      ORDER BY p.code`,
    [userId]);
  return rows;
}

/**
 * The membership check every request must pass before a project scope is
 * opened. Returns null when the user has no standing in the project, which
 * callers must treat as "this project does not exist" rather than "forbidden"
 * — the difference leaks whether a project code is in use.
 */
export async function membershipOf(db, { projectId, userId }) {
  const { rows: [r] } = await db.query(
    `SELECT p.id AS project_id, u.id AS user_id, u.is_developer, u.company_id, m.role, m.inspection_party, m.areas, m.tiles
       FROM project p
       JOIN app_user u ON u.id = $2 AND u.is_active
       LEFT JOIN project_member m ON m.project_id = p.id AND m.user_id = u.id
      WHERE p.id = $1`,
    [projectId, userId]);
  if (!r) return null;
  // A developer holds every action in every project (lib/authz.mjs); a party
  // they sign inspections for, if any, is still their membership's.
  if (r.is_developer) {
    return { project_id: r.project_id, user_id: r.user_id, role: "developer", inspection_party: r.inspection_party || null, areas: [], tiles: [] };
  }
  if (!r.role) return null;
  return { project_id: r.project_id, user_id: r.user_id, role: r.role, company_id: r.company_id, inspection_party: r.inspection_party, areas: r.areas || [], tiles: r.tiles || [] };
}

async function tiledDuties(db, projectId, userId) {
  const { rows } = await db.query(
    `SELECT d.tiles, COALESCE(d.contract_id, cr.contract_id) AS contract_id,
       (d.active AND dm.active AND appointment_active(dm.appointment_id) AND
         (NOT dm.temporary OR $3::date BETWEEN dm.starts_on AND dm.ends_on)) AS applicable
       FROM duty_member dm JOIN duty d ON d.id=dm.duty_id
       LEFT JOIN contract_role cr ON cr.id=d.role_id
      WHERE dm.project_id=$1 AND dm.user_id=$2 AND cardinality(d.tiles)>0
     UNION ALL
     SELECT COALESCE(sda.tiles, d.tiles) AS tiles, x.contract_id,
       (COALESCE(d.active, true) AND EXISTS (SELECT 1 FROM contract_member m WHERE m.contract_id=x.contract_id AND m.user_id=$2 AND m.status='active' AND appointment_active(m.id))) AS applicable
       FROM structure_extension se
       JOIN structure_subscription x ON x.id=se.subscription_id
       LEFT JOIN duty d ON d.id::text=se.parent_key
       LEFT JOIN shared_duty_access sda ON sda.subscription_id=x.id AND sda.source_duty_id::text=se.parent_key
      WHERE x.project_id=$1 AND se.category='roles' AND se.local_key=$2::text AND cardinality(COALESCE(sda.tiles, d.tiles, '{}'::text[]))>0
     UNION ALL
     SELECT gd.tiles, COALESCE(w.contract_id, d.contract_id, cr.contract_id) AS contract_id,
       (d.active AND dm.active AND appointment_active(dm.appointment_id) AND
         (NOT dm.temporary OR $3::date BETWEEN dm.starts_on AND dm.ends_on)) AS applicable
       FROM group_duty gd
       JOIN review_group g ON g.id=gd.group_id JOIN report_stage s ON s.id=g.stage_id JOIN workflow w ON w.id=s.workflow_id
       JOIN duty d ON d.id=gd.duty_id JOIN duty_member dm ON dm.duty_id=d.id
       LEFT JOIN contract_role cr ON cr.id=d.role_id
      WHERE gd.project_id=$1 AND dm.user_id=$2 AND gd.tiles IS NOT NULL AND cardinality(gd.tiles)>0
     UNION ALL
     SELECT sgd.tiles, sgd.contract_id,
       (d.active AND dm.active AND appointment_active(dm.appointment_id) AND
         (NOT dm.temporary OR $3::date BETWEEN dm.starts_on AND dm.ends_on)) AS applicable
       FROM shared_workflow_group_duty sgd
       JOIN duty d ON d.id=sgd.duty_id JOIN duty_member dm ON dm.duty_id=d.id
      WHERE sgd.project_id=$1 AND dm.user_id=$2 AND sgd.tiles IS NOT NULL AND cardinality(sgd.tiles)>0
     UNION ALL
     SELECT gm.tiles, w.contract_id, true AS applicable
       FROM group_member gm
       JOIN review_group g ON g.id=gm.group_id JOIN report_stage s ON s.id=g.stage_id JOIN workflow w ON w.id=s.workflow_id
      WHERE gm.project_id=$1 AND gm.user_id=$2 AND cardinality(gm.tiles)>0
     UNION ALL
     SELECT sgm.tiles, sgm.contract_id, true AS applicable
       FROM shared_workflow_group_member sgm
      WHERE sgm.project_id=$1 AND sgm.user_id=$2 AND cardinality(sgm.tiles)>0`, [projectId, userId, latestToday()]);
  return rows;
}

function applyDutyTiles(tiles, duties, contractId) {
  if (!duties.length) return tiles;
  return [...new Set(["/", ...tiles, ...duties.filter((duty) =>
    duty.applicable && (contractId === undefined || !duty.contract_id || duty.contract_id === contractId)).flatMap((duty) => duty.tiles)])];
}
export async function effectiveTiles(db, { projectId, userId, role, tiles = [] }) {
  if (["admin", "developer"].includes(role)) return tiles;
  return applyDutyTiles(tiles, await tiledDuties(db, projectId, userId));
}
export async function navigationTiles(db, { projectId, userId, role, tiles = [], contracts }) {
  const duties = ["admin", "developer"].includes(role) ? [] : await tiledDuties(db, projectId, userId);
  return {
    tiles: applyDutyTiles(tiles, duties),
    contractTiles: Object.fromEntries(contracts.map(({ id }) => [id, applyDutyTiles(tiles, duties, id)])),
  };
}

export async function createUnit(db, { projectId, code, name = null, gradeElevationMm }) {
  // `gradeElevationMm` undefined leaves an existing override alone; null or
  // "" clears it back to the project grade. The two are different requests.
  const setGrade = gradeElevationMm !== undefined;
  const grade = gradeElevationMm === "" ? null : gradeElevationMm ?? null;
  const { rows } = await db.query(
    `INSERT INTO unit (project_id, code, name, grade_elevation_mm) VALUES ($1, $2, $3, $4)
     ON CONFLICT (project_id, code) DO UPDATE
        SET name = COALESCE(EXCLUDED.name, unit.name),
            grade_elevation_mm = CASE WHEN $5 THEN EXCLUDED.grade_elevation_mm
                                      ELSE unit.grade_elevation_mm END
     RETURNING id, project_id, code, name, grade_elevation_mm`,
    [projectId, code, name, grade, setGrade]);
  return rows[0];
}

export async function listUnits(db, { projectId }) {
  const { rows } = await db.query(
    "SELECT id, code, name, grade_elevation_mm FROM unit WHERE project_id = $1 ORDER BY code",
    [projectId]);
  return rows;
}

/**
 * A unit by the code printed on a drawing, or null.
 *
 * Lookup only — never creates. The code comes from the model reading the
 * title block; creating a unit from it would let one misread digit invent a
 * unit, with its own grade, that nobody declared.
 */
export async function unitByCode(db, { projectId, code }) {
  if (!code) return null;
  const { rows } = await db.query(
    "SELECT id, code, name, grade_elevation_mm FROM unit WHERE project_id = $1 AND code = $2",
    [projectId, String(code).trim()]);
  return rows[0] || null;
}

/**
 * The project's own particulars.
 *
 * Every field is optional because a project exists before its contract is
 * signed, and a form that refuses to save until everything is known is a
 * form people keep in Excel instead. `updated_at` is stamped here rather
 * than by a trigger so the "never edited" case stays distinguishable from
 * "edited at creation".
 */
const PROFILE_FIELDS = [
  // Contractor-side "done" is a claim until the employer approves it (migration 055).
  "site_work_approval",
  // The shapes this project's isometrics draw shop and field welds in (057).
  "weld_symbol_shop", "weld_symbol_field", "weld_thd_labelled",
  "name", "client_name", "consultant_name", "contractor_name", "contract_no",
  "contract_date", "contract_value", "contract_currency", "site_location",
  "start_date", "planned_end_date", "description",
  // Siting (migration 011). Grade elevation is what decides buried versus
  // above ground, so it is the one of these that changes engineering output.
  "origin_latitude", "origin_longitude", "grid_origin_e_mm", "grid_origin_n_mm",
  "plant_north_deg", "elevation_datum", "grade_elevation_mm", "min_cover_mm",
  // Concrete spec (migration 013). Curing days decides when the curing step
  // of every foundation completes, so it changes engineering output too.
  "concrete_curing_days", "concrete_sample_per_m3",
  // Steel erection standard (migration 014): decides the plumbness tolerance
  // every column survey is judged against.
  "steel_erection_standard",
  // Electrical spec (migration 015): the LV circuit voltage picks the
  // IEC 60364-6 test voltage and limit; MV acceptance is the project's own.
  "lv_system_voltage_v", "mv_ir_test_voltage_v", "mv_ir_min_mohm",
  // Instrument calibration tolerance, % of span (migration 016), when the
  // instrument's own datasheet does not give one.
  "calibration_tolerance_pct",
  // Inspection (migration 030): hours of notice an inspecting party is owed.
  // No default; without it a Witness party's absence waives nothing.
  "inspection_notice_hours",
  // Coating application limits (migration 017): the dew-point margin when
  // the spec differs from 3 °C, and an RH limit, which has no default.
  "coating_dewpoint_margin_c", "coating_max_rh_pct",
  // HSE (migration 020): gas-test limits, gas-test validity and the longest
  // permit. None has a default; a hot-work permit is not issued without them.
  "hse_o2_min_pct", "hse_o2_max_pct", "hse_lel_max_pct", "hse_h2s_max_ppm", "hse_co_max_ppm",
  "hse_gas_test_validity_min", "hse_permit_max_hours",
  // HSE safe work (migration 047): inspection intervals and the highest
  // residual risk a JSA may carry. No defaults.
  "hse_scaffold_inspection_days", "hse_crane_inspection_days", "hse_risk_max_residual",
  // Quality (migration 022): how long an NCR may be overdue before it goes
  // to the project manager. No default.
  "ncr_escalation_days",
  // Procurement (migration 025): the contract's resubmission period for a
  // vendor document returned code 3. No default.
  "vdrl_resubmit_days", "doc_review_days",
  // Receiving (migration 100): goods are received only from a shipment that has arrived. Off by default.
  "receipt_needs_shipment",
  // Handover to maintenance (migration 027): the CMMS plant code, the
  // functional-location template and the criticality levels. No defaults.
  "cmms_plant_code", "floc_template", "criticality_levels",
];

export async function getProjectProfile(db, { projectId }) {
  const { rows } = await db.query("SELECT * FROM project WHERE id = $1", [projectId]);
  if (!rows[0]) throw Object.assign(new Error("project not found"), { status: 404 });
  return rows[0];
}

export async function updateProjectProfile(db, { projectId, patch = {} }) {
  if (Object.hasOwn(patch, "code")) {
    const code = typeof patch.code === "string" ? patch.code.trim() : "";
    if (!code) throw Object.assign(new Error("کد پروژه لازم است."), { status: 400, code: "INVALID_INPUT" });
    patch = { ...patch, code };
  }
  const std = patch.steel_erection_standard;
  if (std && !ERECTION_STANDARDS[std]) {
    throw Object.assign(new Error(`استاندارد نصب «${std}» شناخته نشد.`),
      { status: 400, code: "INVALID_INPUT" });
  }
  // the base currency is one of the project's currencies, once it has any (067)
  if (patch.contract_currency) {
    const { rows: curs } = await db.query("SELECT code FROM project_currency WHERE project_id = $1", [projectId]);
    if (curs.length && !curs.some((c) => c.code === patch.contract_currency)) {
      throw Object.assign(new Error(`ارز ${patch.contract_currency} در ارزهای پروژه تعریف نشده است.`), { status: 400, code: "INVALID_INPUT" });
    }
  }
  const sets = [];
  const vals = [];
  for (const f of ["code", ...PROFILE_FIELDS]) {
    if (!(f in patch)) continue;
    // "" from an empty form field means "cleared", not the empty string: a
    // contract number of "" would print as a blank that looks recorded.
    const v = patch[f] === "" ? null : patch[f];
    vals.push(v);
    sets.push(`${f} = $${vals.length}`);
  }
  if (!sets.length) return getProjectProfile(db, { projectId });

  vals.push(projectId);
  const { rows } = await db.query(
    `UPDATE project SET ${sets.join(", ")}, updated_at = now()
      WHERE id = $${vals.length} RETURNING *`, vals).catch((error) => {
    if (error.code === "23505" && error.constraint === "project_code_key") {
      throw Object.assign(new Error("این کد برای پروژهٔ دیگری ثبت شده است."), { status: 409 });
    }
    throw error;
  });
  return rows[0];
}

/**
 * Who the project's parties are and what its contract is, read from where
 * each is recorded — the companies and their roles (organization), the
 * contracts — never typed a second time on the project page. The old typed
 * fields are returned as `legacy` only where nothing replaces them yet.
 */
export async function projectParties(db, { projectId }) {
  // the project's parties and its contracts' parties are one list: a company recorded in either place, named once
  const { rows: st } = await db.query(
    `SELECT s.role, c.id, c.code, c.name FROM project_stakeholder s JOIN company c ON c.id = s.company_id WHERE s.project_id = $1
     UNION
     SELECT CASE s.role WHEN 'employer' THEN 'owner' ELSE s.role END, c.id, c.code, c.name
       FROM contract_stakeholder s JOIN company c ON c.id = s.company_id WHERE s.project_id = $1
     ORDER BY 1, 3`, [projectId]);
  const names = (...roles) => [...new Set(st.filter((s) => roles.includes(s.role)).map((s) => `${s.code} — ${s.name}`))];
  const { rows: contracts } = await db.query(
    `SELECT c.id, c.contract_no, c.title, c.value, c.currency, c.signed_on, c.start_on, c.end_on, c.status
       FROM contract c WHERE c.project_id = $1 AND c.kind = 'main' ORDER BY c.contract_no`, [projectId]);
  const { rows: [p] } = await db.query(
    `SELECT client_name, consultant_name, contractor_name, contract_no, contract_date, contract_value, contract_currency
       FROM project WHERE id = $1`, [projectId]);
  const { rows: currencies } = await db.query("SELECT code, name FROM project_currency WHERE project_id = $1 ORDER BY code", [projectId]);
  const employer = names("owner"), consultant = names("consultant", "supervisor"), epc = names("epc");
  const legacy = {};
  if (!employer.length && p.client_name) legacy.client_name = p.client_name;
  if (!consultant.length && p.consultant_name) legacy.consultant_name = p.consultant_name;
  if (!epc.length && p.contractor_name) legacy.contractor_name = p.contractor_name;
  if (!contracts.length && (p.contract_no || p.contract_value)) {
    Object.assign(legacy, { contract_no: p.contract_no, contract_date: p.contract_date, contract_value: p.contract_value });
  }
  return {
    employer, consultant, epc,
    contractors: names("contractor", "subcontractor"),
    contracts: contracts.map((c) => ({ ...c, value: c.value == null ? null : Number(c.value) })),
    baseCurrency: p.contract_currency || null,
    baseCurrencyDefined: !p.contract_currency || !currencies.length || currencies.some((c) => c.code === p.contract_currency),
    currencies, legacy,
  };
}
