'use strict'
/**
 * tests/smokeAutoVerify.test.js — @test-mydd.internal accounts are auto-verified
 * outside production only. In production they must go through the e-mail link.
 * Run: node --test tests/smokeAutoVerify.test.js
 */
const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')

process.env.JWT_SECRET         = process.env.JWT_SECRET || 'test-secret-smoke-verify'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-smoke-verify'

const inserts = []
const fakeQuery = async (q, params) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  if (sql.includes('INSERT INTO users')) { inserts.push(params); return { rows: [{ id: 99 }] } }
  return { rows: [] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) } }

const express = require('express')

describe('POST /api/auth/register — smoke-test domain', () => {
  let server, base
  const envBefore = process.env.RAILWAY_ENVIRONMENT_NAME
  before(async () => {
    const app = express()
    app.use(express.json())
    app.use('/api/auth', require('../routes/auth'))
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => {
    if (envBefore === undefined) delete process.env.RAILWAY_ENVIRONMENT_NAME
    else process.env.RAILWAY_ENVIRONMENT_NAME = envBefore
    await new Promise((r) => server.close(r))
  })

  const register = async (email) => {
    inserts.length = 0
    const res = await fetch(`${base}/api/auth/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Smoke Tester', email, password: 'SmokePass123!', role: 'company' }),
    })
    assert.equal(res.status, 200, await res.text())
    return inserts[0]
  }
  const VERIFIED = 6   // index of email_verified in the INSERT params

  test('staging: smoke address is auto-verified', async () => {
    process.env.RAILWAY_ENVIRONMENT_NAME = 'staging'
    assert.equal((await register(`smoke_a${Date.now()}@test-mydd.internal`))[VERIFIED], true)
  })
  test('production: smoke address is NOT auto-verified', async () => {
    process.env.RAILWAY_ENVIRONMENT_NAME = 'production'
    const params = await register(`smoke_b${Date.now()}@test-mydd.internal`)
    assert.equal(params[VERIFIED], false)
    assert.ok(params[4], 'a verification token must be issued')
  })
  test('production: ordinary address is not verified either', async () => {
    process.env.RAILWAY_ENVIRONMENT_NAME = 'production'
    assert.equal((await register(`someone${Date.now()}@example.org`))[VERIFIED], false)
  })
})
