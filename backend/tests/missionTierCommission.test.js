'use strict'
/**
 * tests/missionTierCommission.test.js — who may work which mission, and when the
 * PAC commission is earned.
 *
 *  - S1 works S1 missions only; S2 works S1 and S2; S3 works S1, S2 and S3. Enforced
 *    on the list, the detail, the PDF, accept (in the UPDATE itself) and admin assign.
 *  - A new mission requires the tier of its level unless the admin chooses another.
 *  - Admin assign notifies the agent (it used to email the company).
 *  - The commission is settled once, when the mission is completed AND paid, at the
 *    rate of the agent's tier (lib/missionCommission.js), from every path.
 *  - Earnings are dated by the later of payment and completion.
 * Run: node --test tests/missionTierCommission.test.js
 */
const { test, describe, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')
const fs     = require('node:fs')

process.env.JWT_SECRET         = process.env.JWT_SECRET || 'test-secret-mission-tier'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-mission-tier'

// user id → tier (all KYC-approved)
const AGENTS = { 31: 'S1', 32: 'S2', 33: 'S3' }
// mission id → required tier
const MISSIONS = { 1: 'S1', 2: 'S2', 3: 'S3' }
let calls = []
let settleRow = null
const fakeQuery = async (q, params = []) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  calls.push({ sql, params })
  if (sql.includes('token_blacklist')) return { rows: [] }
  if (sql.includes('totp_enabled')) return { rows: [{ totp_enabled: true }] }
  if (sql.includes('SELECT pac_tier FROM pac_profiles')) return { rows: AGENTS[params[0]] ? [{ pac_tier: AGENTS[params[0]] }] : [] }
  if (sql.includes('SELECT kyc_status, pac_tier FROM pac_profiles')) {
    return { rows: AGENTS[params[0]] ? [{ kyc_status: 'approved', pac_tier: AGENTS[params[0]] }] : [] }
  }
  if (sql.includes('JOIN pac_profiles pp ON pp.user_id = u.id')) {
    const id = params[0]
    return { rows: AGENTS[id] ? [{ id, name: `Agent ${id}`, email: `agent${id}@pac.test`, pac_tier: AGENTS[id], kyc_status: 'approved' }] : [] }
  }
  if (sql.includes('SELECT status, pac_tier_required FROM missions')) {
    return { rows: MISSIONS[params[0]] ? [{ status: 'available', pac_tier_required: MISSIONS[params[0]] }] : [] }
  }
  if (sql.includes("UPDATE missions SET assigned_to = $1, status = 'assigned'")) {
    // accept: the tier filter is in the UPDATE — emulate it
    const [userId, missionId, tiers] = params
    return { rows: tiers.includes(MISSIONS[missionId]) ? [{ id: missionId, status: 'assigned', assigned_to: userId, company_name: 'Acme' }] : [] }
  }
  if (sql.includes('UPDATE missions SET') && sql.includes('assigned_to = $1')) {
    return { rows: [{ id: params[1], status: 'assigned', assigned_to: params[0], company_name: 'Acme', location: 'Dubai', fee_usd: 499 }] }
  }
  if (sql.includes('commission_settled_at   = NOW()')) return { rows: settleRow ? [settleRow] : [] }
  if (sql.includes('INSERT INTO notifications')) return { rows: [{ id: 1 }] }
  if (sql.includes('INSERT INTO missions')) return { rows: [{ id: 9, pac_tier_required: params[8], level: params[7] }] }
  return { rows: [] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) } }

const express = require('express')
const jwt     = require('jsonwebtoken')
const { allowedTiers, canWorkTier, tierForLevel, PAC_TIERS } = require('../lib/pacTiers')
const { settleMissionCommission, SETTLE_SQL, TIER_RATE_SQL } = require('../lib/missionCommission')

const bearer = (id, role) => ({ Authorization: `Bearer ${jwt.sign({ id, role }, process.env.JWT_SECRET)}`, 'Content-Type': 'application/json' })
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')

describe('tier rule (lib/pacTiers.js)', () => {
  test('S1 → S1; S2 → S1, S2; S3 → S1, S2, S3; unknown → none', () => {
    assert.deepEqual(allowedTiers('S1'), ['S1'])
    assert.deepEqual(allowedTiers('s2'), ['S1', 'S2'])
    assert.deepEqual(allowedTiers('S3'), ['S1', 'S2', 'S3'])
    assert.deepEqual(allowedTiers(null), [])
  })
  test('canWorkTier: a missing required tier means S1', () => {
    for (const [agent, req, ok] of [['S1', 'S1', true], ['S1', 'S2', false], ['S1', 'S3', false], ['S2', 'S1', true],
      ['S2', 'S3', false], ['S3', 'S2', true], ['S1', null, true], [null, 'S1', false]]) {
      assert.equal(canWorkTier(agent, req), ok, `${agent} on ${req}`)
    }
  })
  test('mission level → default tier', () => {
    assert.deepEqual([1, 2, 3, null, 7].map(tierForLevel), ['S1', 'S2', 'S3', 'S1', 'S1'])
  })
})

