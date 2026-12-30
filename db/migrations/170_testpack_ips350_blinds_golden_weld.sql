-- ─────────────────────────────────────────────────────────────────────────
-- 170_testpack_ips350_blinds_golden_weld.sql (Wave 3 / PR-3.4)
--
-- 1. IPS-C-PI-350 columns on test_package & test_record (chloride, gauge range/expiry, pneumatic steps)
-- 2. Blind / Spade List (`test_blind_item`) & Reinstatement Hard Gate (`test_reinstatement_check`)
-- 3. Golden / Closure Weld Protocol (`golden_weld_record` — ASME B31.3 §345.2.3(c))
-- 4. Line Cleaning (Steam Blowing DF > 1.4) & N2 Preservation (`line_cleaning_preservation`)
-- 5. Security-invoker view `reporting.v_testpack_reinstatement_golden`
-- ─────────────────────────────────────────────────────────────────────────

ALTER TABLE test_package ADD COLUMN IF NOT EXISTS austenitic_ss boolean NOT NULL DEFAULT false;
ALTER TABLE test_package ADD COLUMN IF NOT EXISTS standard_profile text NOT NULL DEFAULT 'IPS_NACE';

ALTER TABLE test_record ADD COLUMN IF NOT EXISTS chloride_ppm numeric(6,2) NULL;
ALTER TABLE test_record ADD COLUMN IF NOT EXISTS gauge_range_min_barg numeric(8,2) NULL;
ALTER TABLE test_record ADD COLUMN IF NOT EXISTS gauge_range_max_barg numeric(8,2) NULL;
ALTER TABLE test_record ADD COLUMN IF NOT EXISTS gauge_cal_expires_on date NULL;
ALTER TABLE test_record ADD COLUMN IF NOT EXISTS pneu_soap_100kpa_ok boolean NULL;
ALTER TABLE test_record ADD COLUMN IF NOT EXISTS pneu_step_100kpa_ok boolean NULL;
ALTER TABLE test_record ADD COLUMN IF NOT EXISTS pneu_vent_metal_temp_c numeric(5,1) NULL;

-- 2. Blind / Spade List
CREATE TABLE IF NOT EXISTS test_blind_item (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id    uuid NULL REFERENCES contract(id) ON DELETE SET NULL,
  package_id     uuid NOT NULL REFERENCES test_package(id) ON DELETE CASCADE,
  blind_tag      text NOT NULL,
  location_desc  text NULL,
  kind           text NOT NULL DEFAULT 'spade'
                   CHECK (kind IN ('spade', 'spectacle_blind', 'blind_flange', 'temporary_plug')),
  nps            numeric(6,2) NULL,
  installed_on   date NOT NULL,
  installed_by   uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  removed_on     date NULL,
  removed_by     uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  status         text NOT NULL DEFAULT 'installed' CHECK (status IN ('installed', 'removed')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, package_id, blind_tag)
);

CREATE INDEX IF NOT EXISTS test_blind_proj_pkg_status_idx
  ON test_blind_item (project_id, package_id, status);

-- Reinstatement Checklist (hard gate blocking MC closure)
CREATE TABLE IF NOT EXISTS test_reinstatement_check (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id                  uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id                 uuid NULL REFERENCES contract(id) ON DELETE SET NULL,
  package_id                  uuid NOT NULL UNIQUE REFERENCES test_package(id) ON DELETE CASCADE,
  permanent_gaskets_installed boolean NOT NULL DEFAULT false,
  spectacle_blinds_flow_pos   boolean NOT NULL DEFAULT false,
  spring_hanger_gags_released boolean NOT NULL DEFAULT false,
  temp_plugs_seal_welded_pt   boolean NOT NULL DEFAULT false,
  alloy_line_present          boolean NOT NULL DEFAULT false,
  post_reinstatement_pmi_done boolean NOT NULL DEFAULT false,
  closed                      boolean NOT NULL DEFAULT false,
  closed_by                   uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  closed_at                   timestamptz NULL,
  notes                       text NULL,
  updated_at                  timestamptz NOT NULL DEFAULT now(),
  CHECK (
    NOT closed
    OR (permanent_gaskets_installed AND spectacle_blinds_flow_pos
        AND spring_hanger_gags_released AND temp_plugs_seal_welded_pt
        AND (NOT alloy_line_present OR post_reinstatement_pmi_done))
  )
);

