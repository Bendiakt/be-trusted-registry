'use strict'
/**
 * lib/rateLimiter.js — Drop-in express-rate-limit factory with Redis store.
 *
 * When REDIS_URL is set, rate limit counters are stored in Redis and survive
 * process restarts / horizontal scaling. When REDIS_URL is not set the default
 * in-memory store is used.
 *
 * Usage (replaces direct rateLimit() calls):
 *   const { makeRateLimiter } = require('../lib/rateLimiter')
 *   const loginLimiter = makeRateLimiter({ windowMs: 15 * 60_000, max: 10, ... })
 */

const crypto = require('node:crypto')
const rateLimit = require('express-rate-limit')

const sha1 = (s) => crypto.createHash('sha1').update(String(s)).digest('hex')
const isNoScript = (err) => /NOSCRIPT/i.test(String(err && err.message))

const logSendFailed = (command, err, note) => console.warn(JSON.stringify({
  event:   'rate_limiter.redis_send_failed',
  command,
  message: err.message,
  note,
}))

/**
 * buildSendCommand(redis) → sendCommand for rate-limit-redis v4
 *
 * rate-limit-redis v4 wraps it as `async ({ command }) => fn(...command)` and
 * relies on it to:
 *   - return a string for SCRIPT LOAD (else `TypeError: unexpected reply`,
 *     an unhandled rejection at store construction → crash loop, MYDD-BACKEND-9);
 *   - THROW on EVALSHA failure: that is how it notices NOSCRIPT and reloads.
 *
 * Behaviour:
 *   SCRIPT LOAD ok        → Redis' SHA. Remembers sha → script body.
 *   SCRIPT LOAD failed    → SHA1 computed locally. It is the exact SHA Redis
 *                           would return, so it stays valid once Redis is up.
 *                           (Limiters are built at boot, before the lazy ioredis
 *                           connection is ready, so this is the normal path.)
 *   EVALSHA NOSCRIPT      → EVAL with the remembered script body: Redis runs it
 *                           and caches it, so later EVALSHA calls succeed.
 *   EVALSHA other failure → rethrown. express-rate-limit runs with
 *                           passOnStoreError: true, so the request is allowed
 *                           through (fail-open) without fake 0-hit counts.
 *   other commands failed → 0 (DECR/DEL from decrement/resetKey; those run in
 *                           fire-and-forget promises and must not reject).
 */
const buildSendCommand = (redis) => {
  const scripts = new Map()

  return async (...args) => {
    const cmd = String(args[0] || '').toUpperCase()

    if (cmd === 'SCRIPT' && String(args[1] || '').toUpperCase() === 'LOAD') {
      const body = args[2]
      const localSha = sha1(body)
      scripts.set(localSha, body)
      try {
        const sha = await redis.call(...args)
        if (typeof sha === 'string') { scripts.set(sha, body); return sha }
        return localSha
      } catch (err) {
        logSendFailed(cmd, err, 'script not loaded yet — using local SHA1, loaded via EVAL on first use')
        return localSha
      }
    }

    if (cmd === 'EVALSHA') {
      try {
        return await redis.call(...args)
      } catch (err) {
        const body = scripts.get(String(args[1]))
        if (isNoScript(err) && body !== undefined) {
          // Script cache empty (boot before ready, Redis restart, SCRIPT FLUSH):
          // run it with EVAL, which also re-populates Redis' script cache.
          return redis.call('EVAL', body, ...args.slice(2))
        }
        logSendFailed(cmd, err, 'store error — request allowed through (passOnStoreError)')
        throw err
      }
    }

    try {
      return await redis.call(...args)
    } catch (err) {
      logSendFailed(cmd, err, 'failing open — request allowed through')
      return 0
    }
  }
}

/**
 * makeRateLimiter(options) → express middleware
 *
 * Accepts all standard express-rate-limit options.
 * The `store` option is set automatically when Redis is available.
 */
const makeRateLimiter = (options = {}) => {
  const { _prefix, ...rlOptions } = options
  const redis = require('./redis').getRedis()

  if (redis) {
    try {
      const { RedisStore } = require('rate-limit-redis')
      return rateLimit({
        ...rlOptions,
        standardHeaders:  rlOptions.standardHeaders  ?? true,
        legacyHeaders:    rlOptions.legacyHeaders    ?? false,
        // Redis down → allow the request rather than 500. Never fake 0 hits.
        passOnStoreError: rlOptions.passOnStoreError ?? true,
        store: new RedisStore({
          sendCommand: buildSendCommand(redis),
          // Prefix to namespace keys — avoids collisions with other Redis users
          prefix: _prefix || 'rl:',
        }),
      })
    } catch (e) {
      console.warn(JSON.stringify({ event: 'rate_limiter.redis_store_failed', message: e.message, note: 'falling back to memory store' }))
    }
  }

  // Fallback: standard in-memory store
  return rateLimit({
    ...rlOptions,
    standardHeaders: rlOptions.standardHeaders ?? true,
    legacyHeaders:   rlOptions.legacyHeaders   ?? false,
  })
}
module.exports = { makeRateLimiter, _buildSendCommand: buildSendCommand }
