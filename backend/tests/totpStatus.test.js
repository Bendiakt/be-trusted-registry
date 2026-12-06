'use strict'
/**
 * tests/totpStatus.test.js — GET /api/auth/2fa/status tells the admin area
 * whether to show the 2FA setup panel.
 * Run: node --test tests/totpStatus.test.js
 */
const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')

process.env.JWT_SECRET         = process.env.JWT_SECRET || 'test-secret-totp-status'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-totp-status'

let row = {}
const fakeQuery = async (q) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  if (sql.includes('token_blacklist')) return { rows: [] }
  if (sql.startsWith('SELECT totp_enabled FROM users')) return { rows: [row] }
  return { rows: [] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) } }

const express = require('express')
const jwt     = require('jsonwebtoken')

describe('GET /api/auth/2fa/status', () => {
  let server, base
  before(async () => {
    const app = express()
    app.use('/api/auth/2fa', require('../routes/totp'))
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => { await new Promise((r) => server.close(r)) })

  const as = (role) => ({ Authorization: `Bearer ${jwt.sign({ id: 7, role }, process.env.JWT_SECRET)}` })

  test('admin without 2FA → enabled: false', async () => {
    row = { totp_enabled: false }
    const res = await fetch(`${base}/api/auth/2fa/status`, { headers: as('admin') })
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { enabled: false })
  })
  test('admin with 2FA → enabled: true', async () => {
    row = { totp_enabled: true }
    assert.deepEqual(await (await fetch(`${base}/api/auth/2fa/status`, { headers: as('admin') })).json(), { enabled: true })
  })
  test('company → 403', async () => {
    assert.equal((await fetch(`${base}/api/auth/2fa/status`, { headers: as('company') })).status, 403)
  })
  test('no session → 401', async () => {
    assert.equal((await fetch(`${base}/api/auth/2fa/status`)).status, 401)
  })
})
