'use strict'
/**
 * tests/traderStats.test.js — GET /api/trader/stats: certification buckets that
 * partition the watchlist (certified / expired / uncertified), plus risk, trust,
 * levels and recent additions. The SQL itself was checked against Postgres.
 * Run: node --test tests/traderStats.test.js
 */
const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')

process.env.JWT_SECRET         = process.env.JWT_SECRET || 'test-secret-trader-stats'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-trader-stats'

let statsRow = {}
let subscription = 'active'
const seen = []
const fakeQuery = async (q, params) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  if (sql.includes('token_blacklist')) return { rows: [] }
  if (sql.includes('subscription_status')) return { rows: [{ subscription_status: subscription }] }
  if (sql.includes('FROM trader_watchlist tw')) { seen.push({ sql, params }); return { rows: [statsRow] } }
  return { rows: [] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) } }

const express = require('express')
const jwt     = require('jsonwebtoken')

describe('GET /api/trader/stats', () => {
  let server, base
  before(async () => {
    const app = express()
    app.use(express.json())
    app.use('/api/trader', require('../lib/authUtils').auth, require('../routes/trader'))
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => { await new Promise((r) => server.close(r)) })

  const hdr = { Authorization: `Bearer ${jwt.sign({ id: 7, role: 'trader' }, process.env.JWT_SECRET)}` }

  test('returns numbers, the partition and the legacy alias', async () => {
    subscription = 'active'; seen.length = 0
    statsRow = { watched_total: 6, certified: 3, expiring_soon: 1, expired: 2, uncertified: 1,
      level_1: 1, level_2: 1, level_3: 1, high_risk: 1, avg_trust: 53, added_30d: '5' }
    const res = await fetch(`${base}/api/trader/stats`, { headers: hdr })
    assert.equal(res.status, 200)
    const b = await res.json()
    assert.equal(b.certified + b.expired + b.uncertified, b.watched_total)
    assert.equal(b.watched_certified, 3)
    assert.deepEqual(b.by_level, { 1: 1, 2: 1, 3: 1 })
    assert.equal(b.expiring_days, 30)
    assert.equal(b.avg_trust, 53)
    assert.equal(b.added_30d, 5)
    assert.equal(b.high_risk, 1)
    assert.deepEqual(seen[0].params, [7, 30])
  })

  test('SQL: one bucket per company, valid certificate preferred, latest trust score', async () => {
    const { sql } = seen[0]
    assert.match(sql, /WHERE tw\.user_id = \$1/)
    assert.match(sql, /status IN \('active', 'expired'\)/)
    assert.match(sql, /ORDER BY \(status = 'active' AND \(expires_at IS NULL OR expires_at > NOW\(\)\)\) DESC/)
    assert.match(sql, /cert_status IS NOT NULL AND NOT is_valid/)
    assert.match(sql, /trust_scores[\s\S]*ORDER BY computed_at DESC LIMIT 1/)
  })

  test('empty watchlist → zeros and avg_trust null', async () => {
    statsRow = { watched_total: 0, certified: 0, expiring_soon: 0, expired: 0, uncertified: 0, avg_trust: null }
    const b = await (await fetch(`${base}/api/trader/stats`, { headers: hdr })).json()
    assert.equal(b.watched_total, 0)
    assert.equal(b.avg_trust, null)
    assert.deepEqual(b.by_level, { 1: 0, 2: 0, 3: 0 })
  })

  test('inactive subscription → 402', async () => {
    subscription = 'inactive'
    const res = await fetch(`${base}/api/trader/stats`, { headers: hdr })
    assert.equal(res.status, 402)
  })
})
