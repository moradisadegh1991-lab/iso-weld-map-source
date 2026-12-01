-- Phase 01: Direct contract ownership on duties, contract-scoped uniqueness,
-- and isolated local access level extensions on shared (inherited) duties
-- without mutating or duplicating base contract records.

ALTER TABLE duty ADD COLUMN IF NOT EXISTS contract_id uuid REFERENCES contract(id) ON DELETE CASCADE;

UPDATE duty d
   SET contract_id = r.contract_id
  FROM contract_role r
 WHERE d.role_id = r.id
   AND d.contract_id IS NULL;

CREATE INDEX IF NOT EXISTS duty_contract_idx ON duty (project_id, contract_id);

ALTER TABLE duty DROP CONSTRAINT IF EXISTS duty_project_id_name_key;
DROP INDEX IF EXISTS duty_code;

CREATE UNIQUE INDEX duty_project_contract_name_uniq
  ON duty (project_id, COALESCE(contract_id, '00000000-0000-0000-0000-000000000000'::uuid), name);

CREATE UNIQUE INDEX duty_project_contract_code_uniq
  ON duty (project_id, COALESCE(contract_id, '00000000-0000-0000-0000-000000000000'::uuid), code)
  WHERE code IS NOT NULL;

CREATE TABLE shared_duty_access (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id uuid NOT NULL REFERENCES contract(id) ON DELETE CASCADE,
  stakeholder_id uuid NOT NULL REFERENCES contract_stakeholder(id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL REFERENCES structure_subscription(id) ON DELETE CASCADE,
  source_duty_id uuid NOT NULL,
  permissions text[] NOT NULL CHECK (
    cardinality(permissions) > 0
    AND permissions <@ ARRAY['view','create','add_content','edit','delete_content','delete','sign','return','approve','import','export']::text[]
  ),
  tiles text[] NOT NULL DEFAULT '{}',
  form_rules jsonb NOT NULL DEFAULT '[]'::jsonb,
  planning_forms jsonb NOT NULL DEFAULT '{}'::jsonb,
  pms_scope uuid[] NOT NULL DEFAULT '{}',
  updated_by uuid REFERENCES app_user(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (subscription_id, source_duty_id)
);

CREATE INDEX shared_duty_access_contract_idx ON shared_duty_access (project_id, contract_id, source_duty_id);

ALTER TABLE shared_duty_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE shared_duty_access FORCE ROW LEVEL SECURITY;
CREATE POLICY project_isolation ON shared_duty_access
  USING (project_id = current_project_id())
  WITH CHECK (project_id = current_project_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON shared_duty_access TO app_rw;
GRANT SELECT ON shared_duty_access TO app_report;
