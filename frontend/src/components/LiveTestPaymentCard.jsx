import { useState } from 'react'
import api from '../lib/api'

/**
 * Admin-only: starts a real $1.00 USD Stripe Checkout payment to verify the
 * live chain (checkout → webhook → payment recorded → refund). Grants nothing.
 * Stripe sends the admin back to /admin?payment=live_test_success|cancelled.
 */
export default function LiveTestPaymentCard() {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const status = new URLSearchParams(window.location.search).get('payment')

  const start = async () => {
    setLoading(true); setError('')
    try {
      const { data } = await api.post('/api/payments/live-test-checkout')
      window.location.assign(data.url)
    } catch (err) {
      setError(err.response?.data?.error || 'Impossible de démarrer le paiement test.')
      setLoading(false)
    }
  }

  return (
    <div data-testid="live-test-payment" style={{ border: '1px solid #333', borderRadius: '8px', padding: '1rem 1.25rem', marginBottom: '1.5rem' }}>
      <div style={{ fontWeight: 700, marginBottom: '0.35rem' }}>Test de paiement live — 1,00 $ US</div>
      <div style={{ color: '#888', fontSize: '0.85rem', marginBottom: '0.75rem' }}>
        Vrai paiement par carte via Stripe (mode live). N'accorde aucune certification.
        À rembourser ensuite depuis le Dashboard Stripe.
      </div>
      {status === 'live_test_success' && (
        <div role="status" style={{ color: '#4caf50', fontSize: '0.85rem', marginBottom: '0.75rem' }}>
          Paiement test validé par Stripe. Vous pouvez maintenant le rembourser.
        </div>
      )}
      {status === 'cancelled' && (
        <div role="status" style={{ color: '#C9A84C', fontSize: '0.85rem', marginBottom: '0.75rem' }}>
          Paiement test annulé.
        </div>
      )}
      {error && <div role="alert" style={{ color: '#e57373', fontSize: '0.85rem', marginBottom: '0.75rem' }}>{error}</div>}
      <button type="button" onClick={start} disabled={loading} style={{
        background: '#C9A84C', color: '#111', border: 'none', borderRadius: '6px',
        padding: '0.55rem 1rem', fontWeight: 700, cursor: loading ? 'wait' : 'pointer',
      }}>
        {loading ? 'Redirection vers Stripe…' : 'Payer 1,00 $ (test live)'}
      </button>
    </div>
  )
}
