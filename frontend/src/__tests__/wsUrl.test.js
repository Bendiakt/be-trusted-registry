import { describe, it, expect } from 'vitest'
import { wsUrl } from '../lib/api'

describe('wsUrl', () => {
  it('targets the API host over wss when VITE_API_URL is https', () => {
    expect(wsUrl('/ws/metrics', { base: 'https://api.mydd.work' })).toBe('wss://api.mydd.work/ws/metrics')
  })

  it('uses ws for an http API base and drops a trailing slash', () => {
    expect(wsUrl('/ws/metrics', { base: 'http://localhost:5000/' })).toBe('ws://localhost:5000/ws/metrics')
  })

  it('falls back to the page host when no API base is set (dev proxy)', () => {
    const location = { protocol: 'https:', host: 'mydd.work' }
    expect(wsUrl('/ws/metrics', { base: '', location })).toBe('wss://mydd.work/ws/metrics')
  })
})
