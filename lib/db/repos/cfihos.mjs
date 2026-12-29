/**
 * Weld Heat Traceability, MTC Rejection Recall & CFIHOS Spine Repository (PR-1.1).
 *
 * Call inside `withProject`.
 */

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_INPUT" });

/**
 * Attach Heat Numbers & Material Lots (Parent A, Parent B, Consumable) to a weld execution row.
 */
export async function attachWeldHeatLots(db, {
  projectId,
  weldUid,
  lotIdA = null,
  lotIdB = null,
  consumableLotId = null,
  wpsRev = null,
}) {
  if (!weldUid) throw bad("شناسه سرجوش (weldUid) الزامی است.");
  const lotIds = [lotIdA, lotIdB, consumableLotId].filter(Boolean);
  const heatByLot = new Map();
  if (lotIds.length) {
    const { rows } = await db.query(
      `SELECT id, heat_no, mtc_status FROM material_lot WHERE project_id = $1 AND id = ANY($2::uuid[])`,
      [projectId, lotIds],
    );
    for (const r of rows) {
      if (r.mtc_status === "rejected") {
        throw Object.assign(new Error(`لات ${r.id} دارای MTC ردشده است و نمی‌تواند در جوشکاری مصرف شود.`), { status: 422, code: "LOT_MTC_REJECTED" });
      }
      heatByLot.set(r.id, r.heat_no || null);
    }
  }

  const { rows: [row] } = await db.query(
    `UPDATE weld_execution
        SET lot_id_a = COALESCE($3, lot_id_a),
            lot_id_b = COALESCE($4, lot_id_b),
            consumable_lot_id = COALESCE($5, consumable_lot_id),
            heat_no_a = COALESCE($6, heat_no_a),
            heat_no_b = COALESCE($7, heat_no_b),
            consumable_heat_no = COALESCE($8, consumable_heat_no),
            wps_rev = COALESCE($9, wps_rev)
      WHERE project_id = $1 AND weld_uid = $2
      RETURNING *`,
    [
      projectId, weldUid, lotIdA, lotIdB, consumableLotId,
      lotIdA ? heatByLot.get(lotIdA) ?? null : null,
      lotIdB ? heatByLot.get(lotIdB) ?? null : null,
      consumableLotId ? heatByLot.get(consumableLotId) ?? null : null,
      wpsRev,
    ],
  );
  if (!row) throw Object.assign(new Error("weld_execution not found"), { status: 404 });
  return row;
}

/**
 * Deterministic MTC Rejection Recall Impact: lists every weld, spool, line,
 * and Test Pack contaminated by any material_lot whose `mtc_status = 'rejected'`.
 */
export async function mtcRecallImpact(db, { projectId, lotId = null } = {}) {
  const { rows } = await db.query(
    `SELECT e.weld_uid, ml.id AS lot_id, ml.receipt_no, ml.heat_no, ml.mtc_ref,
            w.weld_no, sp.spool_no, l.id AS line_id, l.line_no,
            tp.id AS test_package_id, tp.pack_no
       FROM weld_execution e
       JOIN material_lot ml
         ON ml.project_id = e.project_id
        AND ml.id IN (e.lot_id_a, e.lot_id_b, e.consumable_lot_id)
       LEFT JOIN weld w ON w.project_id = e.project_id AND w.weld_uid = e.weld_uid
       LEFT JOIN spool sp ON sp.id = w.spool_id
       LEFT JOIN line l ON l.id = w.line_id
       LEFT JOIN test_package_line tpl ON tpl.line_id = l.id
       LEFT JOIN test_package tp ON tp.id = tpl.package_id
      WHERE e.project_id = $1
        AND ml.mtc_status = 'rejected'
        AND ($2::uuid IS NULL OR ml.id = $2)
      ORDER BY l.line_no NULLS LAST, w.weld_no NULLS LAST`,
    [projectId, lotId || null],
  );
  return {
    recalledWeldCount: new Set(rows.map((r) => r.weld_uid)).size,
    affectedTestPacks: [...new Set(rows.map((r) => r.pack_no).filter(Boolean))],
    rows,
  };
}

// ── CFIHOS Class / Property / Tag Values ─────────────────────────────────

export async function upsertCfihosClass(db, { projectId, classCode, className, discipline = "equipment", parentCode = null }) {
  if (!String(classCode || "").trim() || !String(className || "").trim()) {
    throw bad("کد و عنوان کلاس CFIHOS الزامی است.");
  }
  const { rows: [r] } = await db.query(
    `INSERT INTO cfihos_class (project_id, class_code, class_name, discipline, parent_code)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (project_id, class_code) DO UPDATE
       SET class_name = EXCLUDED.class_name, discipline = EXCLUDED.discipline, parent_code = EXCLUDED.parent_code
     RETURNING *`,
    [projectId, String(classCode).trim().toUpperCase(), className.trim(), discipline, parentCode || null],
  );
  return r;
}

export async function upsertCfihosProperty(db, { projectId, classId, propCode, propName, dataType = "string", uom = null, mandatory = false }) {
  if (!classId || !String(propCode || "").trim() || !String(propName || "").trim()) {
    throw bad("شناسه کلاس، کد و عنوان ویژگی CFIHOS الزامی است.");
  }
  const { rows: [r] } = await db.query(
    `INSERT INTO cfihos_property (project_id, class_id, prop_code, prop_name, data_type, uom, mandatory)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (class_id, prop_code) DO UPDATE
       SET prop_name = EXCLUDED.prop_name, data_type = EXCLUDED.data_type, uom = EXCLUDED.uom, mandatory = EXCLUDED.mandatory
     RETURNING *`,
    [projectId, classId, String(propCode).trim().toUpperCase(), propName.trim(), dataType, uom || null, !!mandatory],
  );
  return r;
}

export async function setAssetPropertyValue(db, { projectId, tagId, propertyId, valueText, sourceDocRevId = null, userId = null }) {
  if (!tagId || !propertyId || valueText === undefined || valueText === null) {
    throw bad("شناسه تگ، ویژگی و مقدار آن الزامی است.");
  }
  const { rows: [r] } = await db.query(
    `INSERT INTO asset_property_value (project_id, tag_id, property_id, value_text, source_doc_rev_id, updated_by, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,now())
     ON CONFLICT (tag_id, property_id) DO UPDATE
       SET value_text = EXCLUDED.value_text, source_doc_rev_id = COALESCE(EXCLUDED.source_doc_rev_id, asset_property_value.source_doc_rev_id),
           updated_by = EXCLUDED.updated_by, updated_at = now()
     RETURNING *`,
    [projectId, tagId, propertyId, String(valueText).trim(), sourceDocRevId || null, userId],
  );
  return r;
}

export async function tagCfihosProperties(db, { projectId, tagId }) {
  const { rows } = await db.query(
    `SELECT v.id, v.value_text, v.source_doc_rev_id, v.updated_at,
            p.prop_code, p.prop_name, p.data_type, p.uom, p.mandatory,
            c.class_code, c.class_name
       FROM asset_property_value v
       JOIN cfihos_property p ON p.id = v.property_id
       JOIN cfihos_class c ON c.id = p.class_id
      WHERE v.project_id = $1 AND v.tag_id = $2
      ORDER BY c.class_code, p.prop_code`,
    [projectId, tagId],
  );
  return rows;
}
