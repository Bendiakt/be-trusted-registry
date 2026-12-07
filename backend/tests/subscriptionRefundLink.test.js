'use strict'
/**
 * tests/subscriptionRefundLink.test.js — subscription payments carry their
 * PaymentIntent, so charge.refunded (matched on stripe_payment_intent_id) finds them.
 * Stripe's invoices.retrieve is stubbed; the db and the mailer are faked.
 * Run: node --test tests/subscriptionRefundLink.test.js
 */
const { test, describe, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')

process.env.JWT_SECRET            = process.env.JWT_SECRET || 'test-secret-refund-link'
process.env.JWT_REFRESH_SECRET    = process.env.JWT_REFRESH_SECRET || 'test-refresh-refund-link'
process.env.STRIPE_SECRET_KEY     = 'sk_test_fake_refund_link'
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_refund_link'

let calls = []
let rows = {}
const fakeQuery = async (q, params) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  calls.push({ sql, params })
  for (const [needle, value] of Object.entries(rows)) if (sql.includes(needle)) return { rows: value }
  return { rows: [] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) } }
const mailerPath = require.resolve(path.join(__dirname, '..', 'lib', 'mailer'))
require.cache[mailerPath] = { id: mailerPath, filename: mailerPath, loaded: true, exports: new Proxy({}, { get: () => async () => {} }) }

const express = require('express')
const Stripe  = require('stripe')
const stripe  = Stripe(process.env.STRIPE_SECRET_KEY)

// Resource classes are shared by every Stripe client: stub retrieve on the prototype.
const invoicesProto = Object.getPrototypeOf(stripe.invoices)
const realRetrieve  = invoicesProto.retrieve
let retrieveImpl = null
let retrieveArgs = []

describe('subscription payments keep their PaymentIntent', () => {
  let server, base
  before(async () => {
    invoicesProto.retrieve = async function (...args) { retrieveArgs.push(args); return retrieveImpl(...args) }
    const app = express()
    app.use('/api/payments', require('../routes/payments').router)
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => {
    invoicesProto.retrieve = realRetrieve
    await new Promise((r) => server.close(r))
  })
  beforeEach(() => {
    calls = []; retrieveArgs = []
    rows = { 'INSERT INTO certifications': [{ id: 31 }] }
    retrieveImpl = async (id) => ({ id, payments: { data: [{ payment: { type: 'payment_intent', payment_intent: 'pi_sub_1' } }] } })
  })

  const send = async (type, object) => {
    const payload = JSON.stringify({ id: 'evt_' + Math.random().toString(36).slice(2), object: 'event', type, data: { object } })
    const header = stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET })
    return (await fetch(`${base}/api/payments/webhook`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': header }, body: payload,
    })).status
  }
  const first = (needle) => calls.find(c => c.sql.includes(needle))

  test('certification checkout (subscription mode): PaymentIntent read from the first invoice', async () => {
    const status = await send('checkout.session.completed', {
      id: 'cs_1', object: 'checkout.session', mode: 'subscription', payment_intent: null, invoice: 'in_first',
      customer: 'cus_1', subscription: 'sub_1', amount_total: 49900, currency: 'usd',
      metadata: { planId: 'level1', companyId: '9', userId: '4', subscriptionType: 'company_certification' },
    })
    assert.equal(status, 200)
    assert.deepEqual(retrieveArgs[0], ['in_first', { expand: ['payments'] }])
    assert.deepEqual(first("SET status = 'completed'").params, ['pi_sub_1', 'cs_1'])
  })

  test('one-time checkout keeps the session PaymentIntent, no extra Stripe call', async () => {
    const status = await send('checkout.session.completed', {
      id: 'cs_2', object: 'checkout.session', mode: 'payment', payment_intent: 'pi_once', invoice: null,
      customer: 'cus_1', amount_total: 49900, currency: 'usd',
      metadata: { planId: 'level1', companyId: '9', userId: '4' },
    })
    assert.equal(status, 200)
    assert.equal(retrieveArgs.length, 0)
    assert.deepEqual(first("SET status = 'completed'").params, ['pi_once', 'cs_2'])
  })

  test('renewal invoice.paid: payment row stores the PaymentIntent', async () => {
    rows['FROM companies'] = [{ id: 9, name: 'Acme', user_id: 4 }]
    const status = await send('invoice.paid', {
      id: 'in_renew', object: 'invoice', customer: 'cus_1', amount_paid: 49900, currency: 'usd', billing_reason: 'subscription_cycle',
      parent: { subscription_details: { subscription: 'sub_1', metadata: { planId: 'level1', companyId: '9' } } },
      lines: { data: [{ metadata: {}, period: { end: 1830297600 } }] },
    })
    assert.equal(status, 200)
    assert.deepEqual(first('INSERT INTO payments').params.slice(2, 4), ['in_renew', 'pi_sub_1'])
  })

  test('Stripe unreachable: payment still recorded, PaymentIntent null', async () => {
    retrieveImpl = async () => { throw new Error('connection reset') }
    rows['FROM companies'] = [{ id: 9, name: 'Acme', user_id: 4 }]
    const status = await send('invoice.paid', {
      id: 'in_renew2', object: 'invoice', customer: 'cus_1', amount_paid: 49900, currency: 'usd', billing_reason: 'subscription_cycle',
      parent: { subscription_details: { subscription: 'sub_1', metadata: { planId: 'level1', companyId: '9' } } },
      lines: { data: [{ metadata: {}, period: { end: 1830297600 } }] },
    })
    assert.equal(status, 200)
    assert.deepEqual(first('INSERT INTO payments').params.slice(2, 4), ['in_renew2', null])
  })

  test('charge.refunded marks the row found by that PaymentIntent', async () => {
    const status = await send('charge.refunded', { id: 'ch_1', object: 'charge', payment_intent: 'pi_sub_1' })
    assert.equal(status, 200)
    const upd = first("SET status = 'refunded'")
    assert.match(upd.sql, /WHERE stripe_payment_intent_id = \$1/)
    assert.deepEqual(upd.params, ['pi_sub_1'])
  })
})
