-- 026_missions_level.sql
-- Certification level (1 Bronze, 2 Silver, 3 Gold) a mission is for. The mission fee
-- paid by the company comes from this level (lib/missionFees.js: 299 / 499 / 899 USD)
-- unless the admin overrides it. Nullable: existing missions have no level.
ALTER TABLE missions ADD COLUMN IF NOT EXISTS level SMALLINT;
