-- ─────────────────────────────────────────────────────────────────────────
-- 160_pre_epc_tendering_pq_avl.sql (PR-2.1)
--
-- Pre-EPC & EPC Commercial Chain:
--   - pq_evaluation       (Pre-qualification for Licensors, FEED, EPC, Vendors)
--   - avl_entry           (Approved Vendor List with hard PO gate)
--   - exchange_rate_table (Multi-currency CBE normalization table)
--   - service_tender      (ITB packages for Licensor / FEED / Detail / EPC)
--   - tender_criterion    (Weighted TBE evaluation criteria)
--   - service_bid         (Bidder TBE/CBE evaluation & ranking)
--   - contract_bond       (Bid / Performance / Advance / Retention guarantees)
--   - contract_claim      (EOT / Prolongation / Variation claims)
-- ─────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS pq_evaluation (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id        uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  subject_kind      text NOT NULL CHECK (subject_kind IN ('licensor','feed_designer','epc_contractor','vendor','subcontractor')),
  company_id        uuid NULL REFERENCES company(id) ON DELETE SET NULL,
  vendor_id         uuid NULL REFERENCES vendor(id) ON DELETE SET NULL,
  applicant_name    text NOT NULL,
  discipline_scope  text NULL,
  score_technical   numeric(6,2) NOT NULL DEFAULT 0,
  score_financial   numeric(6,2) NOT NULL DEFAULT 0,
  score_hse         numeric(6,2) NOT NULL DEFAULT 0,
  score_experience  numeric(6,2) NOT NULL DEFAULT 0,
  total_score       numeric(6,2) NOT NULL DEFAULT 0,
  status            text NOT NULL DEFAULT 'draft'
                    CHECK (status IN ('draft','under_review','qualified','conditional','disqualified','expired')),
  valid_until       date NULL,
  notes             text NULL,
  evaluated_by      uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  evaluated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pq_evaluation_proj_idx ON pq_evaluation (project_id, subject_kind, status);

CREATE TABLE IF NOT EXISTS avl_entry (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  vendor_id       uuid NOT NULL REFERENCES vendor(id) ON DELETE CASCADE,
  category_code   text NOT NULL,
  category_title  text NOT NULL,
  status          text NOT NULL DEFAULT 'approved'
                  CHECK (status IN ('approved','conditional','suspended','blacklisted','expired')),
  valid_until     date NULL,
  pq_id           uuid NULL REFERENCES pq_evaluation(id) ON DELETE SET NULL,
  reason          text NULL,
  approved_by     uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, vendor_id, category_code)
);
CREATE INDEX IF NOT EXISTS avl_entry_vendor_idx ON avl_entry (project_id, vendor_id, status);

CREATE TABLE IF NOT EXISTS exchange_rate_table (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  base_currency   text NOT NULL,
  quote_currency  text NOT NULL,
  rate            numeric(18,6) NOT NULL CHECK (rate > 0),
  effective_on    date NOT NULL DEFAULT CURRENT_DATE,
  source          text NULL,
  created_by      uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, base_currency, quote_currency, effective_on)
);

CREATE TABLE IF NOT EXISTS service_tender (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  tender_no           text NOT NULL,
  title               text NOT NULL,
  tender_kind         text NOT NULL CHECK (tender_kind IN ('licensor','feed_designer','detail_engineering','epc_contractor','tpi','subcontract')),
  base_currency       text NOT NULL DEFAULT 'EUR',
  tech_weight_pct     numeric(5,2) NOT NULL DEFAULT 60 CHECK (tech_weight_pct >= 0 AND tech_weight_pct <= 100),
  comm_weight_pct     numeric(5,2) NOT NULL DEFAULT 40 CHECK (comm_weight_pct >= 0 AND comm_weight_pct <= 100),
  min_tech_score      numeric(5,2) NOT NULL DEFAULT 70 CHECK (min_tech_score >= 0 AND min_tech_score <= 100),
  budget_estimate     numeric(18,2) NULL,
  issue_date          date NULL,
  closing_date        date NULL,
  status              text NOT NULL DEFAULT 'draft'
                      CHECK (status IN ('draft','issued','tbe_open','cbe_open','awarded','cancelled')),
  awarded_bid_id      uuid NULL,
  awarded_contract_id uuid NULL REFERENCES contract(id) ON DELETE SET NULL,
  created_by          uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, tender_no)
);

