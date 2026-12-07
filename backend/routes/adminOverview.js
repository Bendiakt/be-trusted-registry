'use strict'
/**
 * routes/adminOverview.js — the admin's view of the whole of MyDD, read-only.
 *
 *   GET /api/admin/finance            revenue by product (certifications, trader, PAC
 *                                     memberships, mission fees), mission economics
 *                                     (fees by level, commissions, net B&E), bonuses,
 *                                     active subscriptions, certifications expiring
 *   GET /api/admin/payments           every payment, filterable by product and status
 *   GET /api/admin/pac-network        the whole PAC network as trees (top-level agents
 *                                     and their organisation), with totals
 *   GET /api/admin/pac/:id/overview   one agent as the agent sees it (same counters and
 *                                     tree as /api/pac/dashboard and /api/pac/network)
 *                                     plus the full upgrade checklist
 *
 * Figures follow the rules used everywhere else: lib/plans.js (prices), lib/missionFees.js
 * (mission fee grid), lib/pacTiers.js (commissions, bonus rates), lib/pacProgress.js
 * (upgrade criteria), lib/pacNetwork.js (only confirmed mission payments count).
 * Reads only: no admin 2FA needed (writes are guarded by requireAdminMFA elsewhere).
 */
const express   = require('express')
const rateLimit = require('express-rate-limit')
const { query } = require('../db')
const { auth, requireAdmin } = require('../lib/auth')
const { PAC_TIERS, BONUS_RATE, REFERRAL } = require('../lib/pacTiers')
const { MISSION_FEES_USD } = require('../lib/missionFees')
const { loadProgress } = require('../lib/pacProgress')
const { loadNetwork } = require('../lib/pacNetwork')
const { buildDashboard } = require('./pacDashboard')

const router  = express.Router()
const limiter = rateLimit({ windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false })

/** payments.plan_id → product. One mapping for the totals and the list filter. */
const PRODUCT_SQL = `CASE
  WHEN p.plan_id IN ('level1', 'level2', 'level3')            THEN 'certification'
  WHEN p.plan_id IN ('trader_monthly', 'trader_annual')       THEN 'trader'
  WHEN LEFT(p.plan_id, 4) = 'pac_'                            THEN 'pac_membership'
  WHEN p.plan_id = 'mission_fee'                              THEN 'mission_fee'
  WHEN p.plan_id = 'live_test'                                THEN 'live_test'
  ELSE 'other' END`
const PRODUCTS = ['certification', 'trader', 'pac_membership', 'mission_fee', 'live_test', 'other']

const n = (v) => Number(v) || 0
const MONTH = `date_trunc('month', NOW())`

