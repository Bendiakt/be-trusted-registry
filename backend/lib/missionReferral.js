'use strict'
/**
 * lib/missionReferral.js — S3 → S3 mission referral.
 *
 * An S3 holding a mission (assigned to them, not started elsewhere) proposes it to
 * another S3 picked from the list of available S3 agents (e.g. one based in the
 * country of a site visit). The proposal is open REFERRAL.expiry_hours (72 h):
 *   - accepted  → the mission moves to the other S3; the proposer becomes its
 *                 referrer (missions.referred_by) and is notified;
 *   - declined  → the mission stays with the proposer, who is notified;
 *   - expired   → same, done automatically by expireReferrals() (cron) and
 *                 refused at accept time if the cron has not run yet;
 *   - cancelled → by the proposer while open, or automatically when the mission
 *                 is no longer the proposer's to give.
 * When the mission is completed AND paid, lib/missionCommission.js fixes the
 * referral commission (REFERRAL.rate × fee, paid by B&E) with the agent commission
 * and notifies the referrer.
 *
 * Every state change is one conditional UPDATE, so two concurrent clicks cannot
 * both succeed. Functions return { status, body } for the route to send.
 */
const { query: defaultQuery } = require('../db')
const { REFERRAL, normalizeTier } = require('./pacTiers')

const notifyLazy = () => ({
  createNotification:    require('./notify').createNotification,
  sendPacReferralNotice: require('./mailer').sendPacReferralNotice,
})

/** In-app notification + email to one user; never throws. */
async function notify (query, userId, { type, title, body, lines }) {
  try {
    const { createNotification, sendPacReferralNotice } = notifyLazy()
    createNotification(userId, { type, title, body, link: '/pac' })
    const { rows } = await query('SELECT email, name FROM users WHERE id = $1 LIMIT 1', [userId])
    if (rows[0]) sendPacReferralNotice({ email: rows[0].email, name: rows[0].name, subject: title, lines: lines || [body] }).catch(() => {})
  } catch (e) {
    console.error(JSON.stringify({ event: 'mission_referral.notify_error', userId, type, err: e.message }))
  }
}

/** PAC profile used for the checks: { user_id, pac_tier, kyc_status, full_name }. */
async function agent (query, userId) {
  const { rows } = await query(
    `SELECT pp.user_id, pp.pac_tier, pp.kyc_status, pp.full_name, pp.location
       FROM pac_profiles pp WHERE pp.user_id = $1 LIMIT 1`, [userId])
  const a = rows[0]
  return a ? { ...a, pac_tier: normalizeTier(a.pac_tier) } : null
}
const isActiveS3 = (a) => !!a && a.pac_tier === REFERRAL.tier && a.kyc_status === 'approved'

/**
 * S3 agents another S3 can refer to: approved KYC, not the viewer. Name, location
 * and track record only — no e-mail (they are usually in another organisation).
 */
async function listCandidates (userId, { query = defaultQuery, q = null } = {}) {
  const { rows } = await query(`
    SELECT pp.user_id, pp.full_name, pp.location, pp.missions_completed,
           CASE WHEN pp.admin_score_count > 0 THEN ROUND(pp.admin_score_total::numeric / pp.admin_score_count, 2) END AS admin_score
      FROM pac_profiles pp
     WHERE UPPER(pp.pac_tier) = $1 AND pp.kyc_status = 'approved' AND pp.user_id <> $2
       AND ($3::text IS NULL OR pp.location ILIKE '%' || $3 || '%' OR pp.full_name ILIKE '%' || $3 || '%')
     ORDER BY pp.location NULLS LAST, pp.full_name
     LIMIT 200`, [REFERRAL.tier, userId, q ? String(q).slice(0, 80) : null])
  return rows.map(r => ({
    user_id: r.user_id, name: r.full_name || '—', location: r.location || null,
    missions_completed: Number(r.missions_completed || 0),
    admin_score: r.admin_score != null ? Number(r.admin_score) : null,
  }))
}

