-- 174_quality_profile_max_accuracy.sql
-- P0 Quality-First Weld Mapping Overhaul:
-- Adds MAX_ACCURACY default profile, high-detail vision flag, >= 8192 output token
-- ceiling, server-side auto-repair round budget, logo-only redaction mode, and
-- medium/high reasoning_effort support on `ai_routing_profile` (idempotent).

ALTER TABLE ai_routing_profile
  ADD COLUMN IF NOT EXISTS quality_profile text NOT NULL DEFAULT 'MAX_ACCURACY',
  ADD COLUMN IF NOT EXISTS vision_detail text NOT NULL DEFAULT 'high',
  ADD COLUMN IF NOT EXISTS max_output_tokens integer NOT NULL DEFAULT 8192,
  ADD COLUMN IF NOT EXISTS auto_repair_rounds integer NOT NULL DEFAULT 2,
  ADD COLUMN IF NOT EXISTS redact_logo_only boolean NOT NULL DEFAULT true;

ALTER TABLE ai_routing_profile
  DROP CONSTRAINT IF EXISTS ai_routing_profile_reasoning_effort_check;
ALTER TABLE ai_routing_profile
  ADD CONSTRAINT ai_routing_profile_reasoning_effort_check
  CHECK (reasoning_effort IN ('none', 'low', 'medium', 'high'));

ALTER TABLE ai_routing_profile
  DROP CONSTRAINT IF EXISTS ai_routing_profile_quality_profile_check;
ALTER TABLE ai_routing_profile
  ADD CONSTRAINT ai_routing_profile_quality_profile_check
  CHECK (quality_profile IN ('MAX_ACCURACY', 'BALANCED'));

ALTER TABLE ai_routing_profile
  DROP CONSTRAINT IF EXISTS ai_routing_profile_vision_detail_check;
ALTER TABLE ai_routing_profile
  ADD CONSTRAINT ai_routing_profile_vision_detail_check
  CHECK (vision_detail IN ('high', 'auto', 'low'));
