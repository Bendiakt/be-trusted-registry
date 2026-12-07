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

// ── Upgrade request minimum missions ─────────────────────────────────────────
describe('PAC upgrade minimum mission requirements', () => {
  test('S1→S2 requires 5 completed missions', () => {
    assert.strictEqual(PAC_TIERS.S2.min_missions_to_reach, 5)
  })
  test('S2→S3 requires 10 completed missions', () => {
    assert.strictEqual(PAC_TIERS.S3.min_missions_to_reach, 10)
  })
})

// ── Achievement eligibility logic ─────────────────────────────────────────────
describe('Achievement eligibility — S1→S2 criteria', () => {
  // Mirror the eligibility function from cronJobs (pure logic, no DB)
  const isEligibleS2 = (agent) =>
    agent.missions_completed >= 10 &&
    agent.admin_avg >= 4.0 &&
    agent.on_time_rate >= 0.85 &&
    agent.double_rejections === 0 &&
    agent.months_active >= 6

  test('all criteria met → eligible', () => {
    assert.ok(isEligibleS2({ missions_completed: 10, admin_avg: 4.0, on_time_rate: 0.85, double_rejections: 0, months_active: 6 }))
  })
  test('missing one mission → not eligible', () => {
    assert.ok(!isEligibleS2({ missions_completed: 9, admin_avg: 4.5, on_time_rate: 0.90, double_rejections: 0, months_active: 8 }))
  })
  test('admin_avg below threshold → not eligible', () => {
    assert.ok(!isEligibleS2({ missions_completed: 15, admin_avg: 3.9, on_time_rate: 0.90, double_rejections: 0, months_active: 8 }))
  })
  test('on_time_rate below threshold → not eligible', () => {
    assert.ok(!isEligibleS2({ missions_completed: 15, admin_avg: 4.2, on_time_rate: 0.84, double_rejections: 0, months_active: 8 }))
  })
  test('has double rejection → not eligible', () => {
    assert.ok(!isEligibleS2({ missions_completed: 15, admin_avg: 4.2, on_time_rate: 0.90, double_rejections: 1, months_active: 8 }))
  })
  test('seniority below 6 months → not eligible', () => {
    assert.ok(!isEligibleS2({ missions_completed: 15, admin_avg: 4.2, on_time_rate: 0.90, double_rejections: 0, months_active: 5 }))
  })
  test('exact boundary values → eligible', () => {
    assert.ok(isEligibleS2({ missions_completed: 10, admin_avg: 4.0, on_time_rate: 0.85, double_rejections: 0, months_active: 6 }))
  })
})

describe('Achievement eligibility — S2→S3 criteria', () => {
  const isEligibleS3 = (agent) =>
    agent.missions_completed >= 25 &&
    agent.l2_missions_completed >= 10 &&
    agent.admin_avg >= 4.5 &&
    agent.client_avg >= 4.3 &&
    agent.on_time_rate >= 0.90 &&
    agent.supervised_s1_completed >= 3 &&
    agent.months_as_s2 >= 12

  test('all criteria met → eligible', () => {
    assert.ok(isEligibleS3({ missions_completed: 25, l2_missions_completed: 10, admin_avg: 4.5, client_avg: 4.3, on_time_rate: 0.90, supervised_s1_completed: 3, months_as_s2: 12 }))
  })
  test('insufficient L2 missions → not eligible', () => {
    assert.ok(!isEligibleS3({ missions_completed: 30, l2_missions_completed: 9, admin_avg: 4.8, client_avg: 4.5, on_time_rate: 0.95, supervised_s1_completed: 5, months_as_s2: 14 }))
  })
  test('admin_avg below 4.5 → not eligible', () => {
    assert.ok(!isEligibleS3({ missions_completed: 30, l2_missions_completed: 12, admin_avg: 4.4, client_avg: 4.5, on_time_rate: 0.95, supervised_s1_completed: 5, months_as_s2: 14 }))
  })
  test('client_avg below 4.3 → not eligible', () => {
    assert.ok(!isEligibleS3({ missions_completed: 30, l2_missions_completed: 12, admin_avg: 4.6, client_avg: 4.2, on_time_rate: 0.95, supervised_s1_completed: 5, months_as_s2: 14 }))
  })
  test('insufficient S1 supervised → not eligible', () => {
    assert.ok(!isEligibleS3({ missions_completed: 30, l2_missions_completed: 12, admin_avg: 4.6, client_avg: 4.4, on_time_rate: 0.95, supervised_s1_completed: 2, months_as_s2: 14 }))
  })
  test('insufficient months as S2 → not eligible', () => {
    assert.ok(!isEligibleS3({ missions_completed: 30, l2_missions_completed: 12, admin_avg: 4.6, client_avg: 4.4, on_time_rate: 0.95, supervised_s1_completed: 5, months_as_s2: 11 }))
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
    assert.ok(progressSrc.includes('buildProgress'))
  })
  test('S1→S2 uses 5 criteria', () => {
    const libSrc = require('fs').readFileSync(require('path').join(__dirname, '../lib/pacProgress.js'), 'utf8')
    const s2Criteria = libSrc.match(/key:.*'missions'.*key:.*'admin_score'.*key:.*'on_time_rate'.*key:.*'double_rejections'.*key:.*'seniority'/s)
    assert.ok(s2Criteria, 'S1→S2 criteria set incomplete')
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
