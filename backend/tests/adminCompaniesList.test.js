'use strict'
/**
 * tests/adminCompaniesList.test.js — the admin company list carries the suspension
 * state, so the SUSPENDED badge and the "unsuspend" button survive a page reload.
 * Run: node --test tests/adminCompaniesList.test.js
 */
const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')

process.env.JWT_SECRET         = process.env.JWT_SECRET || 'test-secret-admin-list'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-admin-list'

const seen = []
const fakeQuery = async (q) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  if (sql.includes('token_blacklist')) return { rows: [] }
  if (sql.includes('COUNT(*)::int AS total')) return { rows: [{ total: 1 }] }
  if (sql.includes('FROM companies c LEFT JOIN users u')) {
    seen.push(sql)
    return { rows: [{ id: 3, company_name: 'Acme', suspended_at: '2026-12-01T10:00:00Z', suspended_reason: 'Fraud check' }] }
  }
  return { rows: [] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) } }

const express = require('express')
const jwt     = require('jsonwebtoken')

describe('GET /api/admin/companies', () => {
  let server, base
  before(async () => {
    const app = express()
    app.use(express.json())
    app.use('/api/admin', require('../routes/admin'))
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => { await new Promise((r) => server.close(r)) })

  const headers = { Authorization: `Bearer ${jwt.sign({ id: 1, role: 'admin' }, process.env.JWT_SECRET)}` }

  for (const [label, qs] of [['list', ''], ['search', '?q=acme']]) {
    test(`${label}: selects and returns suspended_at and suspended_reason`, async () => {
      seen.length = 0
      const res = await fetch(`${base}/api/admin/companies${qs}`, { headers })
      assert.equal(res.status, 200)
      assert.match(seen[0], /c\.suspended_at/)
      assert.match(seen[0], /c\.suspended_reason/)
      const body = await res.json()
      assert.equal(body.data[0].suspended_at, '2026-12-01T10:00:00Z')
    })
  }
})
