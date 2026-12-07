'use strict'
/**
 * tests/pacMissionKyc.test.js — only KYC-approved PAC agents work missions.
 *
 * The public directory and supervision already required kyc_status = 'approved',
 * but an agent with a pending or rejected KYC could accept a mission, and an admin
 * could assign one to them. Both paths now refuse with code KYC_NOT_APPROVED.
 * Run: node --test tests/pacMissionKyc.test.js
 */
const { test, describe, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')

process.env.JWT_SECRET         = process.env.JWT_SECRET || 'test-secret-pac-kyc'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-pac-kyc'

// user id → kyc_status
const KYC = { 20: 'approved', 21: 'pending', 22: 'rejected' }
let missionUpdates = 0
const fakeQuery = async (q, params = []) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  if (sql.includes('token_blacklist')) return { rows: [] }
  if (sql.includes('totp_enabled')) return { rows: [{ totp_enabled: true }] }
  if (sql.includes('SELECT kyc_status, pac_tier FROM pac_profiles')) {
    return { rows: KYC[params[0]] ? [{ kyc_status: KYC[params[0]], pac_tier: 'S1' }] : [] }
  }
  if (sql.includes('SELECT status, pac_tier_required FROM missions')) return { rows: [{ status: 'available', pac_tier_required: 'S1' }] }
  if (sql.includes('JOIN pac_profiles pp ON pp.user_id = u.id')) {
    const id = params[0]
    return { rows: KYC[id] ? [{ id, name: `Agent ${id}`, pac_tier: 'S1', kyc_status: KYC[id] }] : [] }
  }
  if (sql.includes('UPDATE missions')) {
    missionUpdates++
    return { rows: [{ id: params[1], status: 'assigned', assigned_to: params[0], company_name: 'Acme' }] }
  }
  return { rows: [] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) } }

const express = require('express')
const jwt     = require('jsonwebtoken')

const bearer = (id, role) => ({ Authorization: `Bearer ${jwt.sign({ id, role }, process.env.JWT_SECRET)}`, 'Content-Type': 'application/json' })

describe('mission access requires an approved KYC', () => {
  let server, base
  before(async () => {
    const app = express()
    app.use(express.json())
    app.use('/api/pac', require('../routes/pac'))
    app.use('/api/admin', require('../routes/admin'))
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => { await new Promise((r) => server.close(r)) })
  beforeEach(() => { missionUpdates = 0 })

  const accept = (userId) => fetch(`${base}/api/pac/missions/5/accept`, { method: 'POST', headers: bearer(userId, 'pac'), body: '{}' })
  const assign = (agentId) => fetch(`${base}/api/admin/missions/5/assign`, {
    method: 'PATCH', headers: bearer(1, 'admin'), body: JSON.stringify({ pac_user_id: agentId }),
  })

  test('approved agent accepts a mission', async () => {
    const res = await accept(20)
    assert.equal(res.status, 200)
    assert.equal(missionUpdates, 1)
  })

  for (const [id, status] of [[21, 'pending'], [22, 'rejected'], [23, 'no profile']]) {
    test(`agent with ${status} KYC cannot accept (403 KYC_NOT_APPROVED), mission untouched`, async () => {
      const res = await accept(id)
      assert.equal(res.status, 403)
      assert.equal((await res.json()).code, 'KYC_NOT_APPROVED')
      assert.equal(missionUpdates, 0)
    })
  }

  test('admin cannot assign a mission to an agent whose KYC is pending (409)', async () => {
    const res = await assign(21)
    assert.equal(res.status, 409)
    assert.equal((await res.json()).code, 'KYC_NOT_APPROVED')
    assert.equal(missionUpdates, 0)
  })

  test('admin assigns a mission to an approved agent', async () => {
    const res = await assign(20)
    assert.equal(res.status, 200)
    assert.equal(missionUpdates, 1)
  })
})
