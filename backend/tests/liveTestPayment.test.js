'use strict'
/**
 * tests/liveTestPayment.test.js — admin $1 live test payment.
 *
 * Exercises the real router: POST /api/payments/live-test-checkout and the
 * checkout.session.completed webhook branch for subscriptionType 'live_test'.
 * db is stubbed (queries captured); only stripe.checkout.sessions.create is
 * faked, webhook signatures use the real Stripe library (offline).
 *
 * Run: node --test tests/liveTestPayment.test.js
 */

const { test, describe, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-live'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-live'
process.env.STRIPE_SECRET_KEY = 'sk_test_dummy'
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_dummy'
process.env.FRONTEND_URL = 'https://mydd.work'

const queries = []
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true,
  exports: {
    query: async (sql, params) => {
      queries.push({ sql: String(sql), params })
      // the admin has 2FA on (the live test checkout requires it: requireAdminMFA)
      if (String(sql).includes('totp_enabled')) return { rows: [{ totp_enabled: true }], rowCount: 1 }
      return { rows: [], rowCount: 0 }
    },
    getPool: () => ({ query: async () => ({ rows: [] }) }),
  },
}

// Wrap the real stripe module: keep webhooks (signature checks), fake Checkout.
const RealStripe = require('stripe')
let createdSessions = []
const stripePath = require.resolve('stripe')
require.cache[stripePath] = {
  id: stripePath, filename: stripePath, loaded: true,
  exports: (key, opts) => {
    const client = RealStripe(key, opts)
    client.checkout = { sessions: { create: async (params) => {
      createdSessions.push(params)
      return { id: 'cs_live_test_1', url: 'https://checkout.stripe.com/c/pay/cs_live_test_1' }
    } } }
    return client
  },
}

const express = require('express')
const cookieParser = require('cookie-parser')
const jwt = require('jsonwebtoken')
const { router } = require('../routes/payments')

const cookieFor = (role) => ({ Cookie: `token=${jwt.sign({ id: role === 'admin' ? 1 : 2, role, email: `${role}@example.com` }, process.env.JWT_SECRET)}` })

describe('admin live test payment', () => {
  let server, base

  before(async () => {
    const app = express()
    app.use(cookieParser())
    app.use('/api/payments/webhook', express.raw({ type: 'application/json' }))
    app.use((req, res, next) => (req.originalUrl === '/api/payments/webhook' ? next() : express.json()(req, res, next)))
    app.use('/api/payments', router)
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}/api/payments`
  })

  after(async () => { await new Promise((r) => server.close(r)) })
  beforeEach(() => { queries.length = 0; createdSessions = [] })

  test('anonymous → 401, no Stripe session', async () => {
    const res = await fetch(`${base}/live-test-checkout`, { method: 'POST' })
    assert.equal(res.status, 401)
    assert.equal(createdSessions.length, 0)
  })

  test('company user → 403, no Stripe session', async () => {
    const res = await fetch(`${base}/live-test-checkout`, { method: 'POST', headers: cookieFor('company') })
    assert.equal(res.status, 403)
    assert.equal(createdSessions.length, 0)
  })

  test('admin → $1.00 USD one-time session, pending payment row', async () => {
    const res = await fetch(`${base}/live-test-checkout`, { method: 'POST', headers: cookieFor('admin') })
    assert.equal(res.status, 200)
    assert.match((await res.json()).url, /^https:\/\/checkout\.stripe\.com\//)

    const p = createdSessions[0]
    assert.equal(p.mode, 'payment')
    assert.equal(p.line_items[0].price_data.currency, 'usd')
    assert.equal(p.line_items[0].price_data.unit_amount, 100)
    assert.equal(p.line_items[0].price_data.recurring, undefined)
    assert.equal(p.metadata.subscriptionType, 'live_test')
    assert.equal(p.metadata.planId, undefined, 'must not carry a certification plan')
    assert.equal(p.success_url, 'https://mydd.work/admin?payment=live_test_success')

    const insert = queries.find((q) => q.sql.includes('INSERT INTO payments'))
    assert.ok(insert, 'payments row inserted')
    assert.deepEqual(insert.params, [1, 'cs_live_test_1', 100])
    assert.match(insert.sql, /'live_test', 'pending'/)
  })

  test('webhook checkout.session.completed (live_test) → payment completed, nothing else touched', async () => {
    const payload = JSON.stringify({
      id: 'evt_live_test_1', type: 'checkout.session.completed',
      data: { object: {
        id: 'cs_live_test_1', payment_intent: 'pi_live_test_1', amount_total: 100, currency: 'usd',
        metadata: { subscriptionType: 'live_test', userId: '1' },
      } },
    })
    const header = RealStripe('sk_test_dummy').webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET })
    const res = await fetch(`${base}/webhook`, {
      method: 'POST', body: payload,
      headers: { 'Content-Type': 'application/json', 'stripe-signature': header },
    })
    assert.equal(res.status, 200)

    const update = queries.find((q) => q.sql.includes("SET status = 'completed'"))
    assert.ok(update, 'payment marked completed')
    assert.deepEqual(update.params, ['pi_live_test_1', 'cs_live_test_1'])
    const touched = queries.map((q) => q.sql).join('\n')
    assert.doesNotMatch(touched, /UPDATE (companies|certifications|users)\b/, 'no certification / account side effect')
  })

  test('webhook charge.refunded → payment marked refunded by payment intent', async () => {
    const payload = JSON.stringify({
      id: 'evt_live_test_2', type: 'charge.refunded',
      data: { object: { id: 'ch_live_test_1', payment_intent: 'pi_live_test_1', amount_refunded: 100 } },
    })
    const header = RealStripe('sk_test_dummy').webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET })
    const res = await fetch(`${base}/webhook`, {
      method: 'POST', body: payload,
      headers: { 'Content-Type': 'application/json', 'stripe-signature': header },
    })
    assert.equal(res.status, 200)
    const update = queries.find((q) => q.sql.includes("SET status = 'refunded'"))
    assert.ok(update, 'payment marked refunded')
    assert.deepEqual(update.params, ['pi_live_test_1'])
  })
})
