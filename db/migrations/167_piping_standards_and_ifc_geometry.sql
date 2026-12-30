-- ─────────────────────────────────────────────────────────────────────────
-- 167_piping_standards_and_ifc_geometry.sql (Wave 3 / PR-3.1)
--
-- 1. Parametric Project Piping Standards Profile (IPS + NACE default vs ASME Base)
-- 2. Stable PCF/IDF Repeatability & Geometric Attributes on `weld`
-- 3. 4-Way IFC Pre-Release Checklist Gate (`document_ifc_checklist`)
-- 4. Security-invoker readiness view (`reporting.v_document_ifc_readiness`)
-- ─────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS project_piping_standards (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id                 uuid NOT NULL UNIQUE REFERENCES project(id) ON DELETE CASCADE,
  profile_code               text NOT NULL DEFAULT 'IPS_NACE'
                               CHECK (profile_code IN ('IPS_NACE', 'ASME_BASE', 'CUSTOM')),
  -- IPS-C-PI-350 vs ASME B31.3 §345.2.2 pressure test hold & water quality
  hydro_hold_min             int NOT NULL DEFAULT 60 CHECK (hydro_hold_min >= 10),
  pneumatic_hold_min         int NOT NULL DEFAULT 60 CHECK (pneumatic_hold_min >= 10),
  austenitic_chloride_max_ppm numeric(6,2) NOT NULL DEFAULT 50 CHECK (austenitic_chloride_max_ppm > 0),
  -- IPS vs ASME B31.3 §341.4 NDT percentages
  normal_rt_pct              numeric(5,2) NOT NULL DEFAULT 10 CHECK (normal_rt_pct >= 5 AND normal_rt_pct <= 100),
  category_m_rt_pct          numeric(5,2) NOT NULL DEFAULT 100 CHECK (category_m_rt_pct >= 20 AND category_m_rt_pct <= 100),
  -- IPS-C-PI-240 / B31.3 geometric spacing & fit-up tolerances
  min_weld_spacing_t_factor  numeric(4,2) NOT NULL DEFAULT 4.0 CHECK (min_weld_spacing_t_factor >= 1),
  min_weld_spacing_mm        numeric(6,2) NOT NULL DEFAULT 50.0 CHECK (min_weld_spacing_mm >= 25),
  alloy_weld_spacing_t_factor numeric(4,2) NOT NULL DEFAULT 5.0 CHECK (alloy_weld_spacing_t_factor >= 1),
  alloy_weld_spacing_mm      numeric(6,2) NOT NULL DEFAULT 100.0 CHECK (alloy_weld_spacing_mm >= 50),
  branch_to_girth_min_mm     numeric(6,2) NOT NULL DEFAULT 100.0 CHECK (branch_to_girth_min_mm >= 50),
  longitudinal_seam_min_mm   numeric(6,2) NOT NULL DEFAULT 100.0 CHECK (longitudinal_seam_min_mm >= 50),
  longitudinal_seam_min_deg  numeric(5,2) NOT NULL DEFAULT 30.0 CHECK (longitudinal_seam_min_deg >= 15),
  socket_weld_gap_mm         numeric(4,2) NOT NULL DEFAULT 1.5 CHECK (socket_weld_gap_mm > 0),
  field_trim_allowance_mm    numeric(6,2) NOT NULL DEFAULT 75.0 CHECK (field_trim_allowance_mm >= 50 AND field_trim_allowance_mm <= 150),
  -- NACE MR0175 / IPS-C-PI-240 metallurgical caps
  sour_max_hrc               numeric(5,2) NOT NULL DEFAULT 22.0 CHECK (sour_max_hrc > 0),
  sour_max_hv10              numeric(6,2) NOT NULL DEFAULT 248.0 CHECK (sour_max_hv10 > 0),
  sour_max_hbw               numeric(6,2) NOT NULL DEFAULT 200.0 CHECK (sour_max_hbw > 0),
  sour_strict_hbw            boolean NOT NULL DEFAULT false,
  sour_max_ni_pct            numeric(4,2) NOT NULL DEFAULT 1.0 CHECK (sour_max_ni_pct >= 0),
  ferrite_min_pct            numeric(4,2) NOT NULL DEFAULT 3.0 CHECK (ferrite_min_pct >= 0),
  ferrite_max_pct            numeric(4,2) NOT NULL DEFAULT 10.0 CHECK (ferrite_max_pct >= ferrite_min_pct),
  updated_by                 uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  updated_at                 timestamptz NOT NULL DEFAULT now()
);

