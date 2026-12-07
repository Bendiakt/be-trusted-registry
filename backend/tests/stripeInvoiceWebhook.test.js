'use strict'
/**
 * tests/stripeInvoiceWebhook.test.js — invoice.paid / invoice.payment_failed in the
 * Stripe API shape our live webhook endpoints send (≥ 2025-03-31.basil): the
 * subscription and its metadata sit under invoice.parent.subscription_details.
 *
 * Events are signed with the real Stripe SDK and posted to the real route; the db
 * and the mailer are faked. Run: node --test tests/stripeInvoiceWebhook.test.js
 */
const { test, describe, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')

process.env.JWT_SECRET            = process.env.JWT_SECRET || 'test-secret-stripe-invoice'
process.env.JWT_REFRESH_SECRET    = process.env.JWT_REFRESH_SECRET || 'test-refresh-stripe-invoice'
process.env.STRIPE_SECRET_KEY     = 'sk_test_fake_for_signature_only'
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_invoice_shape'

const lib = require('../lib/stripeInvoice')

// ── fake db ───────────────────────────────────────────────────────────────────
let calls = []
let rows = {}
const fakeQuery = async (q, params) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  calls.push({ sql, params })
  for (const [needle, value] of Object.entries(rows)) {
    if (sql.includes(needle)) return { rows: typeof value === 'function' ? value(params) : value }
  }
  return { rows: [] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) } }
const mailerPath = require.resolve(path.join(__dirname, '..', 'lib', 'mailer'))
require.cache[mailerPath] = { id: mailerPath, filename: mailerPath, loaded: true, exports: new Proxy({}, { get: () => async () => {} }) }

const express = require('express')
const Stripe  = require('stripe')
const stripe  = Stripe(process.env.STRIPE_SECRET_KEY)

const PERIOD_END = 1830297600 // 2028-01-01T00:00:00Z
const basilInvoice = ({ id = 'in_1', billing_reason = 'subscription_cycle', metadata, amount = 99900, attempt_count } = {}) => ({
  id, object: 'invoice', customer: 'cus_1', customer_email: 'x@example.test', amount_paid: amount, currency: 'usd',
  billing_reason, attempt_count,
  parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_1', metadata } },
  lines: { data: [{ id: 'il_1', metadata: {}, period: { start: PERIOD_END - 31536000, end: PERIOD_END },
    parent: { type: 'subscription_item_details', subscription_item_details: { subscription: 'sub_1' } } }] },
})

describe('lib/stripeInvoice', () => {
  test('reads the subscription, metadata and period in the new shape', () => {
    const inv = basilInvoice({ metadata: { planId: 'level2', subscriptionType: 'company_certification' } })
    assert.equal(lib.subscriptionIdOf(inv), 'sub_1')
    assert.equal(lib.invoiceMetadata(inv).planId, 'level2')
    assert.equal(lib.invoicePeriodEnd(inv), '2028-01-01T00:00:00.000Z')
    assert.equal(lib.invoicePaymentIntent(inv), null)
    assert.equal(lib.invoicePaymentIntent({ payments: { data: [{ payment: { type: 'payment_intent', payment_intent: 'pi_9' } }] } }), 'pi_9')
  })
  test('still reads the old shape', () => {
    const old = { subscription: 'sub_old', payment_intent: 'pi_old', lines: { data: [{ metadata: { planId: 'trader_annual' } }] } }
    assert.equal(lib.subscriptionIdOf(old), 'sub_old')
    assert.equal(lib.invoicePaymentIntent(old), 'pi_old')
    assert.equal(lib.invoiceMetadata(old).planId, 'trader_annual')
    assert.equal(lib.subscriptionPeriodEnd({ current_period_end: PERIOD_END }), '2028-01-01T00:00:00.000Z')
    assert.equal(lib.subscriptionPeriodEnd({ items: { data: [{ current_period_end: PERIOD_END }] } }), '2028-01-01T00:00:00.000Z')
  })
  test('one-time invoice → no subscription', () => {
    assert.equal(lib.subscriptionIdOf({ id: 'in_x', parent: null, lines: { data: [] } }), null)
  })
})

