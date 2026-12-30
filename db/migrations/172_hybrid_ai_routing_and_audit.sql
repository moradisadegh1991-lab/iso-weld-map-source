-- Migration 172: Wave 4 PR-4.4 — Hybrid 5-Tier AI Routing Profile & Append-Only Extraction Audit
--
-- Supports Iran Dual-Mode Native Routing (AvalAI online + Air-Gapped Local vLLM),
-- title-block redaction enforcement, budget caps, IRLS Cauchy thresholds, and
-- Append-Only token/tier efficiency auditing under PostgreSQL 16 FORCE RLS.

CREATE TABLE IF NOT EXISTS ai_routing_profile (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL UNIQUE REFERENCES project(id) ON DELETE CASCADE,
  routing_mode text NOT NULL DEFAULT 'HYBRID_ONLINE_AVALAI'
    CHECK (routing_mode IN ('HYBRID_ONLINE_AVALAI', 'AIR_GAPPED_VLLM_ONLY')),
  monthly_budget_usd numeric(12,2) NOT NULL DEFAULT 250.00 CHECK (monthly_budget_usd >= 0),
  redact_title_block boolean NOT NULL DEFAULT true,
  irls_cauchy_scale_mm numeric(8,2) NOT NULL DEFAULT 5.00 CHECK (irls_cauchy_scale_mm > 0),
  irls_residual_threshold_mm numeric(8,2) NOT NULL DEFAULT 5.00 CHECK (irls_residual_threshold_mm > 0),
  use_flex_tier boolean NOT NULL DEFAULT true,
  circuit_breaker_threshold integer NOT NULL DEFAULT 3 CHECK (circuit_breaker_threshold BETWEEN 1 AND 20),
  avalai_model_t3 text NOT NULL DEFAULT 'gemini-2.5-flash',
  avalai_model_t4_secondary text NOT NULL DEFAULT 'gpt-4.1-mini',
  vllm_model_t3 text NOT NULL DEFAULT 'Qwen/Qwen3-VL-8B-Instruct',
  vllm_model_t4 text NOT NULL DEFAULT 'Qwen/Qwen3-VL-32B-Instruct',
  updated_by uuid REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai_extraction_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id uuid REFERENCES contract(id) ON DELETE SET NULL,
  document_id uuid REFERENCES document(id) ON DELETE SET NULL,
  tier text NOT NULL CHECK (tier IN ('T0', 'T1', 'T2', 'T3', 'T4', 'T5')),
  provider text NOT NULL,
  model text,
  roi_count integer NOT NULL DEFAULT 0 CHECK (roi_count >= 0),
  title_block_redacted boolean NOT NULL DEFAULT false,
  redacted_sha256 text,
  input_tokens integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cached_tokens integer NOT NULL DEFAULT 0 CHECK (cached_tokens >= 0),
  estimated_cost_usd numeric(12,6) NOT NULL DEFAULT 0 CHECK (estimated_cost_usd >= 0),
  failover_reason text,
  status text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'failover', 'hitl_queued', 'error')),
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_extraction_audit_proj_created
  ON ai_extraction_audit (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_extraction_audit_proj_tier
  ON ai_extraction_audit (project_id, tier);
CREATE INDEX IF NOT EXISTS idx_ai_extraction_audit_contract
  ON ai_extraction_audit (project_id, contract_id) WHERE contract_id IS NOT NULL;

-- Append-Only legal & billing immutability on ai_extraction_audit
DROP TRIGGER IF EXISTS trg_ai_extraction_audit_immutable ON ai_extraction_audit;
CREATE TRIGGER trg_ai_extraction_audit_immutable
  BEFORE UPDATE OR DELETE ON ai_extraction_audit
  FOR EACH ROW EXECUTE FUNCTION audit_row_immutable();

-- Row Level Security (ENABLE + FORCE) & least-privilege grants
DO $$
BEGIN
  -- ai_routing_profile: project-scoped
  ALTER TABLE ai_routing_profile ENABLE ROW LEVEL SECURITY;
  ALTER TABLE ai_routing_profile FORCE ROW LEVEL SECURITY;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ai_routing_profile' AND policyname = 'project_isolation'
  ) THEN
    CREATE POLICY project_isolation ON ai_routing_profile
      USING (project_id = current_project_id())
      WITH CHECK (project_id = current_project_id());
  END IF;
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ai_routing_profile TO app_rw;
  GRANT SELECT ON TABLE ai_routing_profile TO app_report;

  -- ai_extraction_audit: project-scoped + RESTRICTIVE contract_isolation + Append-Only (SELECT/INSERT only)
  ALTER TABLE ai_extraction_audit ENABLE ROW LEVEL SECURITY;
  ALTER TABLE ai_extraction_audit FORCE ROW LEVEL SECURITY;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ai_extraction_audit' AND policyname = 'project_isolation'
  ) THEN
    CREATE POLICY project_isolation ON ai_extraction_audit
      USING (project_id = current_project_id())
      WITH CHECK (project_id = current_project_id());
  END IF;
  DROP POLICY IF EXISTS contract_isolation ON ai_extraction_audit;
  CREATE POLICY contract_isolation ON ai_extraction_audit AS RESTRICTIVE
    USING (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id())
    WITH CHECK (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id());
  REVOKE UPDATE, DELETE, TRUNCATE ON TABLE ai_extraction_audit FROM app_rw;
  GRANT SELECT, INSERT ON TABLE ai_extraction_audit TO app_rw;
  GRANT SELECT ON TABLE ai_extraction_audit TO app_report;
END $$;

CREATE OR REPLACE VIEW reporting.v_ai_extraction_efficiency
  WITH (security_invoker = true) AS
SELECT
  a.project_id,
  a.tier,
  a.provider,
  COUNT(*)::int AS run_count,
  COALESCE(SUM(a.roi_count), 0)::int AS total_rois,
  COALESCE(SUM(a.input_tokens), 0)::bigint AS total_input_tokens,
  COALESCE(SUM(a.output_tokens), 0)::bigint AS total_output_tokens,
  COALESCE(SUM(a.cached_tokens), 0)::bigint AS total_cached_tokens,
  COALESCE(SUM(a.estimated_cost_usd), 0)::numeric(12,6) AS total_cost_usd,
  COUNT(*) FILTER (WHERE a.status = 'failover')::int AS failover_count,
  COUNT(*) FILTER (WHERE a.status = 'hitl_queued')::int AS hitl_count,
  COUNT(*) FILTER (WHERE a.title_block_redacted)::int AS redacted_count
FROM ai_extraction_audit a
GROUP BY a.project_id, a.tier, a.provider;

GRANT SELECT ON reporting.v_ai_extraction_efficiency TO app_rw, app_report;
