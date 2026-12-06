/**
 * lib/proDomain.js — client-side hints for the professional-domain rule.
 * The backend (lib/proDomain.js) is authoritative and also checks MX records
 * and that the website answers; this only warns early in the forms.
 */
const FREE_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'icloud.com', 'me.com', 'mac.com', 'msn.com', 'proton.me', 'protonmail.com', 'pm.me',
  'zoho.com', 'mail.com', 'gmx.com', 'gmx.net', 'web.de', 'mail.ru', 'yandex.ru', 'qq.com', '163.com', '126.com',
  'orange.fr', 'wanadoo.fr', 'free.fr', 'sfr.fr', 'laposte.net', 'libero.it', 't-online.de', 'naver.com',
])
const FREE_BRANDS = ['gmail', 'yahoo', 'ymail', 'hotmail', 'outlook', 'live', 'aol', 'gmx', 'yandex', 'icloud', 'protonmail']

export function emailDomainOf (email) {
  const at = String(email || '').lastIndexOf('@')
  return at > 0 ? String(email).slice(at + 1).trim().toLowerCase() : ''
}

export function isFreeEmail (email) {
  const d = emailDomainOf(email)
  if (!d) return false
  if (FREE_DOMAINS.has(d)) return true
  const brand = d.split('.')[0]
  return FREE_BRANDS.includes(brand)
}

/** True when the website host is the email domain or one of its subdomains (www.acme.com ↔ acme.com). */
export function websiteMatchesEmail (website, email) {
  const d = emailDomainOf(email)
  if (!d || !website) return false
  let host
  try { host = new URL(String(website).trim()).hostname.toLowerCase() } catch { return false }
  return host === d || host.endsWith(`.${d}`) || d.endsWith(`.${host.replace(/^www\./, '')}`)
}
