-- ─────────────────────────────────────────────────────────────────────────
-- 169_flange_integrity_pcc1.sql (Wave 3 / PR-3.3)
--
-- ASME PCC-1 Flange Integrity Management Register connected to Field QR:
--   - flange_tool_calibration (Hard calibration expiry gate)
--   - flange_joint            (Flange Joint ID, Line/Spool/TestPack, B16.20 gasket/bolt batches, QR multi-stage)
--   - flange_torque_record    (Append-Only PCC-1 alignment, 30/60/100%+CW star sequence, rotating nozzle & SO/Orifice)
--   - reporting.v_flange_integrity_status (security_invoker = true)
-- ─────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS flange_tool_calibration (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id    uuid NULL REFERENCES contract(id) ON DELETE SET NULL,
  tool_serial    text NOT NULL,
  tool_kind      text NOT NULL CHECK (tool_kind IN ('torque_wrench', 'hydraulic_tensioner', 'ultrasonic')),
  cert_no        text NOT NULL,
  calibrated_on  date NOT NULL,
  expires_on     date NOT NULL,
  range_min_nm   numeric(8,2) NULL,
  range_max_nm   numeric(8,2) NULL,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'retired')),
  created_by     uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, tool_serial),
  CHECK (expires_on >= calibrated_on)
);

CREATE INDEX IF NOT EXISTS flange_tool_proj_exp_idx
  ON flange_tool_calibration (project_id, expires_on DESC);

CREATE TABLE IF NOT EXISTS flange_joint (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id               uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id              uuid NULL REFERENCES contract(id) ON DELETE SET NULL,
  flange_joint_id          text NOT NULL,
  qr_code                  text NOT NULL,
  line_id                  uuid NULL REFERENCES line(id) ON DELETE SET NULL,
  spool_id                 uuid NULL REFERENCES spool(id) ON DELETE SET NULL,
  test_package_id          uuid NULL REFERENCES test_package(id) ON DELETE SET NULL,
  subsystem_id             uuid NULL REFERENCES subsystem(id) ON DELETE SET NULL,
  flange_class             text NOT NULL DEFAULT '150#',
  nps                      numeric(6,2) NULL,
  flange_type              text NOT NULL DEFAULT 'WN'
                             CHECK (flange_type IN ('WN', 'SO', 'BLIND', 'ORIFICE', 'RTJ', 'ROTATING_NOZZLE')),
  gasket_type              text NOT NULL DEFAULT 'ASME B16.20 SWG',
  gasket_batch_no          text NULL,
  gasket_thickness_mm      numeric(5,2) NOT NULL DEFAULT 4.5 CHECK (gasket_thickness_mm > 0),
  permanent_gasket_batch_no text NULL,
  bolt_spec                text NOT NULL DEFAULT 'ASTM A193 B7/2H',
  bolt_batch_no            text NULL,
  is_rotating_nozzle       boolean NOT NULL DEFAULT false,
  stage                    text NOT NULL DEFAULT 'registered'
                             CHECK (stage IN ('registered', 'face_inspected', 'gasket_installed', 'torqued', 'reinstated')),
  last_torque_nm           numeric(8,2) NULL,
  last_signed_at           timestamptz NULL,
  created_by               uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, flange_joint_id),
  UNIQUE (project_id, qr_code)
);

CREATE INDEX IF NOT EXISTS flange_joint_proj_line_stage_idx
  ON flange_joint (project_id, line_id, stage);
CREATE INDEX IF NOT EXISTS flange_joint_proj_tp_idx
  ON flange_joint (project_id, test_package_id) WHERE test_package_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS flange_torque_record (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id                 uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id                uuid NULL REFERENCES contract(id) ON DELETE SET NULL,
  flange_id                  uuid NOT NULL REFERENCES flange_joint(id) ON DELETE CASCADE,
  stage_after                text NOT NULL
                               CHECK (stage_after IN ('face_inspected', 'gasket_installed', 'torqued', 'reinstated')),
  performed_on               date NOT NULL,
  -- PCC-1 free-state alignment tolerances & face inspection
  lateral_mm                 numeric(5,2) NULL,
  parallelism_mm             numeric(5,2) NULL,
  rotational_mm              numeric(5,2) NULL,
  gap_mm                     numeric(5,2) NULL,
  serrations_ok              boolean NULL,
  -- Rotating equipment nozzle & IPS-C-PI-240 §7.6 Slip-on / Orifice checks
  dial_indicator_mm          numeric(6,3) NULL,
  slip_on_orifice_verified   boolean NULL,
  -- Tightening method, calibrated tool, K-factor, star pattern 30/60/100% + CW
  method                     text NULL CHECK (method IS NULL OR method IN ('torque_wrench', 'hydraulic_tensioner', 'ultrasonic')),
  tool_id                    uuid NULL REFERENCES flange_tool_calibration(id) ON DELETE SET NULL,
  k_factor                   numeric(5,3) NULL,
  lubricant                  text NULL,
  target_torque_nm           numeric(8,2) NULL,
  pass_30_done               boolean NOT NULL DEFAULT false,
  pass_60_done               boolean NOT NULL DEFAULT false,
  pass_100_done              boolean NOT NULL DEFAULT false,
  clockwise_pass_done        boolean NOT NULL DEFAULT false,
  new_permanent_gasket_used  boolean NOT NULL DEFAULT false,
  new_permanent_gasket_batch text NULL,
  verdict                    text NOT NULL CHECK (verdict IN ('pass', 'fail')),
  reasons                    jsonb NOT NULL DEFAULT '[]'::jsonb,
  signed_by                  uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  signed_at                  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS flange_torque_proj_flange_idx
  ON flange_torque_record (project_id, flange_id, signed_at DESC);

-- Append-Only DB enforcement on legal flange torque / inspection sign-offs
DROP TRIGGER IF EXISTS flange_torque_record_immutable ON flange_torque_record;
CREATE TRIGGER flange_torque_record_immutable
  BEFORE UPDATE OR DELETE ON flange_torque_record
  FOR EACH ROW EXECUTE FUNCTION audit_row_immutable();

-- RLS & Grants (ENABLE + FORCE + RESTRICTIVE contract_isolation)
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['flange_tool_calibration', 'flange_joint', 'flange_torque_record'] LOOP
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

CREATE OR REPLACE VIEW reporting.v_flange_integrity_status
  WITH (security_invoker = true) AS
SELECT
  f.project_id,
  f.id AS flange_id,
  f.flange_joint_id,
  f.qr_code,
  f.line_id,
  l.line_no,
  f.test_package_id,
  tp.pack_no,
  f.subsystem_id,
  f.flange_class,
  f.nps,
  f.flange_type,
  f.gasket_type,
  f.gasket_batch_no,
  f.permanent_gasket_batch_no,
  f.bolt_spec,
  f.bolt_batch_no,
  f.is_rotating_nozzle,
  f.stage,
  f.last_torque_nm,
  f.last_signed_at,
  (SELECT count(*)::int FROM flange_torque_record r WHERE r.flange_id = f.id AND r.verdict = 'pass') AS passed_steps
FROM flange_joint f
LEFT JOIN line l ON l.id = f.line_id
LEFT JOIN test_package tp ON tp.id = f.test_package_id;

GRANT SELECT ON reporting.v_flange_integrity_status TO app_rw, app_report;
