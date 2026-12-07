/**
 * Tests for PublicRegistry page.
 *
 * The page fires two API calls on mount:
 *  1. GET /api/registry?limit=200   — preload country list
 *  2. GET /api/registry?page=1&... — paginated company listing
 *
 * Covers:
 *  - Calls /api/registry on mount
 *  - Renders company cards when data returns
 *  - Shows empty state when result is empty
 *  - Shows error key when API rejects
 *  - Search input and level select are present
 *  - Country select rendered after countries preload
 *  - Login and Register nav links present
 */
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { vi } from 'vitest'

vi.mock('react-router-dom', () => ({
  Link: ({ children, to }) => <a href={to}>{children}</a>,
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key) => key }),
}))

vi.mock('../lib/api', () => ({
  default: { get: vi.fn() },
}))

vi.mock('../components/LanguageSwitcher', () => ({
  default: () => <div data-testid="language-switcher" />,
}))

vi.mock('../components/Skeleton', () => ({
  default: () => <div data-testid="skeleton" />,
}))

import PublicRegistry from '../pages/PublicRegistry'
import api from '../lib/api'

// Default mock responses
const COMPANIES = [
  { id: 1, name: 'Alpha Corp',  sector: 'Tech',  country: 'UAE', level: 2, status: 'active', badge: 'L2', trustScore: 80 },
  { id: 2, name: 'Beta Supply', sector: 'Trade', country: 'France', level: 1, status: 'active', badge: 'L1', trustScore: 55 },
]

const REGISTRY_RESPONSE = {
  data: { data: COMPANIES, pagination: { total: 2, pages: 1 } },
}

const COUNTRY_RESPONSE = {
  data: { data: COMPANIES, pagination: { total: 2, pages: 1 } },
}

function mockBothCalls() {
  // First call = country preload (limit=200), second = paginated listing
  api.get
    .mockResolvedValueOnce(COUNTRY_RESPONSE)  // country preload
    .mockResolvedValueOnce(REGISTRY_RESPONSE) // paginated listing
}

describe('PublicRegistry', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('calls GET /api/registry on mount', async () => {
    mockBothCalls()
    render(<PublicRegistry />)
    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith(expect.stringContaining('/api/registry'))
    })
  })

  it('renders company names after API resolves', async () => {
    mockBothCalls()
    render(<PublicRegistry />)
    await waitFor(() => {
      expect(screen.getByText('Alpha Corp')).toBeInTheDocument()
      expect(screen.getByText('Beta Supply')).toBeInTheDocument()
    })
  })

  it('shows empty state when API returns no companies', async () => {
    api.get
      .mockResolvedValueOnce({ data: { data: [], pagination: { total: 0, pages: 0 } } }) // country preload
      .mockResolvedValueOnce({ data: { data: [], pagination: { total: 0, pages: 0 } } }) // listing
    render(<PublicRegistry />)
    await waitFor(() => {
      expect(screen.getByText('trader.empty_title')).toBeInTheDocument()
    })
  })

  it('shows error key when API rejects', async () => {
    api.get
      .mockResolvedValueOnce(COUNTRY_RESPONSE) // country preload succeeds
      .mockRejectedValueOnce(new Error('network error')) // listing fails
    render(<PublicRegistry />)
    await waitFor(() => {
      expect(screen.getByText('trader.error')).toBeInTheDocument()
    })
  })

  it('renders search input', async () => {
    mockBothCalls()
    render(<PublicRegistry />)
    // Drain async queue then assert on sync element
    await waitFor(() => expect(api.get).toHaveBeenCalled())
    expect(document.querySelector('input[type="text"]')).toBeInTheDocument()
  })

  it('renders level select with All Levels option', async () => {
    mockBothCalls()
    render(<PublicRegistry />)
    const selects = document.querySelectorAll('select')
    expect(selects.length).toBeGreaterThanOrEqual(1)
    await waitFor(() => {
      expect(screen.getByText('trader.all_levels')).toBeInTheDocument()
    })
  })

  it('renders country select after countries preload', async () => {
    mockBothCalls()
    render(<PublicRegistry />)
    await waitFor(() => {
      expect(screen.getByText('trader.all_countries')).toBeInTheDocument()
    })
  })

  it('has a login nav link', async () => {
    mockBothCalls()
    render(<PublicRegistry />)
    await waitFor(() => expect(api.get).toHaveBeenCalled())
    expect(document.querySelector('a[href="/login"]')).toBeInTheDocument()
  })

  it('has a register nav link', async () => {
    mockBothCalls()
    render(<PublicRegistry />)
    await waitFor(() => expect(api.get).toHaveBeenCalled())
    expect(document.querySelector('a[href="/register"]')).toBeInTheDocument()
  })

  it('has a home logo link', async () => {
    mockBothCalls()
    render(<PublicRegistry />)
    await waitFor(() => expect(api.get).toHaveBeenCalled())
    expect(document.querySelector('a[href="/"]')).toBeInTheDocument()
  })

  it('shows verify links for each company', async () => {
    mockBothCalls()
    render(<PublicRegistry />)
    await waitFor(() => {
      expect(document.querySelector('a[href="/verify/1"]')).toBeInTheDocument()
      expect(document.querySelector('a[href="/verify/2"]')).toBeInTheDocument()
    })
  })
})

describe('PublicRegistry — search requests', () => {
  const listing = (name) => ({ data: { data: [{ ...COMPANIES[0], id: name.length, name }], pagination: { total: 1, pages: 1 } } })
  const searchCalls = () => api.get.mock.calls.map(c => c[0]).filter(u => u.includes('q='))

  beforeEach(() => { vi.clearAllMocks() })

  it('sends one request per pause in typing, not one per key', async () => {
    api.get.mockImplementation((url) => Promise.resolve(url.includes('q=') ? listing('Acme Search') : REGISTRY_RESPONSE))
    render(<PublicRegistry />)
    await screen.findByText('Alpha Corp')
    const input = screen.getByPlaceholderText('trader.search_placeholder')
    for (const v of ['a', 'ac', 'acm', 'acme']) fireEvent.change(input, { target: { value: v } })
    expect(await screen.findByText('Acme Search')).toBeInTheDocument()
    expect(searchCalls()).toEqual([expect.stringContaining('q=acme')])
  })

  it('an older, slower answer never replaces the latest results', async () => {
    const pending = {}
    api.get.mockImplementation((url) => {
      const q = new URLSearchParams(url.split('?')[1]).get('q')
      if (!q) return Promise.resolve(REGISTRY_RESPONSE)
      return new Promise(r => { pending[q] = r })
    })
    render(<PublicRegistry />)
    await screen.findByText('Alpha Corp')
    const input = screen.getByPlaceholderText('trader.search_placeholder')
    fireEvent.change(input, { target: { value: 'old' } })
    await waitFor(() => expect(pending.old).toBeDefined())
    fireEvent.change(input, { target: { value: 'new' } })
    await waitFor(() => expect(pending.new).toBeDefined())
    pending.new(listing('Newest Result'))
    expect(await screen.findByText('Newest Result')).toBeInTheDocument()
    pending.old(listing('Stale Result'))
    await new Promise(r => setTimeout(r, 20))
    expect(screen.queryByText('Stale Result')).not.toBeInTheDocument()
    expect(screen.getByText('Newest Result')).toBeInTheDocument()
  })
})
