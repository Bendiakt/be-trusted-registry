/**
 * Options for the non-httpOnly `csrf_token` double-submit cookie.
 *
 * The SPA (mydd.work) reads this cookie with document.cookie and echoes it in
 * X-CSRF-Token. The API lives on another host (api.mydd.work), so a host-only
 * cookie would be invisible to the SPA. COOKIE_DOMAIN (e.g. ".mydd.work")
 * shares it across the site; unset, the cookie stays host-only (local dev).
 */
function csrfCookieOptions (env = process.env) {
  const opts = {
    httpOnly: false, // must be readable by JS
    secure: env.NODE_ENV === 'production',
    sameSite: 'strict',
    maxAge: 24 * 60 * 60 * 1000, // 24 h
  }
  const domain = (env.COOKIE_DOMAIN || '').trim()
  if (domain) opts.domain = domain
  return opts
}

module.exports = { csrfCookieOptions }
