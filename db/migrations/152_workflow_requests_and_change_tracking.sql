-- Workflow request headers, horizontal subform ordering, cover support,
-- per-request notes, and unified change-request tracking across EPS/PMS/WBS/Activities/Planning.

ALTER TABLE workflow
  ADD COLUMN IF NOT EXISTS header_fields jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS subform_order jsonb NOT NULL DEFAULT '["details","stages","pages","headers"]'::jsonb,
  ADD COLUMN IF NOT EXISTS cover_enabled boolean NOT NULL DEFAULT false;

DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'report_file'::regclass
       AND contype = 'c'
       AND (pg_get_constraintdef(oid) LIKE '%kind%' OR pg_get_constraintdef(oid) LIKE '%content_type%')
  LOOP
    EXECUTE format('ALTER TABLE report_file DROP CONSTRAINT IF EXISTS %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE report_file
  ADD CONSTRAINT report_file_kind_check CHECK (kind IN ('photo', 'file', 'cover')),
  ADD CONSTRAINT report_file_image_type_check CHECK (
    kind NOT IN ('photo', 'cover') OR content_type IN ('image/png', 'image/jpeg', 'image/webp')
  );

CREATE TABLE IF NOT EXISTS request_change_log (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id    uuid REFERENCES contract(id) ON DELETE CASCADE,
  report_id      uuid NOT NULL REFERENCES report(id) ON DELETE CASCADE,
  workflow_id    uuid REFERENCES workflow(id) ON DELETE SET NULL,
  form_key       text NOT NULL CHECK (form_key IN ('pms', 'version', 'wbs', 'activity', 'planning', 'progress', 'form')),
  entity_id      uuid NOT NULL,
  pms_id         uuid,
  version_id     uuid,
  parent_id      uuid,
  action         text NOT NULL CHECK (action IN ('create', 'update', 'delete')),
  stage_seq      int NOT NULL DEFAULT 1,
  stage_name     text,
  stage_color    text,
  before_data    jsonb,
  after_data     jsonb,
  changed_fields jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary_value  text,
  comment        text,
  created_by     uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS request_change_log_entity_idx
  ON request_change_log (project_id, form_key, entity_id, created_at DESC);

CREATE INDEX IF NOT EXISTS request_change_log_report_idx
  ON request_change_log (project_id, report_id, form_key, created_at DESC);

CREATE INDEX IF NOT EXISTS request_change_log_pms_idx
  ON request_change_log (project_id, pms_id, created_at DESC);

CREATE TABLE IF NOT EXISTS request_note (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  report_id   uuid NOT NULL REFERENCES report(id) ON DELETE CASCADE,
  stage_seq   int NOT NULL DEFAULT 1,
  body        text NOT NULL CHECK (length(btrim(body)) > 0),
  created_by  uuid REFERENCES app_user(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS request_note_report_idx
  ON request_note (project_id, report_id, created_at DESC);

ALTER TABLE request_change_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE request_change_log FORCE ROW LEVEL SECURITY;
CREATE POLICY project_isolation ON request_change_log
  USING (project_id = current_project_id())
  WITH CHECK (project_id = current_project_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON request_change_log TO app_rw;
GRANT SELECT ON request_change_log TO app_report;

ALTER TABLE request_note ENABLE ROW LEVEL SECURITY;
ALTER TABLE request_note FORCE ROW LEVEL SECURITY;
CREATE POLICY project_isolation ON request_note
  USING (project_id = current_project_id())
  WITH CHECK (project_id = current_project_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON request_note TO app_rw;
GRANT SELECT ON request_note TO app_report;
