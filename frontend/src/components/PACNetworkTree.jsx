/**
 * PACNetworkTree — the PAC agent's organisation as a family tree (GET /api/pac/network).
 *
 * The agent is the root; below are the direct members (level 1) and their members
 * (level 2). Each member shows this month's and all-time figures, and the bonus the
 * agent earns from them (estimate, before the task-completion multiplier).
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import api from '../lib/api'
import { Counter } from './PACDashboardCounters'
import { fmtUsd } from '../lib/money'

const TIER_COLOR = { S1: '#CD7F32', S2: '#C0C0C0', S3: '#C9A84C' }

const box = { background: '#161616', border: '1px solid #222', borderRadius: '12px', padding: '1.25rem 1.5rem', marginBottom: '1.25rem' }
const h = { color: '#C9A84C', fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', margin: '0 0 1rem' }
const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.75rem' }

function Badge ({ tier }) {
  const c = TIER_COLOR[tier] || '#888'
  return <span style={{ color: c, border: `1px solid ${c}66`, background: `${c}14`, borderRadius: '999px', padding: '0.1rem 0.55rem', fontSize: '0.7rem', fontWeight: 700 }}>{tier}</span>
}

function Stat ({ value, label }) {
  return (
    <div style={{ minWidth: '92px' }}>
      <div style={{ color: '#eee', fontWeight: 700, fontSize: '0.9rem' }}>{value}</div>
      <div style={{ color: '#666', fontSize: '0.68rem' }}>{label}</div>
    </div>
  )
}

function MemberNode ({ node, t, asAdmin = false }) {
  const [open, setOpen] = useState(true)
  const hasChildren = node.children?.length > 0
  return (
    <li style={{ listStyle: 'none', position: 'relative', paddingLeft: '1.25rem', marginTop: '0.6rem' }} data-testid="pac-net-node">
      {/* connector */}
      <span aria-hidden style={{ position: 'absolute', left: 0, top: '1.2rem', width: '1rem', borderTop: '1px solid #333' }} />
      <div style={{ background: '#1d1d1d', border: `1px solid ${TIER_COLOR[node.tier] || '#2a2a2a'}44`, borderRadius: '10px', padding: '0.75rem 1rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', marginBottom: '0.6rem' }}>
          <Badge tier={node.tier} />
          <strong style={{ color: '#fff', fontSize: '0.9rem' }}>{node.name}</strong>
          {node.location && <span style={{ color: '#666', fontSize: '0.75rem' }}>📍 {node.location}</span>}
          {node.email && (
            <a href={`mailto:${node.email}`} data-testid="pac-net-email" style={{ color: '#C9A84C', fontSize: '0.75rem', textDecoration: 'none' }}>✉ {node.email}</a>
          )}
          <span style={{ color: '#555', fontSize: '0.7rem' }}>{t(node.depth === 1 ? 'pac.net.level_1' : 'pac.net.level_2')}</span>
          {hasChildren && (
            <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
              style={{ marginLeft: 'auto', background: 'transparent', border: '1px solid #333', color: '#aaa', borderRadius: '6px', padding: '0.2rem 0.6rem', fontSize: '0.72rem', cursor: 'pointer' }}>
              {open ? t('pac.net.collapse') : t('pac.net.expand', { n: node.children.length })}
            </button>
          )}
        </div>
        <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap' }}>
          <Stat value={node.missions_month} label={t('pac.net.missions_month')} />
          <Stat value={node.missions_total} label={t('pac.net.missions_total')} />
          <Stat value={fmtUsd(node.ca_month_cents)} label={t('pac.net.ca_month')} />
          <Stat value={fmtUsd(node.ca_total_cents)} label={t('pac.net.ca_total')} />
          <Stat value={fmtUsd(node.my_bonus_month_est_cents)} label={t(asAdmin ? 'pac.net.upline_bonus' : 'pac.net.my_bonus')} />
        </div>
      </div>
      {hasChildren && open && (
        <ul style={{ margin: 0, paddingLeft: '1rem', borderLeft: '1px solid #333' }}>
          {node.children.map(c => <MemberNode key={c.id} node={c} t={t} asAdmin={asAdmin} />)}
        </ul>
      )}
    </li>
  )
}

