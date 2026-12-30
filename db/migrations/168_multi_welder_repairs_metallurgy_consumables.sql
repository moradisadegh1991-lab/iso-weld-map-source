-- ─────────────────────────────────────────────────────────────────────────
-- 168_multi_welder_repairs_metallurgy_consumables.sql (Wave 3 / PR-3.2)
--
-- 1. Dual-Welder Execution (Root vs Fill/Cap) & Metallurgy Gates (PWHT,
--    NACE MR0175 Hardness + Ni%, API RP 578 PMI, IPS-C-PI-240 / ISO 17781 Ferrite)
-- 2. IPS-C-PI-290 Extra Essential Variables on `wps`
-- 3. Deterministic Repair Governance (`weld_repair`: R1/R2/C1 + clock overlap
--    + penalty-lock + automatic DB trigger reopening PWHT on post-PWHT repair)
-- 4. Electrode Batch / Oven / Max-2 Re-Bake (`consumable_batch_oven`)
-- 5. Pipe Offcut Heat-Number Transfer (`material_offcut` — IPS-C-PI-240 §7.1.4)
-- ─────────────────────────────────────────────────────────────────────────

-- 1. Dual-Welder & Metallurgy columns on weld_execution
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS root_welder_id uuid NULL REFERENCES welder(id) ON DELETE SET NULL;
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS fill_cap_welder_id uuid NULL REFERENCES welder(id) ON DELETE SET NULL;
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS pwht_status text NOT NULL DEFAULT 'not_required'
  CHECK (pwht_status IN ('not_required', 'pending', 'passed', 'rework_required', 'exempt'));
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS pwht_chart_uri text NULL;
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS pwht_temp_c numeric(6,1) NULL;
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS pwht_soak_min int NULL;
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS pwht_exemption_basis text NULL;
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS sour_service boolean NOT NULL DEFAULT false;
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS hardness_value numeric(6,2) NULL;
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS hardness_scale text NULL
  CHECK (hardness_scale IS NULL OR hardness_scale IN ('HRC', 'HV10', 'HBW'));
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS hardness_verdict text NULL
  CHECK (hardness_verdict IS NULL OR hardness_verdict IN ('pass', 'fail'));
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS electrode_ni_pct numeric(4,2) NULL;
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS pmi_method text NULL
  CHECK (pmi_method IS NULL OR pmi_method IN ('XRF', 'OES'));
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS pmi_result text NULL
  CHECK (pmi_result IS NULL OR pmi_result IN ('pass', 'fail'));
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS pmi_alloy_grade text NULL;
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS pmi_report_no text NULL;
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS ferrite_fn numeric(5,2) NULL;
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS ferrite_pct numeric(5,2) NULL;
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS ferrite_standard text NULL
  CHECK (ferrite_standard IS NULL OR ferrite_standard IN ('IPS_C_PI_240', 'ISO_17781'));
ALTER TABLE weld_execution ADD COLUMN IF NOT EXISTS ferrite_verdict text NULL
  CHECK (ferrite_verdict IS NULL OR ferrite_verdict IN ('pass', 'fail'));

CREATE INDEX IF NOT EXISTS weld_exec_root_welder_idx
  ON weld_execution (project_id, root_welder_id) WHERE root_welder_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS weld_exec_fill_welder_idx
  ON weld_execution (project_id, fill_cap_welder_id) WHERE fill_cap_welder_id IS NOT NULL;

-- Pass & clock sector attribution on ndt_record
ALTER TABLE ndt_record ADD COLUMN IF NOT EXISTS defect_pass text NULL
  CHECK (defect_pass IS NULL OR defect_pass IN ('root', 'fill_cap', 'full'));
ALTER TABLE ndt_record ADD COLUMN IF NOT EXISTS clock_from_hr numeric(4,2) NULL;
ALTER TABLE ndt_record ADD COLUMN IF NOT EXISTS clock_to_hr numeric(4,2) NULL;

