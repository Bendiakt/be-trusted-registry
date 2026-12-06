'use strict'
/**
 * tests/geocode.test.js — Geoapify geocoding of company addresses.
 *
 *  - address must exist, be in the declared country and city
 *  - Geoapify outage / quota / bad key never blocks a save (status pending)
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

/** Builds a Geoapify geocoding JSON answer (format=json). */
function geo ({ empty = false, country = ['ae', 'United Arab Emirates'], city = 'Dubai', state = 'Dubai', resultType = 'building', matchType = 'full_match', lat = 25.12, lon = 55.38 } = {}) {
  if (empty) return { results: [] }
  return {
    results: [{
      country: country[1], country_code: country[0], state, city: city || undefined,
      lat, lon, formatted: `12 Street, ${city || state}, ${country[1]}`, place_id: 'geo-test',
      result_type: resultType, rank: { confidence: 0.9, match_type: matchType },
    }],
  }
}
const okResponse = (payload) => ({ ok: true, status: 200, json: async () => payload })
const fetchReturning = (payload) => async () => okResponse(payload)
const INPUT = { address: 'Office 12, Building A, Dubai Silicon Oasis', city: 'Dubai', country: 'AE' }

describe('lib/geocode', () => {
  test('ok: returns coordinates, place id and precision', async () => {
    let calledUrl
    const r = await geocodeCompanyAddress(INPUT, { key: 'k', fetch: async (u) => { calledUrl = String(u); return okResponse(geo()) } })
    assert.equal(r.status, 'ok')
    assert.equal(r.lat, 25.12)
    assert.equal(r.lng, 55.38)
    assert.equal(r.precision, 'building')
    assert.match(calledUrl, /^https:\/\/api\.geoapify\.com\/v1\/geocode\/search\?/)
    assert.match(calledUrl, /bias=countrycode%3Aae/)
    assert.match(calledUrl, /format=json/)
    assert.match(calledUrl, /text=Office\+12/)
  })

  test('no key → skipped, nothing fetched', async () => {
    let called = false
    const r = await geocodeCompanyAddress(INPUT, { key: '', fetch: async () => { called = true } })
    assert.deepEqual(r, { status: 'skipped' })
    assert.equal(called, false)
  })

  test('neither the address nor the city found → refused', async () => {
    let calls = 0
    const r = await geocodeCompanyAddress(INPUT, { key: 'k', fetch: async () => { calls++; return okResponse(geo({ empty: true })) } })
    assert.equal(r.code, 'ADDRESS_NOT_FOUND')
    assert.equal(calls, 2)
  })

  test('building unknown to OpenStreetMap → falls back to the city (precision "city")', async () => {
    const urls = []
    const answers = [geo({ empty: true }), geo({ resultType: 'city', matchType: 'match_by_city_or_disrict' })]
    const r = await geocodeCompanyAddress(INPUT, { key: 'k', fetch: async (u) => { urls.push(String(u)); return okResponse(answers.shift()) } })
    assert.equal(r.status, 'ok')
    assert.equal(r.precision, 'city')
    assert.match(urls[1], /city=Dubai&filter=countrycode%3Aae/)
  })

  test('city found through the emirate name (no city field) is accepted', async () => {
    const r = await geocodeCompanyAddress(INPUT, { key: 'k', fetch: fetchReturning(geo({ city: null, state: 'Dubai Emirate', resultType: 'suburb' })) })
    assert.equal(r.status, 'ok')
  })

  test('address in another country → refused', async () => {
    const r = await geocodeCompanyAddress(INPUT, { key: 'k', fetch: fetchReturning(geo({ country: ['fr', 'France'], city: 'Paris', state: 'Île-de-France' })) })
    assert.equal(r.code, 'ADDRESS_COUNTRY_MISMATCH')
    assert.equal(r.foundCountry, 'FR')
  })

  test('address in another city of the same country → refused', async () => {
    const r = await geocodeCompanyAddress(INPUT, { key: 'k', fetch: fetchReturning(geo({ city: 'Abu Dhabi', state: 'Abu Dhabi' })) })
    assert.equal(r.code, 'ADDRESS_CITY_MISMATCH')
    assert.equal(r.foundCity, 'Abu Dhabi')
  })

  test('only the country, or a region not named like the city → too vague', async () => {
    const c = await geocodeCompanyAddress(INPUT, { key: 'k', fetch: fetchReturning(geo({ resultType: 'country', city: null, state: null })) })
    assert.equal(c.code, 'ADDRESS_TOO_VAGUE')
    const paris = { address: '1 rue inconnue', city: 'Paris', country: 'FR' }
    const s = await geocodeCompanyAddress(paris, { key: 'k', fetch: fetchReturning(geo({ country: ['fr', 'France'], resultType: 'state', city: null, state: 'Île-de-France' })) })
    assert.equal(s.code, 'ADDRESS_TOO_VAGUE')
    const m = await geocodeCompanyAddress(paris, { key: 'k', fetch: fetchReturning(geo({ country: ['fr', 'France'], resultType: 'unknown', matchType: 'match_by_country_or_state', city: null, state: 'Île-de-France' })) })
    assert.equal(m.code, 'ADDRESS_TOO_VAGUE')
  })

  test('region named like the city is accepted (Abidjan district)', async () => {
    const abj = { address: 'Plateau, Avenue Chardy', city: 'Abidjan', country: 'CI' }
    const r = await geocodeCompanyAddress(abj, { key: 'k', fetch: fetchReturning(geo({ country: ['ci', "Côte d'Ivoire"], resultType: 'state', city: null, state: 'Abidjan' })) })
    assert.equal(r.status, 'ok')
    assert.equal(r.precision, 'state')
  })

  test('city-level match is accepted, with its precision', async () => {
    const r = await geocodeCompanyAddress(INPUT, { key: 'k', fetch: fetchReturning(geo({ resultType: 'city', matchType: 'match_by_city_or_disrict' })) })
    assert.equal(r.status, 'ok')
    assert.equal(r.precision, 'city')
  })

  test('bad key / quota / server error / network → pending (never blocks)', async () => {
    for (const status of [401, 429, 500]) {
      const r = await geocodeCompanyAddress(INPUT, { key: 'k', fetch: async () => ({ ok: false, status, json: async () => ({}) }) })
      assert.equal(r.status, 'pending', String(status))
    }
    const net = await geocodeCompanyAddress(INPUT, { key: 'k', fetch: async () => { throw new Error('ETIMEDOUT') } })
    assert.equal(net.status, 'pending')
    const odd = await geocodeCompanyAddress(INPUT, { key: 'k', fetch: fetchReturning({ type: 'FeatureCollection' }) })
    assert.equal(odd.status, 'pending')
  })

  test('city matching ignores accents, case and common alternate names', () => {
    assert.equal(cityMatches('Dubaï', ['Dubai']), true)
    assert.equal(cityMatches('DUBAI', ['Dubai']), true)
    assert.equal(cityMatches('Sharjah', ['Dubai', 'Dubai']), false)
    assert.equal(cityMatches('paris', ['Paris', 'Île-de-France']), true)
    assert.equal(cityMatches('Le Caire', ['Cairo', 'Cairo Governorate']), true)
    assert.equal(cityMatches('Dubai', []), false)
  })
})

