-- ─────────────────────────────────────────────────────────────────────────
-- Migration 155: Security, RLS, Contract Isolation & Audit Immutability (PR-0.1)
--
-- Fixes concrete security/integrity defects found in the platform forensic audit:
--   1. Permanently omitted FORCE ROW LEVEL SECURITY on revision_carry_op/map (106).
--   2. Missing SET search_path on SECURITY DEFINER function company_renamed() (076).
--   3. Database-level contract isolation via app.contract_id RESTRICTIVE RLS policies.
--   4. Append-only audit hardening (triggers + REVOKE) on extraction_edit,
--      planning_identifier_audit, and REVOKE DELETE on bom_allocation.
-- ─────────────────────────────────────────────────────────────────────────

-- 1. Enforce RLS even for table owners on revision carry-forward tables (106)
ALTER TABLE revision_carry_op FORCE ROW LEVEL SECURITY;
ALTER TABLE revision_carry_map FORCE ROW LEVEL SECURITY;

-- 2. Lock search_path on the sole SECURITY DEFINER trigger function (076)
ALTER FUNCTION company_renamed() SET search_path = public, pg_temp;

-- 3. Contract-level RLS session variable & RESTRICTIVE policies
CREATE OR REPLACE FUNCTION current_contract_id() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.contract_id', true), '')::uuid
$$;

GRANT EXECUTE ON FUNCTION current_contract_id() TO app_rw, app_report;

-- Contract root table (keyed by id)
DROP POLICY IF EXISTS contract_isolation ON contract;
CREATE POLICY contract_isolation ON contract AS RESTRICTIVE
  USING (current_contract_id() IS NULL OR id = current_contract_id())
  WITH CHECK (current_contract_id() IS NULL OR id = current_contract_id());

-- Strictly contract-owned tables (non-null contract_id)
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'contract_line',
    'pay_statement',
    'contract_payment',
    'contract_currency',
    'contract_stakeholder',
    'contract_amendment',
    'contract_category',
    'eps_pms'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS contract_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY contract_isolation ON %I AS RESTRICTIVE
         USING (current_contract_id() IS NULL OR contract_id = current_contract_id())
         WITH CHECK (current_contract_id() IS NULL OR contract_id = current_contract_id())',
      t
    );
  END LOOP;
END $$;

-- Hybrid project/contract tables (nullable contract_id: project-wide rows remain readable,
-- other contracts' rows are blocked whenever app.contract_id is bound)
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'agent_policy',
    'agent_run',
    'agent_proposal',
    'report'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS contract_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY contract_isolation ON %I AS RESTRICTIVE
         USING (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id())
         WITH CHECK (current_contract_id() IS NULL OR contract_id IS NULL OR contract_id = current_contract_id())',
      t
    );
  END LOOP;
END $$;

-- 4. Append-only audit immutability hardening
CREATE OR REPLACE FUNCTION audit_row_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only and cannot be mutated or deleted', TG_TABLE_NAME
    USING ERRCODE = '42501';
END $$;

DROP TRIGGER IF EXISTS extraction_edit_no_mutation ON extraction_edit;
CREATE TRIGGER extraction_edit_no_mutation
  BEFORE UPDATE OR DELETE ON extraction_edit
  FOR EACH ROW EXECUTE FUNCTION audit_row_immutable();

DROP TRIGGER IF EXISTS planning_identifier_audit_no_mutation ON planning_identifier_audit;
CREATE TRIGGER planning_identifier_audit_no_mutation
  BEFORE UPDATE OR DELETE ON planning_identifier_audit
  FOR EACH ROW EXECUTE FUNCTION audit_row_immutable();

REVOKE UPDATE, DELETE, TRUNCATE ON extraction_edit, planning_identifier_audit FROM app_rw;
REVOKE DELETE, TRUNCATE ON bom_allocation FROM app_rw;
