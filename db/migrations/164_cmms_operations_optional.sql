-- ─────────────────────────────────────────────────────────────────────────
-- 164_cmms_operations_optional.sql (PR-3.3)
--
-- Handover to Operations & Optional O&M / CMMS Execution Layer:
--   - cmms_work_order      (PM / Corrective / Inspection work orders + SPIR spare draw)
--   - cmms_failure_report  (ISO 14224 failure mode / mechanism / cause & downtime)
--   - turnaround_event     (TAR / Shutdown linked to AWP CWA)
--   - rbi_assessment       (API 580/581 Risk-Based Inspection PoF/CoF matrix)
--   - cmms_sync_log        (SAP PM / IBM Maximo external connector audit log)
-- ─────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS cmms_work_order (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  wo_no          text NOT NULL,
  tag_id         uuid NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
  pm_task_id     uuid NULL REFERENCES pm_task(id) ON DELETE SET NULL,
  wo_kind        text NOT NULL DEFAULT 'preventive' CHECK (wo_kind IN ('preventive','corrective','inspection','turnaround')),
  priority       text NOT NULL DEFAULT 'medium' CHECK (priority IN ('emergency','high','medium','low')),
  title          text NOT NULL,
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open','planned','in_progress','completed','closed','cancelled')),
  planned_start  date NULL,
  completed_at   timestamptz NULL,
  spare_item_id  uuid NULL REFERENCES material_item(id) ON DELETE SET NULL,
  spare_qty      numeric(12,3) NULL,
  notes          text NULL,
  created_by     uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, wo_no)
);
CREATE INDEX IF NOT EXISTS cmms_wo_tag_idx ON cmms_work_order (project_id, tag_id, status);

CREATE TABLE IF NOT EXISTS cmms_failure_report (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id             uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  work_order_id          uuid NULL REFERENCES cmms_work_order(id) ON DELETE SET NULL,
  tag_id                 uuid NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
  failure_mode_code      text NOT NULL,
  failure_mechanism_code text NULL,
  failure_cause_code     text NULL,
  downtime_hours         numeric(10,2) NOT NULL DEFAULT 0 CHECK (downtime_hours >= 0),
  occurred_on            date NOT NULL,
  root_cause             text NULL,
  recorded_by            uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at             timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS turnaround_event (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  tar_code   text NOT NULL,
  title      text NOT NULL,
  start_on   date NOT NULL,
  end_on     date NOT NULL,
  cwa_id     uuid NULL REFERENCES cwa(id) ON DELETE SET NULL,
  status     text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','frozen','executing','completed','cancelled')),
  created_by uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, tar_code),
  CHECK (end_on >= start_on)
);

CREATE TABLE IF NOT EXISTS rbi_assessment (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id         uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  tag_id             uuid NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
  pof_score          smallint NOT NULL CHECK (pof_score BETWEEN 1 AND 5),
  cof_score          smallint NOT NULL CHECK (cof_score BETWEEN 1 AND 5),
  risk_level         text NOT NULL CHECK (risk_level IN ('low','medium','medium_high','high')),
  next_inspection_on date NOT NULL,
  basis              text NULL,
  assessed_by        uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  assessed_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rbi_tag_idx ON rbi_assessment (project_id, tag_id, assessed_at DESC);

CREATE TABLE IF NOT EXISTS cmms_sync_log (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  target_system  text NOT NULL CHECK (target_system IN ('sap_pm','ibm_maximo','cfihos_webhook')),
  entity_type    text NOT NULL,
  entity_id      uuid NULL,
  payload_sha256 char(64) NOT NULL,
  status         text NOT NULL CHECK (status IN ('dry_run','sent','failed')),
  response_code  int NULL,
  detail         jsonb NOT NULL DEFAULT '{}'::jsonb,
  synced_at      timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'cmms_work_order','cmms_failure_report','turnaround_event','rbi_assessment','cmms_sync_log'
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
END $$;
