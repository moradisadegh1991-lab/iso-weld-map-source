-- Per-workflow access scoping (tiles, form rules, planning forms, PMS scope)
-- on workflow group assignments, and isolated per-contract additions (stages,
-- review groups, duties, and members) on top of shared (inherited) workflows
-- without mutating the source workflow.

ALTER TABLE group_duty
  ADD COLUMN IF NOT EXISTS tiles text[],
  ADD COLUMN IF NOT EXISTS form_rules jsonb,
  ADD COLUMN IF NOT EXISTS planning_forms jsonb,
  ADD COLUMN IF NOT EXISTS pms_scope uuid[];

ALTER TABLE group_member
  ADD COLUMN IF NOT EXISTS tiles text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS form_rules jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS planning_forms jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS pms_scope uuid[] NOT NULL DEFAULT '{}';

CREATE TABLE shared_workflow_stage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id uuid NOT NULL REFERENCES contract(id) ON DELETE CASCADE,
  stakeholder_id uuid NOT NULL REFERENCES contract_stakeholder(id) ON DELETE CASCADE,
  source_workflow_id uuid NOT NULL,
  seq int NOT NULL CHECK (seq > 0),
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  approver_id uuid REFERENCES app_user(id) ON DELETE SET NULL,
  deputy_id uuid REFERENCES app_user(id) ON DELETE SET NULL,
  approver_duty_id uuid REFERENCES duty(id) ON DELETE SET NULL,
  deputy_duty_id uuid REFERENCES duty(id) ON DELETE SET NULL,
  change_color text CHECK (change_color IS NULL OR change_color ~ '^#[0-9a-fA-F]{6}$'),
  deadline_days int CHECK (deadline_days IS NULL OR deadline_days BETWEEN 1 AND 365),
  deadline_text text CHECK (deadline_text IS NULL OR length(btrim(deadline_text)) BETWEEN 1 AND 200),
  UNIQUE (contract_id, stakeholder_id, source_workflow_id, seq),
  CHECK (deputy_id IS NULL OR approver_id IS NOT NULL),
  CHECK (deputy_id IS NULL OR deputy_id IS DISTINCT FROM approver_id),
  CHECK (approver_id IS NULL OR approver_duty_id IS NULL),
  CHECK (deputy_duty_id IS NULL OR (approver_duty_id IS NOT NULL AND deputy_duty_id <> approver_duty_id)),
  CHECK ((deadline_days IS NULL) = (deadline_text IS NULL))
);

CREATE TABLE shared_workflow_group (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id uuid NOT NULL REFERENCES contract(id) ON DELETE CASCADE,
  stakeholder_id uuid NOT NULL REFERENCES contract_stakeholder(id) ON DELETE CASCADE,
  source_workflow_id uuid NOT NULL,
  source_stage_id uuid,
  local_stage_id uuid REFERENCES shared_workflow_stage(id) ON DELETE CASCADE,
  seq int NOT NULL CHECK (seq > 0),
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  title text,
  description text,
  CHECK ((source_stage_id IS NOT NULL) <> (local_stage_id IS NOT NULL))
);

CREATE UNIQUE INDEX shared_workflow_group_source_uniq
  ON shared_workflow_group (contract_id, stakeholder_id, source_stage_id, name)
  WHERE source_stage_id IS NOT NULL;

CREATE UNIQUE INDEX shared_workflow_group_local_uniq
  ON shared_workflow_group (local_stage_id, name)
  WHERE local_stage_id IS NOT NULL;

CREATE TABLE shared_workflow_group_duty (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id uuid NOT NULL REFERENCES contract(id) ON DELETE CASCADE,
  stakeholder_id uuid NOT NULL REFERENCES contract_stakeholder(id) ON DELETE CASCADE,
  source_workflow_id uuid NOT NULL,
  source_group_id uuid,
  local_group_id uuid REFERENCES shared_workflow_group(id) ON DELETE CASCADE,
  duty_id uuid NOT NULL REFERENCES duty(id) ON DELETE CASCADE,
  permissions text[] NOT NULL CHECK (
    cardinality(permissions) > 0
    AND permissions <@ ARRAY['view','create','add_content','edit','delete_content','delete','sign','return','approve','import','export']::text[]
  ),
  review_days int CHECK (review_days IS NULL OR review_days > 0),
  pages uuid[] NOT NULL DEFAULT '{}',
  scope text[] NOT NULL DEFAULT '{}',
  tiles text[],
  form_rules jsonb,
  planning_forms jsonb,
  pms_scope uuid[],
  CHECK ((source_group_id IS NOT NULL) <> (local_group_id IS NOT NULL))
);

