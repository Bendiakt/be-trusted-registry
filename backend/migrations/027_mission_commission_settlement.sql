-- 027_mission_commission_settlement.sql
-- A PAC commission is earned once the mission is completed AND its fee is paid
-- (lib/missionCommission.js). Until now it was computed when the company paid,
-- even for a mission not yet assigned or done (fallback rate 0.10), and the agent
-- was told "commission earned" at that moment.
--
-- commission_settled_at: when the commission was fixed (idempotence marker).
-- commission_rate:       rate of the agent's tier at settlement (audit).
ALTER TABLE missions ADD COLUMN IF NOT EXISTS commission_settled_at TIMESTAMPTZ;
ALTER TABLE missions ADD COLUMN IF NOT EXISTS commission_rate NUMERIC(4,3);

CREATE INDEX IF NOT EXISTS idx_missions_unsettled
  ON missions (id)
  WHERE status = 'completed' AND payment_confirmed_at IS NOT NULL AND commission_settled_at IS NULL;
