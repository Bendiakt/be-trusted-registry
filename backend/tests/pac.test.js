'use strict'
/**
 * pac.test.js — unit tests for PAC v3.0 bonus logic and supervision rules
 *
 * No database required. The `../db` module is stubbed via require.cache.
 *
 * Usage:
 *   node --test tests/pac.test.js
 */

const { test, describe } = require('node:test')
const assert = require('node:assert/strict')

// ── DB stub ───────────────────────────────────────────────────────────────────
const dbPath = require.resolve('../db')
require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true,
  exports: {
    query:   async () => ({ rows: [] }),
    getPool: () => {},
    initDb:  async () => {},
  },
}

// ── Load module under test ────────────────────────────────────────────────────
// We extract the pure functions directly from the source without running cron
const fs   = require('fs')
const path = require('path')
const { PAC_TIERS, BONUS_RATE } = require('../lib/pacTiers')
const src  = fs.readFileSync(path.join(__dirname, '../lib/pacBonusCron.js'), 'utf8')

// Inline-eval the bonus multiplier function (pure, no DB dep)
const getBonusMultiplier = new Function(`
  ${src.match(/function getBonusMultiplier[\s\S]*?^}/m)?.[0] || ''}
  return getBonusMultiplier
`)()

// ── Bonus multiplier ──────────────────────────────────────────────────────────
describe('getBonusMultiplier', () => {
  test('100% completion → multiplier 1.0 (full bonus)', () => {
    assert.strictEqual(getBonusMultiplier(100), 1.00)
  })
  test('80% completion → multiplier 1.0 (boundary)', () => {
    assert.strictEqual(getBonusMultiplier(80), 1.00)
  })
  test('79% completion → multiplier 0.5 (half bonus)', () => {
    assert.strictEqual(getBonusMultiplier(79), 0.50)
  })
  test('70% completion → multiplier 0.5 (boundary)', () => {
    assert.strictEqual(getBonusMultiplier(70), 0.50)
  })
  test('69% completion → multiplier 0.0 (suspended)', () => {
    assert.strictEqual(getBonusMultiplier(69), 0.00)
  })
  test('0% completion → multiplier 0.0', () => {
    assert.strictEqual(getBonusMultiplier(0), 0.00)
  })
})

// ── Bonus rate constants ──────────────────────────────────────────────────────
describe('BONUS_RATE constants', () => {
  // Tier rules live in lib/pacTiers.js (single source since the tier refactor)
  test('L1 bonus rate is 5%', () => {
    assert.strictEqual(BONUS_RATE.L1, 0.05)
  })
  test('L2 bonus rate is 2%', () => {
    assert.strictEqual(BONUS_RATE.L2, 0.02)
  })
  test('pacBonusCron reads the rates from lib/pacTiers.js', () => {
    assert.match(src, /require\('\.\/pacTiers'\)/)
  })
})

// ── MIN_ACTIVE constants ──────────────────────────────────────────────────────
describe('MIN_ACTIVE supervisee thresholds', () => {
  test('S2 minimum active supervisees is 3', () => {
    assert.strictEqual(PAC_TIERS.S2.min_active_supervisees_for_bonus, 3)
  })
  test('S3 minimum active supervisees is 2', () => {
    assert.strictEqual(PAC_TIERS.S3.min_active_supervisees_for_bonus, 2)
  })
})

// ── Commission rate config ────────────────────────────────────────────────────
describe('COMMISSION_RATE tier config', () => {
  test('S1 commission rate is 10%', () => {
    assert.strictEqual(PAC_TIERS.S1.commission_rate, 0.10)
  })
  test('S2 commission rate is 15%', () => {
    assert.strictEqual(PAC_TIERS.S2.commission_rate, 0.15)
  })
  test('S3 commission rate is 20%', () => {
    assert.strictEqual(PAC_TIERS.S3.commission_rate, 0.20)
  })
})

