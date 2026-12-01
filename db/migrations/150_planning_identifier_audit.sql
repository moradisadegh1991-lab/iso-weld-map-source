-- Phase 05: Audit trail for planning activity identifier changes and PMS activity rebindings.

CREATE TABLE IF NOT EXISTS planning_identifier_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id uuid REFERENCES contract(id) ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES eps_version(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES activity_plan(id) ON DELETE CASCADE,
  old_activity_id uuid REFERENCES wbs_activity(id) ON DELETE SET NULL,
  new_activity_id uuid REFERENCES wbs_activity(id) ON DELETE SET NULL,
  old_activity_code text,
  new_activity_code text,
  old_activity_no text,
  new_activity_no text,
  changed_by uuid REFERENCES app_user(id) ON DELETE SET NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS planning_identifier_audit_ctx_idx
  ON planning_identifier_audit (project_id, contract_id, version_id, changed_at DESC);

CREATE INDEX IF NOT EXISTS planning_identifier_audit_plan_idx
  ON planning_identifier_audit (plan_id, changed_at DESC);

ALTER TABLE planning_identifier_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE planning_identifier_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY project_isolation ON planning_identifier_audit
  USING (project_id = current_project_id())
  WITH CHECK (project_id = current_project_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON planning_identifier_audit TO app_rw;
GRANT SELECT ON planning_identifier_audit TO app_report;

-- Allow transactional activity_plan.activity_id rebinding to cascade safely to version-scoped requirements and comments
ALTER TABLE activity_requirement
  DROP CONSTRAINT IF EXISTS activity_requirement_version_id_activity_id_fkey;
ALTER TABLE activity_requirement
  ADD CONSTRAINT activity_requirement_version_id_activity_id_fkey
  FOREIGN KEY (version_id, activity_id) REFERENCES activity_plan (version_id, activity_id)
  ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE activity_comment
  DROP CONSTRAINT IF EXISTS activity_comment_version_id_activity_id_fkey;
ALTER TABLE activity_comment
  ADD CONSTRAINT activity_comment_version_id_activity_id_fkey
  FOREIGN KEY (version_id, activity_id) REFERENCES activity_plan (version_id, activity_id)
  ON UPDATE CASCADE ON DELETE RESTRICT;