/** Proposals sent and received by a user (latest 100). */
async function listForUser (userId, { query = defaultQuery } = {}) {
  const { rows } = await query(`
    SELECT r.id, r.mission_id, r.status, r.message, r.created_at, r.expires_at, r.responded_at,
           r.referrer_user_id, r.referee_user_id,
           fp.full_name AS referrer_name, tp.full_name AS referee_name,
           m.title, m.company_name, m.location, m.fee_usd, m.status AS mission_status,
           m.referral_commission_cents
      FROM mission_referrals r
      JOIN missions m ON m.id = r.mission_id
      LEFT JOIN pac_profiles fp ON fp.user_id = r.referrer_user_id
      LEFT JOIN pac_profiles tp ON tp.user_id = r.referee_user_id
     WHERE r.referrer_user_id = $1 OR r.referee_user_id = $1
     ORDER BY (r.status = 'pending') DESC, r.created_at DESC
     LIMIT 100`, [userId])
  const shape = (r) => ({
    id: r.id, mission_id: r.mission_id, status: r.status, message: r.message || null,
    created_at: r.created_at, expires_at: r.expires_at, responded_at: r.responded_at,
    mission: { title: r.title || null, company_name: r.company_name || null, location: r.location || null,
               fee_usd: r.fee_usd ?? null, status: r.mission_status },
    referrer: { user_id: r.referrer_user_id, name: r.referrer_name || '—' },
    referee:  { user_id: r.referee_user_id,  name: r.referee_name  || '—' },
    referral_commission_cents: r.referral_commission_cents ?? null,
  })
  return {
    rate: REFERRAL.rate, expiry_hours: REFERRAL.expiry_hours,
    sent:     rows.filter(r => r.referrer_user_id === userId).map(shape),
    received: rows.filter(r => r.referee_user_id === userId).map(shape),
  }
}

/** S3 `referrerId` proposes mission `missionId` to S3 `refereeId`. */
async function propose ({ referrerId, missionId, refereeId, message = null }, { query = defaultQuery } = {}) {
  if (!Number.isInteger(missionId) || !Number.isInteger(refereeId)) return { status: 400, body: { error: 'mission and referee are required' } }
  if (refereeId === referrerId) return { status: 400, body: { error: 'You cannot refer a mission to yourself', code: 'SELF_REFERRAL' } }

  const [from, to] = await Promise.all([agent(query, referrerId), agent(query, refereeId)])
  if (!isActiveS3(from)) return { status: 403, body: { error: 'Only approved S3 agents can refer a mission', code: 'REFERRAL_S3_ONLY' } }
  if (!isActiveS3(to))   return { status: 400, body: { error: 'The referee must be an approved S3 agent', code: 'REFEREE_NOT_S3' } }

  const clean = message ? String(message).trim().slice(0, 1000) || null : null
  let rows
  try {
    // The mission must be the referrer's, assigned and not yet done; the partial unique
    // index keeps at most one open proposal per mission.
    ({ rows } = await query(`
      INSERT INTO mission_referrals (mission_id, referrer_user_id, referee_user_id, message, expires_at)
      SELECT m.id, $2, $3, $4, NOW() + make_interval(hours => $5)
        FROM missions m
       WHERE m.id = $1 AND m.assigned_to = $2 AND m.status = 'assigned'
      RETURNING id, mission_id, expires_at`, [missionId, referrerId, refereeId, clean, REFERRAL.expiry_hours]))
  } catch (e) {
    if (e.code === '23505') return { status: 409, body: { error: 'This mission already has an open proposal', code: 'REFERRAL_PENDING' } }
    throw e
  }
  if (!rows.length) return { status: 409, body: { error: 'Only a mission assigned to you and not yet completed can be referred', code: 'MISSION_NOT_REFERABLE' } }

  const r = rows[0]
  const m = (await query('SELECT title, company_name, location, fee_usd FROM missions WHERE id = $1', [missionId])).rows[0] || {}
  const commissionUsd = Math.round((m.fee_usd || 0) * REFERRAL.rate * 100) / 100
  notify(query, refereeId, {
    type: 'mission_referral_received',
    title: `Mission #${missionId} proposed to you by ${from.full_name || 'an S3 agent'}`,
    body: `${m.company_name || ''} — ${m.location || 'Location TBD'}. Answer within ${REFERRAL.expiry_hours} h.`,
    lines: [
      `${from.full_name || 'An S3 agent'} proposes mission #${missionId} (${m.company_name || ''}, ${m.location || 'location TBD'}, fee $${m.fee_usd ?? '—'}) to you.`,
      clean ? `Message: ${clean}` : null,
      `Accept or decline in the PAC Portal within ${REFERRAL.expiry_hours} hours; after that the proposal expires.`,
    ].filter(Boolean),
  })
  console.log(JSON.stringify({ event: 'mission_referral.proposed', referralId: r.id, missionId, referrerId, refereeId, referralCommissionUsdIfPaid: commissionUsd }))
  return { status: 201, body: { referral: { id: r.id, mission_id: r.mission_id, status: 'pending', expires_at: r.expires_at } } }
}

