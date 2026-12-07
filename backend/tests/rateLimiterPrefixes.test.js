'use strict'
/**
 * tests/rateLimiterPrefixes.test.js — every rate limiter has its own Redis prefix.
 *
 * With Redis (production, staging), makeRateLimiter stores counters under
 * `<_prefix><key>`; without a _prefix the default is 'rl:'. The six limiters of
 * routes/auth.js had no prefix and all keyed by IP, so register, resend-verification,
 * forgot-password, reset-password, profile update and GDPR export incremented ONE
 * shared counter per IP: a few profile edits blocked registration ("Too many
 * registration attempts"), and the CI smoke runs on staging failed that way.
 * Run: node --test tests/rateLimiterPrefixes.test.js
 */
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const files = ['routes', 'lib']
  .flatMap(d => fs.readdirSync(path.join(ROOT, d)).filter(f => f.endsWith('.js')).map(f => path.join(d, f)))
  .concat(['server.js'].filter(f => fs.existsSync(path.join(ROOT, f))))

// Each `makeRateLimiter({ ... })` call with the text of its options object
const limiterCalls = () => {
  const calls = []
  for (const f of files) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
    const re = /makeRateLimiter\(\{/g
    let m
    while ((m = re.exec(src))) {
      let depth = 1, i = m.index + m[0].length
      while (depth && i < src.length) { if (src[i] === '{') depth++; else if (src[i] === '}') depth--; i++ }
      const body = src.slice(m.index + m[0].length, i - 1)
      const line = src.slice(0, m.index).split('\n').length
      if (f === 'lib/rateLimiter.js') continue // the definition and its doc example
      calls.push({ where: `${f}:${line}`, prefix: body.match(/_prefix:\s*'([^']+)'/)?.[1] || null })
    }
  }
  return calls
}

test('every makeRateLimiter call sets a _prefix', () => {
  const calls = limiterCalls()
  assert.ok(calls.length >= 15, `found only ${calls.length} limiters`)
  const missing = calls.filter(c => !c.prefix).map(c => c.where)
  assert.deepEqual(missing, [], 'limiters without _prefix share the default "rl:" counter')
})

test('no two limiters share a prefix', () => {
  const seen = new Map()
  const dupes = []
  for (const c of limiterCalls()) {
    if (!c.prefix) continue
    if (seen.has(c.prefix)) dupes.push(`${c.prefix}: ${seen.get(c.prefix)} and ${c.where}`)
    else seen.set(c.prefix, c.where)
  }
  assert.deepEqual(dupes, [])
})

test('registration limit defaults to 5 per hour and can be raised per environment', () => {
  const src = fs.readFileSync(path.join(ROOT, 'routes/auth.js'), 'utf8')
  assert.match(src, /REGISTER_RATE_LIMIT_MAX \|\| '5'/)
})

test('GET /verify-email is rate limited', () => {
  const src = fs.readFileSync(path.join(ROOT, 'routes/auth.js'), 'utf8')
  assert.match(src, /router\.get\('\/verify-email',\s*verifyEmailLimiter,/)
})

test('lib/auth.js exports no auth-route limiters (routes/auth.js owns them)', () => {
  const lib = fs.readFileSync(path.join(ROOT, 'lib/auth.js'), 'utf8')
  for (const n of ['registerLimiter', 'loginLimiter', 'verifyEmailLimiter', 'resendVerifyLimiter', 'forgotLimiter', 'resetPasswordLimiter']) {
    assert.doesNotMatch(lib, new RegExp(`\\b${n}\\b`), `${n} is dead code in lib/auth.js`)
  }
})
