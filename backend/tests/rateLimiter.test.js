'use strict'
/**
 * Unit tests for backend/lib/rateLimiter.js
 *
 * Covers two crash-loop regressions:
 *
 * PR #105 regression (MYDD-BACKEND-9):
 *   When ioredis has enableOfflineQueue=false and the connection drops,
 *   redis.call() throws. The sendCommand wrapper must catch that error and
 *   return 0 (fail-open) instead of propagating an unhandled rejection.
 *
 * MYDD-BACKEND-9 v2 (rate-limit-redis SCRIPT LOAD crash):
 *   rate-limit-redis v4 calls sendCommand('SCRIPT', 'LOAD', luaScript) and
 *   checks `typeof result !== 'string'`. Returning 0 (number) causes:
 *     TypeError: unexpected reply from redis client
 *   → unhandled rejection → Railway crash loop.
 *
 *   Fix: sendCommand must return command-specific types on failure:
 *     SCRIPT LOAD → string (dummy SHA)
 *     EVALSHA     → [0, 0] (fail-open: 0 hits, pass request through)
 *     default     → 0
 *
 * Strategy: inject a fake redis object whose call() rejects, verify the
 * returned middleware doesn't reject and returns correct typed values.
 */

const { test, describe, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Capture console.warn output during a call */
async function captureWarn(fn) {
  const logs = []
  const orig = console.warn
  console.warn = (...args) => logs.push(args.join(' '))
  try { await fn() } finally { console.warn = orig }
  return logs
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('makeRateLimiter — Redis offline crash guard', () => {
  // We need to clear the module registry between tests so we can inject
  // different redis behaviours.
  const MODULES = ['../lib/rateLimiter', '../lib/redis']

  beforeEach(() => { MODULES.forEach(m => { try { delete require.cache[require.resolve(m)] } catch {} }) })
  afterEach  (() => { MODULES.forEach(m => { try { delete require.cache[require.resolve(m)] } catch {} }) })

  test('falls back to memory store when redis is null', () => {
    // Stub redis to return null (no REDIS_URL set)
    require.cache[require.resolve('../lib/redis')] = {
      id: require.resolve('../lib/redis'),
      filename: require.resolve('../lib/redis'),
      loaded: true,
      exports: { getRedis: () => null, isRedisAvailable: () => false },
    }
    const { makeRateLimiter } = require('../lib/rateLimiter')
    const mw = makeRateLimiter({ windowMs: 1000, max: 10 })
    assert.equal(typeof mw, 'function', 'should return express middleware function')
  })

  test('sendCommand catches redis.call rejection and returns 0 (fail-open)', async () => {
    // Simulate ioredis with enableOfflineQueue=false that throws on call()
    const offlineError = new Error('Stream isn\'t writeable and enableOfflineQueue options is false')
    const fakeRedis = {
      call: async () => { throw offlineError },
    }

    require.cache[require.resolve('../lib/redis')] = {
      id: require.resolve('../lib/redis'),
      filename: require.resolve('../lib/redis'),
      loaded: true,
      exports: { getRedis: () => fakeRedis, isRedisAvailable: () => false },
    }

    // Also stub rate-limit-redis so we can intercept sendCommand
    let capturedSendCommand = null
    const FakeRedisStore = class {
      constructor ({ sendCommand }) { capturedSendCommand = sendCommand }
      async increment () { return { totalHits: 0, resetTime: new Date() } }
    }
    require.cache[require.resolve('rate-limit-redis')] = {
      id: require.resolve('rate-limit-redis'),
      filename: require.resolve('rate-limit-redis'),
      loaded: true,
      exports: { RedisStore: FakeRedisStore },
    }

    const { makeRateLimiter } = require('../lib/rateLimiter')
    makeRateLimiter({ windowMs: 1000, max: 10 })

    assert.ok(capturedSendCommand, 'sendCommand should have been captured by RedisStore')

    // Call sendCommand with a fake INCRBY command — should NOT throw
    let result
    const warns = await captureWarn(async () => {
      result = await capturedSendCommand('INCRBY', 'rl:test', 1)
    })

    assert.equal(result, 0, 'sendCommand should return 0 on redis failure (fail-open)')
    assert.ok(warns.some(w => w.includes('rate_limiter.redis_send_failed')), 'should log a rate_limiter.redis_send_failed warning')
    assert.ok(warns.some(w => w.includes('failing open')), 'log should mention failing open')

    // Clean up rate-limit-redis stub
    delete require.cache[require.resolve('rate-limit-redis')]
  })

  test('sendCommand does NOT propagate unhandled rejection on redis disconnect', async () => {
    const offlineError = new Error('Stream isn\'t writeable and enableOfflineQueue options is false')
    const fakeRedis = { call: async () => { throw offlineError } }

    require.cache[require.resolve('../lib/redis')] = {
      id: require.resolve('../lib/redis'),
      filename: require.resolve('../lib/redis'),
      loaded: true,
      exports: { getRedis: () => fakeRedis, isRedisAvailable: () => false },
    }

    let capturedSendCommand = null
    const FakeRedisStore = class {
      constructor ({ sendCommand }) { capturedSendCommand = sendCommand }
    }
    require.cache[require.resolve('rate-limit-redis')] = {
      id: require.resolve('rate-limit-redis'),
      filename: require.resolve('rate-limit-redis'),
      loaded: true,
      exports: { RedisStore: FakeRedisStore },
    }

    const { makeRateLimiter } = require('../lib/rateLimiter')
    makeRateLimiter({ windowMs: 1000, max: 10 })

    // This must resolve (not reject) even though redis.call() throws
    await assert.doesNotReject(
      () => captureWarn(() => capturedSendCommand('PEXPIRE', 'rl:test', 60000)),
      'sendCommand must not propagate the rejection',
    )

    delete require.cache[require.resolve('rate-limit-redis')]
  })

  // ── MYDD-BACKEND-9 v2 — SCRIPT LOAD type safety ──────────────────────────

  test('SCRIPT LOAD offline → returns string (not number) to prevent TypeError crash', async () => {
    // rate-limit-redis v4 checks `typeof result !== 'string'` after SCRIPT LOAD.
    // Returning 0 (number) causes TypeError → unhandled rejection → crash loop.
    const offlineError = new Error('Stream isn\'t writeable and enableOfflineQueue options is false')
    const fakeRedis = { call: async () => { throw offlineError } }

    require.cache[require.resolve('../lib/redis')] = {
      id: require.resolve('../lib/redis'), filename: require.resolve('../lib/redis'), loaded: true,
      exports: { getRedis: () => fakeRedis, isRedisAvailable: () => false },
    }

    let capturedSendCommand = null
    require.cache[require.resolve('rate-limit-redis')] = {
      id: require.resolve('rate-limit-redis'), filename: require.resolve('rate-limit-redis'), loaded: true,
      exports: { RedisStore: class { constructor ({ sendCommand }) { capturedSendCommand = sendCommand } } },
    }

    const { makeRateLimiter } = require('../lib/rateLimiter')
    makeRateLimiter({ windowMs: 1000, max: 10 })

    // Simulate rate-limit-redis calling sendCommand for SCRIPT LOAD
    // (rate-limit-redis v4 wraps our fn: ({ command }) => sendCommandFn(...command))
    let result
    await captureWarn(async () => { result = await capturedSendCommand('SCRIPT', 'LOAD', 'return 1') })

    assert.equal(typeof result, 'string', 'SCRIPT LOAD must return a string — not number — to avoid TypeError crash')
    assert.equal(result.length, 40, 'SHA should be 40 characters (valid SHA1 length)')
    assert.equal(result, require('node:crypto').createHash('sha1').update('return 1').digest('hex'),
      'offline SCRIPT LOAD must return the real SHA1 of the script, not a dummy')

    delete require.cache[require.resolve('rate-limit-redis')]
  })

  test('SCRIPT LOAD crash does NOT propagate as unhandled rejection', async () => {
    const offlineError = new Error('Stream isn\'t writeable and enableOfflineQueue options is false')
    const fakeRedis = { call: async () => { throw offlineError } }

    require.cache[require.resolve('../lib/redis')] = {
      id: require.resolve('../lib/redis'), filename: require.resolve('../lib/redis'), loaded: true,
      exports: { getRedis: () => fakeRedis, isRedisAvailable: () => false },
    }

    let capturedSendCommand = null
    require.cache[require.resolve('rate-limit-redis')] = {
      id: require.resolve('rate-limit-redis'), filename: require.resolve('rate-limit-redis'), loaded: true,
      exports: { RedisStore: class { constructor ({ sendCommand }) { capturedSendCommand = sendCommand } } },
    }

    const { makeRateLimiter } = require('../lib/rateLimiter')
    makeRateLimiter({ windowMs: 1000, max: 10 })

    // Simulate the exact sequence rate-limit-redis performs at store construction:
    // 1. sendCommand('SCRIPT', 'LOAD', luaScript) → our dummy SHA (string)
    // 2. rate-limit-redis does: if (typeof sha !== 'string') throw TypeError
    // Step 2 must NOT throw — so the Promise must resolve, not reject.
    await assert.doesNotReject(
      () => captureWarn(() => capturedSendCommand('SCRIPT', 'LOAD', 'return {1,2}')),
      'SCRIPT LOAD must not cause TypeError or unhandled rejection',
    )

    delete require.cache[require.resolve('rate-limit-redis')]
  })

  test('sendCommand passes through result when redis is healthy', async () => {
    const fakeRedis = { call: async (...args) => args[0] === 'INCRBY' ? 3 : 1 }

    require.cache[require.resolve('../lib/redis')] = {
      id: require.resolve('../lib/redis'),
      filename: require.resolve('../lib/redis'),
      loaded: true,
      exports: { getRedis: () => fakeRedis, isRedisAvailable: () => true },
    }

    let capturedSendCommand = null
    const FakeRedisStore = class {
      constructor ({ sendCommand }) { capturedSendCommand = sendCommand }
    }
    require.cache[require.resolve('rate-limit-redis')] = {
      id: require.resolve('rate-limit-redis'),
      filename: require.resolve('rate-limit-redis'),
      loaded: true,
      exports: { RedisStore: FakeRedisStore },
    }

    const { makeRateLimiter } = require('../lib/rateLimiter')
    makeRateLimiter({ windowMs: 1000, max: 10 })

    const result = await capturedSendCommand('INCRBY', 'rl:test', 1)
    assert.equal(result, 3, 'sendCommand should return the redis result when healthy')

    delete require.cache[require.resolve('rate-limit-redis')]
  })
})

// ── NOSCRIPT regression (prod 2026-12-05, deploy c6683cf) ─────────────────────
//
// Limiters are built at boot, before the lazy ioredis connection is ready, so
// every SCRIPT LOAD failed ("Stream isn't writeable") and the old wrapper stored
// a dummy SHA '000…0'. Every EVALSHA then got NOSCRIPT, which the wrapper
// swallowed and answered with [0, 0]: rate-limit-redis never saw the error, so
// never reloaded the script, and express-rate-limit got totalHits=0
// (ERR_ERL_INVALID_HITS) — every Redis-backed limiter was disabled until restart.
//
// These tests use the real rate-limit-redis + express-rate-limit against a fake
// Redis that is down at boot and comes up with an empty script cache.

const crypto = require('node:crypto')
const express = require('express')

/** Minimal Redis double: script cache, counters, EVAL/EVALSHA, up/down switch. */
function makeFakeRedis () {
  const state = { up: false, scripts: new Set(), counters: new Map(), calls: [] }
  const sha = (b) => crypto.createHash('sha1').update(b).digest('hex')
  const bodies = new Map()
  const run = (body, key) => {
    if (body.includes('INCR')) {
      const n = (state.counters.get(key) || 0) + 1
      state.counters.set(key, n)
      return [n, 60_000]
    }
    return [state.counters.get(key) || false, 60_000]
  }
  state.call = async (cmd, ...a) => {
    state.calls.push(cmd)
    if (!state.up) throw new Error("Stream isn't writeable and enableOfflineQueue options is false")
    const C = String(cmd).toUpperCase()
    if (C === 'SCRIPT') { const s = sha(a[1]); state.scripts.add(s); bodies.set(s, a[1]); return s }
    if (C === 'EVAL')   { const s = sha(a[0]); state.scripts.add(s); bodies.set(s, a[0]); return run(a[0], a[2]) }
    if (C === 'EVALSHA') {
      if (!state.scripts.has(a[0])) throw new Error('NOSCRIPT No matching script. Please use EVAL.')
      return run(bodies.get(a[0]), a[2])
    }
    if (C === 'DECR') { const n = (state.counters.get(a[0]) || 0) - 1; state.counters.set(a[0], n); return n }
    if (C === 'DEL')  { state.counters.delete(a[0]); return 1 }
    throw new Error('unsupported ' + C)
  }
  return state
}

function stubRedisModule (fakeRedis) {
  const id = require.resolve('../lib/redis')
  require.cache[id] = { id, filename: id, loaded: true,
    exports: { getRedis: () => fakeRedis, isRedisAvailable: () => fakeRedis.up } }
}

async function startApp (limiter) {
  const app = express()
  app.post('/x', limiter, (_req, res) => res.status(200).json({ ok: true }))
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
  const url = `http://127.0.0.1:${server.address().port}/x`
  return { url, close: () => new Promise(r => server.close(r)) }
}

/** Capture console.warn + console.error while fn runs. */
async function captureLogs (fn) {
  const logs = []
  const ow = console.warn, oe = console.error
  console.warn = (...a) => logs.push(a.map(String).join(' '))
  console.error = (...a) => logs.push(a.map(x => (x && x.code) ? `${x.code} ${x.message}` : String(x)).join(' '))
  try { await fn() } finally { console.warn = ow; console.error = oe }
  return logs
}

describe('makeRateLimiter — NOSCRIPT recovery (real rate-limit-redis)', () => {
  const MODULES = ['../lib/rateLimiter', '../lib/redis']
  beforeEach(() => { MODULES.forEach(m => { try { delete require.cache[require.resolve(m)] } catch {} }) })
  afterEach  (() => { MODULES.forEach(m => { try { delete require.cache[require.resolve(m)] } catch {} }) })

  test('Redis down at boot, up later with empty script cache → limiter enforces max', async () => {
    const fake = makeFakeRedis()
    stubRedisModule(fake)
    const { makeRateLimiter } = require('../lib/rateLimiter')

    let app
    const logs = await captureLogs(async () => {
      const limiter = makeRateLimiter({ windowMs: 60_000, max: 5, keyGenerator: () => 'k', _prefix: 'rl:test:' })
      await new Promise(r => setImmediate(r)) // let constructor SCRIPT LOADs settle (they fail: Redis down)
      fake.up = true                          // Redis becomes ready; its script cache is empty
      app = await startApp(limiter)
      const statuses = []
      for (let i = 0; i < 6; i++) statuses.push((await fetch(app.url, { method: 'POST' })).status)
      assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429], '6th request in the window must be rate-limited')
    })
    await app.close()

    assert.equal(fake.counters.get('rl:test:k'), 6, 'hits must be counted in Redis')
    assert.equal(fake.calls.filter(c => c === 'EVAL').length, 1, 'NOSCRIPT → one EVAL, then EVALSHA hits the cache')
    assert.ok(!logs.some(l => l.includes('ERR_ERL_INVALID_HITS')), 'must never feed totalHits=0 to express-rate-limit')
  })

  test('Redis down during a request → request allowed through, no 0-hit validation error, no 500', async () => {
    const fake = makeFakeRedis() // stays down
    stubRedisModule(fake)
    const { makeRateLimiter } = require('../lib/rateLimiter')

    let app
    const logs = await captureLogs(async () => {
      const limiter = makeRateLimiter({ windowMs: 60_000, max: 1, keyGenerator: () => 'k' })
      app = await startApp(limiter)
      const s1 = (await fetch(app.url, { method: 'POST' })).status
      const s2 = (await fetch(app.url, { method: 'POST' })).status
      assert.deepEqual([s1, s2], [200, 200], 'fail-open while Redis is unreachable')
    })
    await app.close()

    assert.ok(!logs.some(l => l.includes('ERR_ERL_INVALID_HITS')), 'must never feed totalHits=0 to express-rate-limit')
    assert.ok(logs.some(l => l.includes('rate_limiter.redis_send_failed')), 'store failure must still be logged')
  })

  test('Redis restart / SCRIPT FLUSH after scripts were loaded → recovers via EVAL', async () => {
    const fake = makeFakeRedis()
    fake.up = true
    stubRedisModule(fake)
    const { makeRateLimiter } = require('../lib/rateLimiter')

    let app
    await captureLogs(async () => {
      const limiter = makeRateLimiter({ windowMs: 60_000, max: 2, keyGenerator: () => 'k' })
      app = await startApp(limiter)
      assert.equal((await fetch(app.url, { method: 'POST' })).status, 200)
      fake.scripts.clear() // Redis restarted / flushed its script cache
      assert.equal((await fetch(app.url, { method: 'POST' })).status, 200)
      assert.equal((await fetch(app.url, { method: 'POST' })).status, 429)
    })
    await app.close()
  })
})