CREATE TABLE IF NOT EXISTS tender_criterion (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  tender_id   uuid NOT NULL REFERENCES service_tender(id) ON DELETE CASCADE,
  code        text NOT NULL,
  title       text NOT NULL,
  weight_pct  numeric(5,2) NOT NULL CHECK (weight_pct > 0 AND weight_pct <= 100),
  max_score   numeric(6,2) NOT NULL DEFAULT 100 CHECK (max_score > 0),
  UNIQUE (tender_id, code)
);

CREATE TABLE IF NOT EXISTS service_bid (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  tender_id           uuid NOT NULL REFERENCES service_tender(id) ON DELETE CASCADE,
  bidder_name         text NOT NULL,
  company_id          uuid NULL REFERENCES company(id) ON DELETE SET NULL,
  vendor_id           uuid NULL REFERENCES vendor(id) ON DELETE SET NULL,
  pq_id               uuid NULL REFERENCES pq_evaluation(id) ON DELETE SET NULL,
  tech_scores         jsonb NOT NULL DEFAULT '{}'::jsonb,
  tech_total_score    numeric(6,2) NULL,
  tech_passed         boolean NULL,
  commercial_currency text NOT NULL DEFAULT 'EUR',
  commercial_amount   numeric(18,2) NOT NULL CHECK (commercial_amount > 0),
  normalized_amount   numeric(18,2) NULL,
  comm_score          numeric(6,2) NULL,
  combined_score      numeric(6,2) NULL,
  rank_no             int NULL,
  status              text NOT NULL DEFAULT 'submitted'
                      CHECK (status IN ('submitted','tech_qualified','tech_disqualified','awarded','rejected')),
  submitted_on        date NOT NULL DEFAULT CURRENT_DATE,
  notes               text NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS service_bid_tender_idx ON service_bid (project_id, tender_id, rank_no);

CREATE TABLE IF NOT EXISTS contract_bond (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id uuid NOT NULL REFERENCES contract(id) ON DELETE CASCADE,
  bond_kind   text NOT NULL CHECK (bond_kind IN ('bid','performance','advance_payment','retention')),
  bond_no     text NOT NULL,
  bank_name   text NOT NULL,
  currency    text NOT NULL,
  amount      numeric(18,2) NOT NULL CHECK (amount > 0),
  issued_on   date NOT NULL,
  expires_on  date NOT NULL,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','extended','released','called','expired')),
  notes       text NULL,
  created_by  uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (contract_id, bond_no)
);

CREATE TABLE IF NOT EXISTS contract_claim (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  contract_id     uuid NOT NULL REFERENCES contract(id) ON DELETE CASCADE,
  claim_no        text NOT NULL,
  claim_kind      text NOT NULL CHECK (claim_kind IN ('eot','prolongation','variation','disruption','force_majeure')),
  title           text NOT NULL,
  claimed_days    int NOT NULL DEFAULT 0,
  claimed_amount  numeric(18,2) NOT NULL DEFAULT 0,
  approved_days   int NOT NULL DEFAULT 0,
  approved_amount numeric(18,2) NOT NULL DEFAULT 0,
  currency        text NOT NULL DEFAULT 'IRR',
  status          text NOT NULL DEFAULT 'submitted'
                  CHECK (status IN ('submitted','under_review','approved','partially_approved','rejected','withdrawn')),
  submitted_on    date NOT NULL DEFAULT CURRENT_DATE,
  decided_on      date NULL,
  decision_note   text NULL,
  created_by      uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  decided_by      uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (contract_id, claim_no)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'pq_evaluation','avl_entry','exchange_rate_table','service_tender',
    'tender_criterion','service_bid','contract_bond','contract_claim'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'project_isolation') THEN
      EXECUTE format(
        'CREATE POLICY project_isolation ON %I USING (project_id = current_project_id()) WITH CHECK (project_id = current_project_id())',
        t
      );
    END IF;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I TO app_rw', t);
    EXECUTE format('GRANT SELECT ON TABLE %I TO app_report', t);
  END LOOP;

  FOREACH t IN ARRAY ARRAY['contract_bond', 'contract_claim'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'contract_isolation') THEN
      EXECUTE format(
        'CREATE POLICY contract_isolation ON %I AS RESTRICTIVE USING (current_contract_id() IS NULL OR contract_id = current_contract_id()) WITH CHECK (current_contract_id() IS NULL OR contract_id = current_contract_id())',
        t
      );
    END IF;
  END LOOP;
END $$;