/** The referee accepts (`accept` true) or declines an open proposal. */
async function respond ({ referralId, refereeId, accept }, { query = defaultQuery } = {}) {
  if (accept) {
    const me = await agent(query, refereeId)
    if (!isActiveS3(me)) return { status: 403, body: { error: 'Only approved S3 agents can take a referred mission', code: 'REFERRAL_S3_ONLY' } }
    // One statement: lock the open, unexpired proposal; move the mission only if it is
    // still the referrer's and not started; mark the proposal accepted only if the
    // mission moved. Either both happen or nothing does.
    const { rows } = await query(`
      WITH r AS (
        SELECT mr.id, mr.mission_id, mr.referrer_user_id, mr.referee_user_id
          FROM mission_referrals mr
         WHERE mr.id = $1 AND mr.referee_user_id = $2 AND mr.status = 'pending' AND mr.expires_at > NOW()
         FOR UPDATE
      ), moved AS (
        UPDATE missions m SET assigned_to = r.referee_user_id, referred_by = r.referrer_user_id, updated_at = NOW()
          FROM r
         WHERE m.id = r.mission_id AND m.assigned_to = r.referrer_user_id AND m.status = 'assigned'
        RETURNING m.id AS mission_id, m.fee_usd, r.referrer_user_id, r.id AS referral_id
      )
      UPDATE mission_referrals mr SET status = 'accepted', responded_at = NOW()
        FROM moved
       WHERE mr.id = moved.referral_id
      RETURNING moved.mission_id, moved.referrer_user_id, moved.fee_usd`, [referralId, refereeId])
    if (!rows.length) return closedOrMissing(query, referralId, refereeId, 'referee_user_id')
    const x = rows[0]
    notify(query, x.referrer_user_id, {
      type: 'mission_referral_accepted',
      title: `${me.full_name || 'The S3 agent'} accepted mission #${x.mission_id}`,
      body: `You will earn ${Math.round(REFERRAL.rate * 100)} % of the $${x.fee_usd ?? '—'} fee once the mission is completed and paid.`,
    })
    console.log(JSON.stringify({ event: 'mission_referral.accepted', referralId, missionId: x.mission_id, referrerId: x.referrer_user_id, refereeId }))
    return { status: 200, body: { message: 'Mission accepted', mission_id: x.mission_id } }
  }

  const { rows } = await query(`
    UPDATE mission_referrals SET status = 'declined', responded_at = NOW()
     WHERE id = $1 AND referee_user_id = $2 AND status = 'pending'
    RETURNING mission_id, referrer_user_id`, [referralId, refereeId])
  if (!rows.length) return closedOrMissing(query, referralId, refereeId, 'referee_user_id')
  const me = await agent(query, refereeId)
  notify(query, rows[0].referrer_user_id, {
    type: 'mission_referral_declined',
    title: `${me?.full_name || 'The S3 agent'} declined mission #${rows[0].mission_id}`,
    body: 'The mission stays with you. You can propose it to another S3 agent.',
  })
  return { status: 200, body: { message: 'Proposal declined' } }
}

