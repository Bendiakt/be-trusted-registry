'use strict'
/**
 * routes/pacDashboard.js — the PAC agent's counters and organisation view.
 *
 *   GET /api/pac/dashboard  activity, earnings, quality, progress to the next tier, rank,
 *                           and (S2/S3) a summary of the organisation
 *   GET /api/pac/network    the agent's organisation as a tree with figures per member
 *
 * 2FA is required like the rest of the PAC portal (requirePacMFA). Members of the
 * organisation are shown by name, tier, location and figures only: no e-mail address.
 */
const express   = require('express')
const rateLimit = require('express-rate-limit')
const { query } = require('../db')
const { auth, requirePacMFA } = require('../lib/authUtils')
const { PAC_TIERS, BONUS_RATE, normalizeTier, allowedTiers: tiersFor } = require('../lib/pacTiers')
const { buildProgress, PROGRESS_COLUMNS } = require('../lib/pacProgress')
const { loadNetwork } = require('../lib/pacNetwork')

const router  = express.Router()
const limiter = rateLimit({ windowMs: 60_000, max: 60, standardHeaders: true, legacyHeaders: false })


async function loadProfile (userId) {
  // PROGRESS_COLUMNS after pp.*: its computed months_as_s2 / months_active win.
  const { rows } = await query(`
    SELECT pp.*, ${PROGRESS_COLUMNS}
      FROM pac_profiles pp
      JOIN users u ON u.id = pp.user_id
     WHERE pp.user_id = $1
     LIMIT 1`, [userId])
  const row = rows[0] || null
  if (row) row.pac_tier = normalizeTier(row.pac_tier) || row.pac_tier
  return row
}

const requirePacAgent = (req, res, next) =>
  (req.user?.role === 'pac' ? next() : res.status(403).json({ error: 'PAC agents only' }))

