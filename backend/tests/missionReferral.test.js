'use strict'
/**
 * tests/missionReferral.test.js — S3 → S3 mission referral (lib/missionReferral.js).
 *
 *  - only an approved S3 refers, only to another approved S3, only a mission that is
 *    assigned to them and not yet done; one open proposal per mission;
 *  - accepting moves the mission and records the referrer in one statement, and is
 *    refused once the 72 h are over; declining / expiry leave the mission in place;
 *  - every outcome notifies the other party;
 *  - the referral commission (5 % of the fee) is settled with the agent commission,
 *    paid by B&E: it is subtracted from B&E net revenue (finance, bonus cron).
 * Run: node --test tests/missionReferral.test.js
 */
const { test, describe, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')
const fs     = require('node:fs')

// ── programmable fake db ─────────────────────────────────────────────────────
let calls = []
let handlers = []
const on = (match, result) => handlers.push({ match, result })
const fakeQuery = async (q, params = []) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  calls.push({ sql, params })
  for (const h of handlers) {
    if (typeof h.match === 'string' ? sql.includes(h.match) : h.match(sql, params)) {
      const r = typeof h.result === 'function' ? h.result(sql, params) : h.result
      if (r instanceof Error) throw r
      return r
    }
  }
  return { rows: [] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) } }

const ref = require('../lib/missionReferral')
const { REFERRAL } = require('../lib/pacTiers')
const { SETTLE_SQL } = require('../lib/missionCommission')
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')
const opts = { query: fakeQuery }
const tick = () => new Promise(r => setImmediate(r))
const notified = () => calls.filter(c => c.sql.includes('INSERT INTO notifications')).map(c => ({ user: c.params[0], type: c.params[1] }))

// agents: 1 Sam S3, 2 Lin S3 (other organisation), 3 Bob S2, 4 Kim S3 with pending KYC
const AGENTS = {
  1: { user_id: 1, pac_tier: 'S3', kyc_status: 'approved', full_name: 'Sam' },
  2: { user_id: 2, pac_tier: 's3', kyc_status: 'approved', full_name: 'Lin' },
  3: { user_id: 3, pac_tier: 'S2', kyc_status: 'approved', full_name: 'Bob' },
  4: { user_id: 4, pac_tier: 'S3', kyc_status: 'pending',  full_name: 'Kim' },
}
beforeEach(() => {
  calls = []
  handlers = []
  on('FROM pac_profiles pp WHERE pp.user_id = $1', (sql, p) => ({ rows: AGENTS[p[0]] ? [AGENTS[p[0]]] : [] }))
  on('INSERT INTO notifications', { rows: [{ id: 1 }] })
  on('SELECT email, name FROM users', { rows: [{ email: 'x@pac.test', name: 'X' }] })
  on('SELECT title, company_name, location, fee_usd FROM missions', { rows: [{ company_name: 'Acme', location: 'Lagos', fee_usd: 899 }] })
})

