import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import api from '../lib/api'

/**
 * Admin-only: starts a real $1.00 USD Stripe Checkout payment to verify the
 * live chain (checkout → webhook → payment recorded → refund). Grants nothing.
 * Stripe sends the admin back to /admin?payment=live_test_success|cancelled.
 */
export default function LiveTestPaymentCard() {
  const { t } = useTranslation()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const status = new URLSearchParams(window.location.search).get('payment')

  const start = async () => {
    setLoading(true); setError('')
    try {
      const { data } = await api.post('/api/payments/live-test-checkout')
      window.location.assign(data.url)
    } catch (err) {
      setError(err.response?.data?.error || t('admin.live_test.start_error'))
      setLoading(false)
    }
  }

  return (
    <div data-testid="live-test-payment" style={{ border: '1px solid #333', borderRadius: '8px', padding: '1rem 1.25rem', marginBottom: '1.5rem' }}>
      <div style={{ fontWeight: 700, marginBottom: '0.35rem' }}>{t('admin.live_test.title')}</div>
      <div style={{ color: '#888', fontSize: '0.85rem', marginBottom: '0.75rem' }}>
        {t('admin.live_test.description')}
      </div>
      {status === 'live_test_success' && (
        <div role="status" style={{ color: '#4caf50', fontSize: '0.85rem', marginBottom: '0.75rem' }}>
          {t('admin.live_test.success')}
        </div>
      )}
      {status === 'cancelled' && (
        <div role="status" style={{ color: '#C9A84C', fontSize: '0.85rem', marginBottom: '0.75rem' }}>
          {t('admin.live_test.cancelled')}
        </div>
      )}
      {error && <div role="alert" style={{ color: '#e57373', fontSize: '0.85rem', marginBottom: '0.75rem' }}>{error}</div>}
      <button type="button" onClick={start} disabled={loading} style={{
        background: '#C9A84C', color: '#111', border: 'none', borderRadius: '6px',
        padding: '0.55rem 1rem', fontWeight: 700, cursor: loading ? 'wait' : 'pointer',
      }}>
        {loading ? t('admin.live_test.redirecting') : t('admin.live_test.pay')}
      </button>
    </div>
  )
}
