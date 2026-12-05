'use strict'
/**
 * tests/waitlist.test.js — POST /api/waitlist (mydd.work pre-launch waitlist).
 *
 * The HubSpot call is injected, so no network is used.
 *
 * Run: node --test tests/waitlist.test.js
 */

const { test, describe, before, after } = require('node:test')
const assert  = require('node:assert/strict')
const express = require('express')

const { createWaitlistRouter, _internal } = require('../routes/waitlist')
const { buildSubmission, CONSENT_TEXT } = _internal

const ENV = { HUBSPOT_FZCO_PORTAL_ID: '123', HUBSPOT_WAITLIST_FORM_ID: 'form-guid', HUBSPOT_WAITLIST_SUBSCRIPTION_TYPE_ID: '456' }
const noLimit = (req, res, next) => next()

function startApp ({ env = ENV, submit }) {
  const calls = []
  const app = express()
  app.use(express.json())
  app.use('/api/waitlist', createWaitlistRouter({
    env,
    limiter: noLimit,
    submit: async (config, payload) => { calls.push({ config, payload }); return submit(config, payload) },
  }))
  return new Promise((resolve) => {
    const server = app.listen(0, () => resolve({ server, calls, url: `http://127.0.0.1:${server.address().port}/api/waitlist` }))
  })
}

const post = (url, body) => fetch(url, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}).then(async (r) => ({ status: r.status, body: await r.json() }))

const VALID = { email: 'Jane@Example.com ', firstName: 'Jane', company: 'Acme', profile: 'buyer', language: 'fr', consent: true }

describe('POST /api/waitlist', () => {
  let ctx
  let nextResult = { ok: true, status: 200, errors: [] }
  const silence = (t) => {
    t.mock.method(console, 'log', () => {})
    t.mock.method(console, 'warn', () => {})
    t.mock.method(console, 'error', () => {})
  }

  before(async () => { ctx = await startApp({ submit: async () => nextResult }) })
  after(() => ctx.server.close())

  test('forwards a valid sign-up to the FZCO HubSpot form', async (t) => {
    silence(t)
    ctx.calls.length = 0
    nextResult = { ok: true, status: 200, errors: [] }
    const res = await post(ctx.url, VALID)
    assert.equal(res.status, 201)
    assert.deepEqual(res.body, { ok: true })
    assert.equal(ctx.calls.length, 1)
    const { config, payload } = ctx.calls[0]
    assert.equal(config.portalId, '123')
    assert.equal(config.formId, 'form-guid')
    const fields = Object.fromEntries(payload.fields.map((f) => [f.name, f.value]))
    assert.deepEqual(fields, {
      email: 'jane@example.com', firstname: 'Jane', company: 'Acme',
      mydd_waitlist_profile: 'buyer', hs_language: 'fr',
    })
  })

  test('rejects a sign-up without consent and does not call HubSpot', async (t) => {
    silence(t)
    ctx.calls.length = 0
    const res = await post(ctx.url, { ...VALID, consent: false })
    assert.equal(res.status, 400)
    assert.equal(res.body.error, 'consent_required')
    assert.equal(ctx.calls.length, 0)
  })

  test('rejects an invalid e-mail', async (t) => {
    silence(t)
    const res = await post(ctx.url, { ...VALID, email: 'not-an-email' })
    assert.equal(res.status, 400)
    assert.equal(res.body.error, 'invalid_email')
  })

  test('rejects an unsupported language', async (t) => {
    silence(t)
    const res = await post(ctx.url, { ...VALID, language: 'de' })
    assert.equal(res.status, 400)
  })

  test('silently accepts honeypot submissions without calling HubSpot', async (t) => {
    silence(t)
    ctx.calls.length = 0
    const res = await post(ctx.url, { ...VALID, website: 'http://spam.example' })
    assert.equal(res.status, 201)
    assert.equal(ctx.calls.length, 0)
  })

  test('maps a HubSpot INVALID_EMAIL rejection to 400', async (t) => {
    silence(t)
    nextResult = { ok: false, status: 400, errors: [{ errorType: 'INVALID_EMAIL' }] }
    const res = await post(ctx.url, VALID)
    assert.equal(res.status, 400)
    assert.equal(res.body.error, 'invalid_email')
  })

  test('returns 502 on other HubSpot errors, without logging the e-mail', async (t) => {
    const errors = []
    t.mock.method(console, 'error', (line) => errors.push(line))
    nextResult = { ok: false, status: 500, errors: [{ errorType: 'INTERNAL' }] }
    const res = await post(ctx.url, VALID)
    assert.equal(res.status, 502)
    assert.ok(errors.length >= 1)
    for (const line of errors) assert.ok(!String(line).includes('example.com'), 'e-mail must not be logged')
  })
})

describe('POST /api/waitlist without HubSpot config', () => {
  test('returns 503 and does not call HubSpot', async (t) => {
    t.mock.method(console, 'error', () => {})
    const ctx = await startApp({ env: {}, submit: async () => ({ ok: true, status: 200, errors: [] }) })
    try {
      const res = await post(ctx.url, VALID)
      assert.equal(res.status, 503)
      assert.equal(ctx.calls.length, 0)
    } finally {
      ctx.server.close()
    }
  })
})

describe('buildSubmission', () => {
  const data = { email: 'a@b.co', language: 'en', consent: true }

  test('records the consent wording shown to the visitor', () => {
    const p = buildSubmission(data, { subscriptionTypeId: '456' })
    const c = p.legalConsentOptions.consent
    assert.equal(c.consentToProcess, true)
    assert.deepEqual(c.communications, [{ value: true, subscriptionTypeId: 456, text: CONSENT_TEXT.en }])
  })

  test('omits communications when no subscription type is configured', () => {
    const p = buildSubmission(data, {})
    assert.equal(p.legalConsentOptions.consent.communications, undefined)
  })

  test('passes the HubSpot tracking cookie when present', () => {
    assert.equal(buildSubmission(data, { hutk: 'abc' }).context.hutk, 'abc')
    assert.equal(buildSubmission(data, {}).context.hutk, undefined)
  })
})
