import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { vi } from 'vitest'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k, o) => (o && Object.keys(o).length ? `${k}:${JSON.stringify(o)}` : k) }),
}))
vi.mock('../lib/api', () => ({ default: { get: vi.fn() } }))

import api from '../lib/api'
import PACDashboardCounters from '../components/PACDashboardCounters'
import PACNetworkTree from '../components/PACNetworkTree'
import { fmtUsd } from '../lib/money'

const DASH = {
  profile: { tier: 'S2', tier_name: 'S2 Certified', commission_pct: 15, kyc_status: 'approved', membership_active: true, upline: { name: 'Sam Senior', tier: 'S3' } },
  activity: { completed_total: 12, completed_month: 2, in_progress: 1, awaiting_payment: 1, available_missions: 4 },
  earnings: { total_cents: 123450, month_cents: 14970, last_month_cents: 7485, pending_cents: 4485, ca_total_cents: 823000, avg_per_mission_cents: 10288 },
  quality: { admin_score: 4.6, client_score: 4.2, on_time_rate: 0.92, double_rejections: 0, supervision_score: null },
  progression: { target_tier: 'S3', progress_pct: 63, criteria_met: 5, criteria_total: 8, next_criteria: [{ key: 'missions', value: 12, target: 25, format: null }] },
  position: { tier: 'S2', rank: 2, of: 9 },
  network: { members: 3, direct: 3, capacity: 10, pending_requests: 0, min_active_for_bonus: 3, by_tier: { S1: 3 }, org_ca_month_cents: 59800, org_ca_total_cents: 200000, org_missions_month: 2, group_ca_month_cents: 109700, bonus_month_est_cents: 2691, bonus_paid_total_cents: 5000 },
}

const NET = {
  tier: 'S3', can_supervise: true, capacity: 5,
  me: { id: 1, name: 'Sam Senior', tier: 'S3', ca_month_cents: 89900, ca_total_cents: 500000, commission_month_cents: 17980 },
  tree: [{
    id: 2, name: 'Bob Certified', tier: 'S2', location: 'Dubai', depth: 1, missions_month: 1, missions_total: 4,
    ca_month_cents: 49900, ca_total_cents: 200000, my_bonus_month_est_cents: 2121,
    children: [
      { id: 3, name: 'Ana Associate', tier: 'S1', location: 'Paris', depth: 2, missions_month: 1, missions_total: 2, ca_month_cents: 29900, ca_total_cents: 59800, my_bonus_month_est_cents: 538, children: [] },
    ],
  }],
  totals: { members: 2, direct: 1, org_ca_month_cents: 79800, group_ca_month_cents: 169700, group_ca_total_cents: 759800 },
  bonus: { l1_rate: 0.05, l2_rate: 0.02, l1_month_est_cents: 2121, l2_month_est_cents: 538, total_month_est_cents: 2659 },
}

beforeEach(() => api.get.mockReset())

test('fmtUsd formats cents', () => {
  expect(fmtUsd(123450)).toBe('$1,234.50')
  expect(fmtUsd(49900)).toBe('$499')
  expect(fmtUsd(null)).toBe('$0')
})

describe('PACDashboardCounters', () => {
  it('shows activity, earnings, quality, progress, rank and organisation', async () => {
    api.get.mockResolvedValueOnce({ data: DASH })
    render(<PACDashboardCounters />)
    expect(await screen.findByTestId('pac-dashboard')).toBeInTheDocument()
    expect(api.get).toHaveBeenCalledWith('/api/pac/dashboard')
    expect(screen.getByTestId('pac-dash-completed')).toHaveTextContent('12')
    expect(screen.getByTestId('pac-dash-earned')).toHaveTextContent('$1,234.50')
    expect(screen.getByTestId('pac-dash-rank')).toHaveTextContent('#2')
    expect(screen.getByTestId('pac-dash-admin-score')).toHaveTextContent('4.6 / 5')
    expect(screen.getByTestId('pac-dash-progress-pct')).toHaveTextContent('63 %')
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '63')
    expect(screen.getByText(/pac.dash.crit_missions.* — 12 \/ 25/)).toBeInTheDocument()
    expect(screen.getByTestId('pac-dash-network')).toHaveTextContent('$1,097')
    expect(screen.getByText('Sam Senior')).toBeInTheDocument()
  })

  it('S1 view: no organisation block', async () => {
    api.get.mockResolvedValueOnce({ data: { ...DASH, network: null } })
    render(<PACDashboardCounters />)
    await screen.findByTestId('pac-dashboard')
    expect(screen.queryByTestId('pac-dash-network')).not.toBeInTheDocument()
  })

  it('error state when the API fails or answers something unexpected', async () => {
    api.get.mockResolvedValueOnce({ data: [] })
    render(<PACDashboardCounters />)
    expect(await screen.findByTestId('pac-dash-error')).toBeInTheDocument()
  })
})