describe('propose', () => {
  test('a mission assigned to the S3, to another S3 → 201, referee notified, 72 h deadline', async () => {
    on('INSERT INTO mission_referrals', { rows: [{ id: 7, mission_id: 10, expires_at: '2026-12-10T10:00:00Z' }] })
    const out = await ref.propose({ referrerId: 1, missionId: 10, refereeId: 2, message: 'Site visit in Lagos' }, opts)
    assert.equal(out.status, 201)
    const ins = calls.find(c => c.sql.includes('INSERT INTO mission_referrals'))
    assert.match(ins.sql, /m\.assigned_to = \$2 AND m\.status = 'assigned'/)
    assert.deepEqual(ins.params, [10, 1, 2, 'Site visit in Lagos', REFERRAL.expiry_hours])
    assert.equal(REFERRAL.expiry_hours, 72)
    await tick()
    assert.deepEqual(notified(), [{ user: 2, type: 'mission_referral_received' }])
  })
  test('refused: not S3, referee not S3 or KYC not approved, self', async () => {
    assert.equal((await ref.propose({ referrerId: 3, missionId: 10, refereeId: 2 }, opts)).body.code, 'REFERRAL_S3_ONLY')
    assert.equal((await ref.propose({ referrerId: 1, missionId: 10, refereeId: 3 }, opts)).body.code, 'REFEREE_NOT_S3')
    assert.equal((await ref.propose({ referrerId: 1, missionId: 10, refereeId: 4 }, opts)).body.code, 'REFEREE_NOT_S3')
    assert.equal((await ref.propose({ referrerId: 1, missionId: 10, refereeId: 1 }, opts)).body.code, 'SELF_REFERRAL')
    assert.equal(calls.filter(c => c.sql.includes('INSERT INTO mission_referrals')).length, 0)
  })
  test('mission not mine / not assigned → 409; already an open proposal → 409', async () => {
    assert.equal((await ref.propose({ referrerId: 1, missionId: 10, refereeId: 2 }, opts)).body.code, 'MISSION_NOT_REFERABLE')
    handlers.unshift({ match: 'INSERT INTO mission_referrals', result: Object.assign(new Error('dup'), { code: '23505' }) })
    assert.equal((await ref.propose({ referrerId: 1, missionId: 10, refereeId: 2 }, opts)).body.code, 'REFERRAL_PENDING')
  })
  test('one open proposal per mission is enforced by the database', () => {
    assert.match(src('migrations/028_mission_referrals.sql'), /CREATE UNIQUE INDEX IF NOT EXISTS uq_mission_referrals_pending\s+ON mission_referrals \(mission_id\) WHERE status = 'pending'/)
  })
})

describe('respond', () => {
  test('accept: one statement moves the mission, records the referrer, then accepts', async () => {
    on("SET status = 'accepted'", { rows: [{ mission_id: 10, referrer_user_id: 1, fee_usd: 899 }] })
    const out = await ref.respond({ referralId: 7, refereeId: 2, accept: true }, opts)
    assert.equal(out.status, 200)
    const sql = calls.find(c => c.sql.includes("SET status = 'accepted'")).sql
    assert.match(sql, /mr\.status = 'pending' AND mr\.expires_at > NOW\(\)\s+FOR UPDATE/)
    assert.match(sql, /SET assigned_to = r\.referee_user_id, referred_by = r\.referrer_user_id/)
    assert.match(sql, /m\.assigned_to = r\.referrer_user_id AND m\.status = 'assigned'/)
    assert.match(sql, /FROM moved\s+WHERE mr\.id = moved\.referral_id/)   // accepted only if the mission moved
    await tick()
    assert.deepEqual(notified(), [{ user: 1, type: 'mission_referral_accepted' }])
  })
  test('accept after 72 h → 409 expired, nothing notified', async () => {
    on('expires_at <= NOW() AS past', { rows: [{ status: 'pending', past: true }] })
    const out = await ref.respond({ referralId: 7, refereeId: 2, accept: true }, opts)
    assert.equal(out.status, 409)
    assert.equal(out.body.referral_status, 'expired')
    await tick()
    assert.deepEqual(notified(), [])
  })
  test("someone else's proposal → 404", async () => {
    assert.equal((await ref.respond({ referralId: 7, refereeId: 2, accept: false }, opts)).status, 404)
  })
  test('decline: the mission stays, the referrer is notified', async () => {
    on("SET status = 'declined'", { rows: [{ mission_id: 10, referrer_user_id: 1 }] })
    assert.equal((await ref.respond({ referralId: 7, refereeId: 2, accept: false }, opts)).status, 200)
    assert.equal(calls.filter(c => /UPDATE missions/.test(c.sql)).length, 0)
    await tick()
    assert.deepEqual(notified(), [{ user: 1, type: 'mission_referral_declined' }])
  })
  test('cancel: only the referrer, the referee is notified', async () => {
    on("SET status = 'cancelled'", (sql, p) => ({ rows: p[1] === 1 ? [{ mission_id: 10, referee_user_id: 2 }] : [] }))
    assert.equal((await ref.cancel({ referralId: 7, referrerId: 1 }, opts)).status, 200)
    await tick()
    assert.deepEqual(notified(), [{ user: 2, type: 'mission_referral_cancelled' }])
  })
})