-- Stable PCF/IDF repeatability & geometric fit-up attributes on weld
ALTER TABLE weld ADD COLUMN IF NOT EXISTS uci text;
ALTER TABLE weld ADD COLUMN IF NOT EXISTS continuation_ref text;
ALTER TABLE weld ADD COLUMN IF NOT EXISTS socket_gap_mm numeric(5,2);
ALTER TABLE weld ADD COLUMN IF NOT EXISTS seam_rotation_deg numeric(5,2);
ALTER TABLE weld ADD COLUMN IF NOT EXISTS field_trim_mm numeric(6,2);

CREATE INDEX IF NOT EXISTS weld_proj_line_uci_idx
  ON weld (project_id, line_id, uci)
  WHERE uci IS NOT NULL;

CREATE INDEX IF NOT EXISTS weld_proj_cont_ref_idx
  ON weld (project_id, continuation_ref)
  WHERE continuation_ref IS NOT NULL;

-- 4-Way IFC Pre-Release Checklist Gate (P&ID, Line List, IPS-E-PI-221 Class, Stress/GA)
CREATE TABLE IF NOT EXISTS document_ifc_checklist (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id             uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id            uuid NULL REFERENCES contract(id) ON DELETE SET NULL,
  document_id            uuid NOT NULL REFERENCES document(id) ON DELETE CASCADE,
  pid_checked            boolean NOT NULL DEFAULT false,
  pid_ref                text NULL,
  pid_checked_by         uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  pid_checked_at         timestamptz NULL,
  line_list_checked      boolean NOT NULL DEFAULT false,
  line_list_ref          text NULL,
  line_list_checked_by   uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  line_list_checked_at   timestamptz NULL,
  piping_class_checked   boolean NOT NULL DEFAULT false,
  piping_class_ref       text NULL,
  piping_class_checked_by uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  piping_class_checked_at timestamptz NULL,
  stress_ga_checked      boolean NOT NULL DEFAULT false,
  stress_ga_ref          text NULL,
  stress_ga_checked_by   uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  stress_ga_checked_at   timestamptz NULL,
  released_for_shop      boolean NOT NULL DEFAULT false,
  released_by            uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  released_at            timestamptz NULL,
  notes                  text NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, document_id),
  CHECK (
    NOT released_for_shop
    OR (pid_checked AND line_list_checked AND piping_class_checked AND stress_ga_checked)
  )
);

CREATE INDEX IF NOT EXISTS doc_ifc_checklist_proj_rel_idx
  ON document_ifc_checklist (project_id, released_for_shop, updated_at DESC);

-- RLS & Grants (PG16 standard: ENABLE + FORCE + RESTRICTIVE contract_isolation)
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['project_piping_standards', 'document_ifc_checklist'] LOOP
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

  EXECUTE 'DROP POLICY IF EXISTS contract_isolation ON document_ifc_checklist';
  EXECUTE 'CREATE POLICY contract_isolation ON document_ifc_checklist AS RESTRICTIVE
             USING (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id())
             WITH CHECK (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id())';
END $$;

-- Security-invoker reporting view for IFC shop-release readiness
CREATE OR REPLACE VIEW reporting.v_document_ifc_readiness
  WITH (security_invoker = true) AS
SELECT
  d.project_id,
  d.id AS document_id,
  d.doc_no,
  d.revision,
  d.sheet_no,
  d.doc_type,
  COALESCE(c.pid_checked, false) AS pid_checked,
  COALESCE(c.line_list_checked, false) AS line_list_checked,
  COALESCE(c.piping_class_checked, false) AS piping_class_checked,
  COALESCE(c.stress_ga_checked, false) AS stress_ga_checked,
  (COALESCE(c.pid_checked, false)
   AND COALESCE(c.line_list_checked, false)
   AND COALESCE(c.piping_class_checked, false)
   AND COALESCE(c.stress_ga_checked, false)) AS all_four_checked,
  COALESCE(c.released_for_shop, false) AS released_for_shop,
  c.released_at,
  c.updated_at
FROM document d
LEFT JOIN document_ifc_checklist c
  ON c.project_id = d.project_id AND c.document_id = d.id
WHERE d.doc_type = 'isometric';

GRANT SELECT ON reporting.v_document_ifc_readiness TO app_rw, app_report;