-- 2. IPS-C-PI-290 extra essential WPS / PQR variables
ALTER TABLE wps ADD COLUMN IF NOT EXISTS pqr_no text NULL;
ALTER TABLE wps ADD COLUMN IF NOT EXISTS impact_test_temp_c numeric(5,1) NULL;
ALTER TABLE wps ADD COLUMN IF NOT EXISTS max_heat_input_kj_mm numeric(6,2) NULL;
ALTER TABLE wps ADD COLUMN IF NOT EXISTS min_preheat_c numeric(5,1) NULL;
ALTER TABLE wps ADD COLUMN IF NOT EXISTS max_interpass_c numeric(5,1) NULL;
ALTER TABLE wps ADD COLUMN IF NOT EXISTS pwht_min_temp_c numeric(6,1) NULL;
ALTER TABLE wps ADD COLUMN IF NOT EXISTS pwht_max_temp_c numeric(6,1) NULL;
ALTER TABLE wps ADD COLUMN IF NOT EXISTS backing_gas text NULL;
ALTER TABLE wps ADD COLUMN IF NOT EXISTS sour_qualified boolean NOT NULL DEFAULT false;

-- 3. Deterministic Weld Repair Governance (R1 / R2 / C1 — attached to original weld_uid)
CREATE TABLE IF NOT EXISTS weld_repair (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id             uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id            uuid NULL REFERENCES contract(id) ON DELETE SET NULL,
  weld_uid               text NOT NULL,
  repair_suffix          text NOT NULL CHECK (repair_suffix IN ('R1', 'R2', 'C1', 'C2')),
  repair_kind            text NOT NULL CHECK (repair_kind IN ('repair', 'cutout')),
  defect_pass            text NOT NULL DEFAULT 'root' CHECK (defect_pass IN ('root', 'fill_cap', 'full')),
  responsible_welder_id  uuid NULL REFERENCES welder(id) ON DELETE SET NULL,
  repair_welder_id       uuid NULL REFERENCES welder(id) ON DELETE SET NULL,
  clock_from_hr          numeric(4,2) NOT NULL CHECK (clock_from_hr >= 0 AND clock_from_hr <= 12),
  clock_to_hr            numeric(4,2) NOT NULL CHECK (clock_to_hr >= 0 AND clock_to_hr <= 12),
  defect_type            text NULL,
  repaired_at            date NULL,
  new_fitup_verified     boolean NOT NULL DEFAULT false,
  new_heat_no            text NULL,
  re_ndt_record_id       uuid NULL REFERENCES ndt_record(id) ON DELETE SET NULL,
  re_ndt_accepted        boolean NOT NULL DEFAULT false,
  penalty_welds_required int NOT NULL DEFAULT 0 CHECK (penalty_welds_required >= 0),
  penalty_welds_accepted int NOT NULL DEFAULT 0 CHECK (penalty_welds_accepted >= 0),
  triggered_post_pwht    boolean NOT NULL DEFAULT false,
  status                 text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_by              uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  closed_at              timestamptz NULL,
  created_by             uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, weld_uid, repair_suffix),
  CHECK (
    status = 'open'
    OR (re_ndt_accepted AND penalty_welds_accepted >= penalty_welds_required
        AND (repair_kind <> 'cutout' OR new_fitup_verified))
  )
);

CREATE INDEX IF NOT EXISTS weld_repair_proj_uid_idx
  ON weld_repair (project_id, weld_uid, created_at DESC);

-- Automatic DB trigger: any welding repair performed AFTER PWHT automatically
-- reopens PWHT on that joint and marks the repair as triggered_post_pwht = true.
CREATE OR REPLACE FUNCTION reopen_pwht_on_post_pwht_repair() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  had_pwht boolean;
BEGIN
  SELECT (pwht_at IS NOT NULL OR pwht_status = 'passed')
    INTO had_pwht
    FROM weld_execution
   WHERE project_id = NEW.project_id AND weld_uid = NEW.weld_uid;

  IF COALESCE(had_pwht, false) THEN
    UPDATE weld_execution
       SET pwht_required = true,
           pwht_status = 'rework_required',
           pwht_report_no = NULL,
           pwht_at = NULL
     WHERE project_id = NEW.project_id AND weld_uid = NEW.weld_uid;

    UPDATE weld_repair
       SET triggered_post_pwht = true
     WHERE id = NEW.id;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_weld_repair_reopen_pwht ON weld_repair;