-- 3. Golden / Closure Weld Protocol (ASME B31.3 §345.2.3(c))
CREATE TABLE IF NOT EXISTS golden_weld_record (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id                 uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id                uuid NULL REFERENCES contract(id) ON DELETE SET NULL,
  weld_uid                   text NOT NULL,
  line_id                    uuid NULL REFERENCES line(id) ON DELETE SET NULL,
  subsystem_id               uuid NULL REFERENCES subsystem(id) ON DELETE SET NULL,
  justification              text NOT NULL,
  chief_inspector_id         uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  chief_inspector_signed_at  timestamptz NULL,
  designer_id                uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  designer_signed_at         timestamptz NULL,
  straight_to_straight       boolean NOT NULL DEFAULT false,
  pipe_od_mm                 numeric(7,2) NULL,
  wall_thickness_mm          numeric(6,2) NULL,
  distance_to_next_golden_mm numeric(8,1) NULL,
  internal_misalignment_mm   numeric(5,2) NULL,
  travel_sheet_json          jsonb NOT NULL DEFAULT '{}'::jsonb,
  travel_steps_completed     int NOT NULL DEFAULT 0 CHECK (travel_steps_completed >= 0 AND travel_steps_completed <= 17),
  root_mt_pt_passed          boolean NOT NULL DEFAULT false,
  root_mt_pt_report          text NULL,
  final_rt_ut_passed         boolean NOT NULL DEFAULT false,
  final_rt_ut_report         text NULL,
  final_mt_pt_passed         boolean NOT NULL DEFAULT false,
  final_mt_pt_report         text NULL,
  status                     text NOT NULL DEFAULT 'draft'
                               CHECK (status IN ('draft', 'pre_approved', 'executed', 'accepted')),
  accepted_by                uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  accepted_at                timestamptz NULL,
  created_by                 uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, weld_uid),
  CHECK (chief_inspector_id IS NULL OR designer_id IS NULL OR chief_inspector_id <> designer_id),
  CHECK (
    status <> 'accepted'
    OR (chief_inspector_signed_at IS NOT NULL AND designer_signed_at IS NOT NULL
        AND straight_to_straight AND travel_steps_completed = 17
        AND root_mt_pt_passed AND final_rt_ut_passed AND final_mt_pt_passed)
  )
);

CREATE INDEX IF NOT EXISTS golden_weld_proj_sub_status_idx
  ON golden_weld_record (project_id, subsystem_id, status);

-- 4. Steam Blowing Target Plate (DF > 1.4) & N2 Preservation (<= -40°C, >= 5mm metallic blind)
CREATE TABLE IF NOT EXISTS line_cleaning_preservation (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id             uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id            uuid NULL REFERENCES contract(id) ON DELETE SET NULL,
  subsystem_id           uuid NULL REFERENCES subsystem(id) ON DELETE SET NULL,
  package_id             uuid NULL REFERENCES test_package(id) ON DELETE SET NULL,
  line_id                uuid NULL REFERENCES line(id) ON DELETE SET NULL,
  kind                   text NOT NULL CHECK (kind IN ('steam_blowing', 'n2_preservation')),
  disturbance_factor     numeric(5,2) NULL,
  target_plate_accepted  boolean NULL,
  target_plate_report_no text NULL,
  dew_point_c            numeric(5,1) NULL,
  n2_pressure_barg       numeric(5,2) NULL,
  blind_material         text NULL,
  blind_thickness_mm     numeric(5,2) NULL,
  plastic_caps_absent    boolean NULL,
  verdict                text NOT NULL CHECK (verdict IN ('pass', 'fail')),
  reasons                jsonb NOT NULL DEFAULT '[]'::jsonb,
  inspected_on           date NOT NULL,
  signed_by              uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at             timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS line_clean_pres_proj_sub_idx
  ON line_cleaning_preservation (project_id, subsystem_id, kind, inspected_on DESC);

-- Append-Only enforcement on legal cleaning/preservation acceptance records
DROP TRIGGER IF EXISTS line_cleaning_preservation_immutable ON line_cleaning_preservation;
CREATE TRIGGER line_cleaning_preservation_immutable
  BEFORE UPDATE OR DELETE ON line_cleaning_preservation
  FOR EACH ROW EXECUTE FUNCTION audit_row_immutable();

-- RLS & Grants (ENABLE + FORCE + RESTRICTIVE contract_isolation)
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['test_blind_item', 'test_reinstatement_check', 'golden_weld_record', 'line_cleaning_preservation'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'project_isolation') THEN
      EXECUTE format(
        'CREATE POLICY project_isolation ON %I USING (project_id = current_project_id()) WITH CHECK (project_id = current_project_id())',
        t
      );
    END IF;
    EXECUTE format('DROP POLICY IF EXISTS contract_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY contract_isolation ON %I AS RESTRICTIVE
         USING (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id())
         WITH CHECK (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id())',
      t
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I TO app_rw', t);
    EXECUTE format('GRANT SELECT ON TABLE %I TO app_report', t);
  END LOOP;
END $$;

CREATE OR REPLACE VIEW reporting.v_testpack_reinstatement_golden
  WITH (security_invoker = true) AS
SELECT
  tp.project_id,
  tp.id AS package_id,
  tp.pack_no,
  tp.subsystem_id,
  tp.medium,
  tp.austenitic_ss,
  (SELECT count(*)::int FROM test_blind_item b WHERE b.package_id = tp.id) AS total_blinds,
  (SELECT count(*)::int FROM test_blind_item b WHERE b.package_id = tp.id AND b.status = 'installed') AS open_blinds,
  COALESCE(rc.closed, false) AS reinstatement_closed,
  rc.closed_at AS reinstatement_closed_at
FROM test_package tp
LEFT JOIN test_reinstatement_check rc ON rc.package_id = tp.id;

GRANT SELECT ON reporting.v_testpack_reinstatement_golden TO app_rw, app_report;