/** The referrer withdraws an open proposal. */
async function cancel ({ referralId, referrerId }, { query = defaultQuery } = {}) {
  const { rows } = await query(`
    UPDATE mission_referrals SET status = 'cancelled', responded_at = NOW()
     WHERE id = $1 AND referrer_user_id = $2 AND status = 'pending'
    RETURNING mission_id, referee_user_id`, [referralId, referrerId])
  if (!rows.length) return closedOrMissing(query, referralId, referrerId, 'referrer_user_id')
  notify(query, rows[0].referee_user_id, {
    type: 'mission_referral_cancelled',
    title: `Proposal for mission #${rows[0].mission_id} withdrawn`,
    body: 'The proposing agent withdrew this proposal.',
  })
  return { status: 200, body: { message: 'Proposal withdrawn' } }
}

/** 404 when the proposal is not the user's; 409 with its state otherwise. */
async function closedOrMissing (query, referralId, userId, col) {
  const { rows } = await query(
    `SELECT status, expires_at <= NOW() AS past FROM mission_referrals WHERE id = $1 AND ${col} = $2 LIMIT 1`,
    [referralId, userId])
  if (!rows.length) return { status: 404, body: { error: 'Proposal not found' } }
  const st = rows[0].status === 'pending' && rows[0].past ? 'expired' : rows[0].status
  if (st === 'pending') return { status: 409, body: { error: 'The mission is no longer available for this proposal', code: 'MISSION_NOT_REFERABLE' } }
  return { status: 409, body: { error: `This proposal is ${st}`, code: 'REFERRAL_CLOSED', referral_status: st } }
}

/**
 * Cron: close open proposals that are past their deadline, or whose mission is no
 * longer the referrer's to give (completed, cancelled or reassigned). The referrer
 * (and, for a closed mission, the referee) is notified. Returns the number closed.
 */
async function expireReferrals ({ query = defaultQuery } = {}) {
  const expired = await query(`
    UPDATE mission_referrals SET status = 'expired', responded_at = NOW()
     WHERE status = 'pending' AND expires_at <= NOW()
    RETURNING id, mission_id, referrer_user_id, referee_user_id`)
  for (const r of expired.rows) {
    notify(query, r.referrer_user_id, {
      type: 'mission_referral_expired',
      title: `Proposal for mission #${r.mission_id} expired`,
      body: `No answer within ${REFERRAL.expiry_hours} h: the mission stays with you.`,
    })
  }
  const stale = await query(`
    UPDATE mission_referrals mr SET status = 'cancelled', responded_at = NOW()
      FROM missions m
     WHERE mr.status = 'pending' AND m.id = mr.mission_id
       AND (m.status <> 'assigned' OR m.assigned_to IS DISTINCT FROM mr.referrer_user_id)
    RETURNING mr.id, mr.mission_id, mr.referee_user_id`)
  for (const r of stale.rows) {
    notify(query, r.referee_user_id, {
      type: 'mission_referral_cancelled',
      title: `Proposal for mission #${r.mission_id} closed`,
      body: 'This mission is no longer available.',
    })
  }
  const n = expired.rows.length + stale.rows.length
  if (n) console.log(JSON.stringify({ event: 'mission_referral.expired', expired: expired.rows.length, closed: stale.rows.length }))
  return n
}

module.exports = { listCandidates, listForUser, propose, respond, cancel, expireReferrals }
