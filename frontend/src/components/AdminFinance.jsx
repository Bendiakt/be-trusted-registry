/**
 * AdminFinance — the money of MyDD in one place (GET /api/admin/finance, /api/admin/payments).
 *
 * Revenue by product (certifications, trader portal, PAC memberships, mission fees),
 * mission economics (fees by level from the grid, PAC commissions, net B&E revenue),
 * supervision bonuses, active subscriptions, certifications, and the list of payments.
 */
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import api from '../lib/api'
import { fmtUsd } from '../lib/money'
import { Counter } from './PACDashboardCounters'

const PRODUCTS = ['certification', 'trader', 'pac_membership', 'mission_fee', 'live_test', 'other']

const S = {
  section: { background: '#161616', border: '1px solid #222', borderRadius: '12px', padding: '1.25rem 1.5rem', marginBottom: '1.25rem' },
  h: { color: '#C9A84C', fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', margin: '0 0 1rem' },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.75rem' },
  note: { color: '#666', fontSize: '0.72rem', marginTop: '0.75rem' },
  th: { color: '#555', fontSize: '0.7rem', fontWeight: 700, textTransform: 'uppercase', padding: '0.5rem 0.6rem', textAlign: 'left', borderBottom: '1px solid #222' },
  td: { padding: '0.5rem 0.6rem', fontSize: '0.8rem', color: '#ccc', borderBottom: '1px solid #1a1a1a' },
  sel: { padding: '0.45rem 0.7rem', background: '#1f1f1f', border: '1px solid #2e2e2e', borderRadius: '6px', color: '#fff', fontSize: '0.8rem' },
  btn: { padding: '0.35rem 0.8rem', background: '#1f1f1f', border: '1px solid #2e2e2e', borderRadius: '6px', color: '#ccc', cursor: 'pointer', fontSize: '0.75rem' },
}

