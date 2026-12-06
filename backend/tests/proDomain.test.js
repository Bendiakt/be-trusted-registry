'use strict'
/**
 * tests/proDomain.test.js — professional-domain rule for certification.
 *
 *  - free/consumer email providers refused (incl. country variants)
 *  - website must be on the same registrable domain as the email
 *  - MX required, website must answer and not redirect off-domain
 *  - website probe refuses private / loopback addresses (SSRF)
 *  - checkout refused with the domain code; admin override bypasses the rule
 *  - admin override route requires a reason and is audited
 *
 * No network: DNS/HTTP checks are injected. Run: node --test tests/proDomain.test.js
 */

const { test, describe, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')

process.env.JWT_SECRET         = process.env.JWT_SECRET || 'test-secret-domain'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-domain'
process.env.STRIPE_SECRET_KEY  = process.env.STRIPE_SECRET_KEY || 'sk_test_dummy'

// ── db stub (installed before any module that requires ../db) ───────────────
const state = { company: null, ownerEmail: 'owner@acme-trading.ae', totp: 'SECRET', audit: [], updates: [] }
const fakeQuery = async (q, params = []) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  if (sql.includes('token_blacklist')) return { rows: [] }
  if (sql.startsWith('SELECT totp_enabled FROM users')) return { rows: [{ totp_enabled: !!state.totp }] }
  if (sql.startsWith('SELECT email FROM users')) return { rows: [{ email: state.ownerEmail }] }
  if (sql.startsWith('SELECT * FROM companies WHERE user_id')) return { rows: state.company ? [state.company] : [] }
  if (sql.startsWith('SELECT * FROM companies WHERE id')) return { rows: state.company ? [state.company] : [] }
  if (sql.includes('INSERT INTO audit_log')) { state.audit.push(params); return { rows: [] } }
  if (sql.startsWith('UPDATE companies SET domain_override')) {
    state.updates.push({ sql, params })
    return { rows: [{ id: params[0], domain_override_reason: params[1] || null }] }
  }
  return { rows: [] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true,
  exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) },
}

const { checkProfessionalDomain, isFreeEmailDomain, registrableDomain, isPublicIp, probeWebsite } = require('../lib/proDomain')
const { checkCertificationEligibility } = require('../lib/certEligibility')

const okDeps = {
  hasMx:        async () => true,
  probeWebsite: async (url) => ({ status: 200, finalHost: new URL(url).hostname }),
}

