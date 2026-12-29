-- ─────────────────────────────────────────────────────────────────────────
-- 162_expediting_tpi_and_preservation.sql (PR-2.4)
--
--   - po_milestone         (Expediting milestones: KOM/RawMat/Fab/Coat/FAT/ExWorks/BL/Customs)
--   - preservation_plan    (Periodic equipment preservation schedule until RFSU)
--   - preservation_record  (Logged preservation checks; overdue plans block MC/RFC)
--   - loto_certificate     (Lock-Out / Tag-Out isolation certificate gating e-PTW)
--   - loto_point           (Individual lock/blind points on a LOTO certificate)
--   - tie_in_package       (Tie-in package & shutdown window linked to LOTO)
-- ─────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS po_milestone (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  po_id          uuid NOT NULL REFERENCES purchase_order(id) ON DELETE CASCADE,
  po_line_id     uuid NULL REFERENCES po_line(id) ON DELETE CASCADE,
  milestone_code text NOT NULL CHECK (milestone_code IN ('KOM','RAW_MAT','FAB','COAT','FAT','EX_WORKS','BL','CUSTOMS','SITE')),
  title          text NOT NULL,
  weight_pct     numeric(5,2) NOT NULL DEFAULT 0,
  planned_on     date NULL,
  forecast_on    date NULL,
  actual_on      date NULL,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','in_progress','done','delayed','waived')),
  note           text NULL,
  updated_by     uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (po_id, milestone_code)
);

CREATE TABLE IF NOT EXISTS preservation_plan (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  tag_id        uuid NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
  subsystem_id  uuid NULL REFERENCES subsystem(id) ON DELETE SET NULL,
  activity_code text NOT NULL,
  title         text NOT NULL,
  interval_days int NOT NULL CHECK (interval_days > 0 AND interval_days <= 365),
  next_due_on   date NOT NULL,
  active        boolean NOT NULL DEFAULT true,
  created_by    uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, tag_id, activity_code)
);
CREATE INDEX IF NOT EXISTS preservation_due_idx ON preservation_plan (project_id, subsystem_id, next_due_on) WHERE active;

CREATE TABLE IF NOT EXISTS preservation_record (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  plan_id      uuid NOT NULL REFERENCES preservation_plan(id) ON DELETE CASCADE,
  performed_on date NOT NULL,
  condition_ok boolean NOT NULL DEFAULT true,
  note         text NULL,
  recorded_by  uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS loto_certificate (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  cert_no        text NOT NULL,
  subsystem_id   uuid NULL REFERENCES subsystem(id) ON DELETE SET NULL,
  line_id        uuid NULL REFERENCES line(id) ON DELETE SET NULL,
  tag_id         uuid NULL REFERENCES tag(id) ON DELETE SET NULL,
  isolation_type text NOT NULL CHECK (isolation_type IN ('mechanical_blind','electrical','process_valve','pneumatic','combined')),
  status         text NOT NULL DEFAULT 'draft'
                 CHECK (status IN ('draft','isolated','isolated_verified','deisolated','cancelled')),
  isolated_by    uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  isolated_at    timestamptz NULL,
  verified_by    uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  verified_at    timestamptz NULL,
  deisolated_at  timestamptz NULL,
  notes          text NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, cert_no)
);

CREATE TABLE IF NOT EXISTS loto_point (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  cert_id     uuid NOT NULL REFERENCES loto_certificate(id) ON DELETE CASCADE,
  point_tag   text NOT NULL,
  lock_no     text NOT NULL,
  state       text NOT NULL DEFAULT 'locked' CHECK (state IN ('locked','verified','removed')),
  UNIQUE (cert_id, point_tag)
);

CREATE TABLE IF NOT EXISTS tie_in_package (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  tie_in_no       text NOT NULL,
  subsystem_id    uuid NULL REFERENCES subsystem(id) ON DELETE SET NULL,
  line_id         uuid NULL REFERENCES line(id) ON DELETE SET NULL,
  tie_in_type     text NOT NULL DEFAULT 'cold_cut' CHECK (tie_in_type IN ('hot_tap','cold_cut','flanged','electrical')),
  shutdown_window text NULL,
  loto_cert_id    uuid NULL REFERENCES loto_certificate(id) ON DELETE SET NULL,
  status          text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','ready','in_progress','completed','cancelled')),
  ready_at        timestamptz NULL,
  created_by      uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, tie_in_no)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'po_milestone','preservation_plan','preservation_record',
    'loto_certificate','loto_point','tie_in_package'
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
