-- 176_piping_staging_hitl_and_late2026_defaults.sql
-- Unified Quality-First Piping Architecture:
--   1. Mandatory HITL Supervisory Engineer Staging Gate (`piping_extraction_staging` +
--      Append-Only `piping_staging_edit_audit`) with PG16 ENABLE + FORCE RLS,
--      RESTRICTIVE contract_isolation, immutable triggers, and `security_invoker = true` view.
--   2. Late-2026 AvalAI & Air-Gapped Local vLLM stage model defaults + ICMAP symbol legend URI
--      and optional Dual-Family Consensus toggle on `ai_routing_profile`.

-- ── 1. Extend ai_routing_profile with late-2026 stage defaults ──────────────
ALTER TABLE ai_routing_profile
  ADD COLUMN IF NOT EXISTS avalai_model_stage1 text NOT NULL DEFAULT 'gemini-4-hydrogen',
  ADD COLUMN IF NOT EXISTS avalai_model_stage2 text NOT NULL DEFAULT 'gpt-6.2-sol',
  ADD COLUMN IF NOT EXISTS avalai_model_stage3_escalation text NOT NULL DEFAULT 'claude-opus-5-6',
  ADD COLUMN IF NOT EXISTS symbol_legend_uri text,
  ADD COLUMN IF NOT EXISTS enable_dual_consensus boolean NOT NULL DEFAULT false;

ALTER TABLE ai_routing_profile
  ALTER COLUMN avalai_model_t3 SET DEFAULT 'gpt-6.2-sol',
  ALTER COLUMN avalai_model_t4_secondary SET DEFAULT 'claude-opus-5-6',
  ALTER COLUMN vllm_model_t3 SET DEFAULT 'Qwen/Qwen3-VL-32B-Instruct',
  ALTER COLUMN vllm_model_t4 SET DEFAULT 'Qwen/Qwen3-VL-8B-Instruct',
  ALTER COLUMN request_timeout_sec SET DEFAULT 240;

-- Upgrade ONLY rows still on the old hardcoded pre-overhaul defaults (preserve custom choices)
UPDATE ai_routing_profile
   SET avalai_model_t3 = 'gpt-6.2-sol',
       avalai_model_stage2 = 'gpt-6.2-sol'
 WHERE avalai_model_t3 IN ('gemini-2.5-flash', 'gemini-2.5-pro');

UPDATE ai_routing_profile
   SET avalai_model_t4_secondary = 'claude-opus-5-6',
       avalai_model_stage3_escalation = 'claude-opus-5-6'
 WHERE avalai_model_t4_secondary IN ('gpt-4.1-mini', 'claude-sonnet-4-5');

UPDATE ai_routing_profile
   SET vllm_model_t3 = 'Qwen/Qwen3-VL-32B-Instruct',
       vllm_model_t4 = 'Qwen/Qwen3-VL-8B-Instruct'
 WHERE vllm_model_t3 = 'Qwen/Qwen3-VL-8B-Instruct' AND vllm_model_t4 = 'Qwen/Qwen3-VL-32B-Instruct';

