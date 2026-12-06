'use strict'
/**
 * tests/registerFraudLink.test.js — registration links its audit entry and fraud
 * alerts to the new account.
 *
 * The INSERT did not return the new id, so the audit entry and checkFraud got
 * user_id NULL: admins could not tell which account an alert was about, the trust
 * score (which looks alerts up by user_id) ignored them, and the "IP behind > 3
 * accounts" rule (COUNT(DISTINCT user_id) in audit_log) never counted registrations.
 * Run: node --test tests/registerFraudLink.test.js
 */
const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')

process.env.JWT_SECRET         = process.env.JWT_SECRET || 'test-secret-register-fraud'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-register-fraud'

const NEW_ID = 4242
const audit = []
const alerts = []
let userInsertSql = ''
const fakeQuery = async (q, params = []) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  if (sql.includes('INSERT INTO users')) { userInsertSql = sql; return { rows: [{ id: NEW_ID }] } }
  if (sql.includes('INSERT INTO audit_log')) { audit.push(params); return { rows: [] } }
  if (sql.includes('INSERT INTO fraud_alerts')) { alerts.push(params); return { rows: [] } }
  if (sql.includes('COUNT(DISTINCT user_id)')) return { rows: [{ count: '5' }] } // IP shared by 5 accounts
  return { rows: [] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) } }

const express = require('express')
const waitFor = async (fn, ms = 2000) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (fn()) return; await new Promise(r => setTimeout(r, 20)) }
}

describe('POST /api/auth/register — audit and fraud alerts carry the new user id', () => {
  let server, base
  before(async () => {
    const app = express()
    app.use(express.json())
    app.use('/api/auth', require('../routes/auth'))
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => { await new Promise((r) => server.close(r)) })

  test('new id returned by the INSERT is used for the audit entry and the fraud alerts', async () => {
    const res = await fetch(`${base}/api/auth/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Ada Trader', email: `ada${Date.now()}@mailinator.com`, password: 'StrongPass123!', role: 'company' }),
    })
    assert.equal(res.status, 200, await res.text())
    assert.match(userInsertSql, /RETURNING id/)

    await waitFor(() => audit.length >= 1 && alerts.length >= 2)
    assert.equal(audit[0][0], NEW_ID, 'audit_log.user_id')
    const rules = alerts.map(a => a[2]).sort()
    assert.deepEqual(rules, ['disposable_email', 'ip_multi_account'])
    for (const a of alerts) assert.equal(a[0], NEW_ID, `fraud_alerts.user_id for ${a[2]}`)
  })
})
