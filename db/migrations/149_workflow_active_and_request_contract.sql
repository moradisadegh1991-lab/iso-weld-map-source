-- Phase 02 & 06: Explicit active flag on workflow and contract_id backfill/index on report
-- for fast contract-scoped My Requests and workflow lifecycle management.

ALTER TABLE workflow ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;

UPDATE report r
   SET contract_id = t.form_contract_id
  FROM report_type t
 WHERE r.report_type_id = t.id
   AND r.contract_id IS NULL
   AND t.form_contract_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS report_project_contract_creator_idx
  ON report (project_id, contract_id, created_by, created_at DESC);