-- ── 2. Mandatory HITL Staging Table (`piping_extraction_staging`) ───────────
CREATE TABLE IF NOT EXISTS piping_extraction_staging (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id             uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id            uuid REFERENCES contract(id) ON DELETE SET NULL,
  document_id            uuid REFERENCES document(id) ON DELETE SET NULL,
  doc_no                 text,
  revision               text,
  sheet_no               text NOT NULL DEFAULT '1/1',
  line_no                text,
  source_track           text NOT NULL DEFAULT 'GROUNDED_AI'
    CHECK (source_track IN ('NATIVE_PCF', 'GROUNDED_AI', 'LOCAL_BALLOON_OCR')),
  status                 text NOT NULL DEFAULT 'STAGING_DRAFT'
    CHECK (status IN ('STAGING_DRAFT', 'IN_REVIEW', 'PROMOTED', 'REJECTED')),
  version                integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  payload                jsonb NOT NULL DEFAULT '{}'::jsonb,
  som_anchors            jsonb NOT NULL DEFAULT '[]'::jsonb,
  reconciliation_report  jsonb NOT NULL DEFAULT '{}'::jsonb,
  irls_report            jsonb NOT NULL DEFAULT '{}'::jsonb,
  extraction_meta        jsonb NOT NULL DEFAULT '{}'::jsonb,
  promoted_run_id        uuid REFERENCES extraction_run(id) ON DELETE SET NULL,
  promoted_by            uuid REFERENCES app_user(id) ON DELETE SET NULL,
  promoted_at            timestamptz,
  attestation_sha256     text,
  attestation_sig        text,
  attestation_code       text,
  created_by             uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_piping_staging_proj_status_upd
  ON piping_extraction_staging (project_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_piping_staging_proj_doc
  ON piping_extraction_staging (project_id, doc_no, sheet_no);
CREATE INDEX IF NOT EXISTS idx_piping_staging_contract
  ON piping_extraction_staging (project_id, contract_id) WHERE contract_id IS NOT NULL;

-- Immutability guard once a staging sheet has been atomically promoted to production DB
CREATE OR REPLACE FUNCTION piping_staging_promoted_immutable() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.status = 'PROMOTED' THEN
    RAISE EXCEPTION 'promoted piping staging record % is immutable and cannot be deleted', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'PROMOTED' THEN
    RAISE EXCEPTION 'promoted piping staging record % is immutable and cannot be modified', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_piping_staging_promoted_immutable ON piping_extraction_staging;
CREATE TRIGGER trg_piping_staging_promoted_immutable
  BEFORE UPDATE OR DELETE ON piping_extraction_staging
  FOR EACH ROW EXECUTE FUNCTION piping_staging_promoted_immutable();

-- ── 3. Append-Only Staging Edit Audit (`piping_staging_edit_audit`) ─────────
CREATE TABLE IF NOT EXISTS piping_staging_edit_audit (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id  uuid REFERENCES contract(id) ON DELETE SET NULL,
  staging_id   uuid NOT NULL REFERENCES piping_extraction_staging(id) ON DELETE CASCADE,
  path         text NOT NULL,
  field        text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('changed', 'added', 'removed', 'override')),
  before_value jsonb,
  after_value  jsonb,
  reason       text,
  edited_by    uuid REFERENCES app_user(id) ON DELETE SET NULL,
  edited_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_piping_staging_edit_audit_staging
  ON piping_staging_edit_audit (project_id, staging_id, edited_at ASC);
CREATE INDEX IF NOT EXISTS idx_piping_staging_edit_audit_contract
  ON piping_staging_edit_audit (project_id, contract_id) WHERE contract_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_piping_staging_edit_audit_immutable ON piping_staging_edit_audit;
CREATE TRIGGER trg_piping_staging_edit_audit_immutable
  BEFORE UPDATE OR DELETE ON piping_staging_edit_audit
  FOR EACH ROW EXECUTE FUNCTION audit_row_immutable();

-- ── 4. PG16 ENABLE + FORCE RLS, RESTRICTIVE contract_isolation & Grants ─────
DO $$
BEGIN
  -- piping_extraction_staging
  ALTER TABLE piping_extraction_staging ENABLE ROW LEVEL SECURITY;
  ALTER TABLE piping_extraction_staging FORCE ROW LEVEL SECURITY;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'piping_extraction_staging' AND policyname = 'project_isolation'
  ) THEN
    CREATE POLICY project_isolation ON piping_extraction_staging
      USING (project_id = current_project_id())
      WITH CHECK (project_id = current_project_id());
  END IF;
  DROP POLICY IF EXISTS contract_isolation ON piping_extraction_staging;
  CREATE POLICY contract_isolation ON piping_extraction_staging AS RESTRICTIVE
    USING (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id())
    WITH CHECK (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id());
  GRANT SELECT, INSERT, UPDATE ON TABLE piping_extraction_staging TO app_rw;
  GRANT SELECT ON TABLE piping_extraction_staging TO app_report;

  -- piping_staging_edit_audit (Append-Only: SELECT + INSERT only for app_rw)
  ALTER TABLE piping_staging_edit_audit ENABLE ROW LEVEL SECURITY;
  ALTER TABLE piping_staging_edit_audit FORCE ROW LEVEL SECURITY;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'piping_staging_edit_audit' AND policyname = 'project_isolation'
  ) THEN
    CREATE POLICY project_isolation ON piping_staging_edit_audit
      USING (project_id = current_project_id())
      WITH CHECK (project_id = current_project_id());
  END IF;
  DROP POLICY IF EXISTS contract_isolation ON piping_staging_edit_audit;
  CREATE POLICY contract_isolation ON piping_staging_edit_audit AS RESTRICTIVE
    USING (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id())
    WITH CHECK (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id());
  REVOKE UPDATE, DELETE, TRUNCATE ON TABLE piping_staging_edit_audit FROM app_rw;
  GRANT SELECT, INSERT ON TABLE piping_staging_edit_audit TO app_rw;
  GRANT SELECT ON TABLE piping_staging_edit_audit TO app_report;
END $$;

-- ── 5. Reporting View (security_invoker = true) ─────────────────────────────
CREATE OR REPLACE VIEW reporting.v_piping_staging_queue
  WITH (security_invoker = true) AS
SELECT
  s.id,
  s.project_id,
  s.contract_id,
  s.document_id,
  s.doc_no,
  s.revision,
  s.sheet_no,
  s.line_no,
  s.source_track,
  s.status,
  s.version,
  COALESCE((s.reconciliation_report->>'allPassed')::boolean, false) AS all_gates_passed,
  COALESCE(jsonb_array_length(s.reconciliation_report->'repairFeedbackLines'), 0)::int AS mismatch_count,
  COALESCE((s.reconciliation_report->'summary'->>'weldCount')::int, 0) AS weld_count,
  COALESCE((s.reconciliation_report->'summary'->>'spoolCount')::int, 0) AS spool_count,
  COALESCE(jsonb_array_length(s.som_anchors), 0)::int AS som_anchor_count,
  (SELECT count(*)::int FROM piping_staging_edit_audit e WHERE e.staging_id = s.id) AS edit_count,
  s.promoted_run_id,
  s.promoted_at,
  s.attestation_code,
  u.display_name AS created_by_name,
  p.display_name AS promoted_by_name,
  s.created_at,
  s.updated_at
FROM piping_extraction_staging s
LEFT JOIN app_user u ON u.id = s.created_by
LEFT JOIN app_user p ON p.id = s.promoted_by;

GRANT SELECT ON reporting.v_piping_staging_queue TO app_rw, app_report;
