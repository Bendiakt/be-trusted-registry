/**
 * CompanyCounters — the company's situation at a glance (GET /api/companies/me/counters).
 *
 * Certification countdown, latest trust score, document completeness, missions
 * (open, completed, awaiting payment and amount due), amounts paid and the number
 * of traders who watch the company. Each block can open the matching tab.
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import api from '../lib/api'
import { fmtUsd } from '../lib/money'
import { Counter } from './PACDashboardCounters'

const S = {
  section: { background: '#161616', border: '1px solid #222', borderRadius: '12px', padding: '1.25rem 1.5rem', marginTop: '1rem' },
  head: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', gap: '0.5rem' },
  h: { color: '#C9A84C', fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', margin: 0 },
  link: { background: 'none', border: 'none', color: '#888', fontSize: '0.75rem', cursor: 'pointer', textDecoration: 'underline', padding: 0 },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.75rem' },
}
const RISK_COLOR = { low: '#2ecc71', medium: '#f39c12', high: '#e74c3c', critical: '#e74c3c' }

function Section ({ title, action, onAction, children, testId }) {
  return (
    <div style={S.section} data-testid={testId}>
      <div style={S.head}>
        <h3 style={S.h}>{title}</h3>
        {onAction && <button type="button" style={S.link} onClick={onAction}>{action}</button>}
      </div>
      <div style={S.grid}>{children}</div>
    </div>
  )
}

export default function CompanyCounters ({ onOpenTab }) {
  const { t } = useTranslation()
  const [c, setC] = useState(undefined)

  useEffect(() => {
    let live = true
    api.get('/api/companies/me/counters')
      .then(res => { if (live) setC(res.data?.counters ?? null) })
      .catch(() => { if (live) setC(null) })
    return () => { live = false }
  }, [])

  if (c === undefined) return <div style={{ color: '#666', marginTop: '1rem' }}>{t('dashboard.counters.loading')}</div>
  if (!c) return null

  const cert = c.certification
  const days = cert?.days_left
  const certColor = days == null ? '#888' : days <= 0 ? '#e74c3c' : days <= 60 ? '#f39c12' : '#2ecc71'
  const open = onOpenTab ? (tab) => () => onOpenTab(tab) : () => undefined

  return (
    <div data-testid="company-counters">
      <Section title={t('dashboard.counters.standing')} testId="cc-standing">
        <Counter testId="cc-cert-days" accent={certColor}
          value={days == null ? '—' : days <= 0 ? t('dashboard.counters.expired') : t('dashboard.counters.days', { n: days })}
          label={cert ? t('dashboard.counters.cert_left', { level: cert.level }) : t('dashboard.counters.no_cert')} />
        <Counter testId="cc-trust" accent={RISK_COLOR[c.trust?.risk_level] || '#fff'}
          value={c.trust?.score != null ? Math.round(c.trust.score) : '—'}
          label={c.trust?.risk_level ? t('dashboard.counters.trust_risk', { risk: t(`dashboard.counters.risk_${c.trust.risk_level}`, { defaultValue: c.trust.risk_level }) }) : t('dashboard.counters.trust')} />
        <Counter testId="cc-watchers" value={c.watchers} label={t('dashboard.counters.watchers')} />
      </Section>

      <Section title={t('dashboard.counters.documents')} testId="cc-docs"
        action={t('dashboard.counters.open')} onAction={onOpenTab && open('documents')}>
        <Counter testId="cc-docs-approved" accent="#2ecc71" value={`${c.documents.approved} / ${c.documents.total}`} label={t('dashboard.counters.docs_approved')} />
        <Counter testId="cc-docs-pending" accent={c.documents.pending ? '#f39c12' : undefined} value={c.documents.pending} label={t('dashboard.counters.docs_pending')} />
        <Counter testId="cc-docs-rejected" accent={c.documents.rejected ? '#e74c3c' : undefined} value={c.documents.rejected} label={t('dashboard.counters.docs_rejected')} />
      </Section>

      <Section title={t('dashboard.counters.missions')} testId="cc-missions"
        action={t('dashboard.counters.open')} onAction={onOpenTab && open('missions')}>
        <Counter testId="cc-mis-open" value={c.missions.open} label={t('dashboard.counters.mis_open')} />
        <Counter testId="cc-mis-done" accent="#2ecc71" value={c.missions.completed} label={t('dashboard.counters.mis_completed')} />
        <Counter testId="cc-mis-due" accent={c.missions.awaiting_payment ? '#f39c12' : undefined}
          value={fmtUsd(c.missions.due_cents)} label={t('dashboard.counters.mis_due', { n: c.missions.awaiting_payment })} />
      </Section>

      <Section title={t('dashboard.counters.payments')} testId="cc-payments"
        action={t('dashboard.counters.open')} onAction={onOpenTab && open('billing')}>
        <Counter testId="cc-pay-total" value={fmtUsd(c.payments.total_cents)} label={t('dashboard.counters.pay_total', { n: c.payments.count })} />
        <Counter testId="cc-pay-missions" value={fmtUsd(c.missions.fees_paid_cents)} label={t('dashboard.counters.pay_missions')} />
      </Section>
    </div>
  )
}
