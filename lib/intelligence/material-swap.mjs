/**
 * Smart Material Reservation Swap Engine (PR-1.3).
 *
 * Deterministically identifies active reservations of an identical MESC / item_id
 * currently held by non-critical, unstarted donor spools (Total Float >= threshold)
 * that can be safely swapped onto a critical-path / blocked spool to rescue RFSU.
 * Execution happens strictly under `lockItem` in a single atomic transaction.
 */
import { lockItem } from "../db/lock.mjs";
import { releaseReservation, reserve } from "../db/repos/reserve.mjs";
import { logEvent } from "../db/repos/log.mjs";
import { publishOutboxEvent } from "../jobs/outbox.mjs";

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_INPUT" });

/**
 * Find deterministic reservation swap candidates for a critical shortage.
 */
export async function findMaterialSwapCandidates(db, {
  projectId,
  itemId,
  neededQty,
  targetSpoolId,
  minDonorFloatDays = 15,
}) {
  const qty = Number(neededQty);
  if (!itemId || !Number.isFinite(qty) || qty <= 0) throw bad("کد کالا و مقدار مورد نیاز الزامی است.");

  // Fetch item + its MESC code so we can match identical MESC items too
  const { rows: [item] } = await db.query(
    `SELECT id, code, description, uom, mesc_code FROM material_item WHERE id = $1 AND project_id = $2`,
    [itemId, projectId],
  );
  if (!item) return { item: null, candidates: [] };

  // Find active reservations on the same item (or identical MESC code) whose donor spool
  // has NOT physically started (stage_seq <= 1: planned/released) and carries high Total Float
  const { rows } = await db.query(
    `SELECT r.id AS reservation_id, r.item_id, r.lot_id, r.qty, r.spool_id AS donor_spool_id,
            mi.code AS item_code, mi.mesc_code, mi.uom,
            s.spool_no AS donor_spool_no, l.subsystem_id AS donor_subsystem_id,
            sub.code AS donor_subsystem_code,
            COALESCE(ss.stage, 'planned') AS donor_stage,
            COALESCE(ss.stage_seq, 0) AS donor_stage_seq,
            COALESCE(dn.total_float_days, 30) AS donor_float_days,
            COALESCE((SELECT SUM(m.qty) FROM material_movement m
                       WHERE m.reservation_id = r.id AND m.kind = 'issue'), 0) AS issued_qty
       FROM material_reservation r
       JOIN material_item mi ON mi.id = r.item_id
       JOIN spool s ON s.id = r.spool_id
       LEFT JOIN line l ON l.id = s.line_id
       LEFT JOIN subsystem sub ON sub.id = l.subsystem_id
       LEFT JOIN reporting.spool_stage ss ON ss.spool_key = s.id
       LEFT JOIN dep_node dn ON dn.project_id = r.project_id AND dn.node_type = 'mc' AND dn.entity_id = l.subsystem_id
      WHERE r.project_id = $1
        AND r.released_at IS NULL
        AND r.spool_id IS NOT NULL
        AND ($2::uuid IS NULL OR r.spool_id <> $2)
        AND (r.item_id = $3 OR ($4::text IS NOT NULL AND mi.mesc_code = $4))
        AND COALESCE(ss.stage_seq, 0) <= 1
        AND COALESCE(dn.total_float_days, 30) >= $5
      ORDER BY COALESCE(dn.total_float_days, 30) DESC, r.qty DESC
      LIMIT 25`,
    [projectId, targetSpoolId || null, itemId, item.mesc_code || null, Number(minDonorFloatDays)],
  );

  const candidates = rows
    .map((r) => {
      const availableQty = Math.max(0, Number(r.qty) - Number(r.issued_qty || 0));
      const transferQty = Math.min(availableQty, qty);
      return {
        donorReservationId: r.reservation_id,
        itemId: r.item_id,
        itemCode: r.item_code,
        mescCode: r.mesc_code,
        uom: r.uom,
        lotId: r.lot_id,
        donorSpoolId: r.donor_spool_id,
        donorSpoolNo: r.donor_spool_no,
        donorSubsystemCode: r.donor_subsystem_code,
        donorStage: r.donor_stage,
        donorFloatDays: Number(r.donor_float_days),
        availableQty,
        recommendedTransferQty: transferQty,
        coversFullNeed: availableQty >= qty,
      };
    })
    .filter((c) => c.availableQty > 0);

  return { item, candidates };
}

