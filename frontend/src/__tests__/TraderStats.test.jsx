import { render, screen } from '@testing-library/react'
import { vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k) => k }) }))

import TraderStats from '../components/TraderStats'

const FULL = {
  watched_total: 6, certified: 3, watched_certified: 3, expiring_soon: 1, expiring_days: 30,
  expired: 2, uncertified: 1, by_level: { 1: 1, 2: 1, 3: 1 }, high_risk: 1, avg_trust: 53, added_30d: 5,
}

describe('TraderStats', () => {
  test('shows the partition and the quality row', () => {
    render(<TraderStats stats={FULL} />)
    const v = (id) => screen.getByTestId(id).textContent
    expect(v('ts-watched')).toContain('6')
    expect(v('ts-certified')).toContain('3')
    expect(v('ts-expired')).toContain('2')
    expect(v('ts-uncertified')).toContain('1')
    expect(v('ts-expiring')).toContain('1')
    expect(v('ts-trust')).toContain('53')
    expect(v('ts-risk')).toContain('1')
    expect(v('ts-levels')).toContain('1 · 1 · 1')
    expect(v('ts-added')).toContain('5')
  })

  test('older API answer: legacy fields only, new tiles hidden', () => {
    render(<TraderStats stats={{ watched_total: 3, watched_certified: 2, expiring_soon: 1, uncertified: 1 }} />)
    expect(screen.getByTestId('ts-certified').textContent).toContain('2')
    expect(screen.queryByTestId('ts-expired')).toBeNull()
    expect(screen.queryByTestId('ts-trust')).toBeNull()
  })

  test('no trust score yet → dash', () => {
    render(<TraderStats stats={{ ...FULL, avg_trust: null }} />)
    expect(screen.getByTestId('ts-trust').textContent).toContain('—')
  })

  test('nothing before stats load', () => {
    const { container } = render(<TraderStats stats={null} />)
    expect(container.textContent).toBe('')
  })
})
