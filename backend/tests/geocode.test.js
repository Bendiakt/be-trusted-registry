'use strict'
/**
 * tests/geocode.test.js — Google geocoding of company addresses.
 *
 *  - address must exist, be in the declared country and city
 *  - Google outage / quota / denied key never blocks a save (status pending)
 *  - no key → skipped
 *  - PATCH /api/companies/me refuses a mismatching address and stores lat/lng
 *  - unchanged, already-located address is not geocoded again
 *  - /api/admin/companies/map is admin-only; public views never expose coordinates
 *
 * No network: fetch is injected / stubbed. Run: node --test tests/geocode.test.js
 */

const { test, describe, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')

process.env.JWT_SECRET         = process.env.JWT_SECRET || 'test-secret-geo'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-geo'

const { geocodeCompanyAddress, cityMatches } = require('../lib/geocode')

/** Builds a Google Geocoding JSON answer. */
function google ({ status = 'OK', country = ['AE', 'United Arab Emirates'], locality = 'Dubai', admin1 = 'Dubai', types = ['street_address'], lat = 25.12, lng = 55.38, locationType = 'ROOFTOP' } = {}) {
  if (status !== 'OK') return { status, results: [] }
  const comps = [
    { long_name: '12', short_name: '12', types: ['street_number'] },
    locality ? { long_name: locality, short_name: locality, types: ['locality', 'political'] } : null,
    { long_name: admin1, short_name: admin1, types: ['administrative_area_level_1', 'political'] },
    { long_name: country[1], short_name: country[0], types: ['country', 'political'] },
  ].filter(Boolean)
  return {
    status,
    results: [{
      types, place_id: 'ChIJtest', formatted_address: `12 Street, ${locality || admin1}, ${country[1]}`,
      address_components: comps, geometry: { location: { lat, lng }, location_type: locationType },
    }],
  }
}
const fetchReturning = (payload) => async () => ({ json: async () => payload })
const INPUT = { address: 'Office 12, Building A, Dubai Silicon Oasis', city: 'Dubai', country: 'AE' }

describe('lib/geocode', () => {
  test('ok: returns coordinates, place id and precision', async () => {
    let calledUrl
    const r = await geocodeCompanyAddress(INPUT, { key: 'k', fetch: async (u) => { calledUrl = String(u); return { json: async () => google() } } })
    assert.equal(r.status, 'ok')
    assert.equal(r.lat, 25.12)
    assert.equal(r.precision, 'ROOFTOP')
    assert.match(calledUrl, /region=ae/)
    assert.match(calledUrl, /address=Office\+12/)
  })

  test('no key → skipped, nothing fetched', async () => {
    let called = false
    const r = await geocodeCompanyAddress(INPUT, { key: '', fetch: async () => { called = true } })
    assert.deepEqual(r, { status: 'skipped' })
    assert.equal(called, false)
  })

  test('address not found → refused', async () => {
    const r = await geocodeCompanyAddress(INPUT, { key: 'k', fetch: fetchReturning(google({ status: 'ZERO_RESULTS' })) })
    assert.equal(r.code, 'ADDRESS_NOT_FOUND')
  })

  test('address in another country → refused', async () => {
    const r = await geocodeCompanyAddress(INPUT, { key: 'k', fetch: fetchReturning(google({ country: ['FR', 'France'], locality: 'Paris', admin1: 'Île-de-France' })) })
    assert.equal(r.code, 'ADDRESS_COUNTRY_MISMATCH')
    assert.equal(r.foundCountry, 'FR')
  })

  test('address in another city of the same country → refused', async () => {
    const r = await geocodeCompanyAddress(INPUT, { key: 'k', fetch: fetchReturning(google({ locality: 'Abu Dhabi', admin1: 'Abu Dhabi' })) })
    assert.equal(r.code, 'ADDRESS_CITY_MISMATCH')
    assert.equal(r.foundCity, 'Abu Dhabi')
  })

  test('only the country matched → too vague', async () => {
    const r = await geocodeCompanyAddress(INPUT, { key: 'k', fetch: fetchReturning(google({ types: ['country', 'political'] })) })
    assert.equal(r.code, 'ADDRESS_TOO_VAGUE')
  })

  test('Google denied / quota / network error → pending (never blocks)', async () => {
    for (const status of ['REQUEST_DENIED', 'OVER_QUERY_LIMIT', 'UNKNOWN_ERROR']) {
      const r = await geocodeCompanyAddress(INPUT, { key: 'k', fetch: fetchReturning(google({ status })) })
      assert.equal(r.status, 'pending', status)
    }
    const net = await geocodeCompanyAddress(INPUT, { key: 'k', fetch: async () => { throw new Error('ETIMEDOUT') } })
    assert.equal(net.status, 'pending')
  })

  test('city matching ignores accents, case and common alternate names', () => {
    const comps = google({ locality: 'Dubai' }).results[0].address_components
    assert.equal(cityMatches('Dubaï', comps), true)
    assert.equal(cityMatches('DUBAI', comps), true)
    assert.equal(cityMatches('Sharjah', comps), false)
    const paris = google({ country: ['FR', 'France'], locality: 'Paris', admin1: 'Île-de-France' }).results[0].address_components
    assert.equal(cityMatches('paris', paris), true)
    const cairo = google({ country: ['EG', 'Egypt'], locality: 'Cairo', admin1: 'Cairo Governorate' }).results[0].address_components
    assert.equal(cityMatches('Le Caire', cairo), true)
  })
})

// ── Routes (db + global fetch stubbed) ──────────────────────────────────────
const state = { company: null, geoUpdates: [], fetchCalls: 0, googleAnswer: google() }

const fakeQuery = async (q, params = []) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  if (sql.includes('token_blacklist')) return { rows: [] }
  if (sql.startsWith('SELECT phone, address, city, country')) return { rows: state.company ? [state.company] : [] }
  if (sql.includes('INSERT INTO companies')) {
    const row = { id: 1, user_id: params[0], name: params[1], company_name: params[1], country: params[3], phone: params[5], address: params[6], city: params[7] }
    return { rows: [row] }
  }
  if (sql.startsWith('UPDATE companies SET latitude')) { state.geoUpdates.push(params); return { rows: [] } }
  if (sql.includes('FROM companies') && sql.includes('latitude IS NOT NULL AND longitude IS NOT NULL')) {
    return { rows: [{ id: 1, name: 'Acme', country: 'AE', city: 'Dubai', certification_level: 1, latitude: 25.12, longitude: 55.38, geocode_precision: 'ROOFTOP', geocode_formatted_address: 'x' }] }
  }
  if (sql.includes('COUNT(*) FILTER')) return { rows: [{ located: 1, pending: 0, not_located: 2 }] }
  if (sql.startsWith('SELECT * FROM companies WHERE id')) {
    return { rows: [{ id: 1, name: 'Acme', country: 'AE', city: 'Dubai', latitude: 25.12, longitude: 55.38, geocode_status: 'ok', phone: '+97143318842', address: 'x', certification_level: 1 }] }
  }
  return { rows: [] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) } }

