-- ─────────────────────────────────────────────────────────────────────────
-- 171_nonmetallic_piping_qc.sql (Wave 3 / PR-3.5)
--
-- Non-Metallic Piping QC Profiles (GRE/GRP ISO 14692-4 & HDPE ASTM F2620 / ISO 21307)
-- built on top of `lib/forms/conditional-engine.mjs` without polluting metallic ASME code:
--   - nonmetallic_qualification (GRE Bonder ISO 14692-4 & HDPE Fusion Operator ASTM F3190)
--   - nonmetallic_joint_qc      (Append-Only joint QC linked to line, test_package, subsystem & Dossier)
--   - reporting.v_nonmetallic_qc_summary (security_invoker = true)
-- ─────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS nonmetallic_qualification (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id     uuid NULL REFERENCES contract(id) ON DELETE SET NULL,
  material_family text NOT NULL CHECK (material_family IN ('GRE_GRP', 'HDPE')),
  standard_ref    text NOT NULL,
  card_no         text NOT NULL,
  person_name     text NOT NULL,
  employer        text NULL,
  joint_types     text[] NOT NULL DEFAULT '{}',
  qualified_on    date NOT NULL,
  expires_on      date NOT NULL,
  revoked_at      timestamptz NULL,
  revoked_reason  text NULL,
  created_by      uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, card_no),
  CHECK (expires_on >= qualified_on)
);

CREATE INDEX IF NOT EXISTS nonmetallic_qual_proj_family_idx
  ON nonmetallic_qualification (project_id, material_family, expires_on DESC);

CREATE TABLE IF NOT EXISTS nonmetallic_joint_qc (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id              uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id             uuid NULL REFERENCES contract(id) ON DELETE SET NULL,
  material_family         text NOT NULL CHECK (material_family IN ('GRE_GRP', 'HDPE')),
  joint_id                text NOT NULL,
  attempt_no              int NOT NULL DEFAULT 1 CHECK (attempt_no >= 1),
  line_id                 uuid NULL REFERENCES line(id) ON DELETE SET NULL,
  test_package_id         uuid NULL REFERENCES test_package(id) ON DELETE SET NULL,
  subsystem_id            uuid NULL REFERENCES subsystem(id) ON DELETE SET NULL,
  qualification_id        uuid NULL REFERENCES nonmetallic_qualification(id) ON DELETE SET NULL,
  inspected_on            date NOT NULL,
  -- GRE / GRP (ISO 14692 Part 4)
  ambient_temp_c          numeric(5,1) NULL,
  relative_humidity_pct   numeric(5,1) NULL,
  barcol_hardness         numeric(5,1) NULL,
  barcol_min_required     numeric(5,1) NULL,
  hydro_design_barg       numeric(7,2) NULL,
  hydro_achieved_barg     numeric(7,2) NULL,
  hydro_hold_hours        numeric(5,2) NULL,
  -- HDPE (ASTM F2620 / ISO 21307 / ASTM F3124)
  fusion_kind             text NULL CHECK (fusion_kind IS NULL OR fusion_kind IN ('butt_fusion', 'electrofusion', 'socket_fusion')),
  datalogger_uri          text NULL,
  datalogger_sha256       text NULL,
  double_bead_ok          boolean NULL,
  v_notch_ok              boolean NULL,
  destructive_test_kind   text NULL CHECK (destructive_test_kind IS NULL OR destructive_test_kind IN ('none', 'bend_back', 'guided_side_bend', 'decohesion')),
  destructive_test_result text NULL CHECK (destructive_test_result IS NULL OR destructive_test_result IN ('pass', 'fail')),
  -- Conditional engine inputs & verdict
  profile_data            jsonb NOT NULL DEFAULT '{}'::jsonb,
  verdict                 text NOT NULL CHECK (verdict IN ('pass', 'fail')),
  reasons                 jsonb NOT NULL DEFAULT '[]'::jsonb,
  signed_by               uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, joint_id, attempt_no)
);

CREATE INDEX IF NOT EXISTS nonmetallic_qc_proj_sub_idx
  ON nonmetallic_joint_qc (project_id, subsystem_id, material_family, inspected_on DESC);
CREATE INDEX IF NOT EXISTS nonmetallic_qc_proj_line_idx
  ON nonmetallic_joint_qc (project_id, line_id) WHERE line_id IS NOT NULL;

-- Append-Only DB enforcement on non-metallic inspection records
DROP TRIGGER IF EXISTS nonmetallic_joint_qc_immutable ON nonmetallic_joint_qc;
CREATE TRIGGER nonmetallic_joint_qc_immutable
  BEFORE UPDATE OR DELETE ON nonmetallic_joint_qc
  FOR EACH ROW EXECUTE FUNCTION audit_row_immutable();

-- RLS & Grants (ENABLE + FORCE + RESTRICTIVE contract_isolation)
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['nonmetallic_qualification', 'nonmetallic_joint_qc'] LOOP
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

CREATE OR REPLACE VIEW reporting.v_nonmetallic_qc_summary
  WITH (security_invoker = true) AS
SELECT
  q.project_id,
  q.id,
  q.material_family,
  q.joint_id,
  q.attempt_no,
  q.line_id,
  l.line_no,
  q.test_package_id,
  tp.pack_no,
  q.subsystem_id,
  s.code AS subsystem_code,
  qual.card_no AS operator_card_no,
  qual.person_name AS operator_name,
  q.barcol_hardness,
  q.hydro_achieved_barg,
  q.hydro_hold_hours,
  q.fusion_kind,
  q.datalogger_uri,
  q.double_bead_ok,
  q.v_notch_ok,
  q.destructive_test_kind,
  q.destructive_test_result,
  q.verdict,
  q.inspected_on,
  q.created_at
FROM nonmetallic_joint_qc q
LEFT JOIN line l ON l.id = q.line_id
LEFT JOIN test_package tp ON tp.id = q.test_package_id
LEFT JOIN subsystem s ON s.id = q.subsystem_id
LEFT JOIN nonmetallic_qualification qual ON qual.id = q.qualification_id;

GRANT SELECT ON reporting.v_nonmetallic_qc_summary TO app_rw, app_report;
