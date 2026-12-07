import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { vi } from 'vitest'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k, o) => (o && Object.keys(o).length ? `${k}:${JSON.stringify(o)}` : k) }),
}))
vi.mock('../lib/api', () => ({ default: { get: vi.fn() } }))

import api from '../lib/api'
import AdminFinance from '../components/AdminFinance'
import AdminPacNetwork from '../components/AdminPacNetwork'
import { fmtUsd } from '../lib/money'

const zero = { total_cents: 0, month_cents: 0, last_30d_cents: 0, count: 0 }
const FIN = {
  revenue: {
    by_product: {
      certification: { total_cents: 149700, month_cents: 49900, last_30d_cents: 49900, count: 3 },
      trader: { total_cents: 4900, month_cents: 4900, last_30d_cents: 4900, count: 1 },
      pac_membership: { total_cents: 39900, month_cents: 0, last_30d_cents: 0, count: 1 },
      mission_fee: { total_cents: 89900, month_cents: 89900, last_30d_cents: 89900, count: 1 },
      live_test: { total_cents: 100, month_cents: 100, last_30d_cents: 100, count: 1 },
      other: zero,
    },
    by_plan: [],
    total_cents: 284400, month_cents: 144700, last_30d_cents: 144700,
  },
  missions: {
    available: 2, in_progress: 1, awaiting_payment: 1, awaiting_fees_cents: 29900, paid: 3,
    fees_cents: 169700, commissions_cents: 16970, net_be_cents: 152730,
    fees_month_cents: 89900, commissions_month_cents: 8990, net_be_month_cents: 80910,
    by_level: [{ level: 3, count: 1, fees_cents: 89900 }], fee_grid_usd: { 1: 299, 2: 499, 3: 899 },
  },
  bonuses: { draft: { count: 1, cents: 2500 }, validated: { count: 0, cents: 0 }, paid: { count: 2, cents: 5000 }, rates: { L1: 0.05, L2: 0.02 } },
  subscriptions: { trader_monthly: 4, trader_annual: 1, trader_past_due: 1, pac_s2: 2, pac_s3: 1, pac_membership_fees_usd: { S2: 399, S3: 799 } },
  certifications: [{ level: 1, active: 5, expiring_30d: 1, in_review: 2 }],
}
const PAYMENTS = { payments: [{ id: 1, created_at: '2026-12-01T10:00:00Z', product: 'certification', plan_id: 'level1', amount_cents: 49900, status: 'completed', company_name: 'Acme FZCO' }], total: 1, page: 1, limit: 50 }

const NETWORK = {
  totals: { agents: 3, top_level: 1, unattached_s1: 0, ca_month_cents: 169700, ca_total_cents: 759800, bonus_month_est_cents: 2659 },
  networks: [{
    tier: 'S3', can_supervise: true, capacity: 5,
    me: { id: 1, name: 'Sam Senior', tier: 'S3', ca_month_cents: 89900, missions_month: 1 },
    tree: [{ id: 2, name: 'Bob Certified', tier: 'S2', depth: 1, missions_month: 1, missions_total: 4, ca_month_cents: 49900, ca_total_cents: 200000, my_bonus_month_est_cents: 2121, children: [] }],
    totals: { members: 1, direct: 1, group_ca_month_cents: 139800 },
    bonus: { total_month_est_cents: 2121 },
  }],
  bonus_rates: { L1: 0.05, L2: 0.02 },
}
const OVERVIEW = {
  agent: { id: 1, name: 'Sam Senior', email: 'sam@pac.test', tier: 'S2', kyc_status: 'approved', two_factor: false },
  dashboard: null,
  upgrade: { target_tier: 'S3', eligible: false, met: 7, total: 8, criteria: [
    { key: 'missions', value: 26, target: 25, met: true },
    { key: 'months_as_s2', value: 4, target: 6, met: false, format: 'months' },
  ] },
  network: { tier: 'S2', can_supervise: true, capacity: 10, me: { id: 1, name: 'Sam Senior', tier: 'S2', ca_month_cents: 0, missions_month: 0 }, tree: [], totals: { members: 0, direct: 0 }, bonus: { l1_rate: 0.05, l2_rate: 0.02, l1_month_est_cents: 0, l2_month_est_cents: 0, total_month_est_cents: 0 } },
}