const express      = require('express')
const cookieParser = require('cookie-parser')
const jwt          = require('jsonwebtoken')
const realFetch    = global.fetch

const headers = (role, id = 7) => ({ Authorization: `Bearer ${jwt.sign({ id, role }, process.env.JWT_SECRET)}`, 'Content-Type': 'application/json' })
const BODY = { companyName: 'Acme Trading LLC', country: 'AE', phone: '04 331 8842', address: INPUT.address, city: 'Dubai' }

describe('routes with geocoding', () => {
  let server, base

  before(async () => {
    process.env.GOOGLE_MAPS_SERVER_KEY = 'test-key'
    global.fetch = async (url, opts) => {
      if (String(url).startsWith('https://maps.googleapis.com/')) {
        state.fetchCalls++
        return { json: async () => state.googleAnswer }
      }
      return realFetch(url, opts)
    }
    const app = express()
    app.use(cookieParser())
    app.use(express.json())
    app.use('/api/companies', require('../routes/companies'))
    app.use('/api/admin', require('../routes/admin'))
    app.use('/api/verify', require('../routes/verify'))
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => {
    global.fetch = realFetch
    delete process.env.GOOGLE_MAPS_SERVER_KEY
    await new Promise((r) => server.close(r))
  })
  beforeEach(() => { state.company = null; state.geoUpdates = []; state.fetchCalls = 0; state.googleAnswer = google() })

  const patchMe = (body) => fetch(`${base}/api/companies/me`, { method: 'PATCH', headers: headers('company'), body: JSON.stringify(body) })

  test('valid address → 200 and coordinates stored', async () => {
    const res = await patchMe(BODY)
    assert.equal(res.status, 200)
    const { company } = await res.json()
    assert.equal(company.latitude, 25.12)
    assert.equal(state.geoUpdates.length, 1)
    assert.deepEqual(state.geoUpdates[0].slice(0, 4), [7, 25.12, 55.38, 'ROOFTOP'])
  })

  test('address Google places in Paris for a UAE company → 400 ADDRESS_COUNTRY_MISMATCH, nothing stored', async () => {
    state.googleAnswer = google({ country: ['FR', 'France'], locality: 'Paris', admin1: 'Île-de-France' })
    const res = await patchMe(BODY)
    assert.equal(res.status, 400)
    const body = await res.json()
    assert.equal(body.code, 'ADDRESS_COUNTRY_MISMATCH')
    assert.equal(body.field, 'address')
    assert.equal(state.geoUpdates.length, 0)
  })

  test('city mismatch → 400 with field "city"', async () => {
    state.googleAnswer = google({ locality: 'Sharjah', admin1: 'Sharjah' })
    const res = await patchMe(BODY)
    assert.equal(res.status, 400)
    const body = await res.json()
    assert.equal(body.code, 'ADDRESS_CITY_MISMATCH')
    assert.equal(body.field, 'city')
  })

  test('Google down → save still succeeds, status pending', async () => {
    state.googleAnswer = google({ status: 'OVER_QUERY_LIMIT' })
    const res = await patchMe(BODY)
    assert.equal(res.status, 200)
    assert.deepEqual(state.geoUpdates[0], [7, 'pending'])
  })

  test('unchanged, already-located address is not geocoded again', async () => {
    state.company = { phone: '+97143318842', address: INPUT.address, city: 'Dubai', country: 'AE', geocode_status: 'ok' }
    const res = await patchMe({ companyName: 'Acme Trading LLC', sector: 'Logistics' })
    assert.equal(res.status, 200)
    assert.equal(state.fetchCalls, 0)
  })

  test('admin map: company → 403, admin → points and counts', async () => {
    assert.equal((await fetch(`${base}/api/admin/companies/map`, { headers: headers('company') })).status, 403)
    const res = await fetch(`${base}/api/admin/companies/map`, { headers: headers('admin', 1) })
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.data[0].lat, 25.12)
    assert.equal(body.counts.not_located, 2)
  })

  test('public verify never exposes coordinates', async () => {
    const res = await fetch(`${base}/api/verify/1`)
    const body = await res.json()
    assert.equal(body.latitude, undefined)
    assert.equal(body.longitude, undefined)
    assert.equal(body.geocodeStatus, undefined)
  })
})
