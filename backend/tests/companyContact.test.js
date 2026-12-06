'use strict'
/**
 * tests/companyContact.test.js — company phone / address / city / country.
 *
 *  - lib/companyContact: phone must be valid, match the company country and
 *    not look fake; address, city and an ISO2 country are required.
 *  - PATCH /api/companies/me: refuses an incomplete or inconsistent contact
 *    block, stores the phone in E.164.
 *  - Public endpoints never expose phone or address.
 *  - Certification checkout is refused while contact details are incomplete.
 *
 * No database: db is stubbed. Run: node --test tests/companyContact.test.js
 */

const { test, describe, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')

process.env.JWT_SECRET         = process.env.JWT_SECRET || 'test-secret-contact'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-contact'
process.env.STRIPE_SECRET_KEY  = process.env.STRIPE_SECRET_KEY || 'sk_test_dummy'

const { validatePhone, validateContact, missingContactFields, normalizeCountry } = require('../lib/companyContact')

describe('lib/companyContact', () => {
  test('accepts a UAE mobile in national or international format → E.164', () => {
    assert.deepEqual(validatePhone('050 387 2914', 'AE'), { ok: true, e164: '+971503872914' })
    assert.deepEqual(validatePhone('+971 50 387 2914', 'ae'), { ok: true, e164: '+971503872914' })
  })

  test('accepts a French landline', () => {
    assert.equal(validatePhone('01 42 68 53 00', 'FR').e164, '+33142685300')
  })

  test('refuses a number whose country code does not match the company country', () => {
    const r = validatePhone('+33 6 12 34 56 78', 'AE')
    assert.equal(r.ok, false)
    assert.equal(r.code, 'PHONE_COUNTRY_MISMATCH')
  })

  test('refuses invalid numbers', () => {
    assert.equal(validatePhone('12345', 'FR').code, 'PHONE_INVALID')
    assert.equal(validatePhone('abc', 'FR').code, 'PHONE_INVALID')
  })

  test('refuses premium-rate numbers', () => {
    assert.equal(validatePhone('+33 8 99 12 34 56', 'FR').code, 'PHONE_TYPE_REFUSED')
  })

  test('refuses numbers that look made up', () => {
    assert.equal(validatePhone('+971 50 000 0000', 'AE').code, 'PHONE_LOOKS_FAKE')
    assert.equal(validatePhone('+33 6 12 34 56 78', 'FR').code, 'PHONE_LOOKS_FAKE')
    assert.equal(validatePhone('+33 6 66 66 66 66', 'FR').code, 'PHONE_LOOKS_FAKE')
  })

  test('requires a country before the phone can be checked', () => {
    assert.equal(validatePhone('+971503872914', '').code, 'COUNTRY_INVALID')
    assert.equal(validatePhone('+971503872914', 'France').code, 'COUNTRY_INVALID')
    assert.equal(normalizeCountry('xx'), null)
  })

  test('validateContact requires address and city', () => {
    const base = { phone: '+971503872914', address: 'Office 12, Building A, Dubai Silicon Oasis', city: 'Dubai', country: 'AE' }
    assert.equal(validateContact(base).ok, true)
    assert.equal(validateContact({ ...base, address: '' }).code, 'ADDRESS_REQUIRED')
    assert.equal(validateContact({ ...base, city: ' ' }).code, 'CITY_REQUIRED')
    assert.equal(validateContact({ ...base, city: '123' }).code, 'CITY_REQUIRED')
    assert.equal(validateContact({ ...base, country: '' }).field, 'country')
  })

  test('missingContactFields lists what a stored row lacks', () => {
    assert.deepEqual(missingContactFields(null), ['phone', 'address', 'city', 'country'])
    assert.deepEqual(missingContactFields({ country: 'France', phone: null }), ['country', 'address', 'city', 'phone'])
    assert.deepEqual(
      missingContactFields({ country: 'AE', phone: '+971503872914', address: 'Office 12, DSO', city: 'Dubai' }),
      [],
    )
  })
})

// ── Routes (db stubbed) ─────────────────────────────────────────────────────

const state = { company: null, writes: [] }

const fakeQuery = async (q, params = []) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  if (sql.includes('token_blacklist')) return { rows: [] }
  if (sql.startsWith('SELECT phone, address, city, country FROM companies')) {
    return { rows: state.company ? [state.company] : [] }
  }
  if (sql.includes('INSERT INTO companies')) {
    state.writes.push({ sql, params })
    const row = {
      id: 1, user_id: params[0], name: params[1], company_name: params[1],
      sector: params[2], country: params[3], website: params[4],
      phone: params[5], address: params[6], city: params[7],
    }
    state.company = row
    return { rows: [row] }
  }
  if (sql.startsWith('SELECT * FROM companies WHERE user_id')) {
    return { rows: state.company ? [state.company] : [] }
  }
  if (sql.startsWith('SELECT * FROM companies WHERE id')) {
    return { rows: state.company ? [state.company] : [] }
  }
  return { rows: [] }
}

