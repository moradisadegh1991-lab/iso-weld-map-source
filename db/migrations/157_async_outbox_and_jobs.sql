-- ─────────────────────────────────────────────────────────────────────────
-- Migration 157: PostgreSQL Transactional Outbox & Async Job Queue (PR-0.3)
--
-- Moves heavy workloads (OCR, PDF/A Dossier, heavy XLSX, CPM/DAG recompute,
-- MatView refreshes, scheduled/event-driven agent sweeps) out of HTTP handlers
-- into durable PostgreSQL tables polled with FOR UPDATE SKIP LOCKED (no Redis).
-- ─────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS domain_outbox (
  id           bigserial PRIMARY KEY,
  project_id   uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id  uuid REFERENCES contract(id) ON DELETE SET NULL,
  event_type   text NOT NULL CHECK (length(btrim(event_type)) > 0),
  entity_type  text NOT NULL CHECK (length(btrim(entity_type)) > 0),
  entity_id    uuid,
  payload      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by   uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  error_text   text
);

CREATE INDEX IF NOT EXISTS domain_outbox_pending_idx
  ON domain_outbox (created_at ASC, id ASC)
  WHERE processed_at IS NULL;

CREATE INDEX IF NOT EXISTS domain_outbox_proj_type_idx
  ON domain_outbox (project_id, event_type, created_at DESC);

CREATE TABLE IF NOT EXISTS job_queue (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id  uuid REFERENCES contract(id) ON DELETE SET NULL,
  kind         text NOT NULL CHECK (kind IN (
    'iso_ocr', 'doc_ocr', 'dossier_pdfa', 'dag_recompute',
    'agent_sweep', 'xlsx_export', 'matview_refresh', 'awp_evaluate'
  )),
  dedupe_key   text,
  priority     integer NOT NULL DEFAULT 50 CHECK (priority BETWEEN 0 AND 100),
  status       text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
  payload      jsonb NOT NULL DEFAULT '{}'::jsonb,
  result       jsonb,
  error_text   text,
  attempts     integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  run_after    timestamptz NOT NULL DEFAULT now(),
  locked_by    text,
  locked_at    timestamptz,
  created_by   uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS job_queue_dedupe_active_idx
  ON job_queue (project_id, kind, dedupe_key)
  WHERE dedupe_key IS NOT NULL AND status IN ('queued', 'running');

CREATE INDEX IF NOT EXISTS job_queue_poll_idx
  ON job_queue (priority DESC, run_after ASC, created_at ASC)
  WHERE status = 'queued';

CREATE INDEX IF NOT EXISTS job_queue_proj_status_idx
  ON job_queue (project_id, status, created_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['domain_outbox', 'job_queue'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS project_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY project_isolation ON %I
         USING (project_id = current_project_id())
         WITH CHECK (project_id = current_project_id())',
      t
    );
    EXECUTE format('DROP POLICY IF EXISTS contract_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY contract_isolation ON %I AS RESTRICTIVE
         USING (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id())
         WITH CHECK (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id())',
      t
    );
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON domain_outbox, job_queue TO app_rw;
GRANT USAGE, SELECT ON SEQUENCE domain_outbox_id_seq TO app_rw;
REVOKE DELETE, TRUNCATE ON domain_outbox FROM app_rw;
GRANT SELECT ON domain_outbox, job_queue TO app_report;
