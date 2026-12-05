'use strict'
/**
 * tests/wsServer.test.js — /ws/metrics access control.
 *
 * Business metrics include revenue, so they go to admin connections only.
 * Anonymous connections are closed; other authenticated users stay connected
 * (for their own notifications) but never receive metrics.
 *
 * No database: db.query is stubbed. A real http server + ws client is used.
 *
 * Run: node --test tests/wsServer.test.js
 */

const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')
const http   = require('node:http')

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-ws'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-ws'

const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true,
  exports: {
    query: async () => ({
      rows: [{
        users_total: '3', companies_total: '2', certified_total: '1',
        revenue_total_usd: '990', fraud_alerts_active: '0', avg_trust_score: '70',
      }],
    }),
  },
}

const jwt = require('jsonwebtoken')
const WebSocket = require('ws')
const { setupWsServer } = require('../lib/wsServer')

const tokenFor = (role) => jwt.sign({ id: role === 'admin' ? 1 : 2, role }, process.env.JWT_SECRET)

/** Connect and collect what happens during `ms`: messages and close code. */
function probe (port, cookie, ms = 400) {
  return new Promise((resolve) => {
    const headers = cookie ? { Cookie: cookie } : {}
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/metrics`, { headers })
    const result = { messages: [], closeCode: null }
    ws.on('message', (m) => result.messages.push(JSON.parse(m.toString())))
    ws.on('close', (code) => { result.closeCode = code })
    ws.on('error', () => {})
    setTimeout(() => { ws.terminate(); resolve(result) }, ms)
  })
}

describe('/ws/metrics access control', () => {
  let server, wss, port

  before(async () => {
    server = http.createServer()
    wss = setupWsServer(server)
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    port = server.address().port
  })

  after(async () => {
    wss.close()
    await new Promise((r) => server.close(r))
  })

  test('anonymous connection is closed with 4401 and gets no metrics', async () => {
    const r = await probe(port, null)
    assert.equal(r.closeCode, 4401)
    assert.equal(r.messages.length, 0)
  })

  test('invalid token is treated as anonymous', async () => {
    const r = await probe(port, 'token=not-a-jwt')
    assert.equal(r.closeCode, 4401)
  })

  test('company user stays connected but receives no metrics', async () => {
    const r = await probe(port, `token=${tokenFor('company')}`)
    assert.equal(r.closeCode, null)
    assert.equal(r.messages.filter((m) => m.type === 'metrics').length, 0)
  })

  test('admin receives the initial metrics snapshot', async () => {
    const r = await probe(port, `token=${tokenFor('admin')}`)
    assert.equal(r.closeCode, null)
    const metrics = r.messages.find((m) => m.type === 'metrics')
    assert.ok(metrics, 'expected a metrics message')
    assert.equal(Number(metrics.data.revenue_total_usd), 990)
  })
})