describe('PACNetworkTree', () => {
  it('renders the tree with figures and lets you fold a branch', async () => {
    api.get.mockResolvedValueOnce({ data: NET })
    render(<PACNetworkTree />)
    expect(await screen.findByTestId('pac-network')).toBeInTheDocument()
    expect(api.get).toHaveBeenCalledWith('/api/pac/network')
    expect(screen.getAllByTestId('pac-net-node')).toHaveLength(2)
    expect(screen.getByText('Ana Associate')).toBeInTheDocument()
    expect(screen.getByTestId('pac-net-group-ca')).toHaveTextContent('$1,697')
    // own commissions + estimated bonus = 179.80 + 26.59
    expect(screen.getByTestId('pac-net-total-income')).toHaveTextContent('$206.39')

    fireEvent.click(screen.getByRole('button', { name: 'pac.net.collapse' }))
    await waitFor(() => expect(screen.queryByText('Ana Associate')).not.toBeInTheDocument())
    expect(screen.getAllByTestId('pac-net-node')).toHaveLength(1)
  })

  it('S1: explains the team starts at S2', async () => {
    api.get.mockResolvedValueOnce({ data: { ...NET, tier: 'S1', can_supervise: false, capacity: 0, tree: [], totals: { ...NET.totals, members: 0, direct: 0 } } })
    render(<PACNetworkTree />)
    expect(await screen.findByTestId('pac-net-locked')).toBeInTheDocument()
  })
})

describe('organisation e-mails (downline ↔ upline only)', () => {
  test('dashboard lists the upline chain with mailto links', async () => {
    const profile = { ...DASH.profile, tier: 'S1', upline: { name: 'Bob Certified', tier: 'S2', email: 'bob@pac.test' },
      upline_chain: [{ name: 'Bob Certified', tier: 'S2', email: 'bob@pac.test' }, { name: 'Sam Senior', tier: 'S3', email: 'sam@pac.test' }] }
    render(<PACDashboardCounters data={{ ...DASH, profile, network: null }} />)
    const box = await screen.findByTestId('pac-dash-contacts')
    const links = [...box.querySelectorAll('a')].map(a => a.getAttribute('href'))
    expect(links).toEqual(['mailto:bob@pac.test', 'mailto:sam@pac.test'])
    expect(screen.getByText('pac.dash.org_head:{"tier":"S3"}')).toBeTruthy()
  })
  test('no contacts block without an upline', () => {
    render(<PACDashboardCounters data={{ ...DASH, profile: { ...DASH.profile, upline: null, upline_chain: [] } }} />)
    expect(screen.queryByTestId('pac-dash-contacts')).toBeNull()
  })
  test('tree shows the e-mail of each downline member', () => {
    const tree = [{ ...NET.tree[0], email: 'bob@pac.test', children: [{ ...NET.tree[0].children[0], email: 'ana@pac.test' }] }]
    render(<PACNetworkTree data={{ ...NET, tree }} />)
    expect(screen.getAllByTestId('pac-net-email').map(a => a.getAttribute('href'))).toEqual(['mailto:bob@pac.test', 'mailto:ana@pac.test'])
  })
})
