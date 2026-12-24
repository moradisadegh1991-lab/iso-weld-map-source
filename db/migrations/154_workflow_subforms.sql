-- Migration 154: Workflow custom subforms (horizontal tiles with multi-field definitions)
-- Supports defining multiple subforms per workflow, each with its own fields (including attachments).

ALTER TABLE workflow
  ADD COLUMN IF NOT EXISTS subforms jsonb NOT NULL DEFAULT '[]'::jsonb;