/**
 * Atomically transfer reserved stock from a high-float donor reservation to
 * a critical-path target spool (full audit reason + outbox event).
 */
export async function executeMaterialSwap(db, {
  projectId,
  donorReservationId,
  targetSpoolId,
  qty,
  reason = "Smart Material Reservation Swap به مسیر بحرانی",
  userId = null,
}) {
  if (!donorReservationId || !targetSpoolId) throw bad("شناسه رزرو مبدا و اسپول مقصد لازم است.");
  const transferQty = Number(qty);
  if (!Number.isFinite(transferQty) || transferQty <= 0) throw bad("مقدار جابه‌جایی باید مثبت باشد.");

  return db.transaction(async () => {
    const { rows: [donor] } = await db.query(
      `SELECT * FROM material_reservation WHERE id = $1 AND project_id = $2 AND released_at IS NULL`,
      [donorReservationId, projectId],
    );
    if (!donor) throw bad("رزرو مبدا فعال نیست یا یافت نشد.");
    await lockItem(db, projectId, donor.item_id);

    const { rows: [{ issued }] } = await db.query(
      `SELECT COALESCE(SUM(qty), 0)::numeric AS issued FROM material_movement WHERE reservation_id = $1 AND kind = 'issue'`,
      [donorReservationId],
    );
    const available = Number(donor.qty) - Number(issued || 0);
    if (transferQty > available) {
      throw bad(`مقدار قابل انتقال رزرو مبدا فقط ${available} است.`);
    }

    await releaseReservation(db, {
      projectId,
      reservationId: donorReservationId,
      reason: `${reason} (انتقال ${transferQty} به اسپول بحرانی)`,
      userId,
    });

    // If partial transfer, keep remainder reserved for the original donor spool
    let remainderReservation = null;
    const remainder = Math.round((available - transferQty) * 1000) / 1000;
    if (remainder > 0) {
      remainderReservation = await reserve(db, {
        projectId,
        itemId: donor.item_id,
        lotId: donor.lot_id,
        qty: remainder,
        spoolId: donor.spool_id,
        tagId: donor.tag_id,
        purpose: donor.purpose,
        needBy: donor.need_by,
        userId,
      });
    }

    const targetReservation = await reserve(db, {
      projectId,
      itemId: donor.item_id,
      lotId: donor.lot_id,
      qty: transferQty,
      spoolId: targetSpoolId,
      userId,
    });

    await publishOutboxEvent(db, {
      projectId,
      eventType: "material.reservation_swapped",
      entityType: "material_reservation",
      entityId: targetReservation.id,
      payload: {
        donorReservationId,
        donorSpoolId: donor.spool_id,
        targetSpoolId,
        itemId: donor.item_id,
        qty: transferQty,
      },
      userId,
    });

    const { rows: [meta] } = await db.query(
      `SELECT mi.code AS item_code,
              (SELECT spool_no FROM spool WHERE id = $2) AS donor_spool_no,
              (SELECT spool_no FROM spool WHERE id = $3) AS target_spool_no
         FROM material_item mi
        WHERE mi.id = $1`,
      [donor.item_id, donor.spool_id, targetSpoolId],
    );

    const auditEvent = await logEvent(db, {
      projectId,
      section: "procurement",
      entityType: "material_reservation",
      entityId: targetReservation.id,
      label: `Smart Swap ${meta?.item_code || donor.item_id}: ${meta?.donor_spool_no || donor.spool_id} -> ${meta?.target_spool_no || targetSpoolId} (${transferQty})`,
      action: "updated",
      from: meta?.donor_spool_no || String(donor.spool_id),
      to: meta?.target_spool_no || String(targetSpoolId),
      comment: reason,
      userId,
    });

    return {
      ok: true,
      releasedReservationId: donorReservationId,
      targetReservation,
      remainderReservation,
      auditEventId: auditEvent?.id || null,
    };
  });
}
