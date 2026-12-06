'use strict'
/**
 * lib/mapTiles.js — admin map tiles fetched server-side from Geoapify.
 *
 * The browser never gets a Geoapify key: Leaflet loads
 * /api/admin/map-tiles/:z/:x/:y.png (admin session cookie), and the backend fetches
 * the tile with GEOAPIFY_SERVER_KEY. Nobody outside the admin panel can spend our quota.
 *
 * A small in-memory LRU cache (tiles rarely change) saves credits when admins pan around.
 */

const STYLE     = 'dark-matter'
const MAX_ZOOM  = 20
const CACHE_MAX = 2000           // ~20-60 KB per tile → well under 100 MB
const CACHE_TTL = 24 * 3600e3    // 24 h

const cache = new Map() // key → { body: Buffer, at: number }

/** Parses and bounds-checks z/x/y (+ optional "@2x"). Returns null when invalid. */
function parseTile (zRaw, xRaw, yRaw) {
  const m = /^(\d{1,7})(@2x)?\.png$/.exec(String(yRaw))
  if (!/^\d{1,2}$/.test(String(zRaw)) || !/^\d{1,7}$/.test(String(xRaw)) || !m) return null
  const z = Number(zRaw); const x = Number(xRaw); const y = Number(m[1])
  if (z > MAX_ZOOM) return null
  const n = 2 ** z
  if (x >= n || y >= n) return null
  return { z, x, y, retina: Boolean(m[2]) }
}

function cacheGet (key) {
  const hit = cache.get(key)
  if (!hit) return null
  if (Date.now() - hit.at > CACHE_TTL) { cache.delete(key); return null }
  cache.delete(key); cache.set(key, hit) // refresh LRU order
  return hit.body
}

function cacheSet (key, body) {
  cache.set(key, { body, at: Date.now() })
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value)
}

/**
 * @returns {Promise<{ status: number, body?: Buffer, cached?: boolean }>}
 */
async function getTile (tile, deps = {}) {
  const key = deps.key ?? process.env.GEOAPIFY_SERVER_KEY
  if (!key) return { status: 503 }
  const id = `${tile.z}/${tile.x}/${tile.y}${tile.retina ? '@2x' : ''}`
  const hit = cacheGet(id)
  if (hit) return { status: 200, body: hit, cached: true }

  const url = `https://maps.geoapify.com/v1/tile/${STYLE}/${id}.png?apiKey=${encodeURIComponent(key)}`
  try {
    const res = await (deps.fetch || fetch)(url, { signal: AbortSignal.timeout(deps.timeoutMs || 8000) })
    if (!res.ok) return { status: res.status === 404 ? 404 : 502 }
    const body = Buffer.from(await res.arrayBuffer())
    cacheSet(id, body)
    return { status: 200, body }
  } catch {
    return { status: 504 }
  }
}

module.exports = { parseTile, getTile, _cache: cache }