describe('routes', () => {
  let server, base
  before(async () => {
    const app = express()
    app.use(express.json())
    app.use('/api/pac', require('../routes/pac'))
    app.use('/api/admin', require('../routes/admin'))
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => { await new Promise((r) => server.close(r)) })
  beforeEach(() => { calls = []; settleRow = null })

  const accept = (userId, missionId) => fetch(`${base}/api/pac/missions/${missionId}/accept`, { method: 'POST', headers: bearer(userId, 'pac'), body: '{}' })

  for (const [userId, tiers] of [[31, ['S1']], [32, ['S1', 'S2']], [33, ['S1', 'S2', 'S3']]]) {
    test(`GET /missions for ${AGENTS[userId]}: open missions filtered to ${tiers.join(', ')}`, async () => {
      assert.equal((await fetch(`${base}/api/pac/missions`, { headers: bearer(userId, 'pac') })).status, 200)
      const c = calls.find(x => x.sql.includes('FROM missions') && x.sql.includes('ORDER BY'))
      assert.match(c.sql, /status = 'available' AND COALESCE\(pac_tier_required, 'S1'\) = ANY\(\$2::text\[\]\)\) OR assigned_to = \$1/)
      assert.deepEqual(c.params, [userId, tiers])
    })
  }

  test('GET /missions/:id applies the same rule', async () => {
    await fetch(`${base}/api/pac/missions/3`, { headers: bearer(31, 'pac') })
    const c = calls.find(x => x.sql.includes('pac_agent_email'))
    assert.match(c.sql, /COALESCE\(m\.pac_tier_required, 'S1'\) = ANY\(\$3::text\[\]\)/)
    assert.deepEqual(c.params, [3, 31, ['S1']])
  })

  test('S1 cannot accept an S2 or S3 mission (403 TIER_NOT_ALLOWED)', async () => {
    for (const id of [2, 3]) {
      const res = await accept(31, id)
      assert.equal(res.status, 403)
      const body = await res.json()
      assert.equal(body.code, 'TIER_NOT_ALLOWED')
      assert.equal(body.required_tier, MISSIONS[id])
    }
  })
  test('S2 accepts S1 and S2, not S3; S3 accepts all', async () => {
    assert.equal((await accept(32, 1)).status, 200)
    assert.equal((await accept(32, 2)).status, 200)
    assert.equal((await accept(32, 3)).status, 403)
    for (const id of [1, 2, 3]) assert.equal((await accept(33, id)).status, 200)
  })

  const assign = (agentId, missionId) => fetch(`${base}/api/admin/missions/${missionId}/assign`, {
    method: 'PATCH', headers: bearer(1, 'admin'), body: JSON.stringify({ pac_user_id: agentId }),
  })
  test('admin cannot assign a mission above the agent tier (409), mission untouched', async () => {
    const res = await assign(31, 3)
    assert.equal(res.status, 409)
    assert.equal((await res.json()).code, 'TIER_NOT_ALLOWED')
    assert.equal(calls.filter(x => x.sql.includes('UPDATE missions')).length, 0)
  })
  test('admin assign notifies the agent in-app (not the company)', async () => {
    assert.equal((await assign(33, 2)).status, 200)
    await new Promise(r => setImmediate(r))
    const n = calls.find(x => x.sql.includes('INSERT INTO notifications'))
    assert.equal(n.params[0], 33)
    assert.equal(n.params[1], 'mission_assigned')
    assert.equal(calls.filter(x => x.sql.includes('FROM companies c JOIN users u')).length, 0)
  })

  test('admin create: tier defaults to the level tier', async () => {
    const res = await fetch(`${base}/api/admin/missions`, { method: 'POST', headers: bearer(1, 'admin'), body: JSON.stringify({ title: 'Visit', level: 3 }) })
    assert.equal(res.status, 201)
    const ins = calls.find(x => x.sql.includes('INSERT INTO missions'))
    assert.equal(ins.params[8], 'S3')
  })

  test('completing a mission tries to settle its commission', async () => {
    await fetch(`${base}/api/pac/missions/1/complete`, {
      method: 'POST', headers: bearer(31, 'pac'), body: JSON.stringify({ report_text: 'Site visited, all good.', outcome: 'pass' }),
    })
    // the fake UPDATE ... completed returns no row → 404 before settlement; settlement wiring is checked in source below
    assert.match(src('routes/pac.js'), /res\.json\(\{ message: 'Mission completed', mission \}\)[\s\S]{0,300}settleMissionCommission\(missionId\)/)
  })
})

