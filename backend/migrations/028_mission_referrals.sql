-- 028_mission_referrals.sql
-- S3 → S3 mission referral (lib/missionReferral.js).
-- An S3 holding a mission (e.g. a site visit in another country) proposes it to
-- another S3. On acceptance the mission moves to that S3 and the proposer becomes
-- its referrer: when the mission is completed AND paid, the referrer earns a
-- referral commission (5 % of the mission fee) paid by B&E, on top of the 20 %
-- of the executing S3. An unanswered proposal expires after 72 h; the mission
-- then stays with the proposer.
CREATE TABLE IF NOT EXISTS mission_referrals (
  id               SERIAL      PRIMARY KEY,
  mission_id       INTEGER     NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  referrer_user_id INTEGER     NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
  referee_user_id  INTEGER     NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
  status           TEXT        NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','accepted','declined','expired','cancelled')),
  message          TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at       TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '72 hours',
  responded_at     TIMESTAMPTZ,
  CHECK (referrer_user_id <> referee_user_id)
);
-- At most one open proposal per mission.
CREATE UNIQUE INDEX IF NOT EXISTS uq_mission_referrals_pending
  ON mission_referrals (mission_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_mission_referrals_referee  ON mission_referrals (referee_user_id, status);
CREATE INDEX IF NOT EXISTS idx_mission_referrals_referrer ON mission_referrals (referrer_user_id, status);
CREATE INDEX IF NOT EXISTS idx_mission_referrals_expiry   ON mission_referrals (expires_at) WHERE status = 'pending';

-- On the mission: who referred it, and the referral commission fixed at settlement
-- together with the agent commission (commission_settled_at, migration 027).
ALTER TABLE missions ADD COLUMN IF NOT EXISTS referred_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE missions ADD COLUMN IF NOT EXISTS referral_commission_cents INTEGER;
CREATE INDEX IF NOT EXISTS idx_missions_referred_by ON missions (referred_by) WHERE referred_by IS NOT NULL;
