'use strict'
/**
 * tests/companyCounters.test.js — GET /api/companies/me/counters feeds the company
 * portal tiles: certification countdown, trust score, documents, missions, payments.
 * Run: node --test tests/companyCounters.test.js
 */
const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')

process.env.JWT_SECRET         = process.env.JWT_SECRET || 'test-secret-company-counters'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-company-counters'

const IN_30D = new Date(Date.now() + 30 * 86400000 - 3600000).toISOString()
let hasCompany = true
const seen = []
const fakeQuery = async (q, params) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  if (sql.includes('token_blacklist')) return { rows: [] }
  if (sql.includes('SELECT id FROM companies WHERE user_id')) return { rows: hasCompany ? [{ id: 9 }] : [] }
  seen.push({ sql, params })
  if (sql.includes('FROM certifications')) return { rows: [{ level: 2, status: 'active', expires_at: IN_30D }] }
  if (sql.includes('FROM trust_scores')) return { rows: [{ score: '82.5', risk_level: 'low', computed_at: '2026-12-01T00:00:00Z' }] }
  if (sql.includes('FROM documents')) return { rows: [{ total: 5, approved: 3, pending: 1, rejected: 1 }] }
  if (sql.includes('FROM missions')) return { rows: [{ open: 2, completed: 4, awaiting_payment: 1, due_cents: '89900', fees_paid_cents: '359600' }] }
  if (sql.includes('FROM payments')) return { rows: [{ total_cents: '459500', n: 3 }] }
  if (sql.includes('FROM trader_watchlist')) return { rows: [{ n: 6 }] }
  return { rows: [] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) } }

const express = require('express')
const jwt     = require('jsonwebtoken')

describe('GET /api/companies/me/counters', () => {
  let server, base
  before(async () => {
    const app = express()
    app.use(express.json())
    app.use('/api/companies', require('../routes/companies'))
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => { await new Promise((r) => server.close(r)) })

  const hdr = (role) => ({ Authorization: `Bearer ${jwt.sign({ id: 4, role }, process.env.JWT_SECRET)}` })

  test('returns every counter with numbers, not strings', async () => {
    hasCompany = true; seen.length = 0
    const res = await fetch(`${base}/api/companies/me/counters`, { headers: hdr('company') })
    assert.equal(res.status, 200)
    const { counters: c } = await res.json()
    assert.deepEqual(c.certification.level, 2)
    assert.equal(c.certification.days_left, 30)
    assert.deepEqual(c.trust, { score: 82.5, risk_level: 'low', computed_at: '2026-12-01T00:00:00Z' })
    assert.deepEqual(c.documents, { total: 5, approved: 3, pending: 1, rejected: 1 })
    assert.deepEqual(c.missions, { open: 2, completed: 4, awaiting_payment: 1, due_cents: 89900, fees_paid_cents: 359600 })
    assert.deepEqual(c.payments, { total_cents: 459500, count: 3 })
    assert.equal(c.watchers, 6)
  })

  test('every query is scoped to the caller company; payments only completed ones', async () => {
    hasCompany = true; seen.length = 0
    await fetch(`${base}/api/companies/me/counters`, { headers: hdr('company') })
    for (const { params } of seen) assert.equal(params[0], 9)
    const pay = seen.find(s => s.sql.includes('FROM payments'))
    assert.match(pay.sql, /status = 'completed'/)
    assert.deepEqual(pay.params, [9, 4])
    const mis = seen.find(s => s.sql.includes('FROM missions'))
    assert.deepEqual(mis.params[1], ['pending', 'assigned', 'submitted'])
    assert.match(mis.sql, /payment_confirmed_at IS NULL/)
  })

  test('no company yet → counters null', async () => {
    hasCompany = false
    const res = await fetch(`${base}/api/companies/me/counters`, { headers: hdr('company') })
    assert.equal(res.status, 200)
    assert.equal((await res.json()).counters, null)
  })

  test('non-company role → 403', async () => {
    const res = await fetch(`${base}/api/companies/me/counters`, { headers: hdr('trader') })
    assert.equal(res.status, 403)
  })
})
