/**
 * PACDashboardCounters — the PAC agent's situation at a glance (GET /api/pac/dashboard).
 *
 * Sections: activity, earnings, quality, progress to the next tier, position (rank,
 * manager, KYC, membership) and, for S2/S3, a summary of the organisation.
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import api from '../lib/api'
import { fmtUsd } from '../lib/money'

const fmtScore = (v) => (v ? Number(v).toFixed(1) : '—')
const fmtPct = (v) => `${Math.round((Number(v) || 0) * 100)} %`

const TIER_COLOR = { S1: '#CD7F32', S2: '#C0C0C0', S3: '#C9A84C' }

const S = {
  section: { background: '#161616', border: '1px solid #222', borderRadius: '12px', padding: '1.25rem 1.5rem', marginBottom: '1.25rem' },
  h: { color: '#C9A84C', fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', margin: '0 0 1rem' },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.75rem' },
  card: { background: '#1d1d1d', border: '1px solid #2a2a2a', borderRadius: '10px', padding: '0.9rem 1rem' },
  value: { color: '#fff', fontSize: '1.35rem', fontWeight: 800, lineHeight: 1.2 },
  label: { color: '#777', fontSize: '0.72rem', marginTop: '0.3rem' },
  note: { color: '#666', fontSize: '0.72rem', marginTop: '0.75rem' },
}

export function Counter ({ value, label, accent, testId }) {
  return (
    <div style={S.card} data-testid={testId}>
      <div style={{ ...S.value, color: accent || S.value.color }}>{value}</div>
      <div style={S.label}>{label}</div>
    </div>
  )
}

const criterionValue = (c) => {
  if (c.format === 'percent') return `${fmtPct(c.value)} / ${fmtPct(c.target)}`
  return `${c.value ?? 0} / ${c.target}`
}

// `data`: counters already loaded (admin 360° view, GET /api/admin/pac/:id/overview);
// without it the component loads the signed-in agent's own dashboard.
export default function PACDashboardCounters ({ data = null } = {}) {
  const { t } = useTranslation()
  const [d, setD] = useState(data)
  const [error, setError] = useState(false)

  useEffect(() => {
    if (data) return
    Promise.resolve().then(() => api.get('/api/pac/dashboard'))
      .then(res => { if (res?.data?.profile) setD(res.data); else setError(true) })
      .catch(() => setError(true))
  }, [data])

  if (error) return <div style={{ color: '#888' }} data-testid="pac-dash-error">{t('pac.dash.error')}</div>
  if (!d) return <div style={{ color: '#666' }}>{t('pac.dash.loading')}</div>

  const { profile, activity, earnings, quality, progression, position, network } = d
  const tierColor = TIER_COLOR[profile.tier] || '#C9A84C'

  return (
    <div data-testid="pac-dashboard">
      {/* Position */}
      <div style={S.section}>
        <h3 style={S.h}>{t('pac.dash.position')}</h3>
        <div style={S.grid}>
          <Counter value={profile.tier_name} label={t('pac.dash.tier_commission', { pct: profile.commission_pct })} accent={tierColor} testId="pac-dash-tier" />
          <Counter value={`#${position.rank}`} label={t('pac.dash.rank', { of: position.of, tier: position.tier })} testId="pac-dash-rank" />
          <Counter value={profile.upline ? profile.upline.name : '—'} label={profile.upline ? t('pac.dash.upline', { tier: profile.upline.tier }) : t('pac.dash.no_upline')} />
          {(profile.upline_chain || []).slice(1).map(u => (
            <Counter key={`up-${u.tier}`} value={u.name} label={t('pac.dash.org_head', { tier: u.tier })} />
          ))}
          <Counter value={t(`pac.dash.kyc_${profile.kyc_status}`, { defaultValue: profile.kyc_status })} label={t('pac.dash.kyc')}
            accent={profile.kyc_status === 'approved' ? '#2ecc71' : '#f39c12'} />
        </div>
      </div>

      {/* Organisation contacts: upline only (the downline is in the tree) */}
      {profile.upline_chain?.some(u => u.email) && (
        <div style={S.section} data-testid="pac-dash-contacts">
          <h3 style={S.h}>{t('pac.dash.contacts')}</h3>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '0.4rem' }}>
            {profile.upline_chain.filter(u => u.email).map(u => (
              <li key={`c-${u.tier}`} style={{ color: '#ccc', fontSize: '0.85rem' }}>
                <strong>{u.name}</strong> ({u.tier}) — <a href={`mailto:${u.email}`} style={{ color: '#C9A84C' }}>{u.email}</a>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Activity */}
      <div style={S.section}>
        <h3 style={S.h}>{t('pac.dash.activity')}</h3>
        <div style={S.grid}>
          <Counter value={activity.completed_total} label={t('pac.dash.completed_total')} testId="pac-dash-completed" />
          <Counter value={activity.completed_month} label={t('pac.dash.completed_month')} />
          <Counter value={activity.in_progress} label={t('pac.dash.in_progress')} />
          <Counter value={activity.awaiting_payment} label={t('pac.dash.awaiting_payment')} />
          <Counter value={activity.available_missions} label={t('pac.dash.available')} accent="#C9A84C" />
        </div>
      </div>

      {/* Earnings */}
      <div style={S.section}>
        <h3 style={S.h}>{t('pac.dash.earnings')}</h3>
        <div style={S.grid}>
          <Counter value={fmtUsd(earnings.total_cents)} label={t('pac.dash.earned_total')} accent="#2ecc71" testId="pac-dash-earned" />
          <Counter value={fmtUsd(earnings.month_cents)} label={t('pac.dash.earned_month')} />
          {earnings.referral && (
            <Counter value={fmtUsd(earnings.referral.total_cents)} label={t('pac.dash.referral_earned', { n: earnings.referral.referred_missions })}
              accent="#C9A84C" testId="pac-dash-referral" />
          )}
          <Counter value={fmtUsd(earnings.last_month_cents)} label={t('pac.dash.earned_last_month')} />
          <Counter value={fmtUsd(earnings.pending_cents)} label={t('pac.dash.pending')} accent="#f39c12" />
          <Counter value={fmtUsd(earnings.ca_total_cents)} label={t('pac.dash.ca_total')} />
          <Counter value={fmtUsd(earnings.avg_per_mission_cents)} label={t('pac.dash.avg_per_mission')} />
        </div>
      </div>

      {/* Quality */}
      <div style={S.section}>
        <h3 style={S.h}>{t('pac.dash.quality')}</h3>
        <div style={S.grid}>
          <Counter value={`${fmtScore(quality.admin_score)} / 5`} label={t('pac.dash.admin_score')} testId="pac-dash-admin-score" />
          <Counter value={`${fmtScore(quality.client_score)} / 5`} label={t('pac.dash.client_score')} />
          <Counter value={fmtPct(quality.on_time_rate)} label={t('pac.dash.on_time')} />
          <Counter value={quality.double_rejections} label={t('pac.dash.rejections')} accent={quality.double_rejections > 0 ? '#ff6b6b' : undefined} />
          {quality.supervision_score != null && <Counter value={`${fmtScore(quality.supervision_score)} / 5`} label={t('pac.dash.supervision_score')} />}
        </div>
      </div>

      {/* Progress to next tier */}
      <div style={S.section}>
        <h3 style={S.h}>{t('pac.dash.progress')}</h3>
        {progression.target_tier ? (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', color: '#ccc', fontSize: '0.85rem', marginBottom: '0.5rem' }}>
              <span>{t('pac.dash.progress_to', { tier: progression.target_tier })}</span>
              <strong data-testid="pac-dash-progress-pct" style={{ color: '#C9A84C' }}>{progression.progress_pct} %</strong>
            </div>
            <div role="progressbar" aria-valuenow={progression.progress_pct} aria-valuemin={0} aria-valuemax={100}
              style={{ height: '10px', background: '#222', borderRadius: '6px', overflow: 'hidden' }}>
              <div style={{ width: `${progression.progress_pct}%`, height: '100%', background: 'linear-gradient(90deg,#9A7B2E,#C9A84C)' }} />
            </div>
            <div style={S.note}>{t('pac.dash.criteria_met', { met: progression.criteria_met, total: progression.criteria_total })}</div>
            {progression.next_criteria.length > 0 && (
              <ul style={{ margin: '0.75rem 0 0', paddingLeft: '1.1rem', color: '#aaa', fontSize: '0.82rem', lineHeight: 1.8 }}>
                {progression.next_criteria.map(c => (
                  <li key={c.key}>{t(`pac.dash.crit_${c.key}`, { defaultValue: c.key })} — {criterionValue(c)}</li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <div style={{ color: '#ccc', fontSize: '0.85rem' }}>{t('pac.dash.top_tier')}</div>
        )}
      </div>

      {/* Organisation summary (S2 / S3) */}
      {network && (
        <div style={S.section} data-testid="pac-dash-network">
          <h3 style={S.h}>{t('pac.dash.network')}</h3>
          <div style={S.grid}>
            <Counter value={network.members} label={t('pac.dash.members')} />
            <Counter value={`${network.direct} / ${network.capacity}`} label={t('pac.dash.direct_capacity')} />
            <Counter value={fmtUsd(network.org_ca_month_cents)} label={t('pac.dash.org_ca_month')} />
            <Counter value={fmtUsd(network.group_ca_month_cents)} label={t('pac.dash.group_ca_month')} />
            <Counter value={fmtUsd(network.bonus_month_est_cents)} label={t('pac.dash.bonus_est')} accent="#2ecc71" />
            <Counter value={fmtUsd(network.bonus_paid_total_cents)} label={t('pac.dash.bonus_paid')} />
          </div>
          <div style={S.note}>
            {t('pac.dash.bonus_note')}
            {network.direct < network.min_active_for_bonus && <> {t('pac.dash.min_active', { n: network.min_active_for_bonus })}</>}
            {network.pending_requests > 0 && <> {t('pac.dash.pending_requests', { n: network.pending_requests })}</>}
          </div>
        </div>
      )}
    </div>
  )
}
