'use strict'
/**
 * lib/geocode.js — locate a company address with the Geoapify Geocoding API
 * (OpenStreetMap data) and check it is consistent with the declared city and country.
 *
 * Env: GEOAPIFY_SERVER_KEY (server-side only; never sent to the browser).
 * Without the key, geocoding is skipped (status 'skipped') and nothing is blocked.
 * Results are © OpenStreetMap contributors (ODbL) and may be stored.
 *
 * Outcomes:
 *   ok        — found, country matches, city matches → lat/lng stored
 *   refused   — ADDRESS_NOT_FOUND | ADDRESS_COUNTRY_MISMATCH | ADDRESS_CITY_MISMATCH | ADDRESS_TOO_VAGUE
 *               (the company save is refused with that code)
 *   pending   — Geoapify unreachable / quota / bad key: save is allowed, retried on next save
 *   skipped   — no key configured
 *
 * precision = Geoapify result_type (building, amenity, street, suburb, district, city, …).
 * A city-level match is accepted (many UAE/African addresses are not mapped street by street)
 * but visible as such on the admin map.
 */

const ENDPOINT = 'https://api.geoapify.com/v1/geocode/search'

/** Lower-case, strip accents and punctuation: "Dubaï" → "dubai", "Saint-Étienne" → "saint etienne". */
function norm (s) {
  return String(s || '')
    .normalize('NFD').replace(/\p{M}/gu, '')
    .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

/** Common alternate spellings returned in English. */
const CITY_ALIASES = {
  dubai: ['dubayy'], 'abu dhabi': ['abu zaby', 'abu dhabi'], sharjah: ['ash shariqah'],
  'ras al khaimah': ['ras al khaimah', 'ras al khaymah'], ajman: ['ajman'],
  casablanca: ['casablanca', 'dar el beida'], alger: ['algiers'], algiers: ['alger'],
  'le caire': ['cairo'], cairo: ['le caire'], geneve: ['geneva'], geneva: ['geneve'],
  londres: ['london'], london: ['londres'], 'new york': ['new york city'],
}

/** Result fields that may hold the city (or the emirate / region a city-state is in). */
const CITY_FIELDS = ['city', 'county', 'suburb', 'district', 'state']
const TOO_VAGUE_TYPES = new Set(['country', 'state'])

/** True when the declared city matches one of the place names returned. */
function cityMatches (declaredCity, names) {
  const want = norm(declaredCity)
  if (!want) return false
  const variants = new Set([want, ...(CITY_ALIASES[want] || [])].map(norm))
  for (const name of names || []) {
    const got = norm(name)
    if (!got) continue
    for (const v of variants) {
      if (got === v || got.includes(v) || v.includes(got)) return true
    }
  }
  return false
}

const refuse = (code, error, extra = {}) => ({ status: 'refused', code, error, ...extra })

/**
 * @param {{ address: string, city: string, country: string }} input  country = ISO2
 * @param {{ fetch?: Function, key?: string, timeoutMs?: number }} [deps]
 */
async function geocodeCompanyAddress ({ address, city, country }, deps = {}) {
  const key = deps.key ?? process.env.GEOAPIFY_SERVER_KEY
  if (!key) return { status: 'skipped' }
  const doFetch = deps.fetch || fetch
  const iso = String(country).toLowerCase()

  const url = new URL(ENDPOINT)
  url.searchParams.set('text', `${address}, ${city}`)
  url.searchParams.set('bias', `countrycode:${iso}`) // bias, not a filter: a wrong country is still detected
  url.searchParams.set('lang', 'en')
  url.searchParams.set('limit', '1')
  url.searchParams.set('format', 'json')
  url.searchParams.set('apiKey', key)

  let body
  try {
    const res = await doFetch(url, { signal: AbortSignal.timeout(deps.timeoutMs || 5000) })
    if (res.ok === false) return { status: 'pending', reason: `http ${res.status}` } // 401 bad key, 429 quota, 5xx
    body = await res.json()
  } catch (err) {
    return { status: 'pending', reason: `network: ${err.message}` }
  }
  if (!body || !Array.isArray(body.results)) return { status: 'pending', reason: 'unexpected response' }

  const r = body.results[0]
  if (!r) return refuse('ADDRESS_NOT_FOUND', 'This address could not be found. Check the street and city.')

  const foundCountry = String(r.country_code || '').toUpperCase() || null
  const names = CITY_FIELDS.map(f => r[f]).filter(Boolean)

  if (TOO_VAGUE_TYPES.has(r.result_type) || r.rank?.match_type === 'match_by_country_or_state' || !names.length) {
    return refuse('ADDRESS_TOO_VAGUE', 'The address is too vague to be located. Add the street and building.')
  }
  if (foundCountry && foundCountry !== iso.toUpperCase()) {
    return refuse('ADDRESS_COUNTRY_MISMATCH', `This address is in ${r.country || foundCountry}, not in the selected country.`, { foundCountry })
  }
  if (!cityMatches(city, names)) {
    const found = r.city || r.county || r.state || null
    return refuse('ADDRESS_CITY_MISMATCH', `This address is in ${found || 'another city'}, not in ${city}.`, { foundCity: found })
  }

  return {
    status:           'ok',
    lat:              typeof r.lat === 'number' ? r.lat : null,
    lng:              typeof r.lon === 'number' ? r.lon : null,
    placeId:          r.place_id || null,
    formattedAddress: r.formatted || null,
    precision:        r.result_type || null,
  }
}

module.exports = { geocodeCompanyAddress, cityMatches, norm }