const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true,
  exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) },
}

const express      = require('express')
const cookieParser = require('cookie-parser')
const jwt          = require('jsonwebtoken')

const bearer = (role = 'company', id = 7) => ({
  Authorization: `Bearer ${jwt.sign({ id, role, email: 'owner@acme-trading.ae' }, process.env.JWT_SECRET)}`,
  'Content-Type': 'application/json',
})

const VALID = {
  companyName: 'Acme Trading LLC',
  country:     'AE',
  phone:       '04 331 8842',
  address:     'Office 12, Building A, Dubai Silicon Oasis',
  city:        'Dubai',
}

describe('company contact routes', () => {
  let server, base

  before(async () => {
    const app = express()
    app.use(cookieParser())
    app.use(express.json())
    app.use('/api/companies', require('../routes/companies'))
    app.use('/api/verify', require('../routes/verify'))
    app.use('/api/payments', require('../routes/payments').router)
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })

  after(async () => { await new Promise((r) => server.close(r)) })

  beforeEach(() => { state.company = null; state.writes = [] })

  const patchMe = (body) => fetch(`${base}/api/companies/me`, { method: 'PATCH', headers: bearer(), body: JSON.stringify(body) })

  test('PATCH /me without a phone → 400 PHONE_REQUIRED, nothing written', async () => {
    const res = await patchMe({ ...VALID, phone: '' })
    assert.equal(res.status, 400)
    const body = await res.json()
    assert.equal(body.code, 'PHONE_REQUIRED')
    assert.equal(body.field, 'phone')
    assert.equal(state.writes.length, 0)
  })

  test('PATCH /me with a French number for a UAE company → 400 PHONE_COUNTRY_MISMATCH', async () => {
    const res = await patchMe({ ...VALID, phone: '+33 1 42 68 53 00' })
    assert.equal(res.status, 400)
    assert.equal((await res.json()).code, 'PHONE_COUNTRY_MISMATCH')
  })

  test('PATCH /me without a city → 400 CITY_REQUIRED', async () => {
    const res = await patchMe({ ...VALID, city: '' })
    assert.equal(res.status, 400)
    assert.equal((await res.json()).code, 'CITY_REQUIRED')
  })

  test('PATCH /me with valid contact → 200, phone stored in E.164', async () => {
    const res = await patchMe(VALID)
    assert.equal(res.status, 200)
    const { company } = await res.json()
    assert.equal(company.phone, '+97143318842')
    assert.equal(company.city, 'Dubai')
    assert.equal(company.country, 'AE')
  })

  test('partial PATCH /me keeps the stored contact block valid', async () => {
    state.company = { phone: '+97143318842', address: VALID.address, city: 'Dubai', country: 'AE' }
    const res = await patchMe({ companyName: 'Acme Trading LLC', sector: 'Logistics' })
    assert.equal(res.status, 200)
    // Changing only the country must re-check the stored phone against it.
    const res2 = await patchMe({ country: 'FR' })
    assert.equal(res2.status, 400)
    assert.equal((await res2.json()).code, 'PHONE_COUNTRY_MISMATCH')
  })

  test('public verify endpoint never returns phone or address', async () => {
    state.company = { id: 1, name: 'Acme', company_name: 'Acme', country: 'AE', city: 'Dubai', phone: '+97143318842', address: VALID.address, certification_level: 1 }
    const res = await fetch(`${base}/api/verify/1`)
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.phone, undefined)
    assert.equal(body.address, undefined)
    assert.equal(body.city, 'Dubai')
  })

  test('certification checkout refused while contact is incomplete', async () => {
    state.company = { id: 1, name: 'Acme Trading LLC', country: 'AE', phone: null, address: null, city: null }
    const res = await fetch(`${base}/api/payments/create-checkout-session`, {
      method: 'POST', headers: bearer(), body: JSON.stringify({ planId: 'level1' }),
    })
    assert.equal(res.status, 400)
    const body = await res.json()
    assert.equal(body.code, 'COMPANY_CONTACT_INCOMPLETE')
    assert.deepEqual(body.missing, ['address', 'city', 'phone'])
  })
})
