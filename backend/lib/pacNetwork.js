'use strict'
/**
 * lib/pacNetwork.js — a PAC agent's organisation (downline) and its figures.
 *
 * The network has three levels at most: S3 → S2 → S1 (lib/pacTiers.js). Links are the
 * ACTIVE rows of pac_supervision (supervisor_id → supervised_id, both pac_profiles.id).
 *
 * Figures use the same rules as the monthly bonus (lib/pacBonusCron.js):
 *   - only completed missions whose payment is confirmed count, dated by the later of
 *     payment and completion (when the commission is earned)
 *   - CA of a member = Σ fee_usd of their missions
 *   - net B&E revenue = Σ fee_usd − Σ commission paid to the member
 *   - bonus for the upline = BONUS_RATE.L1 × net of direct members,
 *                            BONUS_RATE.L2 × net of the S1s under an S2 (S3 only)
 * The estimates shown here are BEFORE the task-completion multiplier of the cron
 * (≥ 80 % full, 70–79 % half, below nothing).
 */
const { query } = require('../db')
const { BONUS_RATE } = require('./pacTiers')

const MAX_DEPTH = 2   // direct members (1) and their members (2)

/** Active downline of a supervisor: rows { id, user_id, full_name, pac_tier, location, supervision_score, email, parent_id, depth }. */
async function getDownline (pacId) {
  const { rows } = await query(`
    WITH RECURSIVE org AS (
      SELECT ps.supervisor_id AS parent_id, ps.supervised_id AS id, 1 AS depth
        FROM pac_supervision ps
       WHERE ps.supervisor_id = $1 AND ps.status = 'active'
      UNION ALL
      SELECT ps.supervisor_id, ps.supervised_id, org.depth + 1
        FROM pac_supervision ps
        JOIN org ON ps.supervisor_id = org.id
       WHERE ps.status = 'active' AND org.depth < $2
    )
    SELECT org.id, org.parent_id, org.depth,
           pp.user_id, pp.full_name, pp.pac_tier, pp.location, pp.supervision_score, u.email
      FROM org
      JOIN pac_profiles pp ON pp.id = org.id
      JOIN users u ON u.id = pp.user_id
     ORDER BY org.depth, pp.full_name
  `, [pacId, MAX_DEPTH])
  return rows
}

/** Per-member figures for a set of user ids: { [user_id]: { missions_*, ca_*, commission_*, in_progress } }. */
async function getMemberStats (userIds) {
  if (!userIds.length) return {}
  const { rows } = await query(`
    SELECT m.assigned_to AS user_id,
      COUNT(*) FILTER (WHERE m.status = 'completed' AND m.payment_confirmed_at IS NOT NULL)                                         AS missions_total,
      COUNT(*) FILTER (WHERE m.status = 'completed' AND m.payment_confirmed_at IS NOT NULL
                         AND date_trunc('month', GREATEST(m.payment_confirmed_at, m.completed_at)) = date_trunc('month', NOW()))                              AS missions_month,
      COALESCE(SUM(m.fee_usd) FILTER (WHERE m.status = 'completed' AND m.payment_confirmed_at IS NOT NULL), 0) * 100              AS ca_total_cents,
      COALESCE(SUM(m.fee_usd) FILTER (WHERE m.status = 'completed' AND m.payment_confirmed_at IS NOT NULL
                         AND date_trunc('month', GREATEST(m.payment_confirmed_at, m.completed_at)) = date_trunc('month', NOW())), 0) * 100                    AS ca_month_cents,
      COALESCE(SUM(m.commission_amount_cents) FILTER (WHERE m.status = 'completed' AND m.payment_confirmed_at IS NOT NULL), 0)     AS commission_total_cents,
      COALESCE(SUM(m.commission_amount_cents) FILTER (WHERE m.status = 'completed' AND m.payment_confirmed_at IS NOT NULL
                         AND date_trunc('month', GREATEST(m.payment_confirmed_at, m.completed_at)) = date_trunc('month', NOW())), 0)                         AS commission_month_cents,
      COUNT(*) FILTER (WHERE m.status IN ('assigned', 'in_progress'))                                                              AS in_progress
    FROM missions m
    WHERE m.assigned_to = ANY($1::int[])
    GROUP BY m.assigned_to
  `, [userIds])
  const out = {}
  for (const r of rows) {
    out[r.user_id] = {
      missions_total:        Number(r.missions_total),
      missions_month:        Number(r.missions_month),
      ca_total_cents:        Number(r.ca_total_cents),
      ca_month_cents:        Number(r.ca_month_cents),
      commission_total_cents: Number(r.commission_total_cents),
      commission_month_cents: Number(r.commission_month_cents),
      in_progress:           Number(r.in_progress),
    }
  }
  return out
}

