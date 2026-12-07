'use strict'
/**
 * tests/adminOverview.test.js — the admin's view of MyDD (routes/adminOverview.js),
 * admin 2FA on every admin write, and trader / PAC invoices recorded as payments.
 * Run: node --test tests/adminOverview.test.js
 */
const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')
const fs     = require('node:fs')

process.env.JWT_SECRET         = process.env.JWT_SECRET || 'test-secret-admin-overview'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-admin-overview'

const calls = []
const fakeQuery = async (q, params = []) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  calls.push({ sql, params })
  if (sql.includes('token_blacklist')) return { rows: [] }
  if (sql.includes('GROUP BY 1') && sql.includes('AS product')) {
    return { rows: [
      { product: 'certification', total_cents: 49900, month_cents: 49900, last_30d_cents: 49900, count: 1 },
      { product: 'mission_fee', total_cents: 29900, month_cents: 0, last_30d_cents: 0, count: 1 },
      { product: 'live_test', total_cents: 100, month_cents: 100, last_30d_cents: 100, count: 1 },
    ] }
  }
  if (sql.includes('GROUP BY p.plan_id')) return { rows: [{ plan_id: 'level1', count: 1, total_cents: 49900 }] }
  if (sql.includes('AS awaiting_fees_cents')) {
    return { rows: [{ available: 2, in_progress: 1, awaiting_payment: 1, paid: 3, awaiting_fees_cents: 29900,
                      fees_cents: 169700, commissions_cents: 16970, fees_month_cents: 89900, commissions_month_cents: 8990 }] }
  }
  if (sql.includes('GROUP BY level ORDER BY level NULLS LAST')) return { rows: [{ level: 3, count: 1, fees_cents: 89900 }] }
  if (sql.includes('FROM pac_bonus_payouts GROUP BY status')) return { rows: [{ status: 'paid', count: 2, cents: 5000 }] }
  if (sql.includes('AS trader_monthly')) return { rows: [{ trader_monthly: 4, trader_annual: 1, trader_past_due: 0, pac_s2: 2, pac_s3: 1 }] }
  if (sql.includes('FROM certifications GROUP BY level')) return { rows: [{ level: 1, active: 5, expiring_30d: 1, in_review: 2 }] }
  if (sql.includes('FROM payments p') && sql.includes('LIMIT $3 OFFSET $4')) {
    return { rows: [{ id: 1, amount_cents: '49900', plan_id: 'level1', status: 'completed', product: 'certification', total_count: '1' }] }
  }
  if (sql.includes('NOT EXISTS (SELECT 1 FROM pac_supervision')) {
    return { rows: [{ id: 1, user_id: 101, full_name: 'Sam Senior', pac_tier: 'S3' }] }
  }
  if (sql.includes('WITH RECURSIVE')) {
    return { rows: params[0] === 1 ? [{ id: 2, parent_id: 1, depth: 1, user_id: 102, full_name: 'Bob Certified', pac_tier: 'S2' }] : [] }
  }
  if (sql.includes('ANY($1::int[])')) {
    return { rows: [{ user_id: 102, missions_total: 2, missions_month: 1, ca_total_cents: 99800, ca_month_cents: 49900,
                      commission_total_cents: 14970, commission_month_cents: 7485, in_progress: 0 }] }
  }
  if (sql.includes('WHERE pp.id = $1 LIMIT 1')) {
    return { rows: params[0] === 2 ? [{ id: 2, user_id: 102, full_name: 'Bob Certified', pac_tier: 'S2', kyc_status: 'approved', email: 'bob@pac.test', totp_enabled: true }] : [] }
  }
  if (sql.includes('FROM pac_profiles pp JOIN users u ON u.id = pp.user_id') || sql.includes('SELECT pp.*')) {
    return { rows: [{ id: 2, user_id: 102, full_name: 'Bob Certified', pac_tier: 'S2', commission_rate: '0.15', kyc_status: 'approved',
                      missions_completed: 26, missions_on_time: 25, l2_missions_completed: 10, supervised_s1_completed: 3,
                      admin_score_total: 46, admin_score_count: 10, client_score_total: 44, client_score_count: 10,
                      double_rejections: 0, months_as_s2: 4, months_active: 20 }] }
  }
  return { rows: [{ ahead: 0, total: 1, n: 0, paid_total: 0 }] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) } }

const express = require('express')
const jwt     = require('jsonwebtoken')
const { PLANS, TRADER_PLANS } = require('../lib/plans')
const adminOverview = require('../routes/adminOverview')

let server, base
before(async () => {
  const app = express()
  app.use(express.json())
  app.use('/api/admin', adminOverview)
  server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
  base = `http://127.0.0.1:${server.address().port}`
})
after(async () => { await new Promise((r) => server.close(r)) })

const get = (url, role = 'admin') => fetch(`${base}/api/admin${url}`, {
  headers: { Authorization: `Bearer ${jwt.sign({ id: 1, role }, process.env.JWT_SECRET)}` },
})

describe('access', () => {
  for (const url of ['/finance', '/payments', '/pac-network', '/pac/2/overview']) {
    test(`${url}: admins only`, async () => {
      assert.equal((await get(url, 'pac')).status, 403)
      assert.equal((await get(url, 'company')).status, 403)
      assert.equal((await get(url)).status, 200)
    })
  }
})