/** Counters of a PAC agent (users.id); null when the user has no PAC profile. */
async function buildDashboard (userId) {
  const pac = await loadProfile(userId)
  if (!pac) return null
  const tier = pac.pac_tier
  const rate = Number(pac.commission_rate ?? PAC_TIERS[tier]?.commission_rate ?? 0.10)
  const allowedTiers = tiersFor(tier)

  const [missionsRes, rankRes, uplineRes, availableRes, bonusRes, pendingSupRes] = await Promise.all([
    query(`
      SELECT
        COUNT(*) FILTER (WHERE status = 'completed' AND payment_confirmed_at IS NOT NULL)                                  AS completed_total,
        COUNT(*) FILTER (WHERE status = 'completed' AND payment_confirmed_at IS NOT NULL
                           AND date_trunc('month', GREATEST(payment_confirmed_at, completed_at)) = date_trunc('month', NOW()))                     AS completed_month,
        COUNT(*) FILTER (WHERE status IN ('assigned', 'in_progress'))                                                      AS in_progress,
        COUNT(*) FILTER (WHERE status = 'completed' AND payment_confirmed_at IS NULL)                                      AS awaiting_payment,
        COALESCE(SUM(commission_amount_cents) FILTER (WHERE status = 'completed' AND payment_confirmed_at IS NOT NULL), 0) AS earned_total,
        COALESCE(SUM(commission_amount_cents) FILTER (WHERE status = 'completed' AND payment_confirmed_at IS NOT NULL
                           AND date_trunc('month', GREATEST(payment_confirmed_at, completed_at)) = date_trunc('month', NOW())), 0)                 AS earned_month,
        COALESCE(SUM(commission_amount_cents) FILTER (WHERE status = 'completed' AND payment_confirmed_at IS NOT NULL
                           AND date_trunc('month', GREATEST(payment_confirmed_at, completed_at)) = date_trunc('month', NOW() - INTERVAL '1 month')), 0) AS earned_last_month,
        COALESCE(SUM(ROUND(fee_usd * 100 * $2)) FILTER (WHERE status = 'completed' AND payment_confirmed_at IS NULL), 0)   AS pending,
        COALESCE(SUM(fee_usd) FILTER (WHERE status = 'completed' AND payment_confirmed_at IS NOT NULL), 0) * 100            AS ca_total
      FROM missions WHERE assigned_to = $1`, [userId, rate]),
    query(`
      SELECT COUNT(*) FILTER (WHERE missions_completed > $2)::int AS ahead, COUNT(*)::int AS total
        FROM pac_profiles
       WHERE pac_tier = $1 AND kyc_status = 'approved'`, [tier, pac.missions_completed || 0]),
    // Upline chain of the agent's own organisation (active links only): the direct
    // manager, then the manager's manager (S1 → S2 → S3). Their emails are shared
    // inside the organisation, never with another organisation (crossline).
    query(`
      WITH RECURSIVE up AS (
        SELECT ps.supervisor_id AS id, 1 AS depth
          FROM pac_supervision ps
         WHERE ps.supervised_id = $1 AND ps.status = 'active'
        UNION ALL
        SELECT ps.supervisor_id, up.depth + 1
          FROM pac_supervision ps JOIN up ON ps.supervised_id = up.id
         WHERE ps.status = 'active' AND up.depth < 2
      )
      SELECT up.depth, pp.full_name, pp.pac_tier, u.email
        FROM up
        JOIN pac_profiles pp ON pp.id = up.id
        JOIN users u ON u.id = pp.user_id
       ORDER BY up.depth`, [pac.id]),
    query(`SELECT COUNT(*)::int AS n FROM missions WHERE status = 'available' AND COALESCE(pac_tier_required, 'S1') = ANY($1::text[])`, [allowedTiers]),
    query(`
      SELECT COALESCE(SUM(final_bonus_cents) FILTER (WHERE status = 'paid'), 0) AS paid_total
        FROM pac_bonus_payouts WHERE supervisor_id = $1`, [pac.id]),
    query(`SELECT COUNT(*)::int AS n FROM pac_supervision WHERE supervisor_id = $1 AND status = 'pending'`, [pac.id]),
  ])

  const m = missionsRes.rows[0]
  const progress = buildProgress(pac)
  const unmet = (progress.criteria || []).filter(c => !c.met)

  let network = null
  if (tier === 'S2' || tier === 'S3') {
    const net = await loadNetwork(pac)
    network = {
      members: net.totals.members,
      direct: net.totals.direct,
      capacity: PAC_TIERS[tier].max_supervised,
      pending_requests: pendingSupRes.rows[0].n,
      min_active_for_bonus: PAC_TIERS[tier].min_active_supervisees_for_bonus,
      by_tier: net.totals.by_tier,
      org_ca_month_cents: net.totals.org_ca_month_cents,
      org_ca_total_cents: net.totals.org_ca_total_cents,
      org_missions_month: net.totals.org_missions_month,
      group_ca_month_cents: net.totals.group_ca_month_cents,
      bonus_month_est_cents: net.bonus.total_month_est_cents,
      bonus_paid_total_cents: Number(bonusRes.rows[0].paid_total),
    }
  }

  // S3 referral commissions earned on missions this agent referred (lib/missionReferral.js)
  const referral = tier === 'S3'
    ? (await query(`
        SELECT
          COALESCE(SUM(referral_commission_cents) FILTER (WHERE status = 'completed' AND payment_confirmed_at IS NOT NULL), 0) AS total,
          COALESCE(SUM(referral_commission_cents) FILTER (WHERE status = 'completed' AND payment_confirmed_at IS NOT NULL
                       AND date_trunc('month', GREATEST(payment_confirmed_at, completed_at)) = date_trunc('month', NOW())), 0) AS month,
          COUNT(*)::int AS referred
          FROM missions WHERE referred_by = $1`, [userId])).rows[0]
    : null

  const uplineChain = uplineRes.rows.map(r => ({ name: r.full_name || '—', tier: r.pac_tier, email: r.email || null }))

  return {
    profile: {
      tier, tier_name: PAC_TIERS[tier]?.name || tier,
      commission_pct: Math.round(rate * 100),
      kyc_status: pac.kyc_status,
      membership_active: !!pac.membership_active,
      membership_expires: pac.membership_expires || null,
      upline: uplineChain[0] || null,
      upline_chain: uplineChain,
    },
    activity: {
      completed_total: Number(m.completed_total),
      completed_month: Number(m.completed_month),
      in_progress: Number(m.in_progress),
      awaiting_payment: Number(m.awaiting_payment),
      available_missions: availableRes.rows[0].n,
    },
    earnings: {
      total_cents: Number(m.earned_total),
      month_cents: Number(m.earned_month),
      last_month_cents: Number(m.earned_last_month),
      pending_cents: Number(m.pending),
      ca_total_cents: Number(m.ca_total),
      avg_per_mission_cents: Number(m.completed_total) > 0 ? Math.round(Number(m.earned_total) / Number(m.completed_total)) : 0,
      // S3 only: commissions on missions referred to another S3 (null for S1 / S2)
      referral: referral ? { total_cents: Number(referral.total), month_cents: Number(referral.month), referred_missions: Number(referral.referred) } : null,
    },
    quality: {
      admin_score: progress.adminAvg,
      client_score: progress.clientAvg,
      on_time_rate: progress.onTimeRate,
      double_rejections: pac.double_rejections || 0,
      supervision_score: pac.supervision_score != null ? Number(pac.supervision_score) : null,
    },
    progression: {
      target_tier: progress.targetTier,
      progress_pct: progress.pct,
      criteria_met: progress.metCount,
      criteria_total: progress.totalCount,
      next_criteria: unmet.slice(0, 3).map(({ key, value, target, format, inverse }) => ({ key, value, target, format: format || null, inverse: !!inverse })),
    },
    position: {
      tier,
      rank: rankRes.rows[0].ahead + 1,
      of: Math.max(rankRes.rows[0].total, 1),
    },
    network,
    bonus_rates: BONUS_RATE,
  }
}

