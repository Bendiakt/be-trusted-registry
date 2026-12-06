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
 * but visible as such on the admin map. When the full address returns nothing, the city alone
 * is located in the declared country (fallback); ADDRESS_NOT_FOUND means even the city could not be found.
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

  const search = async (params) => {
    const url = new URL(ENDPOINT)
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
    url.searchParams.set('lang', 'en')
    url.searchParams.set('limit', '1')
    url.searchParams.set('format', 'json')
    url.searchParams.set('apiKey', key)
    try {
      const res = await doFetch(url, { signal: AbortSignal.timeout(deps.timeoutMs || 8000) })
      if (res.ok === false) return { pending: `http ${res.status}` } // 401 bad key, 429 quota, 5xx
      const body = await res.json()
      if (!body || !Array.isArray(body.results)) return { pending: 'unexpected response' }
      return { result: body.results[0] || null }
    } catch (err) {
      return { pending: `network: ${err.message}` }
    }
  }

  // 1) Full address. bias, not filter: an address in another country is still detected.
  let found = await search({ text: `${address}, ${city}`, bias: `countrycode:${iso}` })
  if (found.pending) return { status: 'pending', reason: found.pending }
  // 2) OpenStreetMap does not know every building (frequent in the UAE and Africa): locate the
  //    city alone within the declared country. The result is flagged by its precision ("city").
  if (!found.result) {
    found = await search({ city, filter: `countrycode:${iso}` })
    if (found.pending) return { status: 'pending', reason: found.pending }
  }
  const r = found.result
  if (!r) return refuse('ADDRESS_NOT_FOUND', 'This address could not be found. Check the street and city.')

  const foundCountry = String(r.country_code || '').toUpperCase() || null
  const names = CITY_FIELDS.map(f => r[f]).filter(Boolean)

  // Only the country, or only a region whose name is not the declared city (e.g. "Île-de-France"
  // for Paris). A region named like the city is accepted: Abidjan is a district, Dubai an emirate.
  const regionOnly = r.result_type === 'state' || r.rank?.match_type === 'match_by_country_or_state'
  if (r.result_type === 'country' || !names.length || (regionOnly && !cityMatches(city, names))) {
    return refuse('ADDRESS_TOO_VAGUE', 'The address is too vague to be located. Add the street and building.')
  }
  if (foundCountry && foundCountry !== iso.toUpperCase()) {
    return refuse('ADDRESS_COUNTRY_MISMATCH', `This address is in ${r.country || foundCountry}, not in the selected country.`, { foundCountry })
  }
  if (!cityMatches(city, names)) {
    const foundCity = r.city || r.county || r.state || null
    return refuse('ADDRESS_CITY_MISMATCH', `This address is in ${foundCity || 'another city'}, not in ${city}.`, { foundCity })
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
