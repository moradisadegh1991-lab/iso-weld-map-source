-- ─────────────────────────────────────────────────────────────────────────
-- Migration 159: Unified Dependency DAG, Deterministic CPM & Blast Radius (PR-1.3)
--
-- Links supply chain (PO / Shipment / Material Lot), engineering (MDR / TQ),
-- execution (Spool / Tag / IWP / WBS Activity), and commissioning (Test Pack /
-- MC / RFC / RFSU) into one indexed dependency DAG for deterministic CPM,
-- Float Erosion vs Critical Path Breach analysis, and What-If simulations.
-- ─────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS dep_node (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id       uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id      uuid REFERENCES contract(id) ON DELETE SET NULL,
  node_type        text NOT NULL CHECK (node_type IN (
    'vendor', 'po_line', 'shipment', 'material_lot', 'mdr_doc', 'tq', 'ncr', 'punch',
    'spool', 'tag', 'cable', 'instrument', 'iwp', 'wbs_activity', 'test_package', 'mc', 'rfc', 'rfsu'
  )),
  entity_id        uuid NOT NULL,
  label            text NOT NULL,
  subsystem_id     uuid REFERENCES subsystem(id) ON DELETE SET NULL,
  duration_days    integer NOT NULL DEFAULT 1 CHECK (duration_days >= 0),
  es_date          date,
  ef_date          date,
  ls_date          date,
  lf_date          date,
  total_float_days integer,
  free_float_days  integer,
  is_critical      boolean NOT NULL DEFAULT false,
  computed_at      timestamptz,
  UNIQUE (project_id, node_type, entity_id)
);

CREATE INDEX IF NOT EXISTS dep_node_proj_crit_idx
  ON dep_node (project_id, is_critical, total_float_days);
CREATE INDEX IF NOT EXISTS dep_node_proj_sub_idx
  ON dep_node (project_id, subsystem_id);

CREATE TABLE IF NOT EXISTS dep_edge (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  from_node  uuid NOT NULL REFERENCES dep_node(id) ON DELETE CASCADE,
  to_node    uuid NOT NULL REFERENCES dep_node(id) ON DELETE CASCADE,
  edge_type  text NOT NULL DEFAULT 'FS'
    CHECK (edge_type IN ('FS', 'SS', 'FF', 'SF', 'supplies', 'blocks', 'certifies', 'revises')),
  lag_days   integer NOT NULL DEFAULT 0,
  source_ref text,
  CHECK (from_node <> to_node),
  UNIQUE (project_id, from_node, to_node, edge_type)
);

CREATE INDEX IF NOT EXISTS dep_edge_from_idx ON dep_edge (project_id, from_node);
CREATE INDEX IF NOT EXISTS dep_edge_to_idx ON dep_edge (project_id, to_node);

CREATE TABLE IF NOT EXISTS blast_radius_run (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id         uuid REFERENCES contract(id) ON DELETE SET NULL,
  trigger_node        uuid NOT NULL REFERENCES dep_node(id) ON DELETE CASCADE,
  delay_days          integer NOT NULL,
  is_what_if          boolean NOT NULL DEFAULT false,
  impact_kind         text NOT NULL CHECK (impact_kind IN ('none', 'float_erosion', 'critical_breach')),
  rfsu_slip_days      integer NOT NULL DEFAULT 0,
  affected_nodes      jsonb NOT NULL DEFAULT '[]'::jsonb,
  affected_subsystems jsonb NOT NULL DEFAULT '[]'::jsonb,
  swap_candidates     jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by          uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS blast_radius_proj_created_idx
  ON blast_radius_run (project_id, created_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dep_node', 'dep_edge', 'blast_radius_run'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS project_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY project_isolation ON %I
         USING (project_id = current_project_id())
         WITH CHECK (project_id = current_project_id())',
      t
    );
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON dep_node, dep_edge, blast_radius_run TO app_rw;
GRANT SELECT ON dep_node, dep_edge, blast_radius_run TO app_report;
