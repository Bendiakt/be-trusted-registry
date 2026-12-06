'use strict'
/**
 * tests/trustScoreMetric.test.js — average trust score and trust score access.
 *
 * The admin "Avg Trust Score" averaged only trust_scores rows of the last 7 days,
 * while a score was only computed when a company saved its full profile: with no
 * recent edit the average was NULL → 0 → "High risk". It now averages each
 * company's latest score, stays null when there is none, and a daily job
 * recomputes every company. GET /api/metrics/trust/:userId is restricted to the
 * user themself or an admin.
 *
 * No database: db is stubbed.
 * Run: node --test tests/trustScoreMetric.test.js
 */

const { test, describe, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-trust'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-trust'

const inserted = []
const fakeQuery = async (q, params = []) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  if (sql.includes('token_blacklist')) return { rows: [] }
  if (sql.includes('SELECT DISTINCT user_id FROM companies')) return { rows: [{ user_id: 7 }, { user_id: 8 }, { user_id: 9 }] }
  if (sql.includes('FROM users WHERE id')) {
    if (params[0] === 9) return { rows: [] } // company owner deleted meanwhile
    return { rows: [{ id: params[0], email: `u${params[0]}@acme-trading.ae`, created_at: new Date(Date.now() - 200 * 86_400_000) }] }
  }
  if (sql.includes('SELECT * FROM companies')) {
    return { rows: [{ id: 100 + params[0], name: 'Acme', industry: 'trade', country: 'AE', description: 'd', website: 'https://acme-trading.ae', certification_level: 1, updated_at: new Date() }] }
  }
  if (sql.includes('COUNT(*) FROM fraud_alerts')) return { rows: [{ count: '0' }] }
  if (sql.includes('FROM fraud_alerts')) return { rows: [] }
  if (sql.includes('FROM audit_log')) return { rows: [] }
  if (sql.includes('INSERT INTO trust_scores')) { inserted.push(params); return { rows: [] } }
  return { rows: [{ count: '0', total: '0', avg: null }] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true,
  exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) },
}

const express = require('express')
const jwt = require('jsonwebtoken')
const { AVG_LATEST_TRUST_SQL, parseAvgTrust, refreshAllTrustScores } = require('../lib/trustScore')
const metricsRouter = require('../routes/metrics')

const bearer = (id, role) => ({ Authorization: `Bearer ${jwt.sign({ id, role }, process.env.JWT_SECRET)}` })

describe('average trust score', () => {
  test('uses each company\'s latest score, with no time window', () => {
    assert.match(AVG_LATEST_TRUST_SQL, /DISTINCT ON \(company_id\)/)
    assert.match(AVG_LATEST_TRUST_SQL, /ORDER BY company_id, computed_at DESC/)
    assert.doesNotMatch(AVG_LATEST_TRUST_SQL, /INTERVAL/)
  })

  test('no score yet → null ("no data"), never 0 ("high risk")', () => {
    assert.equal(parseAvgTrust(null), null)
    assert.equal(parseAvgTrust(undefined), null)
    assert.equal(parseAvgTrust(''), null)
    assert.equal(parseAvgTrust('72.5'), 72.5)
    assert.equal(parseAvgTrust('0'), 0)
  })
})

describe('refreshAllTrustScores', () => {
  beforeEach(() => { inserted.length = 0 })

  test('recomputes every company and skips owners that no longer exist', async () => {
    const res = await refreshAllTrustScores()
    assert.deepEqual(res, { ok: 2, failed: 0 })
    assert.deepEqual(inserted.map(p => p[0]), [107, 108])
    for (const p of inserted) assert.ok(p[1] > 0, 'score computed')
  })
})

describe('GET /api/metrics/trust/:userId', () => {
  let server, base

  before(async () => {
    const app = express()
    app.use('/api/metrics', metricsRouter)
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}/api/metrics/trust`
  })

  after(async () => { await new Promise((r) => server.close(r)) })

  test('anonymous → 401', async () => {
    assert.equal((await fetch(`${base}/7`)).status, 401)
  })

  test('another user\'s score → 403', async () => {
    assert.equal((await fetch(`${base}/8`, { headers: bearer(7, 'company') })).status, 403)
  })

  test('own score → 200', async () => {
    const res = await fetch(`${base}/7`, { headers: bearer(7, 'company') })
    assert.equal(res.status, 200)
    assert.equal((await res.json()).userId, 7)
  })

  test('admin can read any score → 200', async () => {
    assert.equal((await fetch(`${base}/8`, { headers: bearer(1, 'admin') })).status, 200)
  })
})
