import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k) => k }) }))
vi.mock('../lib/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }))

import AdminTwoFactor from '../components/AdminTwoFactor'
import api from '../lib/api'

const QR = 'data:image/png;base64,AAAA'

beforeEach(() => { api.get.mockReset(); api.post.mockReset() })

test('hidden when 2FA is already enabled', async () => {
  api.get.mockResolvedValueOnce({ data: { enabled: true } })
  const { container } = render(<AdminTwoFactor />)
  await waitFor(() => expect(api.get).toHaveBeenCalledWith('/api/auth/2fa/status'))
  expect(container.innerHTML).toBe('')
})

test('hidden when the status cannot be read', async () => {
  api.get.mockRejectedValueOnce(new Error('network'))
  const { container } = render(<AdminTwoFactor />)
  await waitFor(() => expect(api.get).toHaveBeenCalled())
  expect(container.innerHTML).toBe('')
})

test('setup: shows QR + key, confirms the 6-digit code, then shows enabled', async () => {
  api.get
    .mockResolvedValueOnce({ data: { enabled: false } })
    .mockResolvedValueOnce({ data: { qr: QR, secret: 'JBSWY3DPEHPK3PXP' } })
  api.post.mockResolvedValueOnce({ data: {} })
  render(<AdminTwoFactor />)
  fireEvent.click(await screen.findByTestId('admin-2fa-start'))
  expect(await screen.findByTestId('admin-2fa-qr')).toHaveAttribute('src', QR)
  expect(screen.getByTestId('admin-2fa-secret')).toHaveTextContent('JBSWY3DPEHPK3PXP')
  fireEvent.change(screen.getByTestId('admin-2fa-code'), { target: { value: '12 34-56' } })
  fireEvent.click(screen.getByTestId('admin-2fa-confirm'))
  await screen.findByTestId('admin-2fa-done')
  expect(api.post).toHaveBeenCalledWith('/api/auth/2fa/verify', { token: '123456' })
})

test('refuses a short code without calling the API', async () => {
  api.get
    .mockResolvedValueOnce({ data: { enabled: false } })
    .mockResolvedValueOnce({ data: { qr: QR, secret: 'K' } })
  render(<AdminTwoFactor />)
  fireEvent.click(await screen.findByTestId('admin-2fa-start'))
  fireEvent.change(await screen.findByTestId('admin-2fa-code'), { target: { value: '123' } })
  fireEvent.click(screen.getByTestId('admin-2fa-confirm'))
  expect(await screen.findByRole('alert')).toHaveTextContent('admin.twofa.code_format')
  expect(api.post).not.toHaveBeenCalled()
})

test('wrong code shows an error and keeps the form', async () => {
  api.get
    .mockResolvedValueOnce({ data: { enabled: false } })
    .mockResolvedValueOnce({ data: { qr: QR, secret: 'K' } })
  api.post.mockRejectedValueOnce({ response: { status: 400 } })
  render(<AdminTwoFactor />)
  fireEvent.click(await screen.findByTestId('admin-2fa-start'))
  fireEvent.change(await screen.findByTestId('admin-2fa-code'), { target: { value: '000000' } })
  fireEvent.click(screen.getByTestId('admin-2fa-confirm'))
  expect(await screen.findByRole('alert')).toHaveTextContent('admin.twofa.invalid_code')
  expect(screen.getByTestId('admin-2fa-code')).toBeInTheDocument()
})

test('setup answering TOTP_ALREADY_ENABLED hides the panel', async () => {
  api.get
    .mockResolvedValueOnce({ data: { enabled: false } })
    .mockRejectedValueOnce({ response: { status: 409, data: { code: 'TOTP_ALREADY_ENABLED' } } })
  const { container } = render(<AdminTwoFactor />)
  fireEvent.click(await screen.findByTestId('admin-2fa-start'))
  await waitFor(() => expect(container.innerHTML).toBe(''))
})

test('PAC portal: own explanation line, and onEnabled runs once 2FA is on', async () => {
  api.get
    .mockResolvedValueOnce({ data: { enabled: false } })
    .mockResolvedValueOnce({ data: { qr: QR, secret: 'K' } })
  api.post.mockResolvedValueOnce({ data: {} })
  const onEnabled = vi.fn()
  render(<AdminTwoFactor requiredKey="pac.twofa_required" onEnabled={onEnabled} />)
  expect(await screen.findByText('pac.twofa_required')).toBeInTheDocument()
  fireEvent.click(screen.getByTestId('admin-2fa-start'))
  fireEvent.change(await screen.findByTestId('admin-2fa-code'), { target: { value: '123456' } })
  fireEvent.click(screen.getByTestId('admin-2fa-confirm'))
  await screen.findByTestId('admin-2fa-done')
  expect(onEnabled).toHaveBeenCalledTimes(1)
})
