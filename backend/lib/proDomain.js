'use strict'
/**
 * lib/proDomain.js — professional-domain rule for certification.
 *
 * A company can only be certified when:
 *   1. the account email is NOT on a free/consumer provider (gmail, outlook…),
 *   2. the company website is on the SAME registrable domain as that email
 *      (contact@acme.com ↔ https://www.acme.com),
 *   3. the domain receives email (MX records exist),
 *   4. the website answers over HTTP(S) and does not redirect to another domain.
 *
 * Email verification already proves the user controls the mailbox, so 1+2
 * together prove control of the domain. An admin can override the rule for a
 * company with a written reason (stored on the company, audited).
 *
 * The website fetch is SSRF-hardened: http/https on default ports only, every
 * hop's host must resolve to public IPs, redirects are followed manually (max 3).
 */

const dns = require('node:dns').promises
const net = require('node:net')
const { getDomain, getDomainWithoutSuffix } = require('tldts')

const TLD_OPTS = { allowPrivateDomains: true }

/** Exact consumer mail domains. */
const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'icloud.com', 'me.com', 'mac.com', 'msn.com',
  'proton.me', 'protonmail.com', 'protonmail.ch', 'pm.me', 'tutanota.com', 'tuta.io',
  'zoho.com', 'zohomail.com', 'mail.com', 'email.com', 'gmx.com', 'gmx.net', 'web.de',
  'mail.ru', 'inbox.ru', 'list.ru', 'bk.ru', 'rambler.ru', 'ukr.net',
  'qq.com', 'foxmail.com', '163.com', '126.com', 'yeah.net', 'sina.com', 'sina.cn', 'sohu.com', 'aliyun.com',
  'naver.com', 'daum.net', 'hanmail.net',
  'orange.fr', 'wanadoo.fr', 'free.fr', 'sfr.fr', 'neuf.fr', 'laposte.net', 'bbox.fr', 'numericable.fr',
  'libero.it', 'virgilio.it', 'tiscali.it', 't-online.de', 'freenet.de', 'seznam.cz', 'wp.pl', 'o2.pl', 'onet.pl', 'interia.pl',
  'rediffmail.com', 'fastmail.com', 'hushmail.com', 'lycos.com', 'mailinator.com', 'yopmail.com', 'guerrillamail.com',
  'temp-mail.org', '10minutemail.com', 'bigpond.com', 'optusnet.com.au', 'shaw.ca', 'rogers.com', 'sympatico.ca',
  'comcast.net', 'verizon.net', 'att.net', 'sbcglobal.net', 'cox.net', 'charter.net', 'earthlink.net',
  'btinternet.com', 'sky.com', 'talktalk.net', 'virginmedia.com', 'ntlworld.com',
  'menara.ma', 'topnet.tn', 'emirates.net.ae', 'eim.ae', 'uol.com.br', 'bol.com.br', 'terra.com.br', 'ig.com.br',
])

/** Consumer brands that exist under many country TLDs (yahoo.fr, hotmail.co.uk, …). */
const FREE_EMAIL_BRANDS = new Set([
  'gmail', 'yahoo', 'ymail', 'rocketmail', 'hotmail', 'outlook', 'live', 'windowslive',
  'aol', 'aim', 'gmx', 'yandex', 'protonmail', 'icloud',
])

function registrableDomain (host) {
  const d = getDomain(String(host || '').trim().toLowerCase().replace(/\.$/, ''), TLD_OPTS)
  return d || null
}

function emailDomain (email) {
  const at = String(email || '').lastIndexOf('@')
  if (at < 1) return null
  return registrableDomain(String(email).slice(at + 1))
}

function isFreeEmailDomain (domain) {
  const d = String(domain || '').toLowerCase()
  if (!d) return false
  if (FREE_EMAIL_DOMAINS.has(d)) return true
  const brand = getDomainWithoutSuffix(d, TLD_OPTS)
  return FREE_EMAIL_BRANDS.has(brand)
}

function websiteHost (website) {
  try {
    const u = new URL(String(website || '').trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    return u.hostname.toLowerCase()
  } catch { return null }
}

// ── Network checks ─────────────────────────────────────────────────────────

function isPublicIp (ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number)
    if (a === 10 || a === 127 || a === 0) return false
    if (a === 169 && b === 254) return false
    if (a === 172 && b >= 16 && b <= 31) return false
    if (a === 192 && b === 168) return false
    if (a === 100 && b >= 64 && b <= 127) return false // CGNAT
    if (a >= 224) return false                         // multicast / reserved
    return true
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase()
    if (v === '::1' || v === '::') return false
    if (v.startsWith('fc') || v.startsWith('fd')) return false // ULA
    if (v.startsWith('fe80')) return false                     // link-local
    if (v.startsWith('::ffff:')) return isPublicIp(v.slice(7))
    return true
  }
  return false
}