CREATE UNIQUE INDEX shared_workflow_group_duty_source_uniq
  ON shared_workflow_group_duty (contract_id, stakeholder_id, source_group_id, duty_id)
  WHERE source_group_id IS NOT NULL;

CREATE UNIQUE INDEX shared_workflow_group_duty_local_uniq
  ON shared_workflow_group_duty (local_group_id, duty_id)
  WHERE local_group_id IS NOT NULL;

CREATE TABLE shared_workflow_group_member (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id uuid NOT NULL REFERENCES contract(id) ON DELETE CASCADE,
  stakeholder_id uuid NOT NULL REFERENCES contract_stakeholder(id) ON DELETE CASCADE,
  source_workflow_id uuid NOT NULL,
  source_group_id uuid,
  local_group_id uuid REFERENCES shared_workflow_group(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  permissions text[] NOT NULL CHECK (
    cardinality(permissions) > 0
    AND permissions <@ ARRAY['view','create','add_content','edit','edit_after_sign','delete_content','delete','sign','return','approve','import','export']::text[]
  ),
  tiles text[] NOT NULL DEFAULT '{}',
  form_rules jsonb NOT NULL DEFAULT '[]'::jsonb,
  planning_forms jsonb NOT NULL DEFAULT '{}'::jsonb,
  pms_scope uuid[] NOT NULL DEFAULT '{}',
  CHECK ((source_group_id IS NOT NULL) <> (local_group_id IS NOT NULL))
);

CREATE UNIQUE INDEX shared_workflow_group_member_source_uniq
  ON shared_workflow_group_member (contract_id, stakeholder_id, source_group_id, user_id)
  WHERE source_group_id IS NOT NULL;

CREATE UNIQUE INDEX shared_workflow_group_member_local_uniq
  ON shared_workflow_group_member (local_group_id, user_id)
  WHERE local_group_id IS NOT NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['shared_workflow_stage', 'shared_workflow_group', 'shared_workflow_group_duty', 'shared_workflow_group_member'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY project_isolation ON %I USING (project_id = current_project_id()) WITH CHECK (project_id = current_project_id())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_rw', t);
    EXECUTE format('GRANT SELECT ON %I TO app_report', t);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION shared_workflow_group_permissions(
  review_group_id uuid, party_id uuid, base_contract_id uuid, holder_id uuid, decree_no text, picked jsonb
) RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT COALESCE(array_agg(DISTINCT permission), ARRAY[]::text[])
  FROM review_group g JOIN report_stage s ON s.id=g.stage_id
  CROSS JOIN LATERAL (
    SELECT unnest(gm.permissions) AS permission FROM group_member gm
    WHERE gm.group_id=g.id AND gm.user_id=holder_id
      AND jsonb_array_length(gm.form_rules)=0
      AND (picked->'workflows') ? (g.id::text || '/' || holder_id::text)
    UNION ALL
    SELECT p.permission
    FROM group_duty gd JOIN duty d ON d.id=gd.duty_id AND d.active
    JOIN contract_role r ON r.id=d.role_id AND r.stakeholder_id=party_id
    JOIN duty_member dm ON dm.duty_id=d.id AND dm.user_id=holder_id AND dm.active
    JOIN contract_member m ON m.id=dm.appointment_id AND m.decree=decree_no
      AND m.contract_id=base_contract_id AND m.user_id=holder_id
    CROSS JOIN LATERAL unnest(gd.permissions) AS p(permission)
    WHERE gd.group_id=g.id AND appointment_active(m.id)
      AND (NOT dm.temporary OR CURRENT_DATE BETWEEN dm.starts_on AND dm.ends_on)
      AND cardinality(gd.pages)=0 AND cardinality(gd.scope)=0 AND jsonb_array_length(COALESCE(gd.form_rules, d.form_rules))=0
      AND (picked->'roles') ? d.id::text
      AND (picked->'workflows') ? (g.id::text || '/' || d.id::text)
      AND (picked->'workflows') ? (g.id::text || '/' || d.id::text || '/' || holder_id::text)
      AND (dm.permissions IS NULL OR p.permission=ANY(dm.permissions))
  ) grants
  WHERE g.id=review_group_id
    AND (picked->'workflows') ? g.id::text
    AND (picked->'workflows') ? s.id::text
    AND (picked->'workflows') ? s.workflow_id::text
    AND permission = ANY(ARRAY['view','import','export','create','add_content','edit','delete_content','delete','sign','return','approve']);
$$;