CREATE TRIGGER trg_weld_repair_reopen_pwht
  AFTER INSERT ON weld_repair
  FOR EACH ROW EXECUTE FUNCTION reopen_pwht_on_post_pwht_repair();

-- 4. Consumable Batch / Baking Oven / Max-2 Re-Bake Governance
CREATE TABLE IF NOT EXISTS consumable_batch_oven (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id        uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id       uuid NULL REFERENCES contract(id) ON DELETE SET NULL,
  batch_no          text NOT NULL,
  classification    text NOT NULL,
  heat_no           text NULL,
  ni_pct            numeric(4,2) NULL,
  bake_temp_c       numeric(5,1) NOT NULL,
  hold_temp_c       numeric(5,1) NULL,
  rebake_count      int NOT NULL DEFAULT 0 CHECK (rebake_count >= 0 AND rebake_count <= 2),
  issued_quiver_no  text NULL,
  exposure_hours    numeric(5,2) NOT NULL DEFAULT 0,
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'quarantined', 'scrapped')),
  last_baked_at     timestamptz NULL,
  created_by        uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, batch_no)
);

CREATE INDEX IF NOT EXISTS consumable_batch_proj_status_idx
  ON consumable_batch_oven (project_id, status, batch_no);

-- 5. Pipe Offcut Heat-Number Transfer Register (IPS-C-PI-240 §7.1.4)
CREATE TABLE IF NOT EXISTS material_offcut (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id           uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id          uuid NULL REFERENCES contract(id) ON DELETE SET NULL,
  offcut_tag           text NOT NULL,
  source_lot_id        uuid NULL REFERENCES material_lot(id) ON DELETE SET NULL,
  heat_no              text NOT NULL,
  piping_spec          text NULL,
  nps                  numeric(6,2) NULL,
  schedule             text NULL,
  length_mm            numeric(8,1) NOT NULL CHECK (length_mm > 0),
  marking_verified_by  uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  marking_verified_at  timestamptz NULL,
  location             text NULL,
  status               text NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'consumed', 'scrapped')),
  created_by           uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, offcut_tag)
);

CREATE INDEX IF NOT EXISTS material_offcut_proj_heat_idx
  ON material_offcut (project_id, heat_no, status);

-- RLS & Grants (ENABLE + FORCE + RESTRICTIVE contract_isolation)
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['weld_repair', 'consumable_batch_oven', 'material_offcut'] LOOP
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

-- Security-invoker reporting view for Weld Repairs & Metallurgy Gates
CREATE OR REPLACE VIEW reporting.v_weld_repair_and_metallurgy
  WITH (security_invoker = true) AS
SELECT
  e.project_id,
  e.weld_uid,
  e.welder_id,
  COALESCE(e.root_welder_id, e.welder_id) AS root_welder_id,
  COALESCE(e.fill_cap_welder_id, e.welder_id) AS fill_cap_welder_id,
  e.pwht_required,
  e.pwht_status,
  e.pwht_report_no,
  e.pwht_at,
  e.sour_service,
  e.hardness_value,
  e.hardness_scale,
  e.hardness_verdict,
  e.pmi_method,
  e.pmi_result,
  e.ferrite_pct,
  e.ferrite_fn,
  e.ferrite_verdict,
  (SELECT count(*)::int FROM weld_repair r WHERE r.project_id = e.project_id AND r.weld_uid = e.weld_uid) AS repair_count,
  (SELECT count(*)::int FROM weld_repair r WHERE r.project_id = e.project_id AND r.weld_uid = e.weld_uid AND r.status = 'open') AS open_repairs
FROM weld_execution e;

GRANT SELECT ON reporting.v_weld_repair_and_metallurgy TO app_rw, app_report;
