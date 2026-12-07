/**
 * AdminTwoFactor — lets an admin or a PAC agent turn on two-factor authentication (TOTP).
 *
 * Admin write routes and the PAC portal routes answer 403 MFA_REQUIRED until 2FA
 * is enabled. `requiredKey` sets the explanation line; `onEnabled` runs once 2FA is on
 * (the PAC portal reloads its data). This panel:
 *   GET  /api/auth/2fa/status → { enabled }        (hidden once 2FA is on)
 *   GET  /api/auth/2fa/setup  → { qr, secret }     (QR code + manual key)
 *   POST /api/auth/2fa/verify { token }            (first 6-digit code turns it on)
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import api from '../lib/api'

const box = { border: '1px solid #C9A84C', borderRadius: '10px', padding: '1rem 1.25rem', marginBottom: '1.5rem', background: '#1a1608', color: '#ddd', fontSize: '0.9rem' }
const btn = { background: '#C9A84C', color: '#111', border: 'none', borderRadius: '6px', padding: '0.5rem 1rem', fontWeight: 700, cursor: 'pointer' }

export default function AdminTwoFactor ({ requiredKey = 'admin.twofa.required', onEnabled } = {}) {
  const { t } = useTranslation()
  const [enabled, setEnabled] = useState(null)   // null = unknown (hidden)
  const [setup, setSetup]     = useState(null)   // { qr, secret }
  const [code, setCode]       = useState('')
  const [busy, setBusy]       = useState(false)
  const [error, setError]     = useState('')
  const [done, setDone]       = useState(false)

  useEffect(() => {
    // Promise.resolve: a failing or unexpected client must never break the admin page
    Promise.resolve().then(() => api.get('/api/auth/2fa/status'))
      .then(res => setEnabled(res?.data?.enabled === true))
      .catch(() => setEnabled(null))
  }, [])

  const start = async () => {
    setBusy(true); setError('')
    try {
      const res = await api.get('/api/auth/2fa/setup')
      setSetup({ qr: res.data.qr, secret: res.data.secret })
    } catch (err) {
      if (err?.response?.data?.code === 'TOTP_ALREADY_ENABLED') setEnabled(true)
      else setError(t('admin.twofa.setup_error'))
    } finally { setBusy(false) }
  }

  const confirm = async (e) => {
    e.preventDefault()
    if (!/^\d{6}$/.test(code)) { setError(t('admin.twofa.code_format')); return }
    setBusy(true); setError('')
    try {
      await api.post('/api/auth/2fa/verify', { token: code })
      setDone(true); setEnabled(true); setSetup(null)
      onEnabled?.()
    } catch {
      setError(t('admin.twofa.invalid_code'))
    } finally { setBusy(false) }
  }

  if (done) return <div data-testid="admin-2fa-done" style={{ ...box, borderColor: '#2ecc71', background: '#0d1a12' }}>{t('admin.twofa.enabled')}</div>
  if (enabled !== false) return null

  return (
    <div data-testid="admin-2fa" style={box}>
      <strong style={{ color: '#C9A84C' }}>{t('admin.twofa.title')}</strong>
      <p style={{ margin: '0.5rem 0 0.75rem' }}>{t(requiredKey)}</p>
      {!setup && (
        <button type="button" data-testid="admin-2fa-start" style={btn} disabled={busy} onClick={start}>
          {busy ? t('admin.twofa.loading') : t('admin.twofa.start')}
        </button>
      )}
      {setup && (
        <form onSubmit={confirm} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', maxWidth: '320px' }}>
          <span>{t('admin.twofa.scan')}</span>
          <img data-testid="admin-2fa-qr" src={setup.qr} alt={t('admin.twofa.qr_alt')} width="200" height="200" style={{ background: '#fff', borderRadius: '6px' }} />
          <span style={{ fontSize: '0.8rem', color: '#aaa' }}>{t('admin.twofa.manual_key')}</span>
          <code data-testid="admin-2fa-secret" style={{ wordBreak: 'break-all', userSelect: 'all' }}>{setup.secret}</code>
          <label htmlFor="admin-2fa-code">{t('admin.twofa.code_label')}</label>
          <input id="admin-2fa-code" data-testid="admin-2fa-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
            value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))}
            style={{ padding: '0.5rem', borderRadius: '6px', border: '1px solid #444', background: '#111', color: '#fff', letterSpacing: '0.3em', fontSize: '1.1rem' }} />
          <button type="submit" data-testid="admin-2fa-confirm" style={btn} disabled={busy}>
            {busy ? t('admin.twofa.loading') : t('admin.twofa.confirm')}
          </button>
        </form>
      )}
      {error && <div role="alert" style={{ color: '#ff6b6b', marginTop: '0.75rem' }}>{error}</div>}
    </div>
  )
}
