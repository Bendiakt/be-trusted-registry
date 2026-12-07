'use strict'
/**
 * tests/pacDashboard.test.js — PAC counters and organisation view.
 *
 *   lib/pacNetwork.js buildNetwork  tree, totals, bonus estimates (same rules as the
 *                                   monthly bonus cron: L1 5 % / L2 2 % of net B&E revenue)
 *   lib/pacProgress.js              shared criteria (dashboard = progress page)
 *   GET /api/pac/dashboard, /network  role, 2FA, no e-mail in the network
 * Run: node --test tests/pacDashboard.test.js
 */
const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')

process.env.JWT_SECRET         = process.env.JWT_SECRET || 'test-secret-pac-dashboard'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-pac-dashboard'

// ── Fake database ────────────────────────────────────────────────────────────
// S3 (pac 1, user 101) → S2 (pac 2, user 102) → S1 (pac 3, user 103) and S1 (pac 4, user 104)
const PROFILES = {
  101: { id: 1, user_id: 101, full_name: 'Sam Senior', pac_tier: 'S3', commission_rate: '0.20', kyc_status: 'approved', membership_active: true, missions_completed: 30, missions_on_time: 27, admin_score_total: 45, admin_score_count: 10, client_score_total: 44, client_score_count: 10, double_rejections: 0, months_active: 20 },
  103: { id: 3, user_id: 103, full_name: 'Ana Associate', pac_tier: 'S1', commission_rate: '0.10', kyc_status: 'approved', membership_active: false, missions_completed: 4, missions_on_time: 4, admin_score_total: 18, admin_score_count: 4, client_score_total: 0, client_score_count: 0, double_rejections: 0, months_active: 2 },
}
const DOWNLINE_OF = {
  1: [
    { id: 2, parent_id: 1, depth: 1, user_id: 102, full_name: 'Bob Certified', pac_tier: 'S2', location: 'Dubai', supervision_score: '4.5', email: 'bob@pac.test' },
    { id: 3, parent_id: 2, depth: 2, user_id: 103, full_name: 'Ana Associate', pac_tier: 'S1', location: 'Paris', supervision_score: null, email: 'ana@pac.test' },
    { id: 4, parent_id: 2, depth: 2, user_id: 104, full_name: 'Carl Associate', pac_tier: 'S1', location: 'Lyon', supervision_score: null, email: 'carl@pac.test' },
  ],
  3: [],
}
// figures in cents: CA and commission paid to the member
const STATS = {
  101: { ca_m: 89900, com_m: 17980, ca_t: 500000, com_t: 100000, n_m: 1, n_t: 6 },
  102: { ca_m: 49900, com_m: 7485,  ca_t: 200000, com_t: 30000,  n_m: 1, n_t: 4 },
  103: { ca_m: 29900, com_m: 2990,  ca_t: 59800,  com_t: 5980,   n_m: 1, n_t: 2 },
  104: { ca_m: 0,     com_m: 0,     ca_t: 29900,  com_t: 2990,   n_m: 0, n_t: 1 },
}
const fakeQuery = async (q, params = []) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  if (sql.includes('token_blacklist')) return { rows: [] }
  if (sql.includes('SELECT totp_enabled FROM users')) return { rows: [{ totp_enabled: params[0] !== 199 }] }
  if (sql.includes('FROM pac_profiles pp') && sql.includes('JOIN users u')) return { rows: PROFILES[params[0]] ? [{ ...PROFILES[params[0]] }] : [] }
  if (sql.includes('WITH RECURSIVE org')) return { rows: DOWNLINE_OF[params[0]] || [] }
  if (sql.includes('WHERE m.assigned_to = ANY')) {
    return { rows: params[0].filter(id => STATS[id]).map(id => ({
      user_id: id, missions_total: STATS[id].n_t, missions_month: STATS[id].n_m,
      ca_total_cents: STATS[id].ca_t, ca_month_cents: STATS[id].ca_m,
      commission_total_cents: STATS[id].com_t, commission_month_cents: STATS[id].com_m, in_progress: 0,
    })) }
  }
  if (sql.includes('FROM missions WHERE assigned_to = $1')) {
    return { rows: [{ completed_total: 6, completed_month: 1, in_progress: 1, awaiting_payment: 1, earned_total: 100000, earned_month: 17980, earned_last_month: 5000, pending: 9980, ca_total: 500000 }] }
  }
  if (sql.includes('AS ahead')) return { rows: [{ ahead: 2, total: 7 }] }
  if (sql.includes('WITH RECURSIVE up')) {
    // Ana (3) → Bob (2, S2) → Sam (1, S3); the query only follows active links
    return { rows: params[0] === 3 ? [
      { depth: 1, full_name: 'Bob Certified', pac_tier: 'S2', email: 'bob@pac.test' },
      { depth: 2, full_name: 'Sam Senior', pac_tier: 'S3', email: 'sam@pac.test' },
    ] : [] }
  }
  if (sql.includes("status = 'available'")) return { rows: [{ n: 5 }] }
  if (sql.includes('FROM pac_bonus_payouts')) return { rows: [{ paid_total: 12345 }] }
  if (sql.includes("status = 'pending'")) return { rows: [{ n: 1 }] }
  return { rows: [] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) } }

const express = require('express')
const jwt     = require('jsonwebtoken')
const { buildNetwork, bonusRateForDepth } = require('../lib/pacNetwork')
const { buildProgress } = require('../lib/pacProgress')
const { BONUS_RATE } = require('../lib/pacTiers')

