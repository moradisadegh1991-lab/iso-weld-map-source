/**
 * Durable PostgreSQL Async Job Queue (PR-0.3, migration 157).
 *
 * Uses SELECT ... FOR UPDATE SKIP LOCKED for zero-Redis, multi-worker concurrency
 * safety, idempotent dedupe keys, exponential backoff retries, and full RLS.
 */

export const JOB_KINDS = [
  "iso_ocr",
  "doc_ocr",
  "dossier_pdfa",
  "dag_recompute",
  "agent_sweep",
  "xlsx_export",
  "matview_refresh",
  "awp_evaluate",
];

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_INPUT" });

export async function enqueueJob(db, {
  projectId,
  contractId = null,
  kind,
  dedupeKey = null,
  priority = 50,
  payload = {},
  maxAttempts = 3,
  runAfter = null,
  userId = null,
}) {
  if (!projectId) throw bad("projectId is required");
  if (!JOB_KINDS.includes(kind)) throw bad(`unknown job kind: ${kind}`);
  const prio = Math.max(0, Math.min(100, Math.round(Number(priority) || 50)));
  const maxAtt = Math.max(1, Math.min(10, Math.round(Number(maxAttempts) || 3)));

  // Idempotent deduplication for active (queued/running) jobs
  if (dedupeKey) {
    const { rows: [existing] } = await db.query(
      `SELECT * FROM job_queue
        WHERE project_id = $1 AND kind = $2 AND dedupe_key = $3
          AND status IN ('queued', 'running')
        LIMIT 1`,
      [projectId, kind, String(dedupeKey)],
    );
    if (existing) return { job: existing, deduplicated: true };
  }

  try {
    const { rows: [job] } = await db.query(
      `INSERT INTO job_queue
         (project_id, contract_id, kind, dedupe_key, priority, payload, max_attempts, run_after, created_by)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, COALESCE($8::timestamptz, now()), $9)
       RETURNING *`,
      [
        projectId,
        contractId || null,
        kind,
        dedupeKey ? String(dedupeKey) : null,
        prio,
        JSON.stringify(payload || {}),
        maxAtt,
        runAfter || null,
        userId || null,
      ],
    );
    return { job, deduplicated: false };
  } catch (e) {
    // Concurrent dedupe race -> return the active job
    if (e?.code === "23505" && dedupeKey) {
      const { rows: [existing] } = await db.query(
        `SELECT * FROM job_queue
          WHERE project_id = $1 AND kind = $2 AND dedupe_key = $3
            AND status IN ('queued', 'running')
          LIMIT 1`,
        [projectId, kind, String(dedupeKey)],
      );
      if (existing) return { job: existing, deduplicated: true };
    }
    throw e;
  }
}

/**
 * Atomically claim the highest-priority due job using FOR UPDATE SKIP LOCKED.
 * Safe across any number of parallel workers on PostgreSQL 16.
 */
export async function claimNextJob(db, { workerId = `w-${process.pid}`, kinds = null } = {}) {
  const filterKinds = Array.isArray(kinds) && kinds.length ? kinds : null;
  return db.transaction(async (tx) => {
    const { rows: [job] } = await tx.query(
      `WITH next_job AS (
         SELECT id
           FROM job_queue
          WHERE status = 'queued'
            AND run_after <= now()
            AND ($1::text[] IS NULL OR kind = ANY($1::text[]))
          ORDER BY priority DESC, run_after ASC, created_at ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
       )
       UPDATE job_queue j
          SET status = 'running',
              locked_by = $2,
              locked_at = now(),
              attempts = j.attempts + 1
         FROM next_job
        WHERE j.id = next_job.id
       RETURNING j.*`,
      [filterKinds, String(workerId)],
    );
    return job || null;
  });
}

export async function completeJob(db, { id, result = {} }) {
  const { rows: [job] } = await db.query(
    `UPDATE job_queue
        SET status = 'done',
            result = $2::jsonb,
            error_text = NULL,
            finished_at = now()
      WHERE id = $1
      RETURNING *`,
    [id, JSON.stringify(result || {})],
  );
  return job || null;
}

