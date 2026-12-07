'use strict'
/**
 * lib/pacProgress.js — the upgrade criteria of a PAC agent, in one place.
 *
 * Thresholds come from lib/pacTiers.js (upgrade_criteria). The same checklist is
 * used by:
 *   - GET /api/pac/progress and GET /api/pac/dashboard (what the agent sees),
 *   - POST /api/pac/upgrade-request and POST /api/payments/pac-upgrade-checkout
 *     (an upgrade is refused until every criterion is met),
 *   - the nightly achievement cron (eligible_for_s2 / eligible_for_s3 flags).
 * So what an agent sees is exactly what is enforced.
 */
const { PAC_TIERS } = require('./pacTiers')

/**
 * Whole months between a date and now (13 months → 13, not 1).
 * SQL fragment: `MONTHS_SINCE('u.created_at')`.
 */
const monthsSince = (col) =>
  `GREATEST(0, (EXTRACT(YEAR FROM AGE(NOW(), ${col})) * 12 + EXTRACT(MONTH FROM AGE(NOW(), ${col})))::int)`

/** Columns buildProgress needs; `pp` = pac_profiles, `u` = users. */
const PROGRESS_COLUMNS = `
  pp.pac_tier, pp.eligible_for_s2, pp.eligible_for_s3,
  pp.missions_completed, pp.missions_on_time,
  pp.l2_missions_completed, pp.supervised_s1_completed,
  pp.double_rejections,
  pp.admin_score_total, pp.admin_score_count,
  pp.client_score_total, pp.client_score_count,
  pp.promotion_date_s2, pp.promotion_date_s3,
  pp.tier_anniversary, pp.membership_active,
  ${monthsSince('u.created_at')} AS months_active,
  CASE WHEN pp.promotion_date_s2 IS NULL THEN COALESCE(pp.months_as_s2, 0)
       ELSE ${monthsSince('pp.promotion_date_s2')} END AS months_as_s2`

const num = (v) => Number(v) || 0

/** Row of pac_profiles (PROGRESS_COLUMNS) → { tier, targetTier, criteria, metCount, totalCount, pct, eligible, … }. */
function buildProgress (p) {
  const missions   = num(p.missions_completed)
  const adminAvg   = num(p.admin_score_count)  > 0 ? +(num(p.admin_score_total)  / num(p.admin_score_count)).toFixed(2) : 0
  const clientAvg  = num(p.client_score_count) > 0 ? +(num(p.client_score_total) / num(p.client_score_count)).toFixed(2) : 0
  const onTimeRate = missions > 0 ? +(num(p.missions_on_time) / missions).toFixed(2) : 0
  const doubles    = num(p.double_rejections)
  const tier = String(p.pac_tier || 'S1').toUpperCase()

  const atLeast = (key, label, value, target, format) =>
    ({ key, label, value, target, met: value >= target, ...(format ? { format } : {}) })
  const atMost = (key, label, value, target) =>
    ({ key, label, value, target, met: value <= target, inverse: true })

  let criteria = null
  let targetTier = null

  if (tier === 'S1') {
    targetTier = 'S2'
    const c = PAC_TIERS.S2.upgrade_criteria
    criteria = [
      atLeast('missions',     'Missions completed', missions,   c.missions),
      atLeast('admin_score',  'Admin score',        adminAvg,   c.admin_score),
      atLeast('on_time_rate', 'On-time rate',       onTimeRate, c.on_time_rate, 'percent'),
      atMost('double_rejections', 'Zero double rejections', doubles, c.double_rejections),
      atLeast('seniority',    'Platform seniority', num(p.months_active), c.seniority_months, 'months'),
    ]
  } else if (tier === 'S2') {
    targetTier = 'S3'
    const c = PAC_TIERS.S3.upgrade_criteria
    criteria = [
      atLeast('missions',      'Total missions',       missions,                       c.missions),
      atLeast('l2_missions',   'L2 missions',          num(p.l2_missions_completed),   c.l2_missions),
      atLeast('admin_score',   'Admin score',          adminAvg,                       c.admin_score),
      atLeast('client_score',  'Client score',         clientAvg,                      c.client_score),
      atLeast('on_time_rate',  'On-time rate',         onTimeRate,                     c.on_time_rate, 'percent'),
      atLeast('supervised_s1', 'S1 agents supervised', num(p.supervised_s1_completed), c.supervised_s1),
      atMost('no_disputes',    'Zero disputes',        doubles,                        c.double_rejections),
      atLeast('months_as_s2',  'Months as S2',         num(p.months_as_s2),            c.months_as_s2, 'months'),
    ]
  }

  const metCount   = criteria ? criteria.filter(c => c.met).length : 0
  const totalCount = criteria ? criteria.length : 0
  const pct = totalCount > 0 ? Math.round((metCount / totalCount) * 100) : 100
  const eligible = totalCount > 0 && metCount === totalCount

  return { tier, targetTier, criteria, metCount, totalCount, pct, eligible, adminAvg, clientAvg, onTimeRate }
}

/** Loads a PAC's progress by users.id; null when the user has no PAC profile. */
async function loadProgress (query, userId) {
  const { rows } = await query(
    `SELECT ${PROGRESS_COLUMNS}
       FROM pac_profiles pp JOIN users u ON u.id = pp.user_id
      WHERE pp.user_id = $1 LIMIT 1`,
    [userId]
  )
  if (!rows.length) return null
  return { row: rows[0], ...buildProgress(rows[0]) }
}

/** 400 body for a refused upgrade: the unmet criteria. */
const unmetResponse = (progress) => ({
  error: `Upgrade to ${progress.targetTier} requires every criterion: ${progress.metCount}/${progress.totalCount} met.`,
  code: 'UPGRADE_CRITERIA_NOT_MET',
  target_tier: progress.targetTier,
  met: progress.metCount,
  total: progress.totalCount,
  unmet: progress.criteria.filter(c => !c.met).map(({ key, value, target }) => ({ key, value, target })),
})

module.exports = { buildProgress, loadProgress, unmetResponse, PROGRESS_COLUMNS, monthsSince }
