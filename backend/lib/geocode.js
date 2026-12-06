'use strict'
/**
 * lib/geocode.js — locate a company address with the Google Geocoding API and
 * check it is consistent with the declared city and country.
 *
 * Env: GOOGLE_MAPS_SERVER_KEY (Geocoding API only; never sent to the browser).
 * Without the key, geocoding is skipped (status 'skipped') and nothing is blocked.
 *
 * Outcomes:
 *   ok        — found, country matches, city matches → lat/lng stored
 *   refused   — ADDRESS_NOT_FOUND | ADDRESS_COUNTRY_MISMATCH | ADDRESS_CITY_MISMATCH | ADDRESS_TOO_VAGUE
 *               (the company save is refused with that code)
 *   pending   — Google unreachable / quota / denied: save is allowed, retried on next save
 *   skipped   — no key configured
 */

const ENDPOINT = 'https://maps.googleapis.com/maps/api/geocode/json'

/** Lower-case, strip accents and punctuation: "Dubaï" → "dubai", "Saint-Étienne" → "saint etienne". */
function norm (s) {
  return String(s || '')
    .normalize('NFD').replace(/\p{M}/gu, '')
    .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

/** Common alternate spellings Google returns in English. */
const CITY_ALIASES = {
  dubai: ['dubayy'], 'abu dhabi': ['abu zaby', 'abu dhabi'], sharjah: ['ash shariqah'],
  'ras al khaimah': ['ras al khaimah', 'ras al khaymah'], ajman: ['ajman'],
  casablanca: ['casablanca', 'dar el beida'], alger: ['algiers'], algiers: ['alger'],
  'le caire': ['cairo'], cairo: ['le caire'], geneve: ['geneva'], geneva: ['geneve'],
  londres: ['london'], london: ['londres'], 'new york': ['new york city'],
}

const CITY_COMPONENT_TYPES = [
  'locality', 'postal_town', 'sublocality', 'sublocality_level_1',
  'administrative_area_level_3', 'administrative_area_level_2', 'administrative_area_level_1',
]

function cityMatches (declaredCity, components) {
  const want = norm(declaredCity)
  if (!want) return false
  const variants = new Set([want, ...(CITY_ALIASES[want] || [])].map(norm))
  for (const c of components) {
    if (!c.types?.some(t => CITY_COMPONENT_TYPES.includes(t))) continue
    for (const name of [c.long_name, c.short_name]) {
      const got = norm(name)
      if (!got) continue
      for (const v of variants) {
        if (got === v || got.includes(v) || v.includes(got)) return true
      }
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
  const key = deps.key ?? process.env.GOOGLE_MAPS_SERVER_KEY
  if (!key) return { status: 'skipped' }
  const doFetch = deps.fetch || fetch

  const url = new URL(ENDPOINT)
  url.searchParams.set('address', `${address}, ${city}`)
  url.searchParams.set('region', String(country).toLowerCase()) // bias, not a filter: a wrong country is still detected
  url.searchParams.set('language', 'en')
  url.searchParams.set('key', key)

  let body
  try {
    const res = await doFetch(url, { signal: AbortSignal.timeout(deps.timeoutMs || 5000) })
    body = await res.json()
  } catch (err) {
    return { status: 'pending', reason: `network: ${err.message}` }
  }

  if (body.status === 'ZERO_RESULTS') {
    return refuse('ADDRESS_NOT_FOUND', 'This address could not be found. Check the street and city.')
  }
  if (body.status !== 'OK' || !Array.isArray(body.results) || !body.results.length) {
    // OVER_QUERY_LIMIT, REQUEST_DENIED, INVALID_REQUEST, UNKNOWN_ERROR → don't block the user
    return { status: 'pending', reason: body.status || 'unknown' }
  }

  const r = body.results[0]
  const comps = r.address_components || []
  const countryComp = comps.find(c => c.types?.includes('country'))
  const foundCountry = countryComp?.short_name?.toUpperCase()

  if (r.types?.includes('country') || !comps.some(c => c.types?.some(t => CITY_COMPONENT_TYPES.includes(t)))) {
    return refuse('ADDRESS_TOO_VAGUE', 'The address is too vague to be located. Add the street and building.')
  }
  if (foundCountry && foundCountry !== String(country).toUpperCase()) {
    return refuse('ADDRESS_COUNTRY_MISMATCH', `This address is in ${countryComp.long_name}, not in the selected country.`, { foundCountry })
  }
  if (!cityMatches(city, comps)) {
    const loc = comps.find(c => c.types?.includes('locality')) || comps.find(c => c.types?.includes('administrative_area_level_1'))
    return refuse('ADDRESS_CITY_MISMATCH', `This address is in ${loc?.long_name || 'another city'}, not in ${city}.`, { foundCity: loc?.long_name || null })
  }

  return {
    status:           'ok',
    lat:              r.geometry?.location?.lat ?? null,
    lng:              r.geometry?.location?.lng ?? null,
    placeId:          r.place_id || null,
    formattedAddress: r.formatted_address || null,
    precision:        r.geometry?.location_type || null, // ROOFTOP, RANGE_INTERPOLATED, GEOMETRIC_CENTER, APPROXIMATE
  }
}

module.exports = { geocodeCompanyAddress, cityMatches, norm }
