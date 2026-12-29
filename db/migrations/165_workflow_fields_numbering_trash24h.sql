-- ─────────────────────────────────────────────────────────────────────────
-- 165_workflow_fields_numbering_trash24h.sql
--
-- Supports the 20-item Workflow / Forms / Numbering / Request Recovery spec:
--   1. Workflow document metadata (doc_no, revision_no, revision_date, requester_name)
--   2. Hierarchical Form Codes & Auto-Numbering tree (parent_id, title, description, version, seq)
--   3. 24-hour Request Recovery table for both cancelled and hard-deleted requests
-- ─────────────────────────────────────────────────────────────────────────

ALTER TABLE workflow
  ADD COLUMN IF NOT EXISTS doc_no         text NULL,
  ADD COLUMN IF NOT EXISTS revision_no    text NULL,
  ADD COLUMN IF NOT EXISTS revision_date  date NULL,
  ADD COLUMN IF NOT EXISTS requester_name text NULL;

-- Expand form_code to support hierarchical tree nodes, descriptions, versions, and custom codes
ALTER TABLE form_code
  ADD COLUMN IF NOT EXISTS id          uuid DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS parent_id   uuid NULL,
  ADD COLUMN IF NOT EXISTS title       text NULL,
  ADD COLUMN IF NOT EXISTS description text NULL,
  ADD COLUMN IF NOT EXISTS version     text NULL,
  ADD COLUMN IF NOT EXISTS seq         int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_custom   boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS created_by  uuid NULL REFERENCES app_user(id) ON DELETE SET NULL;

UPDATE form_code SET id = gen_random_uuid() WHERE id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS form_code_id_uidx ON form_code (id);
CREATE INDEX IF NOT EXISTS form_code_parent_idx ON form_code (project_id, parent_id);

-- Allow `numbering` form_key in request_change_log for Form Codes & Auto-Numbering history
ALTER TABLE request_change_log DROP CONSTRAINT IF EXISTS request_change_log_form_key_check;
ALTER TABLE request_change_log ADD CONSTRAINT request_change_log_form_key_check
  CHECK (form_key IN ('pms', 'version', 'wbs', 'activity', 'planning', 'progress', 'numbering', 'form'));

-- 24-hour recovery store for cancelled and hard-deleted workflow requests
CREATE TABLE IF NOT EXISTS report_recovery (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id    uuid NULL REFERENCES contract(id) ON DELETE SET NULL,
  report_id      uuid NOT NULL,
  report_type_id uuid NOT NULL,
  workflow_id    uuid NULL,
  report_no      text NOT NULL,
  title          text NULL,
  delete_mode    text NOT NULL CHECK (delete_mode IN ('cancelled', 'hard_deleted')),
  reason         text NULL,
  snapshot_json  jsonb NOT NULL DEFAULT '{}'::jsonb,
  deleted_by     uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  deleted_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  restored_at    timestamptz NULL,
  restored_by    uuid NULL REFERENCES app_user(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS report_recovery_active_idx ON report_recovery (project_id, expires_at DESC) WHERE restored_at IS NULL;

ALTER TABLE report_recovery ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_recovery FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'report_recovery' AND policyname = 'project_isolation') THEN
    CREATE POLICY project_isolation ON report_recovery
      USING (project_id = current_project_id())
      WITH CHECK (project_id = current_project_id());
  END IF;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE report_recovery TO app_rw;
GRANT SELECT ON TABLE report_recovery TO app_report;