beforeEach(() => {
  api.get.mockReset()
  api.get.mockImplementation((url) => {
    if (url === '/api/admin/finance') return Promise.resolve({ data: FIN })
    if (url.startsWith('/api/admin/payments')) return Promise.resolve({ data: PAYMENTS })
    if (url === '/api/admin/pac-network') return Promise.resolve({ data: NETWORK })
    if (url === '/api/admin/pac/1/overview') return Promise.resolve({ data: OVERVIEW })
    return Promise.reject(new Error('unexpected ' + url))
  })
})

describe('AdminFinance', () => {
  test('revenue total, per product rows and mission economics', async () => {
    render(<AdminFinance />)
    await waitFor(() => expect(screen.getByTestId('admin-finance')).toBeInTheDocument())
    expect(within(screen.getByTestId('admin-fin-total')).getByText(fmtUsd(284400))).toBeInTheDocument()
    expect(within(screen.getByTestId('admin-fin-row-pac_membership')).getByText(fmtUsd(39900))).toBeInTheDocument()
    expect(within(screen.getByTestId('admin-fin-net')).getByText(fmtUsd(152730))).toBeInTheDocument()
    expect(screen.getByText(/admin\.fin\.level_grid:.*"fee":899/)).toBeInTheDocument()
    expect(screen.getByText('admin.fin.live_test_note')).toBeInTheDocument()
  })

  test('payments list and filters reload with product and status', async () => {
    render(<AdminFinance />)
    await waitFor(() => expect(screen.getAllByTestId('admin-fin-payment')).toHaveLength(1))
    expect(screen.getByText('Acme FZCO')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('admin.fin.product'), { target: { value: 'trader' } })
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/api/admin/payments?page=1&product=trader'))
    fireEvent.change(screen.getByLabelText('admin.ui.status'), { target: { value: 'pending' } })
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/api/admin/payments?page=1&product=trader&status=pending'))
  })

  test('error state', async () => {
    api.get.mockImplementation(() => Promise.reject(new Error('boom')))
    render(<AdminFinance />)
    await waitFor(() => expect(screen.getByTestId('admin-fin-error')).toBeInTheDocument())
  })
})

describe('AdminPacNetwork', () => {
  test('totals and one tree per network head, without the "me" label', async () => {
    render(<AdminPacNetwork />)
    await waitFor(() => expect(screen.getByTestId('admin-pac-network')).toBeInTheDocument())
    expect(within(screen.getByTestId('admin-net-agents')).getByText('3')).toBeInTheDocument()
    expect(screen.getAllByTestId('admin-net-root')).toHaveLength(1)
    expect(screen.getByText('Sam Senior')).toBeInTheDocument()
    expect(screen.getByText('Bob Certified')).toBeInTheDocument()
    expect(screen.queryByText('(pac.net.me)')).toBeNull()
    expect(screen.getByText('pac.net.upline_bonus')).toBeInTheDocument()
  })

  test('360° view: identity, 2FA, full upgrade checklist', async () => {
    render(<AdminPacNetwork />)
    await waitFor(() => expect(screen.getByText('admin.net.open_agent')).toBeInTheDocument())
    fireEvent.click(screen.getByText('admin.net.open_agent'))
    await waitFor(() => expect(screen.getByTestId('admin-pac-agent')).toBeInTheDocument())
    await waitFor(() => expect(screen.getByText('sam@pac.test')).toBeInTheDocument())
    expect(within(screen.getByTestId('admin-pac-2fa')).getByText('admin.net.off')).toBeInTheDocument()
    expect(within(screen.getByTestId('admin-pac-upgrade')).getByText('7 / 8')).toBeInTheDocument()
    expect(screen.getByTestId('admin-crit-missions').textContent).toMatch(/✓/)
    expect(screen.getByTestId('admin-crit-months_as_s2').textContent).toMatch(/○.*4 \/ 6/)
    fireEvent.click(screen.getByText('admin.net.close'))
    expect(screen.queryByTestId('admin-pac-agent')).toBeNull()
  })
})
