-- ─────────────────────────────────────────────────────────────────────────
-- Migration 166: Contract RESTRICTIVE RLS on Recovery/Change Logs &
-- Megaproject 500k-Weld / Outbox / Job-Queue Composite Indexes (PR-0.4)
--
-- Idempotent and additive — preserves migrations 001..165 untouched.
-- ─────────────────────────────────────────────────────────────────────────

-- 1. Enforce RESTRICTIVE multi-contract isolation on report_recovery (165)
--    and request_change_log (152) so concurrent contractor sessions cannot
--    view or mutate another contract's recovery records or change logs.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['report_recovery', 'request_change_log'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS contract_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY contract_isolation ON %I AS RESTRICTIVE
         USING (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id())
         WITH CHECK (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id())',
      t
    );
  END LOOP;
END $$;

-- 2. Megaproject scale composite & partial indexes (500k welds, 40k isos, 50k tags)
CREATE INDEX IF NOT EXISTS weld_proj_line_uid_idx
  ON weld (project_id, line_id, weld_uid);

CREATE INDEX IF NOT EXISTS weld_exec_proj_heat_a_idx
  ON weld_execution (project_id, heat_no_a)
  WHERE heat_no_a IS NOT NULL;

CREATE INDEX IF NOT EXISTS weld_exec_proj_heat_b_idx
  ON weld_execution (project_id, heat_no_b)
  WHERE heat_no_b IS NOT NULL;

CREATE INDEX IF NOT EXISTS weld_exec_proj_cons_heat_idx
  ON weld_execution (project_id, consumable_heat_no)
  WHERE consumable_heat_no IS NOT NULL;

CREATE INDEX IF NOT EXISTS ndt_proj_method_result_at_idx
  ON ndt_record (project_id, method, result, inspected_at DESC);

CREATE INDEX IF NOT EXISTS workflow_event_proj_entity_at_idx
  ON workflow_event (project_id, entity_type, entity_id, at DESC);

CREATE INDEX IF NOT EXISTS request_change_log_proj_form_ent_idx
  ON request_change_log (project_id, form_key, entity_id, created_at DESC);

CREATE INDEX IF NOT EXISTS report_recovery_proj_contract_exp_idx
  ON report_recovery (project_id, contract_id, expires_at DESC)
  WHERE restored_at IS NULL;

-- 3. Durable PostgreSQL Outbox & Async Job Queue worker-polling indexes
CREATE INDEX IF NOT EXISTS domain_outbox_proj_pending_idx
  ON domain_outbox (project_id, created_at ASC, id ASC)
  WHERE processed_at IS NULL;

CREATE INDEX IF NOT EXISTS job_queue_claim_prio_idx
  ON job_queue (priority DESC, run_after ASC, id)
  WHERE status = 'queued';

CREATE INDEX IF NOT EXISTS job_queue_proj_kind_status_idx
  ON job_queue (project_id, kind, status, created_at DESC);

-- 4. Statement-level append-only guards on FORCE-RLS immutable tables so
--    even table-owner UPDATE/DELETE outside project scope raises immediately.
DROP TRIGGER IF EXISTS material_override_no_update_stmt ON material_override;
CREATE TRIGGER material_override_no_update_stmt
  BEFORE UPDATE ON material_override
  FOR EACH STATEMENT EXECUTE FUNCTION audit_row_immutable();

DROP TRIGGER IF EXISTS web_spool_operation_immutable_stmt ON web_spool_operation;
CREATE TRIGGER web_spool_operation_immutable_stmt
  BEFORE UPDATE OR DELETE ON web_spool_operation
  FOR EACH STATEMENT EXECUTE FUNCTION audit_row_immutable();