export default function AdminFinance () {
  const { t } = useTranslation()
  const [f, setF] = useState(null)
  const [error, setError] = useState(false)
  const [filter, setFilter] = useState({ product: '', status: '' })
  const [page, setPage] = useState(1)
  const [pay, setPay] = useState(null)
  const [refs, setRefs] = useState(null)

  useEffect(() => {
    Promise.resolve().then(() => api.get('/api/admin/finance'))
      .then(res => { if (res?.data?.revenue) setF(res.data); else setError(true) })
      .catch(() => setError(true))
  }, [])

  const loadPayments = useCallback(() => {
    const qs = new URLSearchParams({ page: String(page) })
    if (filter.product) qs.set('product', filter.product)
    if (filter.status) qs.set('status', filter.status)
    Promise.resolve().then(() => api.get(`/api/admin/payments?${qs}`))
      .then(res => setPay(res?.data || { payments: [], total: 0, limit: 50 }))
      .catch(() => setPay({ payments: [], total: 0, limit: 50 }))
  }, [filter, page])

  useEffect(() => { loadPayments() }, [loadPayments])

  useEffect(() => {
    Promise.resolve().then(() => api.get('/api/admin/mission-referrals'))
      .then(res => setRefs(res?.data?.referrals ? res.data : null))
      .catch(() => setRefs(null))
  }, [])

  if (error) return <div style={{ color: '#888' }} data-testid="admin-fin-error">{t('admin.fin.error')}</div>
  if (!f) return <div style={{ color: '#666' }}>{t('pac.dash.loading')}</div>

  const { revenue, missions, bonuses, subscriptions, certifications } = f
  const pages = pay ? Math.max(1, Math.ceil(pay.total / (pay.limit || 50))) : 1

  return (
    <div data-testid="admin-finance">
      <div style={S.section}>
        <h3 style={S.h}>{t('admin.fin.revenue')}</h3>
        <div style={S.grid}>
          <Counter value={fmtUsd(revenue.total_cents)} label={t('admin.fin.total')} accent="#2ecc71" testId="admin-fin-total" />
          <Counter value={fmtUsd(revenue.month_cents)} label={t('admin.fin.month')} />
          <Counter value={fmtUsd(revenue.last_30d_cents)} label={t('admin.fin.last_30d')} />
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '1rem' }}>
          <thead><tr>
            {[t('admin.fin.product'), t('admin.fin.count'), t('admin.fin.month'), t('admin.fin.total')].map(h => <th key={h} style={S.th}>{h}</th>)}
          </tr></thead>
          <tbody>
            {PRODUCTS.filter(p => revenue.by_product[p]?.count > 0 || ['certification', 'trader', 'pac_membership', 'mission_fee'].includes(p)).map(p => (
              <tr key={p} data-testid={`admin-fin-row-${p}`}>
                <td style={S.td}>{t(`admin.fin.p_${p}`)}</td>
                <td style={S.td}>{revenue.by_product[p].count}</td>
                <td style={S.td}>{fmtUsd(revenue.by_product[p].month_cents)}</td>
                <td style={S.td}>{fmtUsd(revenue.by_product[p].total_cents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div style={S.note}>{t('admin.fin.live_test_note')}</div>
      </div>

      <div style={S.section}>
        <h3 style={S.h}>{t('admin.fin.missions')}</h3>
        <div style={S.grid}>
          <Counter value={fmtUsd(missions.fees_cents)} label={t('admin.fin.mission_fees')} />
          <Counter value={`−${fmtUsd(missions.commissions_cents)}`} label={t('admin.fin.commissions')} accent="#ff6b6b" />
          <Counter value={`−${fmtUsd(missions.referral_commissions_cents || 0)}`} label={t('admin.fin.referral_commissions')} accent="#ff6b6b" testId="admin-fin-referral" />
          <Counter value={fmtUsd(missions.net_be_cents)} label={t('admin.fin.net_be')} accent="#2ecc71" testId="admin-fin-net" />
          <Counter value={fmtUsd(missions.net_be_month_cents)} label={t('admin.fin.net_be_month')} />
          <Counter value={missions.awaiting_payment} label={t('admin.fin.awaiting_payment', { amount: fmtUsd(missions.awaiting_fees_cents) })} accent="#f39c12" />
          <Counter value={`${missions.available} / ${missions.in_progress}`} label={t('admin.fin.available_in_progress')} />
        </div>
        <div style={{ ...S.grid, marginTop: '0.75rem' }}>
          {[1, 2, 3].map(l => {
            const row = missions.by_level.find(r => r.level === l) || { count: 0, fees_cents: 0 }
            return <Counter key={l} value={`${row.count} · ${fmtUsd(row.fees_cents)}`} label={t('admin.fin.level_grid', { level: l, fee: missions.fee_grid_usd[l] })} />
          })}
        </div>
        <div style={S.note}>{t('admin.fin.missions_note')}</div>
      </div>

      <div style={S.section}>
        <h3 style={S.h}>{t('admin.fin.bonuses')}</h3>
        <div style={S.grid}>
          <Counter value={fmtUsd(bonuses.draft.cents)} label={t('admin.fin.bonus_draft', { n: bonuses.draft.count })} accent="#f39c12" />
          <Counter value={fmtUsd(bonuses.validated.cents)} label={t('admin.fin.bonus_validated', { n: bonuses.validated.count })} />
          <Counter value={fmtUsd(bonuses.paid.cents)} label={t('admin.fin.bonus_paid', { n: bonuses.paid.count })} accent="#2ecc71" />
        </div>
      </div>

      {refs && (
        <div style={S.section} data-testid="admin-fin-referrals">
          <h3 style={S.h}>{t('admin.fin.referrals', { pct: Math.round(refs.rate * 100) })}</h3>
          <div style={S.grid}>
            {['pending', 'accepted', 'declined', 'expired', 'cancelled'].map(st => (
              <Counter key={st} value={refs.counts[st]} label={t(`pac.ref.status_${st}`)} accent={st === 'pending' ? '#f39c12' : st === 'accepted' ? '#2ecc71' : undefined} />
            ))}
          </div>
          {refs.referrals.length > 0 && (
            <div style={{ overflowX: 'auto', marginTop: '1rem' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                <thead><tr style={{ color: '#666', textAlign: 'left' }}>
                  <th style={{ padding: '0.4rem' }}>#</th><th style={{ padding: '0.4rem' }}>{t('admin.fin.ref_from_to')}</th>
                  <th style={{ padding: '0.4rem' }}>{t('admin.fin.ref_mission')}</th><th style={{ padding: '0.4rem' }}>{t('admin.fin.ref_status')}</th>
                  <th style={{ padding: '0.4rem' }}>{t('admin.fin.ref_commission')}</th>
                </tr></thead>
                <tbody>
                  {refs.referrals.slice(0, 50).map(r => (
                    <tr key={r.id} style={{ borderTop: '1px solid #222', color: '#ccc' }}>
                      <td style={{ padding: '0.4rem' }}>{r.mission_id}</td>
                      <td style={{ padding: '0.4rem' }}>{r.referrer} → {r.referee}</td>
                      <td style={{ padding: '0.4rem' }}>{r.company_name || '—'}{r.location ? ` · ${r.location}` : ''}{r.fee_usd != null ? ` · $${r.fee_usd}` : ''}</td>
                      <td style={{ padding: '0.4rem' }}>{t(`pac.ref.status_${r.status}`)}</td>
                      <td style={{ padding: '0.4rem' }}>{r.referral_commission_cents != null ? fmtUsd(r.referral_commission_cents) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div style={S.section}>
        <h3 style={S.h}>{t('admin.fin.subscriptions')}</h3>
        <div style={S.grid}>
          <Counter value={subscriptions.trader_monthly} label={t('admin.fin.trader_monthly')} />
          <Counter value={subscriptions.trader_annual} label={t('admin.fin.trader_annual')} />
          <Counter value={subscriptions.trader_past_due} label={t('admin.fin.trader_past_due')} accent={subscriptions.trader_past_due ? '#ff6b6b' : undefined} />
          <Counter value={subscriptions.pac_s2} label={t('admin.fin.pac_members', { tier: 'S2', fee: subscriptions.pac_membership_fees_usd.S2 })} />
          <Counter value={subscriptions.pac_s3} label={t('admin.fin.pac_members', { tier: 'S3', fee: subscriptions.pac_membership_fees_usd.S3 })} />
        </div>
        <div style={{ ...S.grid, marginTop: '0.75rem' }}>
          {certifications.map(c => (
            <Counter key={c.level} value={c.active} label={t('admin.fin.cert_level', { level: c.level, expiring: c.expiring_30d, review: c.in_review })}
              accent={c.expiring_30d ? '#f39c12' : undefined} />
          ))}
        </div>
      </div>

      <div style={S.section}>
        <h3 style={S.h}>{t('admin.fin.payments')}</h3>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
          <select aria-label={t('admin.fin.product')} value={filter.product} style={S.sel}
            onChange={e => { setPage(1); setFilter(x => ({ ...x, product: e.target.value })) }}>
            <option value="">{t('admin.fin.all_products')}</option>
            {PRODUCTS.map(p => <option key={p} value={p}>{t(`admin.fin.p_${p}`)}</option>)}
          </select>
          <select aria-label={t('admin.ui.status')} value={filter.status} style={S.sel}
            onChange={e => { setPage(1); setFilter(x => ({ ...x, status: e.target.value })) }}>
            <option value="">{t('admin.fin.all_statuses')}</option>
            {['completed', 'pending', 'failed', 'refunded'].map(s => <option key={s} value={s}>{t(`admin.fin.s_${s}`)}</option>)}
          </select>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              {[t('admin.fin.date'), t('admin.fin.product'), t('admin.fin.plan'), t('admin.fin.amount'), t('admin.ui.status'), t('admin.fin.payer')].map(h => <th key={h} style={S.th}>{h}</th>)}
            </tr></thead>
            <tbody>
              {(pay?.payments || []).map(p => (
                <tr key={p.id} data-testid="admin-fin-payment">
                  <td style={S.td}>{p.created_at ? new Date(p.created_at).toLocaleDateString() : '—'}</td>
                  <td style={S.td}>{t(`admin.fin.p_${p.product}`)}</td>
                  <td style={S.td}>{p.plan_id || '—'}</td>
                  <td style={S.td}>{fmtUsd(p.amount_cents)}</td>
                  <td style={S.td}>{t(`admin.fin.s_${p.status}`, { defaultValue: p.status })}</td>
                  <td style={S.td}>{p.company_name || p.user_email || '—'}</td>
                </tr>
              ))}
              {pay && pay.payments.length === 0 && (
                <tr><td style={S.td} colSpan={6}>{t('admin.fin.no_payments')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {pages > 1 && (
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginTop: '0.75rem' }}>
            <button style={S.btn} disabled={page <= 1} onClick={() => setPage(p => p - 1)}>‹</button>
            <span style={{ color: '#888', fontSize: '0.8rem' }}>{page} / {pages}</span>
            <button style={S.btn} disabled={page >= pages} onClick={() => setPage(p => p + 1)}>›</button>
          </div>
        )}
      </div>
    </div>
  )
}
