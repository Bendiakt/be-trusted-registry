'use strict'
/**
 * tests/adminMfa.test.js — admin write routes need 2FA actually enabled
 * (totp_enabled), not just a secret left by an unfinished setup; and setup
 * never replaces the secret of an active 2FA.
 * Run: node --test tests/adminMfa.test.js
 */
const { test, describe, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')

process.env.JWT_SECRET         = process.env.JWT_SECRET || 'test-secret-admin-mfa'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-admin-mfa'

let userRow = {}
const writes = []
const fakeQuery = async (q, params) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  if (sql.includes('token_blacklist')) return { rows: [] }
  if (/SELECT totp_(enabled|secret)/.test(sql)) return { rows: [userRow] }
  if (sql.startsWith('UPDATE users SET totp_secret')) { writes.push(params); return { rows: [] } }
  return { rows: [] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) } }

const express = require('express')
const jwt     = require('jsonwebtoken')
const { requireAdminMFA } = require('../lib/auth')

const call = (role) => new Promise((resolve) => {
  const req = { user: { id: 7, role } }
  const res = { status (c) { this.code = c; return this }, json (b) { resolve({ code: this.code, body: b }) } }
  requireAdminMFA(req, res, () => resolve({ code: 'next' }))
})

describe('requireAdminMFA', () => {
  test('secret stored but 2FA not confirmed → 403 MFA_REQUIRED', async () => {
    userRow = { totp_secret: 'ABC', totp_enabled: false }
    const r = await call('admin')
    assert.equal(r.code, 403)
    assert.equal(r.body.code, 'MFA_REQUIRED')
  })
  test('no secret → 403 MFA_REQUIRED', async () => {
    userRow = { totp_enabled: false }
    assert.equal((await call('admin')).body.code, 'MFA_REQUIRED')
  })
  test('2FA enabled → next()', async () => {
    userRow = { totp_secret: 'ABC', totp_enabled: true }
    assert.equal((await call('admin')).code, 'next')
  })
  test('non-admin → 403 Forbidden even with 2FA', async () => {
    userRow = { totp_enabled: true }
    const r = await call('company')
    assert.equal(r.code, 403)
    assert.equal(r.body.error, 'Forbidden')
  })
})

describe('GET /api/auth/2fa/setup', () => {
  let server, base
  before(async () => {
    const app = express()
    app.use(express.json())
    app.use('/api/auth/2fa', require('../routes/totp'))
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => { await new Promise((r) => server.close(r)) })
  beforeEach(() => { writes.length = 0 })

  const headers = { Authorization: `Bearer ${jwt.sign({ id: 7, role: 'admin', email: 'a@example.com' }, process.env.JWT_SECRET)}` }

  test('2FA already enabled → 409, secret not replaced', async () => {
    userRow = { totp_secret: 'OLD', totp_enabled: true }
    const res = await fetch(`${base}/api/auth/2fa/setup`, { headers })
    assert.equal(res.status, 409)
    assert.equal((await res.json()).code, 'TOTP_ALREADY_ENABLED')
    assert.equal(writes.length, 0)
  })
  test('2FA not enabled → 200 with QR code and a new secret stored', async () => {
    userRow = { totp_enabled: false }
    const res = await fetch(`${base}/api/auth/2fa/setup`, { headers })
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.match(body.qr, /^data:image\/png;base64,/)
    assert.equal(writes.length, 1)
  })
})