const ZERO = Object.freeze({
  missions_total: 0, missions_month: 0, ca_total_cents: 0, ca_month_cents: 0,
  commission_total_cents: 0, commission_month_cents: 0, in_progress: 0,
})

/** Net B&E revenue of a member = CA − commission paid to them (cents). */
const netCents = (s, period) => (s[`ca_${period}_cents`] - s[`commission_${period}_cents`])

/** Bonus rate the viewer earns on a member of this depth (depth 1 = L1, depth 2 = L2). */
const bonusRateForDepth = (depth) => (depth === 1 ? BONUS_RATE.L1 : depth === 2 ? BONUS_RATE.L2 : 0)

/**
 * Pure: flat downline rows + stats → tree of the viewer with totals.
 * `me` = { id, user_id, full_name, pac_tier }.
 */
function buildNetwork (me, downline, stats) {
  const statsOf = (userId) => stats[userId] || ZERO
  const nodes = new Map()
  for (const d of downline) {
    const s = statsOf(d.user_id)
    nodes.set(d.id, {
      id: d.id,
      name: d.full_name || '—',
      tier: d.pac_tier,
      location: d.location || null,
      // shared inside the organisation only: getDownline follows active links from the viewer
      email: d.email || null,
      depth: d.depth,
      score: d.supervision_score != null ? Number(d.supervision_score) : null,
      ...s,
      // what the viewer earns from this member this month (before the task multiplier)
      my_bonus_month_est_cents: Math.round(netCents(s, 'month') * bonusRateForDepth(d.depth)),
      my_bonus_total_est_cents: Math.round(netCents(s, 'total') * bonusRateForDepth(d.depth)),
      children: [],
    })
  }
  const roots = []
  for (const d of downline) {
    const node = nodes.get(d.id)
    const parent = nodes.get(d.parent_id)
    if (parent) parent.children.push(node)
    else roots.push(node)
  }

  const members = [...nodes.values()]
  const sum = (f) => members.reduce((a, n) => a + f(n), 0)
  const mine = statsOf(me.user_id)
  const byDepth = (depth, f) => members.filter(n => n.depth === depth).reduce((a, n) => a + f(n), 0)

  const totals = {
    members:            members.length,
    direct:             members.filter(n => n.depth === 1).length,
    by_tier:            members.reduce((a, n) => ({ ...a, [n.tier]: (a[n.tier] || 0) + 1 }), {}),
    org_ca_month_cents: sum(n => n.ca_month_cents),
    org_ca_total_cents: sum(n => n.ca_total_cents),
    org_missions_month: sum(n => n.missions_month),
    org_missions_total: sum(n => n.missions_total),
    // my own figures and the whole (me + organisation)
    own_ca_month_cents: mine.ca_month_cents,
    own_ca_total_cents: mine.ca_total_cents,
    group_ca_month_cents: mine.ca_month_cents + sum(n => n.ca_month_cents),
    group_ca_total_cents: mine.ca_total_cents + sum(n => n.ca_total_cents),
  }

  const l1Month = Math.round(byDepth(1, n => n.ca_month_cents - n.commission_month_cents) * BONUS_RATE.L1)
  const l2Month = Math.round(byDepth(2, n => n.ca_month_cents - n.commission_month_cents) * BONUS_RATE.L2)
  const bonus = {
    l1_rate: BONUS_RATE.L1, l2_rate: BONUS_RATE.L2,
    l1_month_est_cents: l1Month,
    l2_month_est_cents: l2Month,
    total_month_est_cents: l1Month + l2Month,
    note: 'before the task-completion multiplier; paid M+1 after validation',
  }

  return {
    me: { id: me.id, name: me.full_name || '—', tier: me.pac_tier, ...mine },
    tree: roots,
    totals,
    bonus,
  }
}

async function loadNetwork (me) {
  const downline = await getDownline(me.id)
  const stats = await getMemberStats([me.user_id, ...downline.map(d => d.user_id)])
  return buildNetwork(me, downline, stats)
}

module.exports = { getDownline, getMemberStats, buildNetwork, loadNetwork, bonusRateForDepth, MAX_DEPTH }
