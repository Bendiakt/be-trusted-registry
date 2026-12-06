'use strict'
/**
 * tests/dbCircuit.test.js — the pool circuit breaker only opens on a FULL pool.
 * Regression: pg-pool queues requests for one tick whenever an idle client exists,
 * so GET /api/admin/stats (7 queries in Promise.all) failed with
 * "Database pool saturated" on an almost empty pool.
 * Uses the real pg-pool with a fake connection (no database needed).
 * Run: node --test tests/dbCircuit.test.js
 */
const { test, describe, after } = require('node:test')
const assert = require('node:assert/strict')
const EventEmitter = require('node:events')

class FakeClient extends EventEmitter {
  constructor () { super(); this._queryable = true; this._ending = false }
  connect (cb) { setImmediate(() => cb && cb(null)) ; return cb ? undefined : Promise.resolve() }
  query (text, values, cb) {
    if (typeof values === 'function') { cb = values; values = [] }
    setTimeout(() => cb(null, { rows: [{ ok: 1 }] }), 5)
  }
  end (cb) { if (cb) cb(); return Promise.resolve() }
}

// Inject the fake connection into the real pg Pool used by db.js
const pgPath = require.resolve('pg')
const realPg = require('pg')
class TestPool extends realPg.Pool { constructor (opts) { super({ ...opts, Client: FakeClient }) } }
require.cache[pgPath] = { id: pgPath, filename: pgPath, loaded: true, exports: { ...realPg, Pool: TestPool } }

process.env.DATABASE_URL = 'postgres://test@localhost/test'
process.env.PG_POOL_MAX  = '20'
delete process.env.RAILWAY_ENVIRONMENT
delete process.env.RAILWAY_PROJECT_ID
const db = require('../db')

describe('pool circuit breaker', () => {
  after(async () => { await db.getPool().end() })

  test('isSaturated: waiting requests on a pool that is not full → false', () => {
    assert.equal(db.isSaturated({ totalCount: 1, waitingCount: 7, options: { max: 20 } }, 5), false)
  })
  test('isSaturated: full pool with a queue over the threshold → true', () => {
    assert.equal(db.isSaturated({ totalCount: 20, waitingCount: 6, options: { max: 20 } }, 5), true)
  })
  test('isSaturated: full pool, short queue → false', () => {
    assert.equal(db.isSaturated({ totalCount: 20, waitingCount: 5, options: { max: 20 } }, 5), false)
  })

  test('7 parallel queries with an idle client all succeed (GET /admin/stats shape)', async () => {
    await db.query('SELECT 1')                      // leaves one idle client in the pool
    assert.equal(db.getPool().idleCount, 1)
    const results = await Promise.all(Array.from({ length: 7 }, () => db.query('SELECT 1')))
    assert.equal(results.length, 7)
    for (const r of results) assert.equal(r.rows[0].ok, 1)
  })
})
