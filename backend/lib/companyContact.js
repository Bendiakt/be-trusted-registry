'use strict'
/**
 * lib/companyContact.js — company contact details (phone, address, city, country).
 *
 * Rules (required before a company can be saved or certified):
 *   - country is an ISO 3166-1 alpha-2 code known to libphonenumber (e.g. "AE").
 *   - phone parses with the full ("max") metadata, is a valid number, and its
 *     country matches the company country (+971 → AE, +33 → FR, …).
 *   - premium-rate / shared-cost / pager / voicemail / personal numbers are refused.
 *   - obviously fake numbers are refused (one digit repeated, or a run of
 *     6+ identical or ascending/descending digits in the subscriber number).
 *   - address and city are non-empty.
 *
 * Geographic consistency of address + city with the country is checked by
 * geocoding (separate step); this module only covers what can be decided offline.
 */

const { parsePhoneNumberFromString, isSupportedCountry } = require('libphonenumber-js/max')

const ALLOWED_PHONE_TYPES = new Set([
  'FIXED_LINE', 'MOBILE', 'FIXED_LINE_OR_MOBILE', 'TOLL_FREE', 'UAN', 'VOIP',
])

const CONTACT_FIELDS = ['phone', 'address', 'city', 'country']

/** Returns the upper-case ISO2 code, or null if it is not a supported country. */
function normalizeCountry (value) {
  const v = String(value || '').trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(v)) return null
  return isSupportedCountry(v) ? v : null
}

/** True when the digits look made up: one digit repeated, or a long run / sequence. */
function looksFake (nationalNumber) {
  const d = String(nationalNumber || '')
  if (new Set(d).size <= 2) return true
  if (/(\d)\1{5,}/.test(d)) return true
  let up = 1; let down = 1
  for (let i = 1; i < d.length; i++) {
    const diff = Number(d[i]) - Number(d[i - 1])
    up   = diff === 1  ? up + 1   : 1
    down = diff === -1 ? down + 1 : 1
    if (up >= 6 || down >= 6) return true
  }
  return false
}

/**
 * Validate a phone number against the company country.
 * @returns {{ ok: true, e164: string } | { ok: false, code: string, error: string }}
 */
function validatePhone (raw, country) {
  const iso = normalizeCountry(country)
  if (!iso) return { ok: false, code: 'COUNTRY_INVALID', error: 'Select the country of your company first.' }
  const input = String(raw || '').trim()
  if (!input) return { ok: false, code: 'PHONE_REQUIRED', error: 'Phone number is required.' }
  if (input.length > 40) return { ok: false, code: 'PHONE_INVALID', error: 'Phone number is not valid.' }

  const parsed = parsePhoneNumberFromString(input, iso)
  if (!parsed || !parsed.isValid()) {
    return { ok: false, code: 'PHONE_INVALID', error: 'Phone number is not valid.' }
  }
  if (parsed.country !== iso) {
    return {
      ok: false,
      code: 'PHONE_COUNTRY_MISMATCH',
      error: `Phone number country code (+${parsed.countryCallingCode}) does not match the company country (${iso}).`,
    }
  }
  const type = parsed.getType()
  if (!ALLOWED_PHONE_TYPES.has(type)) {
    return { ok: false, code: 'PHONE_TYPE_REFUSED', error: 'Premium-rate, shared-cost and personal numbers are not accepted.' }
  }
  if (looksFake(parsed.nationalNumber)) {
    return { ok: false, code: 'PHONE_LOOKS_FAKE', error: 'Phone number does not look real. Enter the company number.' }
  }
  return { ok: true, e164: parsed.number }
}

const clean = (v, max) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max)

/**
 * Validate the full contact block. Every field is required.
 * @returns {{ ok: true, value: {phone,address,city,country} } | { ok: false, code, error, field }}
 */
function validateContact ({ phone, address, city, country } = {}) {
  const iso = normalizeCountry(country)
  if (!iso) return { ok: false, field: 'country', code: 'COUNTRY_INVALID', error: 'Select the country of your company.' }
  const addr = clean(address, 300)
  if (addr.length < 5) return { ok: false, field: 'address', code: 'ADDRESS_REQUIRED', error: 'Street address is required.' }
  const cty = clean(city, 120)
  if (cty.length < 2 || !/\p{L}/u.test(cty)) return { ok: false, field: 'city', code: 'CITY_REQUIRED', error: 'City is required.' }
  const p = validatePhone(phone, iso)
  if (!p.ok) return { ...p, field: 'phone' }
  return { ok: true, value: { phone: p.e164, address: addr, city: cty, country: iso } }
}

/** Names of the contact fields that are missing or invalid on a stored company row. */
function missingContactFields (row) {
  if (!row) return [...CONTACT_FIELDS]
  const missing = []
  const iso = normalizeCountry(row.country)
  if (!iso) missing.push('country')
  if (!row.address || String(row.address).trim().length < 5) missing.push('address')
  if (!row.city || String(row.city).trim().length < 2) missing.push('city')
  if (!row.phone || !iso || !validatePhone(row.phone, iso).ok) missing.push('phone')
  return missing
}

module.exports = { normalizeCountry, validatePhone, validateContact, missingContactFields, looksFake, CONTACT_FIELDS }
