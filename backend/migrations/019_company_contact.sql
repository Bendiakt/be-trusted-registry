-- 019_company_contact.sql
-- Company contact details required before certification:
--   phone   — already in baseline, stored in E.164 (+971501234567) from now on
--   address — already in baseline (street address)
--   city    — new
-- Idempotent: every statement uses IF NOT EXISTS.

ALTER TABLE companies ADD COLUMN IF NOT EXISTS phone   TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS address TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS city    TEXT;