// ── GET /api/admin/finance ───────────────────────────────────────────────────
router.get('/finance', auth, requireAdmin, limiter, async (req, res) => {
  try {
    const [byProduct, byPlan, missionEco, missionLevels, bonuses, subs, certs] = await Promise.all([
      query(`
        SELECT ${PRODUCT_SQL} AS product,
               COALESCE(SUM(p.amount_cents), 0)                                                    AS total_cents,
               COALESCE(SUM(p.amount_cents) FILTER (WHERE p.created_at >= ${MONTH}), 0)            AS month_cents,
               COALESCE(SUM(p.amount_cents) FILTER (WHERE p.created_at >= NOW() - INTERVAL '30 days'), 0) AS last_30d_cents,
               COUNT(*)                                                                            AS count
          FROM payments p
         WHERE p.status = 'completed'
         GROUP BY 1`),
      query(`
        SELECT p.plan_id, COUNT(*) AS count, COALESCE(SUM(p.amount_cents), 0) AS total_cents
          FROM payments p WHERE p.status = 'completed' GROUP BY p.plan_id ORDER BY total_cents DESC`),
      query(`
        SELECT
          COUNT(*) FILTER (WHERE status = 'available')                                         AS available,
          COUNT(*) FILTER (WHERE status IN ('assigned', 'in_progress'))                        AS in_progress,
          COUNT(*) FILTER (WHERE status = 'completed' AND payment_confirmed_at IS NULL)        AS awaiting_payment,
          COUNT(*) FILTER (WHERE status = 'completed' AND payment_confirmed_at IS NOT NULL)    AS paid,
          COALESCE(SUM(fee_usd) FILTER (WHERE status = 'completed' AND payment_confirmed_at IS NULL), 0) * 100             AS awaiting_fees_cents,
          COALESCE(SUM(fee_usd) FILTER (WHERE status = 'completed' AND payment_confirmed_at IS NOT NULL), 0) * 100         AS fees_cents,
          COALESCE(SUM(commission_amount_cents) FILTER (WHERE status = 'completed' AND payment_confirmed_at IS NOT NULL), 0) AS commissions_cents,
          COALESCE(SUM(fee_usd) FILTER (WHERE status = 'completed' AND GREATEST(payment_confirmed_at, completed_at) >= ${MONTH}), 0) * 100          AS fees_month_cents,
          COALESCE(SUM(commission_amount_cents) FILTER (WHERE status = 'completed' AND GREATEST(payment_confirmed_at, completed_at) >= ${MONTH}), 0) AS commissions_month_cents,
          -- S3 referral commissions, paid by B&E (lib/missionReferral.js)
          COALESCE(SUM(referral_commission_cents) FILTER (WHERE status = 'completed' AND payment_confirmed_at IS NOT NULL), 0) AS referral_cents,
          COALESCE(SUM(referral_commission_cents) FILTER (WHERE status = 'completed' AND GREATEST(payment_confirmed_at, completed_at) >= ${MONTH}), 0) AS referral_month_cents
        FROM missions`),
      query(`
        SELECT level, COUNT(*) AS count, COALESCE(SUM(fee_usd), 0) * 100 AS fees_cents
          FROM missions
         WHERE status = 'completed' AND payment_confirmed_at IS NOT NULL
         GROUP BY level ORDER BY level NULLS LAST`),
      query(`
        SELECT status, COUNT(*) AS count, COALESCE(SUM(final_bonus_cents), 0) AS cents
          FROM pac_bonus_payouts GROUP BY status`),
      query(`
        SELECT
          (SELECT COUNT(*) FROM users WHERE subscription_status = 'active' AND subscription_plan = 'trader_monthly') AS trader_monthly,
          (SELECT COUNT(*) FROM users WHERE subscription_status = 'active' AND subscription_plan = 'trader_annual')  AS trader_annual,
          (SELECT COUNT(*) FROM users WHERE subscription_status = 'past_due')                                        AS trader_past_due,
          (SELECT COUNT(*) FROM pac_profiles WHERE membership_active = TRUE AND UPPER(pac_tier) = 'S2')               AS pac_s2,
          (SELECT COUNT(*) FROM pac_profiles WHERE membership_active = TRUE AND UPPER(pac_tier) = 'S3')               AS pac_s3`),
      query(`
        SELECT level,
               COUNT(*) FILTER (WHERE status = 'active')                                                          AS active,
               COUNT(*) FILTER (WHERE status = 'active' AND expires_at < NOW() + INTERVAL '30 days')              AS expiring_30d,
               COUNT(*) FILTER (WHERE status IN ('submitted', 'pending', 'in_review'))                            AS in_review
          FROM certifications GROUP BY level ORDER BY level`),
    ])

    const revenue = Object.fromEntries(PRODUCTS.map(p => [p, { total_cents: 0, month_cents: 0, last_30d_cents: 0, count: 0 }]))
    for (const r of byProduct.rows) {
      revenue[r.product] = { total_cents: n(r.total_cents), month_cents: n(r.month_cents), last_30d_cents: n(r.last_30d_cents), count: n(r.count) }
    }
    const sumOf = (k) => PRODUCTS.filter(p => p !== 'live_test').reduce((a, p) => a + revenue[p][k], 0)

    const m = missionEco.rows[0] || {}
    const bonusBy = Object.fromEntries(bonuses.rows.map(b => [b.status, { count: n(b.count), cents: n(b.cents) }]))
    const s = subs.rows[0] || {}

    res.json({
      revenue: {
        by_product: revenue,
        by_plan: byPlan.rows.map(r => ({ plan_id: r.plan_id, count: n(r.count), total_cents: n(r.total_cents) })),
        // live_test payments (admin checks of Stripe) are listed but not counted as revenue
        total_cents: sumOf('total_cents'),
        month_cents: sumOf('month_cents'),
        last_30d_cents: sumOf('last_30d_cents'),
      },
      missions: {
        available: n(m.available),
        in_progress: n(m.in_progress),
        awaiting_payment: n(m.awaiting_payment),
        awaiting_fees_cents: n(m.awaiting_fees_cents),
        paid: n(m.paid),
        fees_cents: n(m.fees_cents),
        commissions_cents: n(m.commissions_cents),
        referral_commissions_cents: n(m.referral_cents),
        net_be_cents: n(m.fees_cents) - n(m.commissions_cents) - n(m.referral_cents),
        fees_month_cents: n(m.fees_month_cents),
        commissions_month_cents: n(m.commissions_month_cents),
        referral_commissions_month_cents: n(m.referral_month_cents),
        net_be_month_cents: n(m.fees_month_cents) - n(m.commissions_month_cents) - n(m.referral_month_cents),
        by_level: missionLevels.rows.map(r => ({ level: r.level, count: n(r.count), fees_cents: n(r.fees_cents) })),
        fee_grid_usd: MISSION_FEES_USD,
      },
      bonuses: {
        draft: bonusBy.draft || { count: 0, cents: 0 },
        validated: bonusBy.validated || { count: 0, cents: 0 },
        paid: bonusBy.paid || { count: 0, cents: 0 },
        rates: BONUS_RATE,
      },
      subscriptions: {
        trader_monthly: n(s.trader_monthly),
        trader_annual: n(s.trader_annual),
        trader_past_due: n(s.trader_past_due),
        pac_s2: n(s.pac_s2),
        pac_s3: n(s.pac_s3),
        pac_membership_fees_usd: { S2: PAC_TIERS.S2.annual_fee_usd, S3: PAC_TIERS.S3.annual_fee_usd },
      },
      certifications: certs.rows.map(r => ({ level: r.level, active: n(r.active), expiring_30d: n(r.expiring_30d), in_review: n(r.in_review) })),
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin.finance.error', message: err.message }))
    res.status(500).json({ error: 'Failed to load finance' })
  }
})

// ── GET /api/admin/payments?product=&status=&page= ───────────────────────────
router.get('/payments', auth, requireAdmin, limiter, async (req, res) => {
  try {
    const product = PRODUCTS.includes(req.query.product) ? req.query.product : null
    const status  = ['completed', 'pending', 'failed', 'refunded'].includes(req.query.status) ? req.query.status : null
    const page    = Math.max(Number.parseInt(req.query.page, 10) || 1, 1)
    const limit   = 50
    const { rows } = await query(`
      SELECT p.id, p.created_at, p.amount_cents, p.currency, p.plan_id, p.status,
             ${PRODUCT_SQL} AS product,
             p.user_id, u.email AS user_email, u.role AS user_role,
             p.company_id, c.name AS company_name, p.mission_id,
             COUNT(*) OVER () AS total_count
        FROM payments p
        LEFT JOIN users u     ON u.id = p.user_id
        LEFT JOIN companies c ON c.id = p.company_id
       WHERE ($1::text IS NULL OR ${PRODUCT_SQL} = $1)
         AND ($2::text IS NULL OR p.status = $2)
       ORDER BY p.created_at DESC
       LIMIT $3 OFFSET $4`, [product, status, limit, (page - 1) * limit])
    res.json({
      payments: rows.map(({ total_count, ...r }) => ({ ...r, amount_cents: n(r.amount_cents) })),
      total: rows.length ? n(rows[0].total_count) : 0,
      page, limit,
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin.payments.error', message: err.message }))
    res.status(500).json({ error: 'Failed to load payments' })
  }
})

// ── GET /api/admin/pac-network ───────────────────────────────────────────────
// Top-level agents = approved PACs with no active supervisor; each comes with its tree.
router.get('/pac-network', auth, requireAdmin, limiter, async (req, res) => {
  try {
    const { rows: roots } = await query(`
      SELECT pp.id, pp.user_id, pp.full_name, UPPER(pp.pac_tier) AS pac_tier
        FROM pac_profiles pp
       WHERE pp.kyc_status = 'approved'
         AND NOT EXISTS (SELECT 1 FROM pac_supervision ps WHERE ps.supervised_id = pp.id AND ps.status = 'active')
       ORDER BY CASE UPPER(pp.pac_tier) WHEN 'S3' THEN 0 WHEN 'S2' THEN 1 ELSE 2 END, pp.full_name`)
    const trees = []
    for (const r of roots) {
      const net = await loadNetwork(r)
      trees.push({ tier: r.pac_tier, can_supervise: !!PAC_TIERS[r.pac_tier]?.supervises,
                   capacity: PAC_TIERS[r.pac_tier]?.max_supervised || 0, ...net })
    }

    const totals = trees.reduce((a, t) => ({
      agents: a.agents + 1 + t.totals.members,
      ca_month_cents: a.ca_month_cents + t.totals.group_ca_month_cents,
      ca_total_cents: a.ca_total_cents + t.totals.group_ca_total_cents,
      bonus_month_est_cents: a.bonus_month_est_cents + t.bonus.total_month_est_cents,
    }), { agents: 0, ca_month_cents: 0, ca_total_cents: 0, bonus_month_est_cents: 0 })

    res.json({
      totals: {
        ...totals,
        top_level: trees.length,
        unattached_s1: trees.filter(t => t.me.tier === 'S1').length,
      },
      networks: trees,
      bonus_rates: BONUS_RATE,
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin.pac_network.error', message: err.message }))
    res.status(500).json({ error: 'Failed to load PAC network' })
  }
})

// ── GET /api/admin/pac/:id/overview (id = pac_profiles.id) ───────────────────
router.get('/pac/:id/overview', auth, requireAdmin, limiter, async (req, res) => {
  try {
    const id = Number.parseInt(req.params.id, 10)
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' })
    const { rows } = await query(`
      SELECT pp.id, pp.user_id, pp.full_name, UPPER(pp.pac_tier) AS pac_tier, pp.kyc_status,
             pp.is_founder, pp.eligible_for_s2, pp.eligible_for_s3, u.email, u.totp_enabled
        FROM pac_profiles pp JOIN users u ON u.id = pp.user_id
       WHERE pp.id = $1 LIMIT 1`, [id])
    const agent = rows[0]
    if (!agent) return res.status(404).json({ error: 'PAC agent not found' })

    const [dashboard, progress, network] = await Promise.all([
      buildDashboard(agent.user_id),
      loadProgress(query, agent.user_id),
      loadNetwork(agent),
    ])
    res.json({
      agent: {
        id: agent.id, user_id: agent.user_id, name: agent.full_name || '—', email: agent.email,
        tier: agent.pac_tier, kyc_status: agent.kyc_status, is_founder: !!agent.is_founder,
        two_factor: agent.totp_enabled === true,
        flagged_eligible: !!(agent.eligible_for_s2 || agent.eligible_for_s3),
      },
      dashboard,
      upgrade: progress && {
        target_tier: progress.targetTier,
        eligible: progress.eligible,
        met: progress.metCount,
        total: progress.totalCount,
        criteria: progress.criteria,
      },
      network: { tier: agent.pac_tier, can_supervise: !!PAC_TIERS[agent.pac_tier]?.supervises,
                 capacity: PAC_TIERS[agent.pac_tier]?.max_supervised || 0, ...network },
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin.pac_overview.error', message: err.message }))
    res.status(500).json({ error: 'Failed to load agent overview' })
  }
})

// ── GET /api/admin/mission-referrals?status= — S3 → S3 referrals (lib/missionReferral.js)
const REFERRAL_STATUSES = ['pending', 'accepted', 'declined', 'expired', 'cancelled']
router.get('/mission-referrals', auth, requireAdmin, limiter, async (req, res) => {
  try {
    const status = REFERRAL_STATUSES.includes(req.query.status) ? req.query.status : null
    const [list, counts] = await Promise.all([
      query(`
        SELECT r.id, r.mission_id, r.status, r.created_at, r.expires_at, r.responded_at,
               fp.full_name AS referrer_name, tp.full_name AS referee_name,
               m.company_name, m.location, m.fee_usd, m.status AS mission_status,
               m.referral_commission_cents
          FROM mission_referrals r
          JOIN missions m ON m.id = r.mission_id
          LEFT JOIN pac_profiles fp ON fp.user_id = r.referrer_user_id
          LEFT JOIN pac_profiles tp ON tp.user_id = r.referee_user_id
         WHERE ($1::text IS NULL OR r.status = $1)
         ORDER BY r.created_at DESC LIMIT 200`, [status]),
      query(`SELECT status, COUNT(*)::int AS n FROM mission_referrals GROUP BY status`),
    ])
    res.json({
      rate: REFERRAL.rate, expiry_hours: REFERRAL.expiry_hours,
      counts: Object.fromEntries(REFERRAL_STATUSES.map(s => [s, counts.rows.find(r => r.status === s)?.n || 0])),
      referrals: list.rows.map(r => ({
        id: r.id, mission_id: r.mission_id, status: r.status,
        created_at: r.created_at, expires_at: r.expires_at, responded_at: r.responded_at,
        referrer: r.referrer_name || '—', referee: r.referee_name || '—',
        company_name: r.company_name || null, location: r.location || null,
        fee_usd: r.fee_usd ?? null, mission_status: r.mission_status,
        referral_commission_cents: r.referral_commission_cents ?? null,
      })),
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin.mission_referrals.error', message: err.message }))
    res.status(500).json({ error: 'Failed to load referrals' })
  }
})

module.exports = router
module.exports.PRODUCT_SQL = PRODUCT_SQL
module.exports.PRODUCTS = PRODUCTS
