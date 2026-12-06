import { render, screen, waitFor } from '@testing-library/react'
import { vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k) => k }) }))
vi.mock('../lib/api', () => ({ default: { get: vi.fn() } }))

import CompanyMap from '../components/CompanyMap'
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
    delete window.google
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

  it('with a key, draws one marker per company and fits the bounds', async () => {
    const markers = []
    const fitBounds = vi.fn()
    window.google = {
      maps: {
        Map: vi.fn(function () { this.fitBounds = fitBounds; this.setCenter = vi.fn(); this.setZoom = vi.fn() }),
        Marker: vi.fn(function (opts) { markers.push(opts); this.addListener = vi.fn() }),
        InfoWindow: vi.fn(function () { this.setContent = vi.fn(); this.open = vi.fn() }),
        LatLngBounds: vi.fn(function () { this.extend = vi.fn(); this.getCenter = vi.fn() }),
        SymbolPath: { CIRCLE: 0 },
      },
    }
    render(<CompanyMap apiKey="AIzaTest" />)
    await waitFor(() => expect(markers.length).toBe(2))
    expect(markers[0].title).toBe('Acme Trading')
    expect(markers[0].position).toEqual({ lat: 25.12, lng: 55.38 })
    expect(fitBounds).toHaveBeenCalled()
  })

  it('shows an error when the endpoint fails', async () => {
    api.get.mockRejectedValueOnce(new Error('403'))
    render(<CompanyMap apiKey="" />)
    await waitFor(() => expect(screen.getByText('admin.map.load_error')).toBeInTheDocument())
  })
})