describe('expiry (cron)', () => {
  test('past 72 h → expired, referrer notified; mission moved on → closed, referee notified', async () => {
    on("SET status = 'expired'", { rows: [{ id: 7, mission_id: 10, referrer_user_id: 1, referee_user_id: 2 }] })
    on("SET status = 'cancelled', responded_at = NOW()\n      FROM missions", { rows: [{ id: 8, mission_id: 11, referee_user_id: 2 }] })
    assert.equal(await ref.expireReferrals(opts), 2)
    await tick()
    assert.deepEqual(notified(), [{ user: 1, type: 'mission_referral_expired' }, { user: 2, type: 'mission_referral_cancelled' }])
  })
  test('runs from the cron jobs', () => {
    assert.match(src('lib/cronJobs.js'), /expireReferrals[\s\S]{0,300}setInterval\(runReferralExpiry/)
  })
})

describe('candidates', () => {
  test('approved S3 agents except me, with no e-mail', async () => {
    on('FROM pac_profiles pp\n     WHERE UPPER(pp.pac_tier) = $1', { rows: [{ user_id: 2, full_name: 'Lin', location: 'Lagos', missions_completed: 40, admin_score: '4.70' }] })
    const c = await ref.listCandidates(1, { ...opts, q: 'Lagos' })
    assert.deepEqual(c, [{ user_id: 2, name: 'Lin', location: 'Lagos', missions_completed: 40, admin_score: 4.7 }])
    const q = calls.find(x => x.sql.includes('UPPER(pp.pac_tier) = $1'))
    assert.deepEqual(q.params, ['S3', 1, 'Lagos'])
    assert.doesNotMatch(q.sql, /email/i)
  })
})

describe('money', () => {
  test('referral commission = 5 % of the fee, settled with the agent commission', () => {
    assert.equal(REFERRAL.rate, 0.05)
    assert.match(SETTLE_SQL, /referral_commission_cents = CASE WHEN m\.referred_by IS NOT NULL\s+THEN ROUND\(m\.fee_usd \* 100 \* 0\.05\)::INTEGER END/)
    assert.match(SETTLE_SQL, /RETURNING[\s\S]*m\.referred_by, m\.referral_commission_cents/)
  })
  test('settlement notifies the referrer', async () => {
    const { settleMissionCommission } = require('../lib/missionCommission')
    on('commission_settled_at   = NOW()', { rows: [{ id: 10, fee_usd: 899, assigned_to: 2, company_name: 'Acme', commission_rate: '0.200',
      commission_amount_cents: 17980, referred_by: 1, referral_commission_cents: 4495 }] })
    await settleMissionCommission(10, opts)
    await tick()
    assert.deepEqual(notified(), [{ user: 2, type: 'commission_earned' }, { user: 1, type: 'referral_commission_earned' }])
  })
  test('B&E net revenue subtracts referral commissions (finance, bonus cron)', () => {
    const fin = src('routes/adminOverview.js')
    assert.match(fin, /net_be_cents: n\(m\.fees_cents\) - n\(m\.commissions_cents\) - n\(m\.referral_cents\)/)
    assert.match(fin, /net_be_month_cents: n\(m\.fees_month_cents\) - n\(m\.commissions_month_cents\) - n\(m\.referral_month_cents\)/)
    assert.match(src('lib/pacBonusCron.js'), /SUM\(m\.commission_amount_cents \+ COALESCE\(m\.referral_commission_cents, 0\)\)/)
  })
})

describe('routes', () => {
  test('every referral route requires PAC 2FA', () => {
    const s = src('routes/pac.js')
    const block = s.slice(s.indexOf('S3 → S3 mission referral'))
    const defs = block.match(/router\.(get|post)\([^\n]*/g)
    assert.equal(defs.length, 4)  // candidates, list, refer, and the accept/decline/cancel loop
    for (const d of defs) assert.match(d, /requirePacMFA/, d)
  })
})
