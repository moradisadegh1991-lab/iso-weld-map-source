/**
 * Standardized CFIHOS Exchange Package Exporter (PR-3.3).
 *
 * Produces CFIHOS-compliant CSV tables (Tag, Class, PropertyValue, Document,
 * SparePart/SPIR, PMTask) plus a SHA-256 checksummed `manifest.json` ready for
 * Handover to Operations or external CMMS ingestion.
 */
import { canonicalJson, sha256Hex } from "../security/attestation.mjs";

function toCsvTable(headers, rows) {
  const esc = (v) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.join(","), ...rows.map((r) => headers.map((h) => esc(r[h])).join(","))].join("\n") + "\n";
}

/**
 * Build a complete CFIHOS handover exchange package for a project (or one subsystem).
 */
export async function buildCfihosExchangePackage(db, { projectId, subsystemId = null }) {
  const [
    { rows: tags },
    { rows: classes },
    { rows: propValues },
    { rows: docs },
    { rows: pmTasks },
    { rows: spares },
  ] = await Promise.all([
    db.query(
      `SELECT t.tag_no, t.discipline, t.kind, t.description, s.code AS subsystem_code,
              m.iso_class, m.criticality, m.manufacturer, m.model, m.serial_no,
              m.design_pressure_barg, m.design_temp_min_c, m.design_temp_max_c
         FROM tag t
         LEFT JOIN subsystem s ON s.id = t.subsystem_id
         LEFT JOIN asset_master m ON m.tag_id = t.id
        WHERE t.project_id = $1 AND ($2::uuid IS NULL OR t.subsystem_id = $2)
        ORDER BY t.tag_no`,
      [projectId, subsystemId || null],
    ),
    db.query(`SELECT class_code, class_name, discipline, parent_code FROM cfihos_class WHERE project_id = $1 ORDER BY class_code`, [projectId]),
    db.query(
      `SELECT t.tag_no, c.class_code, p.prop_code, p.prop_name, v.value_text, p.uom
         FROM asset_property_value v
         JOIN tag t ON t.id = v.tag_id
         JOIN cfihos_property p ON p.id = v.property_id
         JOIN cfihos_class c ON c.id = p.class_id
        WHERE v.project_id = $1 AND ($2::uuid IS NULL OR t.subsystem_id = $2)
        ORDER BY t.tag_no, p.prop_code`,
      [projectId, subsystemId || null],
    ),
    db.query(
      `SELECT d.doc_no, d.title, d.discipline, t.tag_no,
              (SELECT r.revision FROM mdr_revision r WHERE r.mdr_id = d.id ORDER BY r.issued_on DESC NULLS LAST, r.created_at DESC LIMIT 1) AS latest_rev
         FROM mdr_document d
         LEFT JOIN tag t ON t.id = d.tag_id
        WHERE d.project_id = $1 AND ($2::uuid IS NULL OR t.subsystem_id = $2)
        ORDER BY d.doc_no`,
      [projectId, subsystemId || null],
    ),
    db.query(
      `SELECT pm.task_code, pm.title, pm.interval_value, pm.interval_unit, pm.status, t.tag_no
         FROM pm_task pm
         JOIN tag t ON t.id = pm.tag_id
        WHERE pm.project_id = $1 AND ($2::uuid IS NULL OR t.subsystem_id = $2)
        ORDER BY t.tag_no, pm.task_code`,
      [projectId, subsystemId || null],
    ),
    db.query(
      `SELECT mi.code AS item_code, mi.mesc_code, mi.description, mi.uom, mi.category
         FROM material_item mi
        WHERE mi.project_id = $1
        ORDER BY mi.code`,
      [projectId],
    ),
  ]);

  const files = {
    "CFIHOS_Tag.csv": toCsvTable(
      ["tag_no", "discipline", "kind", "description", "subsystem_code", "iso_class", "criticality", "manufacturer", "model", "serial_no", "design_pressure_barg"],
      tags,
    ),
    "CFIHOS_Class.csv": toCsvTable(["class_code", "class_name", "discipline", "parent_code"], classes),
    "CFIHOS_TagProperty.csv": toCsvTable(["tag_no", "class_code", "prop_code", "prop_name", "value_text", "uom"], propValues),
    "CFIHOS_Document.csv": toCsvTable(["doc_no", "title", "discipline", "tag_no", "latest_rev"], docs),
    "CFIHOS_PMTask.csv": toCsvTable(["tag_no", "task_code", "title", "interval_value", "interval_unit", "status"], pmTasks),
    "CFIHOS_SPIR_Items.csv": toCsvTable(["item_code", "mesc_code", "description", "uom", "category"], spares),
  };

  const checksums = Object.fromEntries(Object.entries(files).map(([name, content]) => [name, sha256Hex(content)]));
  const manifest = {
    standard: "CFIHOS-1.5",
    projectId,
    subsystemId: subsystemId || null,
    generatedAt: new Date().toISOString(),
    counts: {
      tags: tags.length,
      classes: classes.length,
      properties: propValues.length,
      documents: docs.length,
      pmTasks: pmTasks.length,
      spares: spares.length,
    },
    checksums,
  };
  const packageSha256 = sha256Hex(canonicalJson(manifest));

  return { manifest, packageSha256, files };
}
