-- 020_domain_check_override.sql
-- Admin exception to the professional-domain rule for certification
-- (e.g. a subsidiary using its parent group's domain). The reason is mandatory
-- and every change is also written to audit_log.
-- Idempotent: every statement uses IF NOT EXISTS.

ALTER TABLE companies ADD COLUMN IF NOT EXISTS domain_override_reason TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS domain_override_by     INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS domain_override_at     TIMESTAMPTZ;
