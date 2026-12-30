-- Migration 173: Wave 4 PR-4.6 — Project Piping, AI Dual-Router, OCR & 3D Settings Center
--
-- Extends `ai_routing_profile` with AES-256-GCM encrypted API key slots (never plaintext),
-- SSRF-validated endpoint URLs, redaction geometry, OCR/IRLS thresholds, spool transport envelope,
-- and WebGPU/LOD 3D preferences — plus Append-Only `project_ai_settings_audit` under PG16 FORCE RLS.

-- 1. Expand routing_mode check constraint to include NO_MODEL_LOCAL_ONLY
DO $$
DECLARE
  con_name text;
BEGIN
  SELECT conname INTO con_name
    FROM pg_constraint
   WHERE conrelid = 'ai_routing_profile'::regclass
     AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%routing_mode%';
  IF con_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE ai_routing_profile DROP CONSTRAINT %I', con_name);
  END IF;
END $$;

ALTER TABLE ai_routing_profile
  ADD CONSTRAINT ai_routing_profile_routing_mode_check
  CHECK (routing_mode IN ('HYBRID_ONLINE_AVALAI', 'AIR_GAPPED_VLLM_ONLY', 'NO_MODEL_LOCAL_ONLY'));

-- 2. Add encrypted endpoint secrets, redaction bounds, OCR/IRLS, spool envelope & 3D settings
ALTER TABLE ai_routing_profile
  ADD COLUMN IF NOT EXISTS avalai_base_url text NOT NULL DEFAULT 'https://api.avalai.ir/v1',
  ADD COLUMN IF NOT EXISTS avalai_api_key_enc text,
  ADD COLUMN IF NOT EXISTS avalai_api_key_hint text,
  ADD COLUMN IF NOT EXISTS vllm_base_url text,
  ADD COLUMN IF NOT EXISTS vllm_api_key_enc text,
  ADD COLUMN IF NOT EXISTS vllm_api_key_hint text,
  ADD COLUMN IF NOT EXISTS reasoning_effort text NOT NULL DEFAULT 'low'
    CHECK (reasoning_effort IN ('none', 'low')),
  ADD COLUMN IF NOT EXISTS circuit_cooldown_sec integer NOT NULL DEFAULT 300
    CHECK (circuit_cooldown_sec BETWEEN 10 AND 86400),
  ADD COLUMN IF NOT EXISTS title_block_width_pct numeric(5,2) NOT NULL DEFAULT 28.00
    CHECK (title_block_width_pct BETWEEN 5 AND 60),
  ADD COLUMN IF NOT EXISTS title_block_height_pct numeric(5,2) NOT NULL DEFAULT 22.00
    CHECK (title_block_height_pct BETWEEN 5 AND 60),
  ADD COLUMN IF NOT EXISTS ocr_engine_mode text NOT NULL DEFAULT 'rapidocr_onnx'
    CHECK (ocr_engine_mode IN ('rapidocr_onnx', 'tesseract_legacy', 'off')),
  ADD COLUMN IF NOT EXISTS enable_vector_first boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS enable_shx_clustering boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS ocr_bypass_confidence numeric(4,2) NOT NULL DEFAULT 0.88
    CHECK (ocr_bypass_confidence BETWEEN 0.50 AND 0.99),
  ADD COLUMN IF NOT EXISTS max_t3_rois integer NOT NULL DEFAULT 3
    CHECK (max_t3_rois BETWEEN 1 AND 10),
  ADD COLUMN IF NOT EXISTS max_repair_cycles_same_spot integer NOT NULL DEFAULT 2
    CHECK (max_repair_cycles_same_spot BETWEEN 1 AND 5),
  ADD COLUMN IF NOT EXISTS spool_envelope_length_m numeric(6,2) NOT NULL DEFAULT 12.00
    CHECK (spool_envelope_length_m > 0),
  ADD COLUMN IF NOT EXISTS spool_envelope_width_m numeric(6,2) NOT NULL DEFAULT 2.40
    CHECK (spool_envelope_width_m > 0),
  ADD COLUMN IF NOT EXISTS spool_envelope_height_m numeric(6,2) NOT NULL DEFAULT 2.40
    CHECK (spool_envelope_height_m > 0),
  ADD COLUMN IF NOT EXISTS renderer_mode text NOT NULL DEFAULT 'auto_webgpu'
    CHECK (renderer_mode IN ('auto_webgpu', 'force_webgl2')),
  ADD COLUMN IF NOT EXISTS renderer_max_dpr numeric(3,1) NOT NULL DEFAULT 2.0
    CHECK (renderer_max_dpr BETWEEN 1.0 AND 3.0),
  ADD COLUMN IF NOT EXISTS lod_near_m numeric(6,1) NOT NULL DEFAULT 12.0
    CHECK (lod_near_m > 0),
  ADD COLUMN IF NOT EXISTS lod_far_m numeric(6,1) NOT NULL DEFAULT 35.0
    CHECK (lod_far_m > 0),
  ADD COLUMN IF NOT EXISTS default_export_format text NOT NULL DEFAULT 'pcf'
    CHECK (default_export_format IN ('pcf', 'glb', 'ifc43')),
  ADD COLUMN IF NOT EXISTS default_color_mode text NOT NULL DEFAULT 'spool'
    CHECK (default_color_mode IN ('spool', 'ndt', 'hold', 'testpack'));

