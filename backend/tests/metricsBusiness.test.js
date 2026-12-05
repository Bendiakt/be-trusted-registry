'use strict'
/**
 * tests/metricsBusiness.test.js — GET /api/metrics/business is admin-only.
 *
 * The aggregates include total revenue, so anonymous and non-admin callers
 * must be refused. No database: db is stubbed (blacklist lookups return no
 * rows, metric queries return zero counts).
 *
 * Run: node --test tests/metricsBusiness.test.js
 */

const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-metrics'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-metrics'

const zeroRow = { rows: [{ count: '0', total: '0', avg: '0' }] }
const fakeQuery = async (q) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  if (sql.includes('token_blacklist')) return { rows: [] }
  return zeroRow
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true,
  exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) },
}

const express = require('express')
const cookieParser = require('cookie-parser')
const jwt = require('jsonwebtoken')
const metricsRouter = require('../routes/metrics')

const bearer = (role) => ({ Authorization: `Bearer ${jwt.sign({ id: 7, role }, process.env.JWT_SECRET)}` })

describe('GET /api/metrics/business', () => {
  let server, url

  before(async () => {
    const app = express()
    app.use(cookieParser())
    app.use('/api/metrics', metricsRouter)
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    url = `http://127.0.0.1:${server.address().port}/api/metrics/business`
  })

  after(async () => { await new Promise((r) => server.close(r)) })

  test('anonymous → 401', async () => {
    assert.equal((await fetch(url)).status, 401)
  })

  test('company user → 403', async () => {
    assert.equal((await fetch(url, { headers: bearer('company') })).status, 403)
  })

  test('admin via httpOnly cookie → 200', async () => {
    const token = jwt.sign({ id: 1, role: 'admin' }, process.env.JWT_SECRET)
    const res = await fetch(url, { headers: { Cookie: `token=${token}` } })
    assert.equal(res.status, 200)
  })
})
