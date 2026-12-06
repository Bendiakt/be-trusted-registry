import { render, screen, waitFor } from '@testing-library/react'
import { vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k) => k }) }))
vi.mock('../lib/api', () => ({ default: { get: vi.fn() } }))
vi.mock('leaflet/dist/leaflet.css', () => ({}))

const leaflet = vi.hoisted(() => ({ markers: [], tiles: [], fitBounds: null, setView: null }))
vi.mock('leaflet', () => {
  const chain = (extra = {}) => { const o = { addTo: () => o, bindTooltip: () => o, bindPopup: () => o, ...extra }; return o }
  return {
    default: {
      map: () => ({ fitBounds: leaflet.fitBounds, setView: leaflet.setView, remove: () => {} }),
      tileLayer: (url, opts) => { leaflet.tiles.push({ url, opts }); return chain() },
      circleMarker: (latLng, opts) => { leaflet.markers.push({ latLng, opts }); return chain() },
    },
  }
})

import CompanyMap, { tileUrl } from '../components/CompanyMap'
import api from '../lib/api'

const MAP_DATA = {
  data: {
    data: [
      { id: 1, name: 'Acme Trading', lat: 25.12, lng: 55.38, level: 2, city: 'Dubai', country: 'AE', address: 'DSO, Dubai' },
      { id: 2, name: 'Paris Co', lat: 48.86, lng: 2.35, level: 1, city: 'Paris', country: 'FR', address: 'Paris' },
    ],
    counts: { located: 2, pending: 1, not_located: 3 },
  },
}

describe('CompanyMap', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    leaflet.markers.length = 0
    leaflet.tiles.length = 0
    leaflet.fitBounds = vi.fn()
    leaflet.setView = vi.fn()
    api.get.mockResolvedValue(MAP_DATA)
  })

  it('loads located companies from the admin endpoint and shows the counts', async () => {
    render(<CompanyMap apiKey="" />)
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/api/admin/companies/map'))
    await waitFor(() => expect(screen.getByTestId('company-map-counts').textContent).toContain('2'))
  })

  it('without a browser key, lists the companies instead of the map', async () => {
    render(<CompanyMap apiKey="" />)
    await waitFor(() => expect(screen.getByTestId('company-map-no-key')).toBeInTheDocument())
    expect(screen.getByText('Acme Trading')).toBeInTheDocument()
    expect(screen.queryByTestId('company-map-canvas')).toBeNull()
  })

  it('with a key, draws Geoapify tiles and one marker per company, then fits the bounds', async () => {
    render(<CompanyMap apiKey="geo-test-key" />)
    await waitFor(() => expect(leaflet.markers.length).toBe(2))
    expect(leaflet.markers[0].latLng).toEqual([25.12, 55.38])
    expect(leaflet.markers[0].opts.fillColor).toBe('#A8A9AD')
    expect(leaflet.tiles[0].url).toBe(tileUrl('geo-test-key'))
    expect(leaflet.tiles[0].url).toMatch(/^https:\/\/maps\.geoapify\.com\/v1\/tile\//)
    expect(leaflet.tiles[0].opts.attribution).toContain('OpenStreetMap')
    expect(leaflet.fitBounds).toHaveBeenCalled()
  })

  it('shows an error when the endpoint fails', async () => {
    api.get.mockRejectedValueOnce(new Error('403'))
    render(<CompanyMap apiKey="" />)
    await waitFor(() => expect(screen.getByText('admin.map.load_error')).toBeInTheDocument())
  })
})
