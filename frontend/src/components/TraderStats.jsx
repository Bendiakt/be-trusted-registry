/**
 * TraderStats — KPI tiles of the Trader Portal (GET /api/trader/stats).
 *
 * First row: the watchlist split into certified / expired / uncertified (they add
 * up to the total) and the certified ones expiring soon. Second row: quality of the
 * watched suppliers — average trust score, high-risk count, certified by level and
 * companies added in the last 30 days. Fields missing from an older API answer
 * simply hide their tile.
 */
import { useTranslation } from 'react-i18next'

const S = {
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: '0.75rem', marginBottom: '0.75rem' },
  stat: { background: '#1a1a1a', border: '1px solid #2a2a2a', borderRadius: '10px', padding: '1rem 1.25rem', display: 'flex', flexDirection: 'column', gap: '0.25rem' },
  value: { fontSize: '1.5rem', fontWeight: 800 },
  label: { color: '#777', fontSize: '0.75rem' },
}

function Tile ({ value, label, color, testId }) {
  return (
    <div style={S.stat} data-testid={testId}>
      <div style={{ ...S.value, color: color || '#eee' }}>{value}</div>
      <div style={S.label}>{label}</div>
    </div>
  )
}

const has = (v) => v !== undefined

export default function TraderStats ({ stats }) {
  const { t } = useTranslation()
  if (!stats) return null
  const certified = stats.certified ?? stats.watched_certified ?? 0
  const lv = stats.by_level
  return (
    <div data-testid="trader-stats" style={{ marginBottom: '1.75rem' }}>
      <div style={S.grid}>
        <Tile testId="ts-watched" value={stats.watched_total ?? 0} label={t('trader.stat_watched')} color="#C9A84C" />
        <Tile testId="ts-certified" value={certified} label={t('trader.stat_certified')} color="#2ecc71" />
        <Tile testId="ts-expiring" value={stats.expiring_soon ?? 0} label={t('trader.stat_expiring')} color={stats.expiring_soon > 0 ? '#f39c12' : undefined} />
        {has(stats.expired) && <Tile testId="ts-expired" value={stats.expired} label={t('trader.stat_expired')} color={stats.expired > 0 ? '#e74c3c' : undefined} />}
        <Tile testId="ts-uncertified" value={stats.uncertified ?? 0} label={t('trader.stat_uncertified')} color="#888" />
      </div>
      {(has(stats.avg_trust) || has(stats.high_risk) || lv || has(stats.added_30d)) && (
        <div style={S.grid}>
          {has(stats.avg_trust) && <Tile testId="ts-trust" value={stats.avg_trust ?? '—'} label={t('trader.stat_avg_trust')} />}
          {has(stats.high_risk) && <Tile testId="ts-risk" value={stats.high_risk} label={t('trader.stat_high_risk')} color={stats.high_risk > 0 ? '#e74c3c' : undefined} />}
          {lv && <Tile testId="ts-levels" value={`${lv[1] ?? 0} · ${lv[2] ?? 0} · ${lv[3] ?? 0}`} label={t('trader.stat_by_level')} />}
          {has(stats.added_30d) && <Tile testId="ts-added" value={stats.added_30d} label={t('trader.stat_added_30d')} />}
        </div>
      )}
    </div>
  )
}