const statsFor = (id) => ({
  missions_total: STATS[id].n_t, missions_month: STATS[id].n_m,
  ca_total_cents: STATS[id].ca_t, ca_month_cents: STATS[id].ca_m,
  commission_total_cents: STATS[id].com_t, commission_month_cents: STATS[id].com_m, in_progress: 0,
})

describe('buildNetwork (pure)', () => {
  const me = { id: 1, user_id: 101, full_name: 'Sam Senior', pac_tier: 'S3' }
  const net = buildNetwork(me, DOWNLINE_OF[1], { 101: statsFor(101), 102: statsFor(102), 103: statsFor(103), 104: statsFor(104) })

  test('tree S3 → S2 → two S1', () => {
    assert.equal(net.tree.length, 1)
    assert.equal(net.tree[0].name, 'Bob Certified')
    assert.deepEqual(net.tree[0].children.map(c => c.name), ['Ana Associate', 'Carl Associate'])
  })
  test('totals: members, CA of the organisation and of the whole group', () => {
    assert.equal(net.totals.members, 3)
    assert.equal(net.totals.direct, 1)
    assert.deepEqual(net.totals.by_tier, { S2: 1, S1: 2 })
    assert.equal(net.totals.org_ca_month_cents, 49900 + 29900)
    assert.equal(net.totals.group_ca_month_cents, 89900 + 49900 + 29900)
    assert.equal(net.totals.own_ca_total_cents, 500000)
  })
  test('bonus estimate = L1 5 % of net of direct members + L2 2 % of net of their members', () => {
    const l1 = Math.round((49900 - 7485) * BONUS_RATE.L1)
    const l2 = Math.round(((29900 - 2990) + 0) * BONUS_RATE.L2)
    assert.equal(net.bonus.l1_month_est_cents, l1)
    assert.equal(net.bonus.l2_month_est_cents, l2)
    assert.equal(net.bonus.total_month_est_cents, l1 + l2)
    assert.equal(net.tree[0].my_bonus_month_est_cents, l1)
  })
  test('depth beyond 2 earns nothing', () => {
    assert.equal(bonusRateForDepth(1), 0.05)
    assert.equal(bonusRateForDepth(2), 0.02)
    assert.equal(bonusRateForDepth(3), 0)
  })
  test('downline members carry their e-mail (same organisation)', () => {
    assert.equal(net.tree[0].email, 'bob@pac.test')
    assert.deepEqual(net.tree[0].children.map(c => c.email), ['ana@pac.test', 'carl@pac.test'])
  })
})

describe('buildProgress (shared criteria)', () => {
  test('S1 with 4 missions, good scores, 2 months: 3 of 5 criteria met → 60 %', () => {
    const p = buildProgress(PROFILES[103])
    assert.equal(p.targetTier, 'S2')
    assert.equal(p.totalCount, 5)
    assert.equal(p.metCount, 3)
    assert.equal(p.pct, 60)
  })
  test('S3 has no next tier: 100 %', () => {
    assert.equal(buildProgress(PROFILES[101]).pct, 100)
  })
})

describe('routes', () => {
  let server, base
  before(async () => {
    const app = express()
    app.use(express.json())
    app.use('/api/pac', require('../routes/pacDashboard'))
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => { await new Promise((r) => server.close(r)) })
  const get = (p, id, role = 'pac') => fetch(`${base}/api/pac${p}`, { headers: { Authorization: `Bearer ${jwt.sign({ id, role }, process.env.JWT_SECRET)}` } })

  test('dashboard of an S3: counters, rank, organisation summary', async () => {
    const res = await get('/dashboard', 101)
    assert.equal(res.status, 200)
    const d = await res.json()
    assert.equal(d.profile.tier, 'S3')
    assert.equal(d.profile.commission_pct, 20)
    assert.equal(d.activity.completed_total, 6)
    assert.equal(d.activity.available_missions, 5)
    assert.equal(d.earnings.total_cents, 100000)
    assert.equal(d.earnings.avg_per_mission_cents, Math.round(100000 / 6))
    assert.deepEqual(d.position, { tier: 'S3', rank: 3, of: 7 })
    assert.equal(d.network.members, 3)
    assert.equal(d.network.capacity, 5)
    assert.equal(d.network.bonus_paid_total_cents, 12345)
    assert.ok(d.network.bonus_month_est_cents > 0)
  })

  test('dashboard of an S1: upline, progress, no organisation block', async () => {
    const d = await (await get('/dashboard', 103)).json()
    assert.deepEqual(d.profile.upline, { name: 'Bob Certified', tier: 'S2', email: 'bob@pac.test' })
    assert.deepEqual(d.profile.upline_chain.map(u => [u.tier, u.email]), [['S2', 'bob@pac.test'], ['S3', 'sam@pac.test']])
    assert.equal(d.progression.target_tier, 'S2')
    assert.equal(d.progression.progress_pct, 60)
    assert.equal(d.progression.next_criteria.length, 2)
    assert.equal(d.network, null)
  })

  test('network of an S3: its downline with e-mails', async () => {
    const res = await get('/network', 101)
    assert.equal(res.status, 200)
    const n = await res.json()
    assert.equal(n.can_supervise, true)
    assert.equal(n.tree[0].children.length, 2)
    assert.equal(n.tree[0].children[0].email, 'ana@pac.test')
  })

  test('non-PAC → 403; PAC without 2FA → 403 MFA_REQUIRED', async () => {
    assert.equal((await get('/dashboard', 50, 'company')).status, 403)
    const r = await get('/network', 199)
    assert.equal(r.status, 403)
    assert.equal((await r.json()).code, 'MFA_REQUIRED')
  })
})
