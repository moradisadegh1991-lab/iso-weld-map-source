-- ─────────────────────────────────────────────────────────────────────────
-- 163_digital_attestation_and_dossier.sql (PR-3.1)
--
-- Paperless Legal & Handover Layer:
--   - digital_attestation (Append-Only Ed25519 + SHA-256 + QR verification_code)
--   - user_delegation     (Self-Service Out-of-Office delegation with date bounds)
--   - dossier_package     (Subsystem Final QC Dossier seal + SHA-256 manifest)
--   - dossier_section     (Indexed sections inside a Final QC Dossier)
-- ─────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS digital_attestation (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  entity_type         text NOT NULL,
  entity_id           uuid NOT NULL,
  document_label      text NOT NULL,
  payload_sha256      char(64) NOT NULL,
  signature_alg       text NOT NULL DEFAULT 'Ed25519',
  signature_b64       text NOT NULL,
  public_key_pem      text NOT NULL,
  public_key_fp       char(64) NOT NULL,
  verification_code   text NOT NULL UNIQUE,
  signer_user_id      uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  on_behalf_of_user_id uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  otp_verified_at     timestamptz NULL,
  metadata            jsonb NOT NULL DEFAULT '{}'::jsonb,
  attested_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS digital_attestation_entity_idx ON digital_attestation (project_id, entity_type, entity_id, attested_at DESC);

-- Append-Only DB enforcement: attested cryptographic records cannot be mutated or deleted
CREATE OR REPLACE FUNCTION prevent_attestation_mutation() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'digital_attestation is append-only; % is not permitted', TG_OP;
END $$;

DROP TRIGGER IF EXISTS digital_attestation_append_only ON digital_attestation;
CREATE TRIGGER digital_attestation_append_only
  BEFORE UPDATE OR DELETE ON digital_attestation
  FOR EACH ROW EXECUTE FUNCTION prevent_attestation_mutation();

CREATE TABLE IF NOT EXISTS user_delegation (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id         uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  delegator_user_id  uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  delegate_user_id   uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  starts_on          date NOT NULL,
  ends_on            date NOT NULL,
  reason             text NULL,
  scope_json         jsonb NOT NULL DEFAULT '{}'::jsonb,
  revoked_at         timestamptz NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (delegator_user_id <> delegate_user_id),
  CHECK (ends_on >= starts_on)
);
CREATE INDEX IF NOT EXISTS user_delegation_active_idx ON user_delegation (project_id, delegate_user_id, starts_on, ends_on) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS dossier_package (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id         uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  subsystem_id       uuid NOT NULL REFERENCES subsystem(id) ON DELETE CASCADE,
  dossier_no         text NOT NULL,
  revision           text NOT NULL DEFAULT '0',
  status             text NOT NULL DEFAULT 'compiled' CHECK (status IN ('compiling','compiled','sealed','superseded')),
  manifest_sha256    char(64) NOT NULL,
  section_count      int NOT NULL DEFAULT 0,
  record_count       int NOT NULL DEFAULT 0,
  attestation_id     uuid NULL REFERENCES digital_attestation(id) ON DELETE SET NULL,
  verification_code  text NULL,
  compiled_by        uuid NULL REFERENCES app_user(id) ON DELETE SET NULL,
  compiled_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, dossier_no, revision)
);

CREATE TABLE IF NOT EXISTS dossier_section (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  dossier_id      uuid NOT NULL REFERENCES dossier_package(id) ON DELETE CASCADE,
  seq_no          int NOT NULL,
  section_code    text NOT NULL,
  title           text NOT NULL,
  record_count    int NOT NULL DEFAULT 0,
  section_sha256  char(64) NOT NULL,
  content_json    jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (dossier_id, section_code)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['digital_attestation', 'user_delegation', 'dossier_package', 'dossier_section'] LOOP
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
