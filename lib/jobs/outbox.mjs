/**
 * Transactional Outbox (PR-0.3, migration 157).
 *
 * Domain repos call `publishOutboxEvent(db, ...)` inside their existing DB
 * transaction so events are persisted atomically alongside business writes,
 * never lost on crashes, and fanned out asynchronously by `tools/worker.mjs`.
 */

export async function publishOutboxEvent(db, {
  projectId,
  contractId = null,
  eventType,
  entityType,
  entityId = null,
  payload = {},
  userId = null,
}) {
  if (!projectId) throw new Error("publishOutboxEvent requires projectId");
  if (!eventType || !entityType) throw new Error("publishOutboxEvent requires eventType and entityType");
  const { rows: [row] } = await db.query(
    `INSERT INTO domain_outbox (project_id, contract_id, event_type, entity_type, entity_id, payload, created_by)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
     RETURNING *`,
    [projectId, contractId || null, eventType, entityType, entityId || null, JSON.stringify(payload || {}), userId || null],
  );
  return row;
}

/**
 * Claim a batch of pending outbox events across a project (or all projects when
 * run as maintenance/owner role) using FOR UPDATE SKIP LOCKED inside a transaction.
 */
export async function processOutboxBatch(db, handler, { limit = 25 } = {}) {
  let processed = 0;
  await db.transaction(async (tx) => {
    const { rows } = await tx.query(
      `SELECT *
         FROM domain_outbox
        WHERE processed_at IS NULL
        ORDER BY created_at ASC, id ASC
        LIMIT $1
        FOR UPDATE SKIP LOCKED`,
      [Math.max(1, Math.min(200, Number(limit) || 25))],
    );
    for (const ev of rows) {
      try {
        await handler(ev, tx);
        await tx.query(`UPDATE domain_outbox SET processed_at = now(), error_text = NULL WHERE id = $1`, [ev.id]);
      } catch (e) {
        await tx.query(`UPDATE domain_outbox SET processed_at = now(), error_text = $2 WHERE id = $1`, [ev.id, String(e?.message || e).slice(0, 500)]);
      }
      processed += 1;
    }
  });
  return processed;
}
