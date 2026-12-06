/**
 * Recovery after a deployment.
 *
 * Every build gives page chunks new hashed names (AdminPanel-<hash>.js) and the old
 * files disappear. A tab opened before the deployment still asks for the old name:
 * the import fails ("Failed to fetch dynamically imported module") and, without
 * this, the user lands on the error screen until a manual reload.
 *
 * On such an error we reload the page once, which fetches the new index.html and
 * the new chunk names. A timestamp in sessionStorage stops reload loops: if the
 * page was already reloaded for this reason in the last 30 s, the error screen is
 * shown instead.
 */

const KEY = 'mydd_stale_chunk_reload_at'
const LOOP_GUARD_MS = 30_000

// Chrome / Edge, Firefox, Safari, and the MIME error when an HTML page is served
// in place of the missing chunk.
const STALE_CHUNK_RE = /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|is not a valid JavaScript MIME type|Unable to preload CSS/i

export const isStaleChunkError = (err) =>
  STALE_CHUNK_RE.test(typeof err === 'string' ? err : err?.message || '')

/** Reloads the page unless it was already done in the last 30 s. Returns true when reloading. */
export function reloadOnceForNewDeploy ({
  storage = typeof window !== 'undefined' ? window.sessionStorage : null,
  now = Date.now(),
  reload = () => window.location.reload(),
} = {}) {
  try {
    const last = Number(storage?.getItem(KEY) || 0)
    if (now - last < LOOP_GUARD_MS) return false
    storage?.setItem(KEY, String(now))
  } catch {
    return false // storage unavailable: never risk a reload loop
  }
  reload()
  return true
}

/** Vite emits `vite:preloadError` when a lazy chunk (or its CSS) cannot be loaded. */
export function installStaleChunkReload (target = window) {
  target.addEventListener('vite:preloadError', (event) => {
    if (reloadOnceForNewDeploy()) event.preventDefault()
  })
}