-- 3. Append-Only audit trail for settings changes (records field names only, NEVER secret values!)
CREATE TABLE IF NOT EXISTS project_ai_settings_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id uuid REFERENCES contract(id) ON DELETE SET NULL,
  action text NOT NULL DEFAULT 'updated'
    CHECK (action IN ('updated', 'secret_rotated', 'secret_cleared', 'breaker_reset', 'diagnostics_run')),
  changed_fields text[] NOT NULL DEFAULT '{}'::text[],
  summary text,
  changed_by uuid REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_project_ai_settings_audit_proj_created
  ON project_ai_settings_audit (project_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_project_ai_settings_audit_immutable ON project_ai_settings_audit;
CREATE TRIGGER trg_project_ai_settings_audit_immutable
  BEFORE UPDATE OR DELETE ON project_ai_settings_audit
  FOR EACH ROW EXECUTE FUNCTION audit_row_immutable();

DO $$
BEGIN
  ALTER TABLE project_ai_settings_audit ENABLE ROW LEVEL SECURITY;
  ALTER TABLE project_ai_settings_audit FORCE ROW LEVEL SECURITY;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'project_ai_settings_audit' AND policyname = 'project_isolation'
  ) THEN
    CREATE POLICY project_isolation ON project_ai_settings_audit
      USING (project_id = current_project_id())
      WITH CHECK (project_id = current_project_id());
  END IF;
  DROP POLICY IF EXISTS contract_isolation ON project_ai_settings_audit;
  CREATE POLICY contract_isolation ON project_ai_settings_audit AS RESTRICTIVE
    USING (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id())
    WITH CHECK (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id());
  REVOKE UPDATE, DELETE, TRUNCATE ON TABLE project_ai_settings_audit FROM app_rw;
  GRANT SELECT, INSERT ON TABLE project_ai_settings_audit TO app_rw;
  GRANT SELECT ON TABLE project_ai_settings_audit TO app_report;
END $$;

CREATE OR REPLACE VIEW reporting.v_project_ai_settings_audit
  WITH (security_invoker = true) AS
SELECT
  a.id,
  a.project_id,
  a.contract_id,
  a.action,
  a.changed_fields,
  a.summary,
  a.changed_by,
  u.display_name AS changed_by_name,
  a.created_at
FROM project_ai_settings_audit a
LEFT JOIN app_user u ON u.id = a.changed_by;

GRANT SELECT ON reporting.v_project_ai_settings_audit TO app_rw, app_report;
