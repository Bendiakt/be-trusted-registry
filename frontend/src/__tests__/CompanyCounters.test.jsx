import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { vi } from 'vitest'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k, o) => (o && Object.keys(o).length && !o.defaultValue ? `${k}:${JSON.stringify(o)}` : k) }),
}))
vi.mock('../lib/api', () => ({ default: { get: vi.fn() } }))

import api from '../lib/api'
import CompanyCounters from '../components/CompanyCounters'

const COUNTERS = {
  certification: { level: 2, status: 'active', expires_at: '2027-01-06T00:00:00Z', days_left: 30 },
  trust: { score: 82.5, risk_level: 'low', computed_at: '2026-12-01T00:00:00Z' },
  documents: { total: 5, approved: 3, pending: 1, rejected: 1 },
  missions: { open: 2, completed: 4, awaiting_payment: 1, due_cents: 89900, fees_paid_cents: 359600 },
  payments: { total_cents: 459500, count: 3 },
  watchers: 6,
}

beforeEach(() => { api.get.mockReset() })

describe('CompanyCounters', () => {
  test('shows every counter from the endpoint', async () => {
    api.get.mockResolvedValue({ data: { counters: COUNTERS } })
    render(<CompanyCounters />)
    expect((await screen.findByTestId('cc-cert-days')).textContent).toContain('dashboard.counters.days:{"n":30}')
    expect(screen.getByTestId('cc-trust').textContent).toContain('83')
    expect(screen.getByTestId('cc-watchers').textContent).toContain('6')
    expect(screen.getByTestId('cc-docs-approved').textContent).toContain('3 / 5')
    expect(screen.getByTestId('cc-mis-due').textContent).toContain('$899')
    expect(screen.getByTestId('cc-mis-due').textContent).toContain('dashboard.counters.mis_due:{"n":1}')
    expect(screen.getByTestId('cc-pay-total').textContent).toContain('$4,595')
    expect(screen.getByTestId('cc-pay-missions').textContent).toContain('$3,596')
    expect(api.get).toHaveBeenCalledWith('/api/companies/me/counters')
  })

  test('expired certification and no trust score', async () => {
    api.get.mockResolvedValue({ data: { counters: { ...COUNTERS, certification: { ...COUNTERS.certification, days_left: -3 }, trust: null } } })
    render(<CompanyCounters />)
    expect((await screen.findByTestId('cc-cert-days')).textContent).toContain('dashboard.counters.expired')
    expect(screen.getByTestId('cc-trust').textContent).toContain('—')
  })

  test('"open" links switch to the matching tab', async () => {
    api.get.mockResolvedValue({ data: { counters: COUNTERS } })
    const onOpenTab = vi.fn()
    render(<CompanyCounters onOpenTab={onOpenTab} />)
    await screen.findByTestId('company-counters')
    const links = screen.getAllByText('dashboard.counters.open')
    links.forEach(l => fireEvent.click(l))
    expect(onOpenTab.mock.calls.map(c => c[0])).toEqual(['documents', 'missions', 'billing'])
  })

  test('renders nothing when the request fails', async () => {
    api.get.mockImplementation(() => Promise.reject({ response: { status: 500 } }))
    const { container } = render(<CompanyCounters />)
    await waitFor(() => expect(container.textContent).toBe(''))
    expect(api.get).toHaveBeenCalledTimes(1)
  })
})
