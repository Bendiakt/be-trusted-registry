-- 023_trust_scores_latest_index.sql
-- Latest score per company (DISTINCT ON company_id ORDER BY computed_at DESC):
-- used by the admin metrics average, the registry and the trader views.
CREATE INDEX IF NOT EXISTS idx_trust_scores_company_latest
  ON trust_scores (company_id, computed_at DESC);
