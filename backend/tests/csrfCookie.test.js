const { test } = require('node:test')
const assert = require('node:assert/strict')
const { csrfCookieOptions } = require('../lib/csrfCookie')

test('csrf cookie is host-only and not secure outside production when COOKIE_DOMAIN is unset', () => {
  const o = csrfCookieOptions({ NODE_ENV: 'development' })
  assert.equal(o.domain, undefined)
  assert.equal(o.secure, false)
  assert.equal(o.httpOnly, false)
  assert.equal(o.sameSite, 'strict')
})

test('csrf cookie is shared across the site when COOKIE_DOMAIN is set', () => {
  const o = csrfCookieOptions({ NODE_ENV: 'production', COOKIE_DOMAIN: ' .mydd.work ' })
  assert.equal(o.domain, '.mydd.work')
  assert.equal(o.secure, true)
})

test('csrf cookie ignores an empty COOKIE_DOMAIN', () => {
  assert.equal(csrfCookieOptions({ COOKIE_DOMAIN: '  ' }).domain, undefined)
})
