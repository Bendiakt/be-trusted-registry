import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { vi } from 'vitest'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k, o) => (o && Object.keys(o).length && !o.defaultValue ? `${k}:${JSON.stringify(o)}` : k) }),
}))
vi.mock('../lib/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }))

import api from '../lib/api'
import PACReferrals, { ReferMissionDialog } from '../components/PACReferrals'

const IN_2H = new Date(Date.now() + 2 * 3600_000 - 60_000).toISOString()
const LIST = {
  rate: 0.05, expiry_hours: 72,
  received: [{ id: 7, mission_id: 10, status: 'pending', message: 'Visite à Lagos', expires_at: IN_2H,
    mission: { company_name: 'Acme', location: 'Lagos', fee_usd: 899, status: 'assigned' },
    referrer: { user_id: 1, name: 'Sam' }, referee: { user_id: 2, name: 'Lin' }, referral_commission_cents: null }],
  sent: [{ id: 8, mission_id: 11, status: 'accepted', expires_at: IN_2H,
    mission: { company_name: 'Beta', location: 'Lima', fee_usd: 899, status: 'completed' },
    referrer: { user_id: 2, name: 'Lin' }, referee: { user_id: 3, name: 'Ana' }, referral_commission_cents: 4495 }],
}

beforeEach(() => { api.get.mockReset(); api.post.mockReset() })

describe('PACReferrals', () => {
  test('received proposal: deadline, accept moves the mission and reloads', async () => {
    api.get.mockResolvedValue({ data: LIST })
    api.post.mockResolvedValue({ data: {} })
    const onChanged = vi.fn()
    render(<PACReferrals onMissionsChanged={onChanged} />)
    const row = await screen.findByTestId('ref-received-7')
    expect(row.textContent).toContain('pac.ref.hours_left:{"n":2}')
    expect(row.textContent).toContain('Visite à Lagos')
    fireEvent.click(screen.getByText('pac.ref.accept'))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/pac/referrals/7/accept', {}))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(screen.getByRole('status').textContent).toBe('pac.ref.done_accept')
  })
  test('sent proposal shows the referral commission once earned; no accept button', async () => {
    api.get.mockResolvedValue({ data: LIST })
    render(<PACReferrals />)
    const row = await screen.findByTestId('ref-sent-8')
    expect(row.textContent).toContain('pac.ref.earned:{"amount":"$44.95"}')
    expect(row.querySelector('button')).toBeNull()
  })
  test('expired on accept → translated error', async () => {
    api.get.mockResolvedValue({ data: LIST })
    api.post.mockRejectedValue({ response: { data: { code: 'REFERRAL_CLOSED' } } })
    render(<PACReferrals />)
    fireEvent.click(await screen.findByText('pac.ref.accept'))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('pac.ref.err_referral_closed'))
  })
})

describe('ReferMissionDialog', () => {
  test('pick an S3 and send', async () => {
    api.get.mockResolvedValue({ data: { candidates: [{ user_id: 2, name: 'Lin', location: 'Lagos', missions_completed: 40, admin_score: 4.7 }] } })
    api.post.mockResolvedValue({ data: {} })
    const onDone = vi.fn()
    render(<ReferMissionDialog missionId={10} onDone={onDone} onClose={() => {}} />)
    const send = screen.getByText('pac.ref.send')
    expect(send.disabled).toBe(true)
    fireEvent.click(await screen.findByRole('radio'))
    fireEvent.change(screen.getByLabelText('pac.ref.message'), { target: { value: 'Site visit' } })
    fireEvent.click(send)
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/pac/missions/10/refer', { referee_user_id: 2, message: 'Site visit' }))
    expect(onDone).toHaveBeenCalled()
  })
  test('server refusal is shown', async () => {
    api.get.mockResolvedValue({ data: { candidates: [{ user_id: 2, name: 'Lin', location: null, missions_completed: 1, admin_score: null }] } })
    api.post.mockRejectedValue({ response: { data: { code: 'REFERRAL_PENDING' } } })
    render(<ReferMissionDialog missionId={10} onDone={() => {}} onClose={() => {}} />)
    fireEvent.click(await screen.findByRole('radio'))
    fireEvent.click(screen.getByText('pac.ref.send'))
    expect((await screen.findByRole('alert')).textContent).toBe('pac.ref.err_referral_pending')
  })
})
