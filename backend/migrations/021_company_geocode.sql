-- 021_company_geocode.sql
-- Company location from the Google Geocoding API (address + city + country).
-- geocode_status: ok | pending (Google unavailable, retried on next save) | skipped (no key)
-- Idempotent: every statement uses IF NOT EXISTS.

ALTER TABLE companies ADD COLUMN IF NOT EXISTS latitude                  DOUBLE PRECISION;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS longitude                 DOUBLE PRECISION;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS geocode_status            TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS geocode_precision         TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS geocode_place_id          TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS geocode_formatted_address TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS geocoded_at               TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_companies_geocoded ON companies (geocode_status) WHERE latitude IS NOT NULL;
