-- 024_pac_tier_uppercase.sql
-- PAC tier codes are 'S1' | 'S2' | 'S3' (lib/pacTiers.js). The S3 Founder grant used to
-- write 's3' (lower case): every check comparing with 'S3' (supervision, org tree,
-- monthly bonus, admin stats) then ignored the agent. Code now writes upper case only.
--
-- 1. Normalise any lower-case / padded value already stored (no-op when none).
UPDATE pac_profiles
   SET pac_tier = UPPER(TRIM(pac_tier))
 WHERE pac_tier IS NOT NULL
   AND pac_tier <> UPPER(TRIM(pac_tier));

-- 2. Make sure the database refuses any other value. Migration 010 declares this CHECK
--    when it adds the column; databases whose column came from elsewhere may lack it.
--    Added only if no CHECK on pac_tier exists yet (idempotent).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
     WHERE c.conrelid = 'pac_profiles'::regclass
       AND c.contype  = 'c'
       AND a.attname  = 'pac_tier'
  ) THEN
    ALTER TABLE pac_profiles
      ADD CONSTRAINT pac_profiles_pac_tier_valid CHECK (pac_tier IN ('S1', 'S2', 'S3')) NOT VALID;
  END IF;
END $$;