/** Organisation tree of a PAC agent (users.id); null when no PAC profile. */
async function buildNetworkView (userId) {
  const pac = await loadProfile(userId)
  if (!pac) return null
  const net = await loadNetwork(pac)
  return {
    tier: pac.pac_tier,
    can_supervise: !!PAC_TIERS[pac.pac_tier]?.supervises,
    capacity: PAC_TIERS[pac.pac_tier]?.max_supervised || 0,
    ...net,
  }
}

// ── GET /api/pac/dashboard ───────────────────────────────────────────────────
router.get('/dashboard', auth, requirePacMFA, limiter, requirePacAgent, async (req, res) => {
  try {
    const d = await buildDashboard(req.user.id)
    if (!d) return res.status(404).json({ error: 'PAC profile not found' })
    res.json(d)
  } catch (err) {
    console.error(JSON.stringify({ event: 'pac.dashboard.error', message: err.message }))
    res.status(500).json({ error: 'Failed to load dashboard' })
  }
})

// ── GET /api/pac/network ─────────────────────────────────────────────────────
router.get('/network', auth, requirePacMFA, limiter, requirePacAgent, async (req, res) => {
  try {
    const n = await buildNetworkView(req.user.id)
    if (!n) return res.status(404).json({ error: 'PAC profile not found' })
    res.json(n)
  } catch (err) {
    console.error(JSON.stringify({ event: 'pac.network.error', message: err.message }))
    res.status(500).json({ error: 'Failed to load network' })
  }
})

module.exports = router
// Shared with the admin area (GET /api/admin/pac/:id/overview).
module.exports.buildDashboard   = buildDashboard
module.exports.buildNetworkView = buildNetworkView