export async function failJob(db, { id, error, retryDelaySec = null }) {
  const msg = String(error?.message || error || "job failed").slice(0, 1000);
  const { rows: [cur] } = await db.query(`SELECT id, attempts, max_attempts FROM job_queue WHERE id = $1`, [id]);
  if (!cur) return null;

  if (cur.attempts < cur.max_attempts) {
    const delay = retryDelaySec != null ? Number(retryDelaySec) : Math.min(300, Math.pow(2, cur.attempts) * 5);
    const { rows: [requeued] } = await db.query(
      `UPDATE job_queue
          SET status = 'queued',
              error_text = $2,
              locked_by = NULL,
              locked_at = NULL,
              run_after = now() + ($3::int || ' seconds')::interval
        WHERE id = $1
        RETURNING *`,
      [id, msg, Math.max(0, Math.round(delay))],
    );
    return requeued;
  }

  const { rows: [failed] } = await db.query(
    `UPDATE job_queue
        SET status = 'failed',
            error_text = $2,
            finished_at = now()
      WHERE id = $1
      RETURNING *`,
    [id, msg],
  );
  return failed;
}

export async function cancelJob(db, { projectId, id }) {
  const { rows: [job] } = await db.query(
    `UPDATE job_queue
        SET status = 'cancelled', finished_at = now()
      WHERE id = $1 AND project_id = $2 AND status = 'queued'
      RETURNING *`,
    [id, projectId],
  );
  return job || null;
}

/**
 * Safely requeue a failed or cancelled job (resets attempts, clears lock/error,
 * and respects active dedupe keys).
 */
export async function retryJob(db, { projectId, id }) {
  const { rows: [cur] } = await db.query(
    `SELECT * FROM job_queue WHERE id = $1 AND project_id = $2`,
    [id, projectId],
  );
  if (!cur) return null;
  if (!["failed", "cancelled"].includes(cur.status)) {
    throw bad(`فقط کارهای ناموفق یا لغوشده قابل اجرای مجدد هستند (وضعیت فعلی: ${cur.status}).`);
  }
  const { rows: [job] } = await db.query(
    `UPDATE job_queue
        SET status = 'queued',
            attempts = 0,
            error_text = NULL,
            locked_by = NULL,
            locked_at = NULL,
            finished_at = NULL,
            run_after = now()
      WHERE id = $1 AND project_id = $2 AND status IN ('failed', 'cancelled')
      RETURNING *`,
    [id, projectId],
  );
  return job || null;
}

export async function jobSummary(db, { projectId }) {
  const { rows } = await db.query(
    `SELECT status, count(*)::int AS n
       FROM job_queue
      WHERE project_id = $1
      GROUP BY status`,
    [projectId],
  );
  const counts = { queued: 0, running: 0, done: 0, failed: 0, cancelled: 0 };
  for (const r of rows) counts[r.status] = Number(r.n || 0);
  const { rows: [ob] } = await db.query(
    `SELECT count(*) FILTER (WHERE processed_at IS NULL)::int AS pending,
            count(*) FILTER (WHERE error_text IS NOT NULL)::int AS errored
       FROM domain_outbox
      WHERE project_id = $1`,
    [projectId],
  );
  return {
    ...counts,
    total: Object.values(counts).reduce((a, b) => a + b, 0),
    pendingOutbox: Number(ob?.pending || 0),
    erroredOutbox: Number(ob?.errored || 0),
  };
}

export async function getJob(db, { projectId, id }) {
  const { rows: [job] } = await db.query(
    `SELECT * FROM job_queue WHERE id = $1 AND project_id = $2`,
    [id, projectId],
  );
  return job || null;
}

export async function listJobs(db, { projectId, status = null, kind = null, limit = 50 }) {
  const { rows } = await db.query(
    `SELECT *
       FROM job_queue
      WHERE project_id = $1
        AND ($2::text IS NULL OR status = $2)
        AND ($3::text IS NULL OR kind = $3)
      ORDER BY created_at DESC
      LIMIT $4`,
    [projectId, status || null, kind || null, Math.max(1, Math.min(200, Number(limit) || 50))],
  );
  return rows;
}
