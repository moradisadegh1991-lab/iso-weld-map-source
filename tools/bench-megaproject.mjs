#!/usr/bin/env node
/**
 * Megaproject Scale Benchmark (PR-0.2):
 * Seeds N synthetic welds + executions + multi-cycle NDT records and benchmarks
 * reporting.fact_weld, reporting.spool_stage, and materialized reporting.v_mv_fact_weld
 * with EXPLAIN (ANALYZE, BUFFERS).
 *
 * Usage:
 *   WELD_COUNT=5000 node --import ./tools/register.mjs tools/bench-megaproject.mjs
 *   DATABASE_URL=postgres://... WELD_COUNT=50000 node --import ./tools/register.mjs tools/bench-megaproject.mjs
 */
import { createClient } from "../lib/db/client.mjs";
import { migrate } from "../lib/db/migrate.mjs";
import { withProject } from "../lib/db/scope.mjs";
import { refreshReportingSnapshots } from "../lib/db/repos/reporting-snapshots.mjs";
import * as projects from "../lib/db/repos/projects.mjs";

const WELD_COUNT = Math.max(200, Number(process.env.WELD_COUNT || 4000));
const ISOS = Math.max(10, Math.ceil(WELD_COUNT / 20));

const db = await createClient({ url: process.env.DATABASE_URL });
try {
  await migrate(db);
  const owner = await projects.ensureUser(db, { subject: "bench|owner", displayName: "Bench Owner" });
  const proj = await projects.createProject(db, { code: `B${Date.now() % 10000}`, name: "Megaproject Bench", ownerUserId: owner.id });
  const pid = proj.id;

  const tSeed = Date.now();
  await withProject(db, pid, async () => {
    const { rows: [line] } = await db.query(
      `INSERT INTO line (project_id, line_no, piping_class) VALUES ($1, '10-P-1001-A1', 'A1') RETURNING id`,
      [pid],
    );
    const { rows: [welder] } = await db.query(
      `INSERT INTO welder (project_id, stamp_no, name) VALUES ($1, 'W-01', 'Bench Welder') RETURNING id`,
      [pid],
    );
    // Bulk generate documents, approved runs, spools, welds, executions, and multi-cycle NDT records
    await db.query(`
      WITH docs AS (
        INSERT INTO document (project_id, doc_no, revision, file_sha256, storage_uri)
        SELECT $1, 'ISO-' || g, '0', lpad(g::text, 64, '0'), 'local://bench-' || g
          FROM generate_series(1, $3) g
        RETURNING id, doc_no
      ),
      runs AS (
        INSERT INTO extraction_run (project_id, document_id, line_id, status, model_name, payload, approved_by, approved_at, approved_sha256)
        SELECT $1, id, $2, 'approved', 'bench', '{}'::jsonb, $6, now(), repeat('d', 64) FROM docs
        RETURNING id, document_id
      ),
      spools AS (
        INSERT INTO spool (project_id, extraction_run_id, line_id, spool_no)
        SELECT $1, r.id, $2, 'SP-' || row_number() OVER () || '-' || s
          FROM runs r, generate_series(1, 2) s
        RETURNING id, extraction_run_id
      ),
      sp_num AS (
        SELECT id, extraction_run_id, row_number() OVER () AS rn, count(*) OVER () AS cnt FROM spools
      ),
      w AS (
        INSERT INTO weld (project_id, extraction_run_id, document_id, line_id, spool_id, weld_uid, weld_no, weld_kind, shop_field, nps)
        SELECT $1, sp.extraction_run_id, r.document_id, $2, sp.id,
               'WUID-' || g, 'W' || g, 'BW', CASE WHEN g % 3 = 0 THEN 'Field'::weld_location ELSE 'Shop'::weld_location END, 4.00
          FROM generate_series(1, $4) g
          JOIN sp_num sp ON sp.rn = ((g - 1) % sp.cnt) + 1
          JOIN runs r ON r.id = sp.extraction_run_id
        RETURNING weld_uid
      ),
      ex AS (
        INSERT INTO weld_execution (project_id, line_id, weld_uid, welder_id, welded_at, process)
        SELECT $1, $2, weld_uid, $5, CURRENT_DATE, 'GTAW' FROM w
        RETURNING weld_uid
      )
      INSERT INTO ndt_record (project_id, weld_uid, method, repair_cycle, result, inspected_at)
      SELECT $1, weld_uid, 'RT'::ndt_method, 0, CASE WHEN right(weld_uid, 1) IN ('0','5') THEN 'reject'::ndt_result ELSE 'accept'::ndt_result END, CURRENT_DATE FROM ex
      UNION ALL
      SELECT $1, weld_uid, 'RT'::ndt_method, 1, 'accept'::ndt_result, CURRENT_DATE FROM ex WHERE right(weld_uid, 1) IN ('0','5')
    `, [pid, line.id, ISOS, WELD_COUNT, welder.id, owner.id]);
  });
  console.log(`Seeded ${WELD_COUNT} welds across ${ISOS} isos on driver=${db.driver} in ${Date.now() - tSeed}ms`);
  await db.query("ANALYZE document, extraction_run, spool, weld, weld_execution, ndt_record");

  const ref = await refreshReportingSnapshots(db, { concurrently: false, projectId: pid });
  console.log("MatView refresh:", ref);
  await db.query("ANALYZE reporting.mv_fact_weld, reporting.mv_spool_stage, reporting.mv_subsystem_readiness");

  const measure = async (label, sql) => {
    const t0 = Date.now();
    const res = await withProject(db, pid, () => db.query(sql));
    console.log(`${label}: ${Date.now() - t0}ms`, res.rows);
    return res;
  };

  await measure("LIVE reporting.fact_weld (count + accepted)", "SELECT count(*)::int AS n, count(*) FILTER (WHERE is_accepted)::int AS acc FROM reporting.fact_weld");
  await measure("LIVE reporting.spool_stage", "SELECT stage, count(*)::int AS n FROM reporting.spool_stage GROUP BY stage");
  const mvRes = await measure("MATVIEW reporting.v_mv_fact_weld", "SELECT count(*)::int AS n, count(*) FILTER (WHERE is_accepted)::int AS acc FROM reporting.v_mv_fact_weld");
  if (mvRes.rows[0]?.n !== WELD_COUNT) {
    throw new Error(`Expected ${WELD_COUNT} rows in v_mv_fact_weld, got ${mvRes.rows[0]?.n}`);
  }
  await measure("MATVIEW reporting.v_mv_spool_stage", "SELECT stage, count(*)::int AS n FROM reporting.v_mv_spool_stage GROUP BY stage");

  const plan = await withProject(db, pid, () =>
    db.query("EXPLAIN (ANALYZE) SELECT count(*) FROM reporting.v_mv_fact_weld")
  );
  console.log("EXPLAIN reporting.v_mv_fact_weld:\n" + plan.rows.map((r) => "  " + r["QUERY PLAN"]).join("\n"));
} finally {
  await db.close();
}