// ── Routes (db + global fetch stubbed) ──────────────────────────────────────
const state = { company: null, geoUpdates: [], fetchCalls: 0, geoAnswer: geo() }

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
    return { rows: [{ id: 1, name: 'Acme', country: 'AE', city: 'Dubai', certification_level: 1, latitude: 25.12, longitude: 55.38, geocode_precision: 'building', geocode_formatted_address: 'x' }] }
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
    process.env.GEOAPIFY_SERVER_KEY = 'test-key'
    global.fetch = async (url, opts) => {
      if (String(url).startsWith('https://api.geoapify.com/')) {
        state.fetchCalls++
        return okResponse(state.geoAnswer)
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
    delete process.env.GEOAPIFY_SERVER_KEY
    await new Promise((r) => server.close(r))
  })
  beforeEach(() => { state.company = null; state.geoUpdates = []; state.fetchCalls = 0; state.geoAnswer = geo() })

  const patchMe = (body) => fetch(`${base}/api/companies/me`, { method: 'PATCH', headers: headers('company'), body: JSON.stringify(body) })

  test('valid address → 200 and coordinates stored', async () => {
    const res = await patchMe(BODY)
    assert.equal(res.status, 200)
    const { company } = await res.json()
    assert.equal(company.latitude, 25.12)
    assert.equal(state.geoUpdates.length, 1)
    assert.deepEqual(state.geoUpdates[0].slice(0, 4), [7, 25.12, 55.38, 'building'])
  })

  test('address Geoapify places in Paris for a UAE company → 400 ADDRESS_COUNTRY_MISMATCH, nothing stored', async () => {
    state.geoAnswer = geo({ country: ['fr', 'France'], city: 'Paris', state: 'Île-de-France' })
    const res = await patchMe(BODY)
    assert.equal(res.status, 400)
    const body = await res.json()
    assert.equal(body.code, 'ADDRESS_COUNTRY_MISMATCH')
    assert.equal(body.field, 'address')
    assert.equal(state.geoUpdates.length, 0)
  })

  test('city mismatch → 400 with field "city"', async () => {
    state.geoAnswer = geo({ city: 'Sharjah', state: 'Sharjah' })
    const res = await patchMe(BODY)
    assert.equal(res.status, 400)
    const body = await res.json()
    assert.equal(body.code, 'ADDRESS_CITY_MISMATCH')
    assert.equal(body.field, 'city')
  })

  test('Geoapify down → save still succeeds, status pending', async () => {
    state.geoAnswer = null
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
