/**
 * AdminPacNetwork — the whole PAC network seen from above (GET /api/admin/pac-network)
 * and the 360° view of one agent (GET /api/admin/pac/:id/overview).
 *
 * Every top-level agent (no active supervisor) is shown with their organisation, using
 * the same tree and counters as the agent's own portal, so admin and agent read the
 * same numbers.
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import api from '../lib/api'
import { fmtUsd } from '../lib/money'
import PACDashboardCounters, { Counter } from './PACDashboardCounters'
import PACNetworkTree from './PACNetworkTree'

const S = {
  section: { background: '#161616', border: '1px solid #222', borderRadius: '12px', padding: '1.25rem 1.5rem', marginBottom: '1.25rem' },
  h: { color: '#C9A84C', fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', margin: '0 0 1rem' },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.75rem' },
  btn: { padding: '0.3rem 0.8rem', background: '#1f1f1f', border: '1px solid #2e2e2e', borderRadius: '6px', color: '#C9A84C', cursor: 'pointer', fontSize: '0.72rem' },
}

const fmtCrit = (c) => (c.format === 'percent'
  ? `${Math.round((Number(c.value) || 0) * 100)} % / ${Math.round(c.target * 100)} %`
  : `${c.value ?? 0} / ${c.target}`)

/** One agent: identity, upgrade checklist, the agent's own counters and tree. */
export function AdminPacAgent ({ pacId, onClose }) {
  const { t } = useTranslation()
  const [d, setD] = useState(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    Promise.resolve().then(() => api.get(`/api/admin/pac/${pacId}/overview`))
      .then(res => { if (res?.data?.agent) setD(res.data); else setError(true) })
      .catch(() => setError(true))
  }, [pacId])

  return (
    <div data-testid="admin-pac-agent" style={{ ...S.section, borderColor: '#3a3220' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
        <h3 style={{ ...S.h, margin: 0 }}>{t('admin.net.agent_title')}{d ? ` — ${d.agent.name}` : ''}</h3>
        {onClose && <button style={S.btn} onClick={onClose}>{t('admin.net.close')}</button>}
      </div>
      {error && <div style={{ color: '#888' }}>{t('pac.dash.error')}</div>}
      {!d && !error && <div style={{ color: '#666' }}>{t('pac.dash.loading')}</div>}
      {d && (
        <>
          <div style={S.grid}>
            <Counter value={d.agent.tier} label={d.agent.email} accent="#C9A84C" />
            <Counter value={t(`pac.dash.kyc_${d.agent.kyc_status}`, { defaultValue: d.agent.kyc_status })} label={t('pac.dash.kyc')}
              accent={d.agent.kyc_status === 'approved' ? '#2ecc71' : '#f39c12'} />
            <Counter value={d.agent.two_factor ? t('admin.net.on') : t('admin.net.off')} label={t('admin.net.two_factor')}
              accent={d.agent.two_factor ? '#2ecc71' : '#ff6b6b'} testId="admin-pac-2fa" />
            {d.upgrade?.target_tier && (
              <Counter value={`${d.upgrade.met} / ${d.upgrade.total}`} label={t('admin.net.upgrade_to', { tier: d.upgrade.target_tier })}
                accent={d.upgrade.eligible ? '#2ecc71' : undefined} testId="admin-pac-upgrade" />
            )}
          </div>

          {d.upgrade?.criteria && (
            <div style={{ marginTop: '1rem' }}>
              <h4 style={S.h}>{t('admin.net.checklist', { tier: d.upgrade.target_tier })}</h4>
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '0.35rem' }}>
                {d.upgrade.criteria.map(c => (
                  <li key={c.key} data-testid={`admin-crit-${c.key}`} style={{ color: c.met ? '#2ecc71' : '#ccc', fontSize: '0.82rem' }}>
                    {c.met ? '✓' : '○'} {t(`pac.dash.crit_${c.key}`, { defaultValue: c.label })} — {fmtCrit(c)}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div style={{ marginTop: '1.25rem' }}>
            {d.dashboard && <PACDashboardCounters data={d.dashboard} />}
            <PACNetworkTree data={d.network} asAdmin />
          </div>
        </>
      )}
    </div>
  )
}

export default function AdminPacNetwork () {
  const { t } = useTranslation()
  const [n, setN] = useState(null)
  const [error, setError] = useState(false)
  const [agentId, setAgentId] = useState(null)

  useEffect(() => {
    Promise.resolve().then(() => api.get('/api/admin/pac-network'))
      .then(res => { if (res?.data?.networks) setN(res.data); else setError(true) })
      .catch(() => setError(true))
  }, [])

  if (error) return <div style={{ color: '#888' }}>{t('pac.dash.error')}</div>
  if (!n) return <div style={{ color: '#666' }}>{t('pac.dash.loading')}</div>

  return (
    <div data-testid="admin-pac-network">
      <div style={S.section}>
        <h3 style={S.h}>{t('admin.net.title')}</h3>
        <div style={S.grid}>
          <Counter value={n.totals.agents} label={t('admin.net.agents')} testId="admin-net-agents" />
          <Counter value={n.totals.top_level} label={t('admin.net.top_level')} />
          <Counter value={n.totals.unattached_s1} label={t('admin.net.unattached_s1')} accent={n.totals.unattached_s1 ? '#f39c12' : undefined} />
          <Counter value={fmtUsd(n.totals.ca_month_cents)} label={t('admin.net.ca_month')} />
          <Counter value={fmtUsd(n.totals.ca_total_cents)} label={t('admin.net.ca_total')} />
          <Counter value={fmtUsd(n.totals.bonus_month_est_cents)} label={t('admin.net.bonus_month')} accent="#C9A84C" />
        </div>
        <div style={{ color: '#666', fontSize: '0.72rem', marginTop: '0.75rem' }}>{t('pac.dash.bonus_note')}</div>
      </div>

      {agentId && <AdminPacAgent pacId={agentId} onClose={() => setAgentId(null)} />}

      {n.networks.map(net => (
        <div key={net.me.id} style={S.section} data-testid="admin-net-root">
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}>
            <span style={{ color: '#888', fontSize: '0.78rem' }}>
              {t('admin.net.root_summary', { members: net.totals.members, ca: fmtUsd(net.totals.group_ca_month_cents), bonus: fmtUsd(net.bonus.total_month_est_cents) })}
            </span>
            <button style={S.btn} onClick={() => setAgentId(net.me.id)}>{t('admin.net.open_agent')}</button>
          </div>
          <PACNetworkTree data={net} compact asAdmin />
        </div>
      ))}
      {n.networks.length === 0 && <div style={{ color: '#888' }}>{t('admin.net.empty')}</div>}
    </div>
  )
}
