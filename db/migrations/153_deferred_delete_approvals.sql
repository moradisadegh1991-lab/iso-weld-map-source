-- Track unanimous multi-stage final approver confirmations for row deletion requests.
-- A requested row deletion stays staged until approved by the final approver of every
-- stage and executed upon final approval of the workflow's last stage.

ALTER TABLE request_change_log
  ADD COLUMN IF NOT EXISTS delete_status text CHECK (delete_status IS NULL OR delete_status IN ('pending', 'approved', 'rejected', 'executed')),
  ADD COLUMN IF NOT EXISTS delete_payload jsonb,
  ADD COLUMN IF NOT EXISTS delete_approvals jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS executed_at timestamptz,
  ADD COLUMN IF NOT EXISTS executed_by uuid REFERENCES app_user(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS request_change_log_pending_del_idx
  ON request_change_log (project_id, report_id, delete_status)
  WHERE action = 'delete';
