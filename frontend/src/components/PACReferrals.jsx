/**
 * S3 → S3 mission referral (backend lib/missionReferral.js).
 *
 * <ReferMissionDialog> — an S3 proposes one of their assigned missions to another S3
 *   chosen from the list of approved S3 agents (search by name or location).
 * <PACReferrals>       — proposals received (accept / decline before the deadline)
 *   and sent (status, withdraw, referral commission once earned).
 */
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import api from '../lib/api'
import { fmtUsd } from '../lib/money'

const S = {
  section: { background: '#161616', border: '1px solid #222', borderRadius: '12px', padding: '1.25rem 1.5rem', marginBottom: '1.25rem' },
  h: { color: '#C9A84C', fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', margin: '0 0 1rem' },
  btn: { background: 'linear-gradient(135deg,#C9A84C,#9A7B2E)', color: '#111', padding: '0.5rem 1rem', borderRadius: '8px', border: 'none', cursor: 'pointer', fontWeight: 700, fontSize: '0.8rem' },
  outline: { background: 'transparent', color: '#aaa', padding: '0.5rem 1rem', borderRadius: '8px', border: '1px solid #333', cursor: 'pointer', fontSize: '0.8rem' },
  inp: { background: '#0f0f0f', border: '1px solid #2a2a2a', borderRadius: '8px', color: '#eee', padding: '0.55rem 0.75rem', fontSize: '0.85rem', width: '100%', boxSizing: 'border-box' },
  row: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', padding: '0.75rem 0', borderTop: '1px solid #222' },
}
const STATUS_COLOR = { pending: '#f39c12', accepted: '#2ecc71', declined: '#888', expired: '#888', cancelled: '#888' }
const errKey = (e) => {
  const code = e?.response?.data?.code
  return code === 'MFA_REQUIRED' ? 'pac.twofa_required' : `pac.ref.err_${(code || 'generic').toLowerCase()}`
}
const hoursLeft = (iso) => Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 3_600_000))

export function ReferMissionDialog ({ missionId, onDone, onClose }) {
  const { t } = useTranslation()
  const [q, setQ] = useState('')
  const [list, setList] = useState(null)
  const [pick, setPick] = useState(null)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const h = setTimeout(() => {
      api.get('/api/pac/referrals/candidates', { params: q.trim() ? { q: q.trim() } : {} })
        .then(res => setList(res.data?.candidates || []))
        .catch(() => setList([]))
    }, 250)
    return () => clearTimeout(h)
  }, [q])

  const submit = async () => {
    if (!pick) return
    setSaving(true); setError('')
    try {
      await api.post(`/api/pac/missions/${missionId}/refer`, { referee_user_id: pick, message: message.trim() || undefined })
      onDone?.()
    } catch (e) {
      setError(t(errKey(e), { defaultValue: t('pac.ref.err_generic') }))
    } finally { setSaving(false) }
  }

  return (
    <div role="dialog" aria-modal="true" data-testid="refer-dialog"
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem' }}>
      <div style={{ background: '#161616', border: '1px solid #333', borderRadius: '14px', padding: '1.5rem', width: '100%', maxWidth: '520px', maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{ fontWeight: 800, color: '#eee', marginBottom: '0.4rem' }}>{t('pac.ref.dialog_title', { id: missionId })}</div>
        <div style={{ color: '#888', fontSize: '0.8rem', marginBottom: '1rem' }}>{t('pac.ref.dialog_desc')}</div>
        <input aria-label={t('pac.ref.search')} placeholder={t('pac.ref.search')} value={q} onChange={e => setQ(e.target.value)} style={{ ...S.inp, marginBottom: '0.75rem' }} />
        {list === null && <div style={{ color: '#666' }}>{t('pac.dash.loading')}</div>}
        {list?.length === 0 && <div style={{ color: '#888', fontSize: '0.85rem' }}>{t('pac.ref.no_candidates')}</div>}
        <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 1rem', display: 'grid', gap: '0.4rem' }}>
          {list?.map(c => (
            <li key={c.user_id}>
              <label style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', cursor: 'pointer', padding: '0.5rem 0.75rem', borderRadius: '8px', border: `1px solid ${pick === c.user_id ? '#C9A84C' : '#2a2a2a'}` }}>
                <input type="radio" name="referee" checked={pick === c.user_id} onChange={() => setPick(c.user_id)} />
                <span style={{ color: '#fff', fontWeight: 600 }}>{c.name}</span>
                {c.location && <span style={{ color: '#888', fontSize: '0.78rem' }}>📍 {c.location}</span>}
                <span style={{ marginLeft: 'auto', color: '#666', fontSize: '0.72rem' }}>
                  {t('pac.ref.track', { n: c.missions_completed })}{c.admin_score != null ? ` · ${c.admin_score}/5` : ''}
                </span>
              </label>
            </li>
          ))}
        </ul>
        <textarea aria-label={t('pac.ref.message')} placeholder={t('pac.ref.message')} rows={2} maxLength={1000} value={message}
          onChange={e => setMessage(e.target.value)} style={{ ...S.inp, resize: 'vertical', marginBottom: '0.75rem' }} />
        <div style={{ color: '#888', fontSize: '0.75rem', marginBottom: '1rem' }}>{t('pac.ref.terms')}</div>
        {error && <div role="alert" style={{ color: '#ff6b6b', fontSize: '0.8rem', marginBottom: '0.75rem' }}>{error}</div>}
        <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end' }}>
          <button type="button" onClick={onClose} style={S.outline}>{t('pac.ref.close')}</button>
          <button type="button" onClick={submit} disabled={!pick || saving} style={{ ...S.btn, opacity: !pick || saving ? 0.6 : 1 }}>
            {saving ? '…' : t('pac.ref.send')}
          </button>
        </div>
      </div>
    </div>
  )
}