describe('lib/proDomain', () => {
  test('free providers are detected, including country variants', () => {
    for (const d of ['gmail.com', 'yahoo.fr', 'yahoo.co.uk', 'hotmail.fr', 'outlook.com', 'live.fr', 'icloud.com', 'proton.me', 'orange.fr', 'qq.com']) {
      assert.equal(isFreeEmailDomain(d), true, d)
    }
    for (const d of ['b-econsult.com', 'acme-trading.ae', 'acme.co.uk']) {
      assert.equal(isFreeEmailDomain(d), false, d)
    }
  })

  test('registrable domain handles multi-part suffixes and hosted subdomains', () => {
    assert.equal(registrableDomain('www.acme.co.uk'), 'acme.co.uk')
    assert.equal(registrableDomain('mail.b-econsult.com'), 'b-econsult.com')
    assert.equal(registrableDomain('acme.wixsite.com'), 'acme.wixsite.com')
  })

  test('accepts matching email and website', async () => {
    const r = await checkProfessionalDomain({ email: 'ceo@acme-trading.ae', website: 'https://www.acme-trading.ae' }, okDeps)
    assert.deepEqual(r, { ok: true, domain: 'acme-trading.ae' })
  })

  test('refuses a gmail account', async () => {
    const r = await checkProfessionalDomain({ email: 'acme.trading@gmail.com', website: 'https://acme-trading.ae' }, okDeps)
    assert.equal(r.code, 'EMAIL_FREE_PROVIDER')
  })

  test('refuses a missing website', async () => {
    const r = await checkProfessionalDomain({ email: 'ceo@acme-trading.ae', website: '' }, okDeps)
    assert.equal(r.code, 'WEBSITE_REQUIRED')
  })

  test('refuses a website on another domain (incl. free site builders)', async () => {
    assert.equal((await checkProfessionalDomain({ email: 'ceo@acme-trading.ae', website: 'https://acme.com' }, okDeps)).code, 'DOMAIN_MISMATCH')
    assert.equal((await checkProfessionalDomain({ email: 'ceo@acme-trading.ae', website: 'https://acme-trading.wixsite.com/home' }, okDeps)).code, 'DOMAIN_MISMATCH')
  })

  test('refuses a domain without MX', async () => {
    const r = await checkProfessionalDomain({ email: 'ceo@acme-trading.ae', website: 'https://acme-trading.ae' }, { ...okDeps, hasMx: async () => false })
    assert.equal(r.code, 'DOMAIN_NO_MX')
  })

  test('DNS failure → 503 retry, not a refusal', async () => {
    const r = await checkProfessionalDomain({ email: 'ceo@acme-trading.ae', website: 'https://acme-trading.ae' }, { ...okDeps, hasMx: async () => { throw new Error('timeout') } })
    assert.equal(r.code, 'DOMAIN_CHECK_UNAVAILABLE')
    assert.equal(r.status, 503)
  })

  test('refuses an unreachable or failing website', async () => {
    const down = await checkProfessionalDomain({ email: 'ceo@acme-trading.ae', website: 'https://acme-trading.ae' }, { ...okDeps, probeWebsite: async () => { throw new Error('ECONNREFUSED') } })
    assert.equal(down.code, 'WEBSITE_UNREACHABLE')
    const err500 = await checkProfessionalDomain({ email: 'ceo@acme-trading.ae', website: 'https://acme-trading.ae' }, { ...okDeps, probeWebsite: async () => ({ status: 502, finalHost: 'acme-trading.ae' }) })
    assert.equal(err500.code, 'WEBSITE_UNREACHABLE')
  })

  test('a site behind a bot wall (403) still counts as reachable', async () => {
    const r = await checkProfessionalDomain({ email: 'ceo@acme-trading.ae', website: 'https://acme-trading.ae' }, { ...okDeps, probeWebsite: async () => ({ status: 403, finalHost: 'acme-trading.ae' }) })
    assert.equal(r.ok, true)
  })

  test('refuses a website that redirects to another domain', async () => {
    const r = await checkProfessionalDomain({ email: 'ceo@acme-trading.ae', website: 'https://acme-trading.ae' }, { ...okDeps, probeWebsite: async () => ({ status: 200, finalHost: 'linktr.ee' }) })
    assert.equal(r.code, 'WEBSITE_REDIRECTS_ELSEWHERE')
  })

  test('private and loopback addresses are not public', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
      assert.equal(isPublicIp(ip), false, ip)
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(isPublicIp(ip), true, ip)
  })

  test('website probe refuses localhost, private IPs and non-default ports (SSRF)', async () => {
    await assert.rejects(probeWebsite('http://localhost/'), { code: 'PRIVATE_ADDRESS' })
    await assert.rejects(probeWebsite('http://169.254.169.254/latest/meta-data'), { code: 'PRIVATE_ADDRESS' })
    await assert.rejects(probeWebsite('http://example.com:8080/'), { code: 'BAD_PORT' })
  })
})

const COMPLETE = {
  id: 1, user_id: 7, name: 'Acme Trading LLC', country: 'AE', phone: '+97143318842',
  address: 'Office 12, Building A, Dubai Silicon Oasis', city: 'Dubai', website: 'https://www.acme-trading.ae',
}

describe('certification eligibility', () => {
  beforeEach(() => { state.ownerEmail = 'owner@acme-trading.ae' })

  test('contact block is checked before the domain, at every level', async () => {
    assert.equal((await checkCertificationEligibility({ ...COMPLETE, phone: null }, { level: 1 })).code, 'COMPANY_CONTACT_INCOMPLETE')
    assert.equal((await checkCertificationEligibility({ ...COMPLETE, phone: null }, { level: 2, domainDeps: okDeps })).code, 'COMPANY_CONTACT_INCOMPLETE')
  })

  test('level 1 is open to a free-email account (no domain rule)', async () => {
    state.ownerEmail = 'acme@gmail.com'
    const r = await checkCertificationEligibility({ ...COMPLETE, website: '' }, { level: 1, domainDeps: okDeps })
    assert.deepEqual(r, { ok: true })
  })

  test('level 2 and 3 use the owner account email from the database', async () => {
    state.ownerEmail = 'acme@gmail.com'
    for (const level of [2, 3]) {
      const r = await checkCertificationEligibility(COMPLETE, { level, domainDeps: okDeps })
      assert.equal(r.code, 'EMAIL_FREE_PROVIDER')
      assert.equal(r.level, level)
      assert.equal(r.maxLevelWithoutDomain, 1)
    }
  })

  test('level defaults to 1 when not given', async () => {
    state.ownerEmail = 'acme@gmail.com'
    assert.equal((await checkCertificationEligibility(COMPLETE)).ok, true)
  })

  test('eligible company passes level 3', async () => {
    const r = await checkCertificationEligibility(COMPLETE, { level: 3, domainDeps: okDeps })
    assert.equal(r.ok, true)
  })

  test('admin override bypasses the domain rule but not the contact rule', async () => {
    state.ownerEmail = 'acme@gmail.com'
    const withOverride = { ...COMPLETE, domain_override_reason: 'Subsidiary uses the parent group domain' }
    assert.equal((await checkCertificationEligibility(withOverride, { level: 3 })).ok, true)
    assert.equal((await checkCertificationEligibility({ ...withOverride, city: null }, { level: 3 })).code, 'COMPANY_CONTACT_INCOMPLETE')
  })
})

