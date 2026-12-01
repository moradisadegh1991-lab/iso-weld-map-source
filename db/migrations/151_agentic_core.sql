-- Agentic AI Core (Phase A): agent policies, execution runs, and Human-in-the-Loop (HITL) proposal queue.
-- Strictly additive, contract-scoped, and isolated per project via RLS.

CREATE TABLE IF NOT EXISTS agent_policy (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id uuid REFERENCES contract(id) ON DELETE CASCADE,
  agent_code text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  autonomy_level text NOT NULL DEFAULT 'L2' CHECK (autonomy_level IN ('L0', 'L1', 'L2', 'L3')),
  use_llm boolean NOT NULL DEFAULT true,
  config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by uuid REFERENCES app_user(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS agent_policy_scope_uq
  ON agent_policy (project_id, COALESCE(contract_id, '00000000-0000-0000-0000-000000000000'::uuid), agent_code);

CREATE TABLE IF NOT EXISTS agent_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id uuid REFERENCES contract(id) ON DELETE CASCADE,
  agent_code text NOT NULL,
  trigger_kind text NOT NULL DEFAULT 'manual',
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed')),
  mode text NOT NULL DEFAULT 'deterministic',
  findings_count int NOT NULL DEFAULT 0,
  proposals_created int NOT NULL DEFAULT 0,
  summary text,
  metrics_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_text text,
  triggered_by uuid REFERENCES app_user(id) ON DELETE SET NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE INDEX IF NOT EXISTS agent_run_ctx_idx
  ON agent_run (project_id, contract_id, started_at DESC);

CREATE TABLE IF NOT EXISTS agent_proposal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id uuid REFERENCES contract(id) ON DELETE CASCADE,
  run_id uuid REFERENCES agent_run(id) ON DELETE SET NULL,
  agent_code text NOT NULL,
  module text NOT NULL,
  fingerprint text NOT NULL,
  severity text NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  autonomy_level text NOT NULL DEFAULT 'L2' CHECK (autonomy_level IN ('L0', 'L1', 'L2', 'L3')),
  title text NOT NULL,
  summary text NOT NULL,
  rationale text,
  evidence_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  action_type text NOT NULL DEFAULT 'advisory_only',
  action_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'executed', 'rejected', 'expired')),
  execution_result jsonb,
  decided_by uuid REFERENCES app_user(id) ON DELETE SET NULL,
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS agent_proposal_ctx_status_idx
  ON agent_proposal (project_id, contract_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS agent_proposal_fingerprint_idx
  ON agent_proposal (project_id, contract_id, agent_code, fingerprint, status);

ALTER TABLE agent_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_policy FORCE ROW LEVEL SECURITY;
CREATE POLICY project_isolation ON agent_policy
  USING (project_id = current_project_id())
  WITH CHECK (project_id = current_project_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_policy TO app_rw;
GRANT SELECT ON agent_policy TO app_report;

ALTER TABLE agent_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_run FORCE ROW LEVEL SECURITY;
CREATE POLICY project_isolation ON agent_run
  USING (project_id = current_project_id())
  WITH CHECK (project_id = current_project_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_run TO app_rw;
GRANT SELECT ON agent_run TO app_report;

ALTER TABLE agent_proposal ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_proposal FORCE ROW LEVEL SECURITY;
CREATE POLICY project_isolation ON agent_proposal
  USING (project_id = current_project_id())
  WITH CHECK (project_id = current_project_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_proposal TO app_rw;
GRANT SELECT ON agent_proposal TO app_report;
