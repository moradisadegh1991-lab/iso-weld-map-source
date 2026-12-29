-- ─────────────────────────────────────────────────────────────────────────
-- Migration 158: Smart Work Front — AWP (CWA / CWP / IWP) & 7-Gate Constraints (PR-1.2)
--
-- Implements CII Advanced Work Packaging hierarchy linked to unit, subsystem,
-- contract, and wbs_activity, with deterministic 7-Gate readiness snapshots
-- and auditable constraint tracking/waivers.
-- ─────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS cwa (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  unit_id    uuid REFERENCES unit(id) ON DELETE SET NULL,
  code       text NOT NULL CHECK (length(btrim(code)) > 0),
  name       text NOT NULL CHECK (length(btrim(name)) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, code)
);

CREATE TABLE IF NOT EXISTS cwp (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id   uuid REFERENCES contract(id) ON DELETE SET NULL,
  cwa_id        uuid NOT NULL REFERENCES cwa(id) ON DELETE CASCADE,
  subsystem_id  uuid REFERENCES subsystem(id) ON DELETE SET NULL,
  discipline    text NOT NULL CHECK (discipline IN (
    'piping', 'civil', 'structural', 'equipment', 'electrical', 'instrumentation', 'coating'
  )),
  code          text NOT NULL CHECK (length(btrim(code)) > 0),
  title         text NOT NULL CHECK (length(btrim(title)) > 0),
  planned_start date,
  planned_end   date,
  budget_hours  numeric(12,2) NOT NULL DEFAULT 0 CHECK (budget_hours >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, code)
);

CREATE TABLE IF NOT EXISTS iwp (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id       uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id      uuid REFERENCES contract(id) ON DELETE SET NULL,
  cwp_id           uuid NOT NULL REFERENCES cwp(id) ON DELETE CASCADE,
  wbs_activity_id  uuid REFERENCES wbs_activity(id) ON DELETE SET NULL,
  subsystem_id     uuid REFERENCES subsystem(id) ON DELETE SET NULL,
  code             text NOT NULL CHECK (length(btrim(code)) > 0),
  title            text NOT NULL CHECK (length(btrim(title)) > 0),
  planned_hours    numeric(10,2) NOT NULL DEFAULT 400 CHECK (planned_hours > 0 AND planned_hours <= 2500),
  planned_start    date,
  planned_end      date,
  foreman_user_id  uuid REFERENCES app_user(id) ON DELETE SET NULL,
  status           text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'constraint_check', 'ready', 'issued', 'in_progress', 'completed', 'closed')),
  gates_snapshot   jsonb NOT NULL DEFAULT '{}'::jsonb,
  evaluated_at     timestamptz,
  released_by      uuid REFERENCES app_user(id) ON DELETE SET NULL,
  released_at      timestamptz,
  created_by       uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, code)
);

CREATE INDEX IF NOT EXISTS iwp_proj_status_idx ON iwp (project_id, status, planned_start);
CREATE INDEX IF NOT EXISTS iwp_proj_sub_idx ON iwp (project_id, subsystem_id);

CREATE TABLE IF NOT EXISTS iwp_item (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  iwp_id      uuid NOT NULL REFERENCES iwp(id) ON DELETE CASCADE,
  entity_type text NOT NULL CHECK (entity_type IN (
    'spool', 'tag', 'cable', 'instrument', 'foundation', 'structure', 'coating_item', 'mdr_document'
  )),
  entity_id   uuid NOT NULL,
  label       text,
  UNIQUE (project_id, iwp_id, entity_type, entity_id)
);

CREATE INDEX IF NOT EXISTS iwp_item_lookup_idx ON iwp_item (project_id, entity_type, entity_id);

CREATE TABLE IF NOT EXISTS iwp_constraint (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  iwp_id          uuid NOT NULL REFERENCES iwp(id) ON DELETE CASCADE,
  gate_no         smallint NOT NULL CHECK (gate_no BETWEEN 1 AND 7),
  constraint_code text NOT NULL CHECK (length(btrim(constraint_code)) > 0),
  description     text NOT NULL DEFAULT '',
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'cleared', 'waived')),
  owner_user_id   uuid REFERENCES app_user(id) ON DELETE SET NULL,
  due_on          date,
  waived_by       uuid REFERENCES app_user(id) ON DELETE SET NULL,
  waive_reason    text,
  cleared_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (iwp_id, gate_no, constraint_code)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cwa', 'cwp', 'iwp', 'iwp_item', 'iwp_constraint'] LOOP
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

  FOREACH t IN ARRAY ARRAY['cwp', 'iwp'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS contract_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY contract_isolation ON %I AS RESTRICTIVE
         USING (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id())
         WITH CHECK (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id())',
      t
    );
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON cwa, cwp, iwp, iwp_item, iwp_constraint TO app_rw;
GRANT SELECT ON cwa, cwp, iwp, iwp_item, iwp_constraint TO app_report;
