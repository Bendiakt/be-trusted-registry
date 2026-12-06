/**
 * staleChunk — after a deployment, a tab opened earlier asks for page chunks that no
 * longer exist ("Failed to fetch dynamically imported module"). The page reloads
 * once to get the new build, and never loops.
 */
import { render, screen } from '@testing-library/react'
import { vi } from 'vitest'
import { isStaleChunkError, reloadOnceForNewDeploy, installStaleChunkReload } from '../lib/staleChunk'
import ErrorBoundary from '../components/ErrorBoundary'

const memoryStorage = () => {
  const m = new Map()
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }
}

describe('isStaleChunkError', () => {
  it.each([
    'Failed to fetch dynamically imported module: https://mydd.work/assets/AdminPanel-DopZZ4ZA.js',
    'error loading dynamically imported module: https://mydd.work/assets/x.js',
    'Importing a module script failed.',
    "Failed to load module script: Expected a JavaScript module script but the server responded with a MIME type of \"text/html\". 'text/html' is not a valid JavaScript MIME type.",
  ])('recognises %s', (msg) => {
    expect(isStaleChunkError(new Error(msg))).toBe(true)
  })

  it('ignores ordinary errors', () => {
    expect(isStaleChunkError(new Error('Cannot read properties of undefined'))).toBe(false)
    expect(isStaleChunkError(null)).toBe(false)
  })
})

describe('reloadOnceForNewDeploy', () => {
  it('reloads once, then not again within 30 s, then again later', () => {
    const storage = memoryStorage()
    const reload = vi.fn()
    expect(reloadOnceForNewDeploy({ storage, reload, now: 1_000_000 })).toBe(true)
    expect(reloadOnceForNewDeploy({ storage, reload, now: 1_010_000 })).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(reloadOnceForNewDeploy({ storage, reload, now: 1_031_000 })).toBe(true)
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('never reloads when storage is unavailable (no loop risk)', () => {
    const reload = vi.fn()
    const storage = { getItem: () => { throw new Error('denied') }, setItem: () => {} }
    expect(reloadOnceForNewDeploy({ storage, reload })).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })
})

describe('installStaleChunkReload', () => {
  it('listens to vite:preloadError', () => {
    const target = { addEventListener: vi.fn() }
    installStaleChunkReload(target)
    expect(target.addEventListener).toHaveBeenCalledWith('vite:preloadError', expect.any(Function))
  })
})

describe('ErrorBoundary + stale chunk', () => {
  let originalConsoleError
  beforeAll(() => { originalConsoleError = console.error; console.error = vi.fn() })
  afterAll(() => { console.error = originalConsoleError })
  beforeEach(() => { window.sessionStorage.clear() })
  afterEach(() => { vi.unstubAllGlobals() })

  const Stale = () => { throw new Error('Failed to fetch dynamically imported module: https://mydd.work/assets/AdminPanel-DopZZ4ZA.js') }

  it('reloads the page instead of showing the error screen', () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { ...window.location, reload })
    render(<ErrorBoundary><Stale /></ErrorBoundary>)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument()
  })

  it('shows the error screen if the reload already happened (no loop)', () => {
    window.sessionStorage.setItem('mydd_stale_chunk_reload_at', String(Date.now()))
    const reload = vi.fn()
    vi.stubGlobal('location', { ...window.location, reload })
    render(<ErrorBoundary><Stale /></ErrorBoundary>)
    expect(reload).not.toHaveBeenCalled()
    expect(screen.getByText('Something went wrong')).toBeInTheDocument()
  })
})