describe('POST /api/payments/webhook — invoice events (≥ basil shape)', () => {
  let server, base
  before(async () => {
    const app = express()
    app.use('/api/payments', require('../routes/payments').router)
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => { await new Promise((r) => server.close(r)) })
  beforeEach(() => { calls = []; rows = {} })

  const send = async (type, object) => {
    const payload = JSON.stringify({ id: 'evt_' + Math.random().toString(36).slice(2), object: 'event', type, data: { object } })
    const header = stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET })
    const res = await fetch(`${base}/api/payments/webhook`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': header }, body: payload,
    })
    return res.status
  }
  const find = (needle) => calls.filter(c => c.sql.includes(needle))

  test('trader: activated from subscription metadata, period end from the invoice line', async () => {
    rows = { "role = 'trader'": [{ id: 42, email: 't@example.test', name: 'T' }] }
    const status = await send('invoice.paid', basilInvoice({ billing_reason: 'subscription_create', amount: 49900,
      metadata: { userId: '42', planId: 'trader_annual', subscriptionType: 'trader_portal' } }))
    assert.equal(status, 200)
    const upd = find("subscription_status     = 'active'")[0]
    assert.ok(upd, 'trader subscription activated')
    assert.deepEqual(upd.params, ['cus_1', 'sub_1', 'trader_annual', '2028-01-01T00:00:00.000Z', 42])
    const pay = find('INSERT INTO payments')[0]
    assert.equal(pay.params[2], 'in_1')
    assert.equal(pay.params[4], 49900)
  })

  test('company, first invoice: left to checkout.session.completed (no second payment, no 2-year expiry)', async () => {
    const status = await send('invoice.paid', basilInvoice({ billing_reason: 'subscription_create',
      metadata: { planId: 'level2', companyId: '9', subscriptionType: 'company_certification' } }))
    assert.equal(status, 200)
    assert.equal(find('INSERT INTO payments').length, 0)
    assert.equal(find('UPDATE certifications').length, 0)
  })

  test('company, renewal: found by companyId metadata, payment recorded, certificate extended', async () => {
    rows = {
      'FROM companies': [{ id: 9, name: 'Acme', user_id: 4 }],
      'FROM certifications': [{ id: 77, expires_at: '2027-01-01T00:00:00Z' }],
    }
    const status = await send('invoice.paid', basilInvoice({ id: 'in_2',
      metadata: { planId: 'level2', companyId: '9', subscriptionType: 'company_certification' } }))
    assert.equal(status, 200)
    assert.deepEqual(find('FROM companies')[0].params, ['cus_1', 9])
    const pay = find('INSERT INTO payments')[0]
    assert.deepEqual(pay.params.slice(0, 3), [4, 9, 'in_2'])
    assert.ok(find("expires_at  = GREATEST(expires_at, NOW()) + INTERVAL '1 year'").length === 1)
  })

  test('PAC: found by pacProfileId on the first invoice, sub id stored, payment recorded', async () => {
    rows = { 'FROM pac_profiles pp': [{ id: 5, user_id: 50, pac_tier: 'S2', full_name: 'Lin', membership_active: true, email: 'l@example.test' }] }
    const status = await send('invoice.paid', basilInvoice({ billing_reason: 'subscription_create', amount: 120000,
      metadata: { pacProfileId: '5', planId: 'pac_s2_annual', subscriptionType: 'pac_membership' } }))
    assert.equal(status, 200)
    assert.deepEqual(find('FROM pac_profiles pp')[0].params, ['sub_1', 5])
    const upd = find('UPDATE pac_profiles')[0]
    assert.equal(upd.params[0], '2028-01-01T00:00:00.000Z')
    assert.equal(upd.params[5], 'sub_1')
    assert.equal(find('INSERT INTO payments')[0].params[6], 'pac_s2_annual')
  })

  test('invoice.payment_failed reads the subscription in the new shape', async () => {
    const status = await send('invoice.payment_failed', basilInvoice({ attempt_count: 1 }))
    assert.equal(status, 200)
    assert.deepEqual(find('membership_stripe_sub_id = $1')[0].params, ['sub_1'])
  })

  test('one-time invoice is still skipped', async () => {
    const status = await send('invoice.paid', { id: 'in_once', object: 'invoice', customer: 'cus_1', parent: null, lines: { data: [] } })
    assert.equal(status, 200)
    assert.equal(calls.length, 0)
  })
})
