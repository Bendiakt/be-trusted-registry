'use strict'
/**
 * tests/mapTiles.test.js — admin map tiles proxied through the API.
 *  - tile coordinates are validated (no path tricks, bounded zoom/x/y)
 *  - the Geoapify key stays server-side; tiles are cached
 *  - the route is admin-only
 * Run: node --test tests/mapTiles.test.js
 */
const { test, describe, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')

process.env.JWT_SECRET         = process.env.JWT_SECRET || 'test-secret-tiles'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-tiles'

const { parseTile, getTile, _cache } = require('../lib/mapTiles')

describe('lib/mapTiles', () => {
  beforeEach(() => _cache.clear())

  test('parseTile accepts valid tiles and rejects the rest', () => {
    assert.deepEqual(parseTile('4', '10', '6.png'), { z: 4, x: 10, y: 6, retina: false })
    assert.deepEqual(parseTile('4', '10', '6@2x.png'), { z: 4, x: 10, y: 6, retina: true })
    for (const [z, x, y] of [['21', '0', '0.png'], ['4', '16', '0.png'], ['4', '0', '16.png'], ['4', '0', '0.jpg'],
      ['4', '0', '0.png?x=1'], ['-1', '0', '0.png'], ['4', '..', '0.png'], ['4', '0', '..%2F0.png'], ['a', '0', '0.png']]) {
      assert.equal(parseTile(z, x, y), null, `${z}/${x}/${y}`)
    }
  })

  test('no server key → 503, nothing fetched', async () => {
    let called = false
    const r = await getTile({ z: 1, x: 0, y: 0, retina: false }, { key: '', fetch: async () => { called = true } })
    assert.equal(r.status, 503)
    assert.equal(called, false)
  })

  test('fetches the tile with the server key, then serves it from cache', async () => {
    const urls = []
    const fetch = async (u) => { urls.push(u); return { ok: true, arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer } }
    const a = await getTile({ z: 2, x: 1, y: 3, retina: true }, { key: 'srv', fetch })
    const b = await getTile({ z: 2, x: 1, y: 3, retina: true }, { key: 'srv', fetch })
    assert.equal(a.status, 200)
    assert.equal(b.cached, true)
    assert.equal(urls.length, 1)
    assert.equal(urls[0], 'https://maps.geoapify.com/v1/tile/dark-matter/2/1/3@2x.png?apiKey=srv')
  })

  test('upstream error / timeout → 502 / 504', async () => {
    assert.equal((await getTile({ z: 1, x: 0, y: 1 }, { key: 'k', fetch: async () => ({ ok: false, status: 401 }) })).status, 502)
    assert.equal((await getTile({ z: 1, x: 1, y: 1 }, { key: 'k', fetch: async () => { throw new Error('timeout') } })).status, 504)
  })
})

// ── Route ───────────────────────────────────────────────────────────────────
const fakeQuery = async () => ({ rows: [] })
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) } }

const express      = require('express')
const cookieParser = require('cookie-parser')
const jwt          = require('jsonwebtoken')
const realFetch    = global.fetch

describe('GET /api/admin/map-tiles', () => {
  let server, base, upstream = 0
  before(async () => {
    process.env.GEOAPIFY_SERVER_KEY = 'server-key'
    global.fetch = async (url, opts) => {
      if (String(url).startsWith('https://maps.geoapify.com/')) { upstream++; return { ok: true, arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer } }
      return realFetch(url, opts)
    }
    const app = express()
    app.use(cookieParser())
    app.use('/api/admin', require('../routes/admin'))
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => {
    global.fetch = realFetch
    delete process.env.GEOAPIFY_SERVER_KEY
    await new Promise((r) => server.close(r))
  })

  const cookie = (role) => ({ Cookie: `token=${jwt.sign({ id: role === 'admin' ? 1 : 7, role }, process.env.JWT_SECRET)}` })

  test('anonymous → 401, company → 403, nothing fetched upstream', async () => {
    _cache.clear(); upstream = 0
    assert.equal((await realFetch(`${base}/api/admin/map-tiles/3/1/2.png`)).status, 401)
    assert.equal((await realFetch(`${base}/api/admin/map-tiles/3/1/2.png`, { headers: cookie('company') })).status, 403)
    assert.equal(upstream, 0)
  })

  test('admin (session cookie) → PNG, private cache, same-site resource policy, no key leaked', async () => {
    _cache.clear()
    const res = await realFetch(`${base}/api/admin/map-tiles/3/1/2.png`, { headers: cookie('admin') })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'image/png')
    assert.match(res.headers.get('cache-control'), /^private/)
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-site')
    const body = Buffer.from(await res.arrayBuffer())
    assert.equal(body.includes('server-key'), false)
  })

  test('invalid tile → 400', async () => {
    assert.equal((await realFetch(`${base}/api/admin/map-tiles/30/1/2.png`, { headers: cookie('admin') })).status, 400)
  })
})