// ── Routes ──────────────────────────────────────────────────────────────────
const express      = require('express')
const cookieParser = require('cookie-parser')
const jwt          = require('jsonwebtoken')

const headers = (role, id = 7) => ({
  Authorization: `Bearer ${jwt.sign({ id, role, email: 'x@y.z' }, process.env.JWT_SECRET)}`,
  'Content-Type': 'application/json',
})

describe('routes', () => {
  let server, base

  before(async () => {
    const app = express()
    app.use(cookieParser())
    app.use(express.json())
    app.use('/api/payments', require('../routes/payments').router)
    app.use('/api/admin', require('../routes/admin'))
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => { await new Promise((r) => server.close(r)) })
  beforeEach(() => { state.audit = []; state.updates = []; state.totp = 'SECRET'; state.ownerEmail = 'owner@acme-trading.ae' })

  test('level 2 checkout refused for a gmail owner with EMAIL_FREE_PROVIDER, before Stripe', async () => {
    state.company = { ...COMPLETE }
    state.ownerEmail = 'acme.trading@gmail.com'
    const res = await fetch(`${base}/api/payments/create-checkout-session`, {
      method: 'POST', headers: headers('company'), body: JSON.stringify({ planId: 'level2' }),
    })
    assert.equal(res.status, 400)
    const body = await res.json()
    assert.equal(body.code, 'EMAIL_FREE_PROVIDER')
    assert.equal(body.emailDomain, 'gmail.com')
  })

  test('admin cannot grant level 2 to a gmail company without an exception (409)', async () => {
    state.company = { ...COMPLETE }
    state.ownerEmail = 'acme.trading@gmail.com'
    const res = await fetch(`${base}/api/admin/companies/1/level`, { method: 'PATCH', headers: headers('admin', 1), body: JSON.stringify({ level: 2 }) })
    assert.equal(res.status, 409)
    const body = await res.json()
    assert.equal(body.code, 'EMAIL_FREE_PROVIDER')
    assert.match(body.error, /domain exception/)
  })

  test('admin can grant level 2 when an exception is recorded (passes the domain gate)', async () => {
    state.company = { ...COMPLETE, domain_override_reason: 'Subsidiary uses the parent group domain' }
    state.ownerEmail = 'acme.trading@gmail.com'
    const res = await fetch(`${base}/api/admin/companies/1/level`, { method: 'PATCH', headers: headers('admin', 1), body: JSON.stringify({ level: 2 }) })
    assert.notEqual(res.status, 409) // stub has no UPDATE row → 404, i.e. it went past the gate
  })

  test('domain override: company user → 403', async () => {
    const res = await fetch(`${base}/api/admin/companies/1/domain-override`, { method: 'PATCH', headers: headers('company'), body: JSON.stringify({ reason: 'whatever reason here' }) })
    assert.equal(res.status, 403)
  })

  test('domain override: admin without 2FA → 403 MFA_REQUIRED', async () => {
    state.totp = null
    const res = await fetch(`${base}/api/admin/companies/1/domain-override`, { method: 'PATCH', headers: headers('admin', 1), body: JSON.stringify({ reason: 'Subsidiary uses the parent group domain' }) })
    assert.equal(res.status, 403)
    assert.equal((await res.json()).code, 'MFA_REQUIRED')
  })

  test('domain override: a short reason is refused', async () => {
    const res = await fetch(`${base}/api/admin/companies/1/domain-override`, { method: 'PATCH', headers: headers('admin', 1), body: JSON.stringify({ reason: 'ok' }) })
    assert.equal(res.status, 400)
    assert.equal(state.updates.length, 0)
  })

  test('domain override: set with a reason, then clear — both audited', async () => {
    const set = await fetch(`${base}/api/admin/companies/1/domain-override`, { method: 'PATCH', headers: headers('admin', 1), body: JSON.stringify({ reason: 'Subsidiary uses the parent group domain' }) })
    assert.equal(set.status, 200)
    assert.deepEqual(state.updates[0].params, [1, 'Subsidiary uses the parent group domain', 1])
    const clear = await fetch(`${base}/api/admin/companies/1/domain-override`, { method: 'PATCH', headers: headers('admin', 1), body: JSON.stringify({ reason: null }) })
    assert.equal(clear.status, 200)
    assert.deepEqual(state.updates[1].params, [1])
    await new Promise(r => setTimeout(r, 20))
    const actions = state.audit.map(p => p.find(v => typeof v === 'string' && v.startsWith('domain_override')))
    assert.deepEqual(actions, ['domain_override_set', 'domain_override_cleared'])
  })
})
