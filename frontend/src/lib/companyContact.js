/**
 * lib/companyContact.js — client-side helpers for the company contact block
 * (country, phone, address, city). The backend is authoritative: it also
 * refuses premium-rate and made-up numbers; this gives instant feedback.
 */
import { getCountries, getCountryCallingCode, parsePhoneNumberFromString } from 'libphonenumber-js'

/** All countries libphonenumber knows, as { code, name, dial }, sorted by localized name. */
export function countryOptions (lang = 'en') {
  let names
  try { names = new Intl.DisplayNames([lang, 'en'], { type: 'region' }) } catch { names = null }
  return getCountries()
    .map(code => ({ code, name: names?.of(code) || code, dial: `+${getCountryCallingCode(code)}` }))
    .sort((a, b) => a.name.localeCompare(b.name, lang))
}

export function dialCode (country) {
  try { return country ? `+${getCountryCallingCode(country)}` : '' } catch { return '' }
}

/**
 * @returns {null | 'COUNTRY_INVALID' | 'PHONE_REQUIRED' | 'PHONE_INVALID' | 'PHONE_COUNTRY_MISMATCH'}
 *          null when the number looks valid for that country.
 */
export function phoneError (phone, country) {
  if (!country) return 'COUNTRY_INVALID'
  const v = String(phone || '').trim()
  if (!v) return 'PHONE_REQUIRED'
  const parsed = parsePhoneNumberFromString(v, country)
  if (!parsed || !parsed.isValid()) return 'PHONE_INVALID'
  if (parsed.country !== country) return 'PHONE_COUNTRY_MISMATCH'
  return null
}

/** First problem in the contact block as { field, code }, or null. */
export function contactError ({ country, phone, address, city }) {
  if (!country) return { field: 'country', code: 'COUNTRY_INVALID' }
  if (String(address || '').trim().length < 5) return { field: 'address', code: 'ADDRESS_REQUIRED' }
  if (String(city || '').trim().length < 2) return { field: 'city', code: 'CITY_REQUIRED' }
  const p = phoneError(phone, country)
  return p ? { field: 'phone', code: p } : null
}

/** Translated message for a backend/client error code, falling back to the server text. */
export function contactErrorMessage (t, code, fallback) {
  if (code) {
    for (const ns of ['company_contact', 'certification_rules']) {
      const key = `${ns}.errors.${code}`
      const msg = t(key)
      if (msg && msg !== key) return msg
    }
  }
  return fallback || t('company_contact.errors.GENERIC')
}
