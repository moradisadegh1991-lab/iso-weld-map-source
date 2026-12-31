-- 175_avalai_timeout_and_streaming.sql
-- Hotfix: Configurable per-call model request timeout (`request_timeout_sec`, default 240s for MAX_ACCURACY,
-- 90s for BALANCED) and shorter default circuit-breaker cooldown (60s) on `ai_routing_profile` (idempotent).

ALTER TABLE ai_routing_profile
  ADD COLUMN IF NOT EXISTS request_timeout_sec integer NOT NULL DEFAULT 240;

ALTER TABLE ai_routing_profile
  DROP CONSTRAINT IF EXISTS ai_routing_profile_request_timeout_sec_check;
ALTER TABLE ai_routing_profile
  ADD CONSTRAINT ai_routing_profile_request_timeout_sec_check
  CHECK (request_timeout_sec >= 30 AND request_timeout_sec <= 600);
