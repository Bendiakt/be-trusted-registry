-- 022_missions_title_updated_at.sql
-- Production's missions table was created by db.js initDb, which has no `title` and no
-- `updated_at`. 000_baseline.sql declares `title`, but its CREATE TABLE IF NOT EXISTS was
-- skipped because the table already existed. Queries reading m.title (admin disputes,
-- admin mission search, a company's missions) and writes to title / updated_at (admin
-- mission creation, scoring, dispute resolution) therefore fail with 42703.
-- title stays nullable: existing missions have none (the UI falls back to "Mission #id").
-- Idempotent: every statement uses IF NOT EXISTS.

ALTER TABLE missions ADD COLUMN IF NOT EXISTS title      TEXT;
ALTER TABLE missions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
