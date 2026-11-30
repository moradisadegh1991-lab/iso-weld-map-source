ALTER TABLE workflow ADD COLUMN IF NOT EXISTS contract_id uuid REFERENCES contract(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS workflow_contract_idx ON workflow (project_id, contract_id);
