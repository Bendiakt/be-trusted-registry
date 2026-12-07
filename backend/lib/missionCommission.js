'use strict'
/**
 * lib/missionCommission.js — the PAC commission on a mission, settled once.
 *
 * A commission is earned when the mission is completed by its assigned agent AND
 * the company's fee is paid, in whichever order these happen. The rate is the one
 * of the agent's tier at that moment (lib/pacTiers.js: S1 10 %, S2 15 %, S3 20 %).
 *
 * settleMissionCommission() is called from every place that can complete one of
 * the two conditions (PAC completes the mission, Stripe webhook, admin confirms a
 * payment by hand). It is idempotent: the UPDATE only matches a mission that is
 * completed, paid, assigned and not yet settled, so a second call does nothing and
 * the agent is told "commission earned" exactly once.
 *
 * A referred mission (missions.referred_by, lib/missionReferral.js) also gets its
 * referral commission (REFERRAL.rate of the fee, paid by B&E) in the same UPDATE.
 */
const { query: defaultQuery } = require('../db')
const { PAC_TIERS, REFERRAL } = require('./pacTiers')

/** SQL rate of the agent's tier (pp = pac_profiles), from PAC_TIERS. */
const TIER_RATE_SQL = `CASE UPPER(pp.pac_tier) ${
  Object.values(PAC_TIERS).map(t => `WHEN '${t.code}' THEN ${t.commission_rate}`).join(' ')
} ELSE ${PAC_TIERS.S1.commission_rate} END`

const SETTLE_SQL = `
  UPDATE missions m
     SET commission_rate         = ${TIER_RATE_SQL},
         commission_amount_cents = ROUND(m.fee_usd * 100 * ${TIER_RATE_SQL})::INTEGER,
         -- S3 referral (lib/missionReferral.js): paid by B&E on top of the agent commission
         referral_commission_cents = CASE WHEN m.referred_by IS NOT NULL
                                          THEN ROUND(m.fee_usd * 100 * ${REFERRAL.rate})::INTEGER END,
         commission_settled_at   = NOW(),
         updated_at              = NOW()
    FROM pac_profiles pp
   WHERE m.id = $1
     AND pp.user_id = m.assigned_to
     AND m.status = 'completed'
     AND m.payment_confirmed_at IS NOT NULL
     AND m.commission_settled_at IS NULL
     AND m.fee_usd IS NOT NULL
  RETURNING m.id, m.fee_usd, m.assigned_to, m.company_name, m.commission_rate, m.commission_amount_cents,
            m.referred_by, m.referral_commission_cents`

/**
 * Settle the commission of one mission if (and only if) it is now due.
 * Returns the settled row, or null when nothing was due (not completed, not paid,
 * no agent, or already settled). Notifies the agent on settlement; never throws
 * for a notification failure.
 */
async function settleMissionCommission (missionId, { query = defaultQuery, notify = true } = {}) {
  const { rows } = await query(SETTLE_SQL, [missionId])
  const m = rows[0]
  if (!m) return null

  console.log(JSON.stringify({
    event: 'mission.commission.settled', missionId: m.id, agentId: m.assigned_to,
    feeUsd: m.fee_usd, rate: Number(m.commission_rate), commissionCents: m.commission_amount_cents,
  }))

  if (notify) {
    const commissionUsd = ((m.commission_amount_cents || 0) / 100).toFixed(2)
    // Required lazily: mailer/notify pull in the WebSocket layer, not needed by callers' tests.
    const { createNotification }          = require('./notify')
    const { sendMissionCommissionEarned } = require('./mailer')
    createNotification(m.assigned_to, {
      type:  'commission_earned',
      title: `Commission earned — Mission #${m.id}`,
      body:  `$${commissionUsd} credited (${Math.round(Number(m.commission_rate) * 100)} % of the $${m.fee_usd} fee).`,
      link:  '/pac',
    }).catch?.(() => {})
    query('SELECT email, name FROM users WHERE id = $1 LIMIT 1', [m.assigned_to])
      .then(({ rows: u }) => u[0] && sendMissionCommissionEarned({
        email: u[0].email, name: u[0].name, companyName: m.company_name || null, commissionUsd, missionId: m.id,
      }))
      .catch(() => {})

    if (m.referred_by && m.referral_commission_cents) {
      const referralUsd = (m.referral_commission_cents / 100).toFixed(2)
      createNotification(m.referred_by, {
        type:  'referral_commission_earned',
        title: `Referral commission earned — Mission #${m.id}`,
        body:  `$${referralUsd} credited (${Math.round(REFERRAL.rate * 100)} % of the $${m.fee_usd} fee): the mission you referred is completed and paid.`,
        link:  '/pac',
      }).catch?.(() => {})
      query('SELECT email, name FROM users WHERE id = $1 LIMIT 1', [m.referred_by])
        .then(({ rows: u }) => u[0] && require('./mailer').sendPacReferralNotice({
          email: u[0].email, name: u[0].name,
          subject: `Referral commission earned — Mission #${m.id}`,
          lines: [`The mission you referred (#${m.id}) is completed and paid.`,
                  `Your referral commission: $${referralUsd} (${Math.round(REFERRAL.rate * 100)} % of the $${m.fee_usd} fee), paid by B&E.`],
        }))
        .catch(() => {})
    }
  }
  return m
}

module.exports = { settleMissionCommission, SETTLE_SQL, TIER_RATE_SQL }
