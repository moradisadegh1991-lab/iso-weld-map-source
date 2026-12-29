-- ─────────────────────────────────────────────────────────────────────────
-- 161_weld_heat_traceability_and_cfihos.sql (PR-1.1)
--
-- Completes full Heat Number / MTC traceability onto `weld_execution` and
-- `bom_allocation`, plus the CFIHOS Asset Class / Property / Value spine.
-- ─────────────────────────────────────────────────────────────────────────

ALTER TABLE weld_execution
  ADD COLUMN IF NOT EXISTS lot_id_a           uuid NULL REFERENCES material_lot(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS lot_id_b           uuid NULL REFERENCES material_lot(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS heat_no_a          text NULL,
  ADD COLUMN IF NOT EXISTS heat_no_b          text NULL,
  ADD COLUMN IF NOT EXISTS consumable_lot_id  uuid NULL REFERENCES material_lot(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS consumable_heat_no text NULL,
  ADD COLUMN IF NOT EXISTS wps_rev            text NULL;

CREATE INDEX IF NOT EXISTS weld_exec_lot_a_idx ON weld_execution (project_id, lot_id_a) WHERE lot_id_a IS NOT NULL;
CREATE INDEX IF NOT EXISTS weld_exec_lot_b_idx ON weld_execution (project_id, lot_id_b) WHERE lot_id_b IS NOT NULL;
CREATE INDEX IF NOT EXISTS weld_exec_cons_lot_idx ON weld_execution (project_id, consumable_lot_id) WHERE consumable_lot_id IS NOT NULL;

ALTER TABLE material_lot
  ADD COLUMN IF NOT EXISTS mtc_file_uri     text NULL,
  ADD COLUMN IF NOT EXISTS mtc_sha256       char(64) NULL,
  ADD COLUMN IF NOT EXISTS pmi_result       text NULL,
  ADD COLUMN IF NOT EXISTS shelf_life_until date NULL;

ALTER TABLE bom_allocation
  ADD COLUMN IF NOT EXISTS material_lot_id  uuid NULL REFERENCES material_lot(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS cfihos_class (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  class_code  text NOT NULL,
  class_name  text NOT NULL,
  discipline  text NOT NULL DEFAULT 'equipment',
  parent_code text NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, class_code)
);

CREATE TABLE IF NOT EXISTS cfihos_property (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  class_id    uuid NOT NULL REFERENCES cfihos_class(id) ON DELETE CASCADE,
  prop_code   text NOT NULL,
  prop_name   text NOT NULL,
  data_type   text NOT NULL DEFAULT 'string' CHECK (data_type IN ('string','number','boolean','date','enum')),
  uom         text NULL,
  mandatory   boolean NOT NULL DEFAULT false,
  UNIQUE (class_id, prop_code)
);

CREATE TABLE IF NOT EXISTS asset_property_value (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id        uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  tag_id            uuid NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
  property_id       uuid NOT NULL REFERENCES cfihos_property(id) ON DELETE CASCADE,
  value_text        text NOT NULL,
  source_doc_rev_id uuid NULL REFERENCES mdr_revision(id) ON DELETE SET NULL,
  updated_by        uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tag_id, property_id)
);
CREATE INDEX IF NOT EXISTS asset_prop_tag_idx ON asset_property_value (project_id, tag_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cfihos_class', 'cfihos_property', 'asset_property_value'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'project_isolation') THEN
      EXECUTE format(
        'CREATE POLICY project_isolation ON %I USING (project_id = current_project_id()) WITH CHECK (project_id = current_project_id())',
        t
      );
    END IF;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I TO app_rw', t);
    EXECUTE format('GRANT SELECT ON TABLE %I TO app_report', t);
  END LOOP;
END $$;