describe('GET /finance', () => {
  test('revenue by product; live Stripe tests are listed but not counted', async () => {
    const d = await (await get('/finance')).json()
    assert.equal(d.revenue.by_product.certification.total_cents, 49900)
    assert.equal(d.revenue.by_product.trader.total_cents, 0)
    assert.equal(d.revenue.by_product.live_test.total_cents, 100)
    assert.equal(d.revenue.total_cents, 49900 + 29900)
    assert.equal(d.revenue.month_cents, 49900)
  })
  test('mission economics: net B&E = fees − PAC commissions; grid and levels', async () => {
    const d = await (await get('/finance')).json()
    assert.equal(d.missions.net_be_cents, 169700 - 16970)
    assert.equal(d.missions.net_be_month_cents, 89900 - 8990)
    assert.deepEqual(d.missions.fee_grid_usd, { 1: 299, 2: 499, 3: 899 })
    assert.deepEqual(d.missions.by_level, [{ level: 3, count: 1, fees_cents: 89900 }])
    assert.equal(d.bonuses.paid.cents, 5000)
    assert.equal(d.bonuses.draft.cents, 0)
    assert.deepEqual(d.subscriptions.pac_membership_fees_usd, { S2: 399, S3: 799 })
    assert.equal(d.certifications[0].expiring_30d, 1)
  })
  test('every plan id the code writes maps to a product', () => {
    const sql = adminOverview.PRODUCT_SQL
    for (const id of [...Object.keys(PLANS), ...Object.keys(TRADER_PLANS)]) assert.match(sql, new RegExp(`'${id}'`), id)
    for (const id of ['mission_fee', 'live_test']) assert.match(sql, new RegExp(`'${id}'`))
    assert.match(sql, /LEFT\(p\.plan_id, 4\) = 'pac_'/)
  })
})

describe('GET /payments', () => {
  test('filters by product and status, ignores unknown values', async () => {
    let d = await (await get('/payments?product=trader&status=completed&page=2')).json()
    let c = calls.filter(x => x.sql.includes('LIMIT $3 OFFSET $4')).pop()
    assert.deepEqual(c.params, ['trader', 'completed', 50, 50])
    assert.equal(d.total, 1)
    assert.equal(d.payments[0].amount_cents, 49900)
    assert.equal(d.payments[0].total_count, undefined)
    d = await (await get('/payments?product=hack&status=x')).json()
    c = calls.filter(x => x.sql.includes('LIMIT $3 OFFSET $4')).pop()
    assert.deepEqual(c.params, [null, null, 50, 0])
  })
})

describe('GET /pac-network', () => {
  test('top-level agents with their organisation and totals', async () => {
    const d = await (await get('/pac-network')).json()
    assert.equal(d.networks.length, 1)
    assert.equal(d.networks[0].me.name, 'Sam Senior')
    assert.equal(d.networks[0].tree[0].name, 'Bob Certified')
    assert.equal(d.totals.agents, 2)
    assert.equal(d.totals.top_level, 1)
    assert.equal(d.totals.ca_month_cents, 49900)
    assert.equal(d.totals.bonus_month_est_cents, Math.round((49900 - 7485) * 0.05))
  })
})

describe('GET /pac/:id/overview', () => {
  test('one agent: identity, counters, full upgrade checklist, tree', async () => {
    const d = await (await get('/pac/2/overview')).json()
    assert.equal(d.agent.email, 'bob@pac.test')
    assert.equal(d.agent.two_factor, true)
    assert.equal(d.upgrade.target_tier, 'S3')
    assert.equal(d.upgrade.total, 8)
    assert.equal(d.upgrade.eligible, false)
    assert.deepEqual(d.upgrade.criteria.filter(c => !c.met).map(c => c.key), ['months_as_s2'])
    assert.equal(d.dashboard.profile.tier, 'S2')
    assert.equal(d.network.can_supervise, true)
  })
  test('unknown agent → 404, bad id → 400', async () => {
    assert.equal((await get('/pac/999/overview')).status, 404)
    assert.equal((await get('/pac/abc/overview')).status, 400)
  })
})

describe('every admin write requires admin 2FA', () => {
  const routesDir = path.join(__dirname, '..', 'routes')
  for (const f of fs.readdirSync(routesDir).filter(f => f.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(routesDir, f), 'utf8')
    const writes = src.match(/router\.(post|put|patch|delete)\([^\n]*requireAdmin[^\n]*/g) || []
    if (!writes.length) continue
    test(`${f}: ${writes.length} admin write route(s) use requireAdminMFA`, () => {
      for (const w of writes) assert.doesNotMatch(w, /requireAdmin[,)]/, w)
    })
  }
})

describe('subscription invoices are recorded as payments', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'payments.js'), 'utf8')
  test('trader and PAC membership invoices call recordInvoicePayment (idempotent on invoice.id)', () => {
    assert.match(src, /async function recordInvoicePayment[\s\S]{0,600}ON CONFLICT \(stripe_session_id\) DO NOTHING/)
    assert.match(src, /recordInvoicePayment\(invoice, \{\s*userId: pac\.user_id/)
    assert.match(src, /recordInvoicePayment\(invoice, \{ userId: user\.id, planId: planId \|\| 'trader_monthly' \}\)/)
  })
})