async function assertPublicHost (hostname) {
  if (net.isIP(hostname)) {
    if (!isPublicIp(hostname)) throw Object.assign(new Error('private address'), { code: 'PRIVATE_ADDRESS' })
    return
  }
  const addrs = await dns.lookup(hostname, { all: true })
  if (!addrs.length || addrs.some(a => !isPublicIp(a.address))) {
    throw Object.assign(new Error('private address'), { code: 'PRIVATE_ADDRESS' })
  }
}

const withTimeout = (p, ms) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })), ms)),
])

/** True when the domain publishes at least one MX record. */
async function hasMx (domain) {
  try {
    const mx = await withTimeout(dns.resolveMx(domain), 5000)
    return Array.isArray(mx) && mx.some(r => r && r.exchange)
  } catch (err) {
    if (['ENOTFOUND', 'ENODATA', 'ESERVFAIL', 'NXDOMAIN'].includes(err.code)) return false
    throw err
  }
}

/**
 * Fetch the website (manual redirects, public hosts only).
 * @returns {Promise<{ status: number, finalHost: string }>}
 */
async function probeWebsite (website, { maxRedirects = 3, timeoutMs = 8000 } = {}) {
  let current = new URL(website)
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (current.protocol !== 'http:' && current.protocol !== 'https:') throw Object.assign(new Error('bad scheme'), { code: 'BAD_SCHEME' })
    if (current.port && !['80', '443'].includes(current.port)) throw Object.assign(new Error('bad port'), { code: 'BAD_PORT' })
    await assertPublicHost(current.hostname)
    const res = await fetch(current, {
      method:   'GET',
      redirect: 'manual',
      signal:   AbortSignal.timeout(timeoutMs),
      headers:  { 'User-Agent': 'MyDD-DomainCheck/1.0 (+https://mydd.work)', Accept: 'text/html,*/*' },
    })
    try { await res.body?.cancel() } catch { /* ignore */ }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      current = new URL(res.headers.get('location'), current)
      continue
    }
    return { status: res.status, finalHost: current.hostname.toLowerCase() }
  }
  throw Object.assign(new Error('too many redirects'), { code: 'TOO_MANY_REDIRECTS' })
}

const fail = (code, error, status = 400, extra = {}) => ({ ok: false, status, code, error, ...extra })

/**
 * @param {{ email: string, website: string }} input
 * @param {{ hasMx?: Function, probeWebsite?: Function }} deps  injectable for tests
 */
async function checkProfessionalDomain ({ email, website }, deps = {}) {
  const mxCheck = deps.hasMx || hasMx
  const probe   = deps.probeWebsite || probeWebsite

  const mailDomain = emailDomain(email)
  if (!mailDomain) return fail('EMAIL_DOMAIN_INVALID', 'Your account email address is not valid.')
  if (isFreeEmailDomain(mailDomain)) {
    return fail('EMAIL_FREE_PROVIDER', `Certification requires an email address on your company's own domain, not ${mailDomain}.`, 400, { emailDomain: mailDomain })
  }

  if (!website) return fail('WEBSITE_REQUIRED', 'Certification requires a company website on the same domain as your email.', 400, { emailDomain: mailDomain })
  const host = websiteHost(website)
  if (!host) return fail('WEBSITE_INVALID', 'Company website must be a valid http(s) address.')
  const siteDomain = registrableDomain(host)
  if (siteDomain !== mailDomain) {
    return fail('DOMAIN_MISMATCH', `Your website (${siteDomain || host}) must be on the same domain as your email (${mailDomain}).`, 400, { emailDomain: mailDomain, websiteDomain: siteDomain })
  }

  try {
    if (!(await mxCheck(mailDomain))) {
      return fail('DOMAIN_NO_MX', `${mailDomain} does not receive email (no MX record).`, 400, { emailDomain: mailDomain })
    }
  } catch {
    return fail('DOMAIN_CHECK_UNAVAILABLE', 'Domain check temporarily unavailable. Please retry in a minute.', 503)
  }

  let result
  try {
    result = await probe(website)
  } catch {
    return fail('WEBSITE_UNREACHABLE', `Your website ${host} could not be reached.`, 400, { websiteDomain: siteDomain })
  }
  if (result.status >= 500) {
    return fail('WEBSITE_UNREACHABLE', `Your website ${host} returned an error (${result.status}).`, 400, { websiteDomain: siteDomain })
  }
  if (registrableDomain(result.finalHost) !== mailDomain) {
    return fail('WEBSITE_REDIRECTS_ELSEWHERE', `Your website redirects to ${result.finalHost}, outside ${mailDomain}.`, 400, { emailDomain: mailDomain })
  }

  return { ok: true, domain: mailDomain }
}

module.exports = {
  checkProfessionalDomain, isFreeEmailDomain, registrableDomain, emailDomain, websiteHost,
  isPublicIp, hasMx, probeWebsite,
}