// ── Bonus final calculation (pure math) ──────────────────────────────────────
describe('Bonus final calculation', () => {
  function calcFinalBonus(netRevenueCents, rate, pct) {
    const multiplier = getBonusMultiplier(pct)
    const bonusCents = Math.round(netRevenueCents * rate)
    return Math.round(bonusCents * multiplier)
  }

  test('S2 L1: $10k net revenue, 80% tasks → $500 bonus', () => {
    // $10,000 net × 5% × 1.0 = $500
    assert.strictEqual(calcFinalBonus(1_000_000, 0.05, 80), 50_000) // in cents
  })
  test('S2 L1: $10k net revenue, 75% tasks → $250 bonus (half)', () => {
    // $10,000 × 5% × 0.5 = $250
    assert.strictEqual(calcFinalBonus(1_000_000, 0.05, 75), 25_000)
  })
  test('S2 L1: $10k net revenue, 60% tasks → $0 bonus (suspended)', () => {
    assert.strictEqual(calcFinalBonus(1_000_000, 0.05, 60), 0)
  })
  test('S3 L2: $50k indirect revenue, 90% tasks → $1000 bonus', () => {
    // $50,000 × 2% × 1.0 = $1,000
    assert.strictEqual(calcFinalBonus(5_000_000, 0.02, 90), 100_000)
  })
  test('Zero revenue → $0 bonus regardless of completion', () => {
    assert.strictEqual(calcFinalBonus(0, 0.05, 100), 0)
  })
})

// ── Upgrade criteria (lib/pacProgress.js — the real code, not a copy) ────────
const { buildProgress } = require('../lib/pacProgress')

const s1Agent = (o = {}) => ({
  pac_tier: 'S1', missions_completed: 10, missions_on_time: 9, double_rejections: 0,
  admin_score_total: 40, admin_score_count: 10, months_active: 3, ...o,
})
const s2Agent = (o = {}) => ({
  pac_tier: 'S2', missions_completed: 25, missions_on_time: 23, l2_missions_completed: 10,
  admin_score_total: 45, admin_score_count: 10, client_score_total: 43, client_score_count: 10,
  supervised_s1_completed: 3, double_rejections: 0, months_as_s2: 6, ...o,
})

describe('Upgrade thresholds — one source (lib/pacTiers.js)', () => {
  test('S1→S2: 10 quality missions, B&E score 4.0, 85 % on time, 0 double rejection, 3 months', () => {
    assert.deepStrictEqual({ ...PAC_TIERS.S2.upgrade_criteria },
      { missions: 10, admin_score: 4.0, on_time_rate: 0.85, double_rejections: 0, seniority_months: 3 })
  })
  test('S2→S3: 25 missions, 10 L2, scores 4.5 / 4.3, 90 % on time, 3 S1 supervised, 0 dispute, 6 months as S2', () => {
    assert.deepStrictEqual({ ...PAC_TIERS.S3.upgrade_criteria },
      { missions: 25, l2_missions: 10, admin_score: 4.5, client_score: 4.3, on_time_rate: 0.90,
        supervised_s1: 3, double_rejections: 0, months_as_s2: 6 })
  })
})

describe('Achievement eligibility — S1→S2 criteria', () => {
  const ok = (o) => buildProgress(s1Agent(o)).eligible
  test('exact boundary values → eligible', () => assert.ok(ok()))
  test('9 missions → not eligible', () => assert.ok(!ok({ missions_completed: 9, missions_on_time: 9 })))
  test('B&E score 3.9 → not eligible', () => assert.ok(!ok({ admin_score_total: 39 })))
  test('on-time 80 % → not eligible', () => assert.ok(!ok({ missions_on_time: 8 })))
  test('one double rejection → not eligible', () => assert.ok(!ok({ double_rejections: 1 })))
  test('2 months on the platform → not eligible', () => assert.ok(!ok({ months_active: 2 })))
  test('progress reports 5 criteria and 100 %', () => {
    const p = buildProgress(s1Agent())
    assert.strictEqual(p.totalCount, 5); assert.strictEqual(p.pct, 100); assert.strictEqual(p.targetTier, 'S2')
  })
})

