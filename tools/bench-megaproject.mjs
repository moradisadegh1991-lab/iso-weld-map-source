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
import { computeBlastRadius } from "../lib/intelligence/blast-radius.mjs";
import * as projects from "../lib/db/repos/projects.mjs";
import * as spine from "../lib/db/repos/spine.mjs";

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
    if (db.driver === "pg") {
      await db.query("SET work_mem = '64MB'");
      await db.query("SET synchronous_commit = off");
    }
    const sub = await spine.upsertSubsystem(db, { projectId: pid, code: "10-SS-BENCH", systemCode: "10", name: "Hydrocracker Bench", handoverSeq: 1 });
    const { rows: [line] } = await db.query(
      `INSERT INTO line (project_id, line_no, piping_class, subsystem_id) VALUES ($1, '10-P-1001-A1', 'A1', $2) RETURNING id`,
      [pid, sub.id],
    );
    const { rows: [welder] } = await db.query(
      `INSERT INTO welder (project_id, stamp_no, name) VALUES ($1, 'W-01', 'Bench Welder') RETURNING id`,
      [pid],
    );

    // Seed in clean sequential steps so PostgreSQL uses Hash Joins & avoids huge single-CTE tuplestore spills
    await db.query(
      `INSERT INTO document (project_id, doc_no, revision, file_sha256, storage_uri, subsystem_id)
       SELECT $1, 'ISO-' || g, '0', lpad(g::text, 64, '0'), 'local://bench-' || g, $3
         FROM generate_series(1, $2) g`,
      [pid, ISOS, sub.id],
    );
    await db.query(
      `INSERT INTO extraction_run (project_id, document_id, line_id, status, model_name, payload, approved_by, approved_at, approved_sha256)
       SELECT $1, id, $2, 'approved', 'bench', '{}'::jsonb, $3, now(), repeat('d', 64)
         FROM document WHERE project_id = $1`,
      [pid, line.id, owner.id],
    );
    await db.query(
      `INSERT INTO spool (project_id, extraction_run_id, line_id, spool_no)
       SELECT $1, r.id, $2, 'SP-' || row_number() OVER (ORDER BY r.id) || '-' || s
         FROM extraction_run r, generate_series(1, 2) s
        WHERE r.project_id = $1`,
      [pid, line.id],
    );
    const { rows: [{ cnt: spoolCount }] } = await db.query(
      `SELECT count(*)::int AS cnt FROM spool WHERE project_id = $1`,
      [pid],
    );
    await db.query(
      `WITH sp_num AS (
         SELECT s.id AS spool_id, s.extraction_run_id, r.document_id,
                row_number() OVER (ORDER BY s.id) AS rn
           FROM spool s
           JOIN extraction_run r ON r.id = s.extraction_run_id
          WHERE s.project_id = $1
       )
       INSERT INTO weld (project_id, extraction_run_id, document_id, line_id, spool_id, weld_uid, weld_no, weld_kind, shop_field, nps)
       SELECT $1, sp.extraction_run_id, sp.document_id, $2, sp.spool_id,
              'WUID-' || g, 'W' || g, 'BW', CASE WHEN g % 3 = 0 THEN 'Field'::weld_location ELSE 'Shop'::weld_location END, 4.00
         FROM generate_series(1, $3) g
         JOIN sp_num sp ON sp.rn = ((g - 1) % $4) + 1`,
      [pid, line.id, WELD_COUNT, spoolCount],
    );
    await db.query(
      `INSERT INTO weld_execution (project_id, line_id, weld_uid, welder_id, welded_at, process)
       SELECT $1, $2, weld_uid, $3, CURRENT_DATE, 'GTAW'
         FROM weld WHERE project_id = $1`,
      [pid, line.id, welder.id],
    );
    await db.query(
      `INSERT INTO ndt_record (project_id, weld_uid, method, repair_cycle, result, inspected_at)
       SELECT $1, weld_uid, 'RT'::ndt_method, 0,
              CASE WHEN right(weld_uid, 1) IN ('0','5') THEN 'reject'::ndt_result ELSE 'accept'::ndt_result END,
              CURRENT_DATE
         FROM weld_execution WHERE project_id = $1`,
      [pid],
    );
    await db.query(
      `INSERT INTO ndt_record (project_id, weld_uid, method, repair_cycle, result, inspected_at)
       SELECT $1, weld_uid, 'RT'::ndt_method, 1, 'accept'::ndt_result, CURRENT_DATE
         FROM weld_execution WHERE project_id = $1 AND right(weld_uid, 1) IN ('0','5')`,
      [pid],
    );

    // Seed synthetic 2,000-node DAG chain for Blast Radius benchmark
    await db.query(`
      WITH n AS (
        INSERT INTO dep_node (project_id, node_type, entity_id, label, subsystem_id, duration_days, total_float_days, is_critical)
        SELECT $1,
               CASE WHEN g = 2000 THEN 'rfsu' WHEN g = 1999 THEN 'rfc' WHEN g = 1998 THEN 'mc' ELSE 'wbs_activity' END,
               gen_random_uuid(),
               'DAG-NODE-' || g,
               $2,
               3,
               CASE WHEN g % 4 = 0 THEN 0 ELSE 10 END,
               (g % 4 = 0)
          FROM generate_series(1, 2000) g
        RETURNING id, label
      ),
      ord AS (
        SELECT id, substring(label FROM '[0-9]+$')::int AS idx FROM n
      )
      INSERT INTO dep_edge (project_id, from_node, to_node, edge_type)
      SELECT $1, a.id, b.id, 'FS'
        FROM ord a JOIN ord b ON b.idx = a.idx + 1
    `, [pid, sub.id]);

    if (db.driver === "pg") {
      await db.query("RESET work_mem");
      await db.query("RESET synchronous_commit");
    }
  });
  console.log(`Seeded ${WELD_COUNT} welds across ${ISOS} isos + 2000 DAG nodes on driver=${db.driver} in ${Date.now() - tSeed}ms`);
  await db.query("ANALYZE document, extraction_run, spool, weld, weld_execution, ndt_record, dep_node, dep_edge");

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
  await measure("READINESS reporting.v_mv_subsystem_readiness", "SELECT subsystem_code, discipline, items, installed, tested, pct_ready FROM reporting.v_mv_subsystem_readiness");

  // Blast Radius benchmark over 2,000-node persisted DAG
  const tBr = Date.now();
  const brRes = await withProject(db, pid, async () => {
    const { rows: nodes } = await db.query("SELECT * FROM dep_node WHERE project_id = $1", [pid]);
    const { rows: edges } = await db.query("SELECT * FROM dep_edge WHERE project_id = $1", [pid]);
    const startNode = nodes.find((n) => n.label === "DAG-NODE-1");
    return computeBlastRadius({ nodes, edges, triggerNodeId: startNode.id, delayDays: 14 });
  });
  console.log(`BLAST RADIUS (2000-node DAG -> RFSU): ${Date.now() - tBr}ms`, {
    impactKind: brRes.impactKind,
    rfsuSlipDays: brRes.rfsuSlipDays,
    affectedNodes: brRes.affectedNodes.length,
  });

  const plan = await withProject(db, pid, () =>
    db.query("EXPLAIN (ANALYZE) SELECT count(*) FROM reporting.v_mv_fact_weld")
  );
  console.log("EXPLAIN reporting.v_mv_fact_weld:\n" + plan.rows.map((r) => "  " + r["QUERY PLAN"]).join("\n"));
} finally {
  await db.close();
}