// `data`: a network already loaded (admin views); `compact`: the tree only, without the
// summary counters; `asAdmin`: the root is the agent being viewed, not "me".
export default function PACNetworkTree ({ data = null, compact = false, asAdmin = false } = {}) {
  const { t } = useTranslation()
  const [n, setN] = useState(data)
  const [error, setError] = useState(false)

  useEffect(() => {
    if (data) return
    Promise.resolve().then(() => api.get('/api/pac/network'))
      .then(res => { if (res?.data?.tree) setN(res.data); else setError(true) })
      .catch(() => setError(true))
  }, [data])

  if (error) return <div style={{ color: '#888' }}>{t('pac.dash.error')}</div>
  if (!n) return <div style={{ color: '#666' }}>{t('pac.dash.loading')}</div>

  return (
    <div data-testid="pac-network">
      {!compact && <div style={box}>
        <h3 style={h}>{t('pac.net.title')}</h3>
        <p style={{ color: '#888', fontSize: '0.82rem', margin: '0 0 1rem' }}>{t('pac.net.subtitle')}</p>
        <div style={grid}>
          <Counter value={fmtUsd(n.me.ca_month_cents)} label={t('pac.net.own_ca_month')} />
          <Counter value={fmtUsd(n.totals.org_ca_month_cents)} label={t('pac.dash.org_ca_month')} />
          <Counter value={fmtUsd(n.totals.group_ca_month_cents)} label={t('pac.dash.group_ca_month')} testId="pac-net-group-ca" />
          <Counter value={fmtUsd(n.totals.group_ca_total_cents)} label={t('pac.net.group_ca_total')} />
          <Counter value={fmtUsd(n.me.commission_month_cents)} label={t('pac.net.own_commission_month')} accent="#2ecc71" />
          <Counter value={fmtUsd(n.bonus.l1_month_est_cents)} label={t('pac.net.bonus_l1', { pct: Math.round(n.bonus.l1_rate * 100) })} />
          {n.tier === 'S3' && <Counter value={fmtUsd(n.bonus.l2_month_est_cents)} label={t('pac.net.bonus_l2', { pct: Math.round(n.bonus.l2_rate * 100) })} />}
          <Counter value={fmtUsd(n.me.commission_month_cents + n.bonus.total_month_est_cents)} label={t('pac.net.total_income_month')} accent="#2ecc71" testId="pac-net-total-income" />
        </div>
        <div style={{ color: '#666', fontSize: '0.72rem', marginTop: '0.75rem' }}>{t('pac.dash.bonus_note')}</div>
      </div>}

      <div style={box}>
        {!compact && <h3 style={h}>{t('pac.net.tree')}</h3>}
        {/* root = the agent */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
          <Badge tier={n.me.tier} />
          <strong style={{ color: '#C9A84C' }}>{n.me.name}</strong>
          {!asAdmin && <span style={{ color: '#666', fontSize: '0.75rem' }}>({t('pac.net.me')})</span>}
          {asAdmin && <span style={{ color: '#888', fontSize: '0.75rem' }}>{fmtUsd(n.me.ca_month_cents)} · {t('pac.net.missions_short', { n: n.me.missions_month })}</span>}
          {n.can_supervise && <span style={{ color: '#666', fontSize: '0.75rem' }}>· {t('pac.net.direct_of', { n: n.totals.direct, max: n.capacity })}</span>}
        </div>
        {!n.can_supervise && !asAdmin && <p style={{ color: '#888', fontSize: '0.82rem' }} data-testid="pac-net-locked">{t('pac.net.s1_locked')}</p>}
        {n.can_supervise && n.tree.length === 0 && <p style={{ color: '#888', fontSize: '0.82rem' }}>{t('pac.net.empty')}</p>}
        {n.tree.length > 0 && (
          <ul style={{ margin: '0.25rem 0 0', paddingLeft: '0.75rem', borderLeft: '1px solid #333' }}>
            {n.tree.map(node => <MemberNode key={node.id} node={node} t={t} asAdmin={asAdmin} />)}
          </ul>
        )}
      </div>
    </div>
  )
}
