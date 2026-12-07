'use strict'
/**
 * lib/pacProgress.js — the upgrade criteria of a PAC agent, in one place.
 *
 * Used by GET /api/pac/progress (full checklist) and GET /api/pac/dashboard (the
 * progress counter), so both always show the same numbers.
 */

/** Row of pac_profiles (+ months_active) → { tier, targetTier, criteria, metCount, totalCount, pct }. */
function buildProgress (p) {
  const adminAvg   = p.admin_score_count  > 0 ? +(p.admin_score_total  / p.admin_score_count ).toFixed(2) : 0
  const clientAvg  = p.client_score_count > 0 ? +(p.client_score_total / p.client_score_count).toFixed(2) : 0
  const onTimeRate = p.missions_completed > 0 ? +(p.missions_on_time / p.missions_completed).toFixed(2) : 0
  const tier = String(p.pac_tier || 'S1').toUpperCase()

  let criteria = null
  let targetTier = null

  if (tier === 'S1') {
    targetTier = 'S2'
    criteria = [
      { key: 'missions',          label: 'Missions completed', value: p.missions_completed, target: 10,   met: p.missions_completed >= 10 },
      { key: 'admin_score',       label: 'Admin score',        value: adminAvg,              target: 4.0,  met: adminAvg >= 4.0 },
      { key: 'on_time_rate',      label: 'On-time rate',       value: onTimeRate,            target: 0.85, met: onTimeRate >= 0.85, format: 'percent' },
      { key: 'double_rejections', label: 'Zero double rejections', value: p.double_rejections, target: 0, met: p.double_rejections === 0, inverse: true },
      { key: 'seniority',         label: 'Platform seniority', value: p.months_active,       target: 6,   met: p.months_active >= 6, format: 'months' },
    ]
  } else if (tier === 'S2') {
    targetTier = 'S3'
    criteria = [
      { key: 'missions',      label: 'Total missions',       value: p.missions_completed,      target: 25,  met: p.missions_completed >= 25 },
      { key: 'l2_missions',   label: 'L2 missions',          value: p.l2_missions_completed,   target: 10,  met: p.l2_missions_completed >= 10 },
      { key: 'admin_score',   label: 'Admin score',          value: adminAvg,                  target: 4.5, met: adminAvg >= 4.5 },
      { key: 'client_score',  label: 'Client score',         value: clientAvg,                 target: 4.3, met: clientAvg >= 4.3 },
      { key: 'on_time_rate',  label: 'On-time rate',         value: onTimeRate,                target: 0.90, met: onTimeRate >= 0.90, format: 'percent' },
      { key: 'supervised_s1', label: 'S1 agents supervised', value: p.supervised_s1_completed, target: 3,   met: p.supervised_s1_completed >= 3 },
      { key: 'no_disputes',   label: 'Zero disputes',        value: p.double_rejections,       target: 0,   met: p.double_rejections === 0, inverse: true },
      { key: 'months_as_s2',  label: 'Months as S2',         value: p.months_as_s2,            target: 12,  met: p.months_as_s2 >= 12, format: 'months' },
    ]
  }

  const metCount   = criteria ? criteria.filter(c => c.met).length : 0
  const totalCount = criteria ? criteria.length : 0
  const pct = totalCount > 0 ? Math.round((metCount / totalCount) * 100) : 100

  return { tier, targetTier, criteria, metCount, totalCount, pct, adminAvg, clientAvg, onTimeRate }
}

module.exports = { buildProgress }
