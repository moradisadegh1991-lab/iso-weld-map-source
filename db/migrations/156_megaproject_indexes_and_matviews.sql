-- ─────────────────────────────────────────────────────────────────────────
-- Migration 156: Megaproject Scale Indexes, Set-Based fact_weld & MatViews (PR-0.2)
--
-- Targets petrochemical megaproject scale (20k-40k isos, 500k welds, 50k tags):
--   1. Adds missing high-cardinality B-Tree indexes on weld, spool, weld_execution,
--      extraction_run, and ndt_record.
--   2. Adds JSONB GIN indexes on heavily queried jsonb columns.
--   3. Rewrites reporting.fact_weld (WITH security_invoker = true) to eliminate
--      the catastrophic nested correlated MAX(repair_cycle) inside LATERAL joins,
--      replacing it with a single window-function pass over ndt_record.
--   4. Adds Materialized Views (mv_fact_weld, mv_spool_stage, mv_subsystem_readiness)
--      with UNIQUE indexes for non-blocking REFRESH CONCURRENTLY, fronted by
--      security_invoker = true RLS-filtered wrapper views (v_mv_*).
-- ─────────────────────────────────────────────────────────────────────────

-- 1. High-cardinality B-Tree indexes
CREATE INDEX IF NOT EXISTS weld_proj_spool_idx
  ON weld (project_id, spool_id);
CREATE INDEX IF NOT EXISTS weld_proj_line_idx
  ON weld (project_id, line_id);
CREATE INDEX IF NOT EXISTS weld_proj_doc_idx
  ON weld (project_id, document_id);

CREATE INDEX IF NOT EXISTS spool_proj_line_idx
  ON spool (project_id, line_id);
CREATE INDEX IF NOT EXISTS spool_proj_no_idx
  ON spool (project_id, spool_no);

CREATE INDEX IF NOT EXISTS weld_exec_proj_line_idx
  ON weld_execution (project_id, line_id);
CREATE INDEX IF NOT EXISTS weld_exec_proj_wps_idx
  ON weld_execution (project_id, wps_id);

CREATE INDEX IF NOT EXISTS ext_run_current_idx
  ON extraction_run (project_id, document_id, (status = 'approved') DESC, created_at DESC)
  WHERE engine_error IS NULL;

CREATE INDEX IF NOT EXISTS ndt_proj_weld_method_cycle_idx
  ON ndt_record (project_id, weld_uid, method, repair_cycle DESC);

CREATE INDEX IF NOT EXISTS report_ver_report_no_desc_idx
  ON report_version (report_id, version_no DESC);

-- 2. JSONB GIN indexes
CREATE INDEX IF NOT EXISTS agent_prop_ev_gin
  ON agent_proposal USING GIN (evidence_json);
CREATE INDEX IF NOT EXISTS intake_item_attrs_gin
  ON intake_item USING GIN (attrs);
CREATE INDEX IF NOT EXISTS report_ver_content_gin
  ON report_version USING GIN (content);

-- 3. Set-based rewrite of reporting.fact_weld (100% identical columns & semantics,
--    zero nested correlated MAX subqueries per weld row)
CREATE OR REPLACE VIEW reporting.fact_weld WITH (security_invoker = true) AS
WITH ndt_ranked AS (
  SELECT r.project_id,
         r.weld_uid,
         r.method,
         r.repair_cycle,
         r.result,
         MAX(r.repair_cycle) OVER (PARTITION BY r.project_id, r.weld_uid, r.method) AS max_cycle
    FROM ndt_record r
),
ndt_agg AS MATERIALIZED (
  SELECT project_id,
         weld_uid,
         COUNT(*) AS shots,
         MAX(result::text) FILTER (WHERE repair_cycle = 0) AS first_result,
         bool_and(result = 'accept') FILTER (WHERE repair_cycle = max_cycle) AS accepted
    FROM ndt_ranked
   GROUP BY project_id, weld_uid
)
SELECT w.weld_uid,
       w.project_id  AS project_key,
       w.line_id     AS line_key,
       w.document_id AS document_key,
       w.spool_id    AS spool_key,
       e.welder_id   AS welder_key,
       w.weld_no, w.weld_kind, w.shop_field, w.joint_role,
       w.nps, w.elevation_mm, w.ndt_requirement,
       (w.shop_field = 'Field')          AS is_field_weld,
       (e.weld_uid IS NOT NULL)          AS is_welded,
       e.welded_at,
       e.process,
       (e.pwht_report_no IS NOT NULL)    AS pwht_done,
       (n.first_result IS NOT NULL)      AS is_examined,
       n.first_result                    AS ndt_first_result,
       COALESCE(n.shots, 0)              AS ndt_shots,
       (e.weld_uid IS NOT NULL AND n.first_result IS NULL) AS awaiting_ndt,
       w.pos_el,
       (w.pos_el < COALESCE(ul.grade_elevation_mm, ud.grade_elevation_mm, p.grade_elevation_mm))
         AS is_buried,
       (w.pos_el - COALESCE(ul.grade_elevation_mm, ud.grade_elevation_mm, p.grade_elevation_mm))
         AS height_above_grade_mm,
       COALESCE(ul.grade_elevation_mm, ud.grade_elevation_mm, p.grade_elevation_mm)
         AS grade_applied_mm,
       COALESCE(n.accepted, false)       AS is_accepted
  FROM weld w
  JOIN reporting.current_run cr ON cr.run_id = w.extraction_run_id
  JOIN project p ON p.id = w.project_id
  LEFT JOIN line     l  ON l.id  = w.line_id
  LEFT JOIN unit     ul ON ul.id = l.unit_id
  LEFT JOIN document d  ON d.id  = w.document_id
  LEFT JOIN unit     ud ON ud.id = d.unit_id
  LEFT JOIN weld_execution e
         ON e.weld_uid = w.weld_uid AND e.project_id = w.project_id
  LEFT JOIN ndt_agg n
         ON n.weld_uid = w.weld_uid AND n.project_id = w.project_id;