function RefRow ({ r, side, t, act }) {
  const other = side === 'received' ? r.referrer.name : r.referee.name
  return (
    <div style={S.row} data-testid={`ref-${side}-${r.id}`}>
      <div style={{ minWidth: 0 }}>
        <div style={{ color: '#fff', fontWeight: 600, fontSize: '0.88rem' }}>
          #{r.mission_id} — {r.mission.company_name || r.mission.title || '—'} {r.mission.location ? `· 📍 ${r.mission.location}` : ''}
        </div>
        <div style={{ color: '#888', fontSize: '0.75rem', marginTop: '0.2rem' }}>
          {t(side === 'received' ? 'pac.ref.from' : 'pac.ref.to', { name: other })}
          {r.mission.fee_usd != null ? ` · ${t('pac.ref.fee', { fee: r.mission.fee_usd })}` : ''}
          {r.status === 'pending' ? ` · ${t('pac.ref.hours_left', { n: hoursLeft(r.expires_at) })}` : ''}
        </div>
        {r.message && <div style={{ color: '#aaa', fontSize: '0.78rem', marginTop: '0.3rem', fontStyle: 'italic' }}>“{r.message}”</div>}
      </div>
      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
        {side === 'sent' && r.referral_commission_cents != null && (
          <span style={{ color: '#2ecc71', fontSize: '0.78rem', fontWeight: 700 }}>{t('pac.ref.earned', { amount: fmtUsd(r.referral_commission_cents) })}</span>
        )}
        <span style={{ color: STATUS_COLOR[r.status], fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase' }}>{t(`pac.ref.status_${r.status}`)}</span>
        {r.status === 'pending' && side === 'received' && (
          <>
            <button type="button" style={S.btn} onClick={() => act(r.id, 'accept')}>{t('pac.ref.accept')}</button>
            <button type="button" style={S.outline} onClick={() => act(r.id, 'decline')}>{t('pac.ref.decline')}</button>
          </>
        )}
        {r.status === 'pending' && side === 'sent' && (
          <button type="button" style={S.outline} onClick={() => act(r.id, 'cancel')}>{t('pac.ref.cancel')}</button>
        )}
      </div>
    </div>
  )
}

export default function PACReferrals ({ onMissionsChanged }) {
  const { t } = useTranslation()
  const [d, setD] = useState(null)
  const [error, setError] = useState(false)
  const [msg, setMsg] = useState(null)

  const load = useCallback(() => {
    Promise.resolve().then(() => api.get('/api/pac/referrals'))
      .then(res => { if (res?.data?.sent) setD(res.data); else setError(true) })
      .catch(() => setError(true))
  }, [])
  useEffect(() => { load() }, [load])

  const act = async (id, action) => {
    setMsg(null)
    try {
      await api.post(`/api/pac/referrals/${id}/${action}`, {})
      setMsg({ ok: true, text: t(`pac.ref.done_${action}`) })
      if (action === 'accept') onMissionsChanged?.()
    } catch (e) {
      setMsg({ ok: false, text: t(errKey(e), { defaultValue: t('pac.ref.err_generic') }) })
    }
    load()
  }

  if (error) return <div style={{ color: '#888' }}>{t('pac.dash.error')}</div>
  if (!d) return <div style={{ color: '#666' }}>{t('pac.dash.loading')}</div>

  return (
    <div data-testid="pac-referrals">
      <div style={{ color: '#888', fontSize: '0.8rem', marginBottom: '1rem' }}>
        {t('pac.ref.intro', { pct: Math.round(d.rate * 100), hours: d.expiry_hours })}
      </div>
      {msg && <div role="status" style={{ color: msg.ok ? '#2ecc71' : '#ff6b6b', fontSize: '0.85rem', marginBottom: '1rem' }}>{msg.text}</div>}
      <div style={S.section}>
        <h3 style={S.h}>{t('pac.ref.received')}</h3>
        {d.received.length === 0 ? <div style={{ color: '#666', fontSize: '0.85rem' }}>{t('pac.ref.none')}</div>
          : d.received.map(r => <RefRow key={r.id} r={r} side="received" t={t} act={act} />)}
      </div>
      <div style={S.section}>
        <h3 style={S.h}>{t('pac.ref.sent')}</h3>
        {d.sent.length === 0 ? <div style={{ color: '#666', fontSize: '0.85rem' }}>{t('pac.ref.none')}</div>
          : d.sent.map(r => <RefRow key={r.id} r={r} side="sent" t={t} act={act} />)}
      </div>
    </div>
  )
}