describe('commission settlement (lib/missionCommission.js)', () => {
  beforeEach(() => { calls = []; settleRow = null })

  test('only a completed, paid, assigned, unsettled mission is settled', () => {
    for (const cond of ["m.status = 'completed'", 'm.payment_confirmed_at IS NOT NULL', 'pp.user_id = m.assigned_to', 'm.commission_settled_at IS NULL']) {
      assert.ok(SETTLE_SQL.includes(cond), cond)
    }
  })
  test('rate = the agent tier rate from PAC_TIERS', () => {
    for (const t of Object.values(PAC_TIERS)) assert.ok(TIER_RATE_SQL.includes(`WHEN '${t.code}' THEN ${t.commission_rate}`))
  })
  test('nothing due → null, no notification', async () => {
    assert.equal(await settleMissionCommission(5, { query: fakeQuery }), null)
    assert.equal(calls.filter(x => x.sql.includes('INSERT INTO notifications')).length, 0)
  })
  test('due → settled row returned and the agent notified once', async () => {
    settleRow = { id: 5, fee_usd: 899, assigned_to: 33, company_name: 'Acme', commission_rate: '0.200', commission_amount_cents: 17980 }
    const m = await settleMissionCommission(5, { query: fakeQuery })
    assert.equal(m.commission_amount_cents, 17980)
    await new Promise(r => setImmediate(r))
    const n = calls.filter(x => x.sql.includes('INSERT INTO notifications'))
    assert.equal(n.length, 1)
    assert.equal(n[0].params[0], 33)
    assert.equal(n[0].params[1], 'commission_earned')
  })
})

describe('every payment path uses the shared settlement', () => {
  test('Stripe webhook: confirms the payment only, then settles (no commission at payment time)', () => {
    const s = src('routes/payments.js')
    const block = s.slice(s.indexOf("if (sesSubType === 'mission_fee'"), s.indexOf("return res.json({ received: true })", s.indexOf("if (sesSubType === 'mission_fee'")))
    assert.doesNotMatch(block, /commission_amount_cents\s*=/)
    assert.doesNotMatch(block, /sendMissionCommissionEarned/)
    assert.match(block, /settleMissionCommission\(missionId\)/)
  })
  test('admin manual confirmation settles through the same function', () => {
    const s = src('routes/admin.js')
    assert.doesNotMatch(s, /commission_amount_cents = COALESCE\(\$4/)
    assert.match(s, /if \(payment_confirmed && !mission\.payment_confirmed_at\) \{\s*settled = await settleMissionCommission\(missionId\)/)
  })
  test('auto Level 3 site inspection requires an S3 agent', () => {
    assert.match(src('routes/payments.js'), /fee_usd, level, pac_tier_required\)\s*SELECT \$1, \$2, \$3, 'site_inspection', \$4, 'available', \$5, 3, 'S3'/)
  })
  test('a cancelled mission cannot be paid', () => {
    assert.match(src('routes/payments.js'), /mission\.status === 'cancelled'[\s\S]{0,120}MISSION_CANCELLED/)
  })
  test('earnings are dated by the later of payment and completion everywhere', () => {
    for (const f of ['lib/pacNetwork.js', 'routes/pacDashboard.js', 'routes/adminOverview.js', 'lib/pacBonusCron.js']) {
      const s = src(f)
      assert.match(s, /GREATEST\((m\.)?payment_confirmed_at, (m\.)?completed_at\)/, f)
      assert.doesNotMatch(s, /date_trunc\('month', (m\.)?payment_confirmed_at\)|FROM m\.payment_confirmed_at\)|payment_confirmed_at >= \$\{MONTH\}/, f)
    }
  })
  test('migration 027 adds the settlement columns idempotently', () => {
    const s = src('migrations/027_mission_commission_settlement.sql')
    assert.match(s, /ADD COLUMN IF NOT EXISTS commission_settled_at TIMESTAMPTZ/)
    assert.match(s, /ADD COLUMN IF NOT EXISTS commission_rate NUMERIC/)
    assert.doesNotMatch(s, /^\s*(UPDATE|DELETE)/im)
  })
})
