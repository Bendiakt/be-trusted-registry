import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k) => k }) }))
vi.mock('../lib/api', () => ({ default: { post: vi.fn() } }))
import api from '../lib/api'
import LiveTestPaymentCard from '../components/LiveTestPaymentCard'

describe('LiveTestPaymentCard', () => {
  const assign = vi.fn()
  beforeEach(() => {
    api.post.mockReset(); assign.mockReset()
    vi.stubGlobal('location', { ...window.location, search: '', assign })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('starts the admin live test checkout and redirects to Stripe', async () => {
    api.post.mockResolvedValue({ data: { url: 'https://checkout.stripe.com/c/pay/cs_1' } })
    render(<LiveTestPaymentCard />)
    fireEvent.click(screen.getByRole('button', { name: 'admin.live_test.pay' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_1'))
    expect(api.post).toHaveBeenCalledWith('/api/payments/live-test-checkout')
  })

  it('shows the API error and re-enables the button', async () => {
    api.post.mockRejectedValue({ response: { data: { error: 'Forbidden' } } })
    render(<LiveTestPaymentCard />)
    fireEvent.click(screen.getByRole('button', { name: 'admin.live_test.pay' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Forbidden')
    expect(screen.getByRole('button', { name: 'admin.live_test.pay' })).not.toBeDisabled()
  })

  it('confirms success when Stripe sends the admin back', () => {
    vi.stubGlobal('location', { ...window.location, search: '?payment=live_test_success', assign })
    render(<LiveTestPaymentCard />)
    expect(screen.getByRole('status')).toHaveTextContent('admin.live_test.success')
  })
})
