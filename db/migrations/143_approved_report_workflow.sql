CREATE TABLE approved_report_workflow (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL UNIQUE REFERENCES report(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  record jsonb NOT NULL
);
ALTER TABLE approved_report_workflow ENABLE ROW LEVEL SECURITY;
ALTER TABLE approved_report_workflow FORCE ROW LEVEL SECURITY;
CREATE POLICY project_isolation ON approved_report_workflow
  USING (project_id = current_project_id()) WITH CHECK (
    project_id = current_project_id()
    AND EXISTS (SELECT 1 FROM report r WHERE r.id=report_id AND r.project_id=current_project_id())
  );
REVOKE UPDATE, DELETE, TRUNCATE ON approved_report_workflow FROM app_rw;
GRANT SELECT, INSERT ON approved_report_workflow TO app_rw;
GRANT SELECT ON approved_report_workflow TO app_report;