describe('Achievement eligibility — S2→S3 criteria', () => {
  const ok = (o) => buildProgress(s2Agent(o)).eligible
  test('exact boundary values → eligible', () => assert.ok(ok()))
  test('24 missions → not eligible', () => assert.ok(!ok({ missions_completed: 24, missions_on_time: 22 })))
  test('9 L2 missions → not eligible', () => assert.ok(!ok({ l2_missions_completed: 9 })))
  test('B&E score 4.4 → not eligible', () => assert.ok(!ok({ admin_score_total: 44 })))
  test('client score 4.2 → not eligible', () => assert.ok(!ok({ client_score_total: 42 })))
  test('2 S1 missions supervised → not eligible', () => assert.ok(!ok({ supervised_s1_completed: 2 })))
  test('a dispute → not eligible', () => assert.ok(!ok({ double_rejections: 1 })))
  test('5 months as S2 → not eligible', () => assert.ok(!ok({ months_as_s2: 5 })))
  test('S3 has no next tier', () => {
    const p = buildProgress({ pac_tier: 'S3' })
    assert.strictEqual(p.targetTier, null); assert.strictEqual(p.eligible, false)
  })
})

describe('Upgrade gates and cron use the shared checklist', () => {
  const src = (f) => require('fs').readFileSync(require('path').join(__dirname, '..', f), 'utf8')
  for (const f of ['routes/pacSupervision.js', 'routes/payments.js']) {
    test(`${f} refuses an upgrade until every criterion is met`, () => {
      assert.match(src(f), /loadProgress\(query, req\.user\.id\)[\s\S]{0,120}!progress\.eligible/)
      assert.doesNotMatch(src(f), /min_missions_to_reach|MIN_MISSIONS/)
    })
  }
  test('the achievement cron uses buildProgress (no copied thresholds)', () => {
    const c = src('lib/cronJobs.js')
    assert.match(c, /buildProgress\(agent\)/)
    assert.doesNotMatch(c, />= 25 &&|months_active >= /)
  })
  test('months are counted over years (13 months → 13, not 1)', () => {
    const { monthsSince } = require('../lib/pacProgress')
    assert.match(monthsSince('x'), /EXTRACT\(YEAR FROM AGE\(NOW\(\), x\)\) \* 12/)
  })
})

describe('PAC progress endpoint — criteria structure', () => {
  const progressSrc = require('fs').readFileSync(require('path').join(__dirname, '../routes/pac.js'), 'utf8')
  test('progress endpoint exists in pac.js', () => {
    assert.ok(progressSrc.includes("'/progress'"), 'GET /progress route not found')
  })
  test('progress endpoint returns criteria array', () => {
    assert.ok(progressSrc.includes('criteria'), 'criteria not returned in progress response')
  })
  test('criteria come from lib/pacProgress.js (shared with the dashboard)', () => {
    assert.ok(progressSrc.includes('loadProgress'))
  })
  test('S1→S2 uses 5 criteria', () => {
    const keys = buildProgress({ pac_tier: 'S1' }).criteria.map(c => c.key)
    assert.deepStrictEqual(keys, ['missions', 'admin_score', 'on_time_rate', 'double_rejections', 'seniority'])
  })
})

// ── Supervision tier rules ────────────────────────────────────────────────────
describe('Supervision tier hierarchy rules', () => {
  test('S2 can only supervise S1', () => {
    assert.strictEqual(PAC_TIERS.S2.supervises, 'S1')
  })
  test('S3 can only supervise S2', () => {
    assert.strictEqual(PAC_TIERS.S3.supervises, 'S2')
  })
  test('MAX_SUPERVISED S2 is 10', () => {
    assert.strictEqual(PAC_TIERS.S2.max_supervised, 10)
  })
  test('MAX_SUPERVISED S3 is 5', () => {
    assert.strictEqual(PAC_TIERS.S3.max_supervised, 5)
  })
})
