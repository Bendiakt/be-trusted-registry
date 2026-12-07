'use strict'
/**
 * tests/pacMfa.test.js — PAC agents must enable 2FA to use their portal.
 *
 * PAC agents handle KYC data, client sites and field reports. Their portal routes
 * (missions, reports, profile updates, progress, earnings, supervision, upgrade
 * checkout) now answer 403 MFA_REQUIRED until totp_enabled is true. GET /profile
 * stays open so the portal can load and show the 2FA setup panel.
 * Run: node --test tests/pacMfa.test.js
 */
const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')
const fs     = require('node:fs')

process.env.JWT_SECRET         = process.env.JWT_SECRET || 'test-secret-pac-mfa'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-pac-mfa'

const TOTP = { 30: true, 31: false }      // user id → totp_enabled
const fakeQuery = async (q, params = []) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  if (sql.includes('token_blacklist')) return { rows: [] }
  if (sql.includes('SELECT totp_enabled FROM users')) return { rows: [{ totp_enabled: TOTP[params[0]] === true }] }
  return { rows: [] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) } }

const express = require('express')
const jwt     = require('jsonwebtoken')
const bearer  = (id, role) => ({ Authorization: `Bearer ${jwt.sign({ id, role }, process.env.JWT_SECRET)}`, 'Content-Type': 'application/json' })

describe('PAC portal requires 2FA', () => {
  let server, base
  before(async () => {
    const app = express()
    app.use(express.json())
    app.use('/api/pac', require('../routes/pac'))
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => { await new Promise((r) => server.close(r)) })

  const get = (p, id, role = 'pac') => fetch(`${base}/api/pac${p}`, { headers: bearer(id, role) })

  for (const p of ['/missions', '/progress', '/earnings']) {
    test(`GET ${p}: PAC without 2FA → 403 MFA_REQUIRED`, async () => {
      const res = await get(p, 31)
      assert.equal(res.status, 403)
      assert.equal((await res.json()).code, 'MFA_REQUIRED')
    })
    test(`GET ${p}: PAC with 2FA is not blocked by the guard`, async () => {
      const res = await get(p, 30)
      assert.notEqual(res.status, 403)
    })
  }

  test('POST /missions/:id/accept without 2FA → 403 MFA_REQUIRED', async () => {
    const res = await fetch(`${base}/api/pac/missions/5/accept`, { method: 'POST', headers: bearer(31, 'pac'), body: '{}' })
    assert.equal(res.status, 403)
    assert.equal((await res.json()).code, 'MFA_REQUIRED')
  })

  test('GET /profile stays reachable without 2FA (the portal shows the setup panel)', async () => {
    const res = await get('/profile', 31)
    assert.notEqual(res.status, 403)
  })

  test('other roles are not affected by the PAC guard (route keeps its own role check)', async () => {
    const res = await get('/missions', 31, 'company')
    const body = await res.json()
    assert.equal(res.status, 403)
    assert.notEqual(body.code, 'MFA_REQUIRED')
  })
})

describe('every PAC portal route carries the guard', () => {
  const ROOT = path.join(__dirname, '..')
  const routesOf = (f) => [...fs.readFileSync(path.join(ROOT, f), 'utf8').matchAll(/^router\.(get|post|patch|put|delete)\('([^']+)',([^\n]*)$/gm)]
    .map(([, verb, p, rest]) => ({ verb, p, rest }))

  test('routes/pac.js: all authenticated routes except GET /profile', () => {
    const missing = routesOf('routes/pac.js')
      .filter(r => /\bauth\b/.test(r.rest) && !(r.verb === 'get' && r.p === '/profile'))
      .filter(r => !/requirePacMFA/.test(r.rest)).map(r => `${r.verb} ${r.p}`)
    assert.deepEqual(missing, [])
  })

  test('routes/pacSupervision.js: all non-admin routes', () => {
    const missing = routesOf('routes/pacSupervision.js')
      .filter(r => !r.p.startsWith('/admin/') && !/requirePacMFA/.test(r.rest)).map(r => `${r.verb} ${r.p}`)
    assert.deepEqual(missing, [])
  })

  test('routes/pacDashboard.js: every route', () => {
    const routes = routesOf('routes/pacDashboard.js')
    assert.ok(routes.length >= 2)
    assert.deepEqual(routes.filter(r => !/requirePacMFA/.test(r.rest)).map(r => `${r.verb} ${r.p}`), [])
  })

  test('routes/payments.js: PAC upgrade checkout', () => {
    const r = routesOf('routes/payments.js').find(x => x.p === '/pac-upgrade-checkout')
    assert.match(r.rest, /requirePacMFA/)
  })
})