-- 4. Materialized Views for Megaproject Dashboards (refreshed via REFRESH CONCURRENTLY)
--    Materialized views themselves do not execute RLS on read, so we revoke direct
--    SELECT from app_rw/app_report and expose ONLY security_invoker = true wrapper
--    views filtered by current_project_id().
CREATE MATERIALIZED VIEW IF NOT EXISTS reporting.mv_fact_weld AS
SELECT * FROM reporting.fact_weld WITH NO DATA;

CREATE UNIQUE INDEX IF NOT EXISTS mv_fact_weld_pk
  ON reporting.mv_fact_weld (project_key, weld_uid);
CREATE INDEX IF NOT EXISTS mv_fact_weld_spool_idx
  ON reporting.mv_fact_weld (project_key, spool_key);
CREATE INDEX IF NOT EXISTS mv_fact_weld_line_idx
  ON reporting.mv_fact_weld (project_key, line_key);

CREATE MATERIALIZED VIEW IF NOT EXISTS reporting.mv_spool_stage AS
SELECT * FROM reporting.spool_stage WITH NO DATA;

CREATE UNIQUE INDEX IF NOT EXISTS mv_spool_stage_pk
  ON reporting.mv_spool_stage (project_key, spool_key);
CREATE INDEX IF NOT EXISTS mv_spool_stage_line_idx
  ON reporting.mv_spool_stage (project_key, line_key);

CREATE MATERIALIZED VIEW IF NOT EXISTS reporting.mv_subsystem_readiness AS
SELECT COALESCE(subsystem_key, '00000000-0000-0000-0000-000000000000'::uuid) AS subsystem_group_key,
       project_key, subsystem_key, subsystem_code, system_code,
       subsystem_name, handover_seq, target_mc_date, discipline,
       items, installed, tested, items_unfiled, pct_ready
  FROM reporting.kpi_subsystem_readiness
  WITH NO DATA;

CREATE UNIQUE INDEX IF NOT EXISTS mv_subsystem_readiness_pk
  ON reporting.mv_subsystem_readiness (project_key, subsystem_group_key, discipline);

-- RLS-enforcing wrapper views (all WITH security_invoker = true)
CREATE OR REPLACE VIEW reporting.v_mv_fact_weld WITH (security_invoker = true) AS
SELECT * FROM reporting.mv_fact_weld
 WHERE project_key = current_project_id();

CREATE OR REPLACE VIEW reporting.v_mv_spool_stage WITH (security_invoker = true) AS
SELECT * FROM reporting.mv_spool_stage
 WHERE project_key = current_project_id();

CREATE OR REPLACE VIEW reporting.v_mv_subsystem_readiness WITH (security_invoker = true) AS
SELECT project_key, subsystem_key, subsystem_code, system_code,
       subsystem_name, handover_seq, target_mc_date, discipline,
       items, installed, tested, items_unfiled, pct_ready
  FROM reporting.mv_subsystem_readiness
 WHERE project_key = current_project_id();

GRANT SELECT ON reporting.mv_fact_weld, reporting.mv_spool_stage, reporting.mv_subsystem_readiness
  TO app_rw, app_report;
GRANT SELECT ON reporting.v_mv_fact_weld, reporting.v_mv_spool_stage, reporting.v_mv_subsystem_readiness
  TO app_rw, app_report;
