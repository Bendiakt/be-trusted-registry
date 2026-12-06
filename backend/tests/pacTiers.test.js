'use strict'
/**
 * tests/pacTiers.test.js — PAC tier rules live in lib/pacTiers.js only.
 *
 * Tier settings (commission, supervision capacity, fee, upgrade threshold, bonus
 * minimum) were copied in five files, and the S3 Founder grant stored 's3' in lower
 * case, which every 'S3' comparison then ignored (no supervision, no bonus).
 * Run: node --test tests/pacTiers.test.js
 */
const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const fs     = require('node:fs')
const path   = require('node:path')

const { PAC_TIERS, BONUS_RATE, normalizeTier, tierConfig, tierBelow } = require('../lib/pacTiers')

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')

describe('lib/pacTiers.js', () => {
  test('tier ladder is consistent', () => {
    assert.deepEqual(Object.keys(PAC_TIERS), ['S1', 'S2', 'S3'])
    assert.equal(PAC_TIERS.S1.next, 'S2')
    assert.equal(PAC_TIERS.S2.next, 'S3')
    assert.equal(PAC_TIERS.S3.next, null)
    assert.equal(PAC_TIERS.S2.supervises, 'S1')
    assert.equal(PAC_TIERS.S3.supervises, 'S2')
    assert.equal(PAC_TIERS.S1.max_supervised, 0)
    // a higher tier never earns less commission
    assert.ok(PAC_TIERS.S1.commission_rate < PAC_TIERS.S2.commission_rate)
    assert.ok(PAC_TIERS.S2.commission_rate < PAC_TIERS.S3.commission_rate)
    assert.ok(BONUS_RATE.L1 > BONUS_RATE.L2)
    assert.ok(Object.isFrozen(PAC_TIERS.S2))
  })

  test('tier names match the product naming', () => {
    assert.deepEqual(Object.values(PAC_TIERS).map(t => t.name), ['S1 Associate', 'S2 Certified', 'S3 Senior'])
  })

  test('normalizeTier / tierConfig / tierBelow', () => {
    assert.equal(normalizeTier('s3'), 'S3')
    assert.equal(normalizeTier(' S2 '), 'S2')
    assert.equal(normalizeTier('S4'), null)
    assert.equal(normalizeTier(null), null)
    assert.equal(tierConfig('s2').max_supervised, 10)
    assert.equal(tierConfig('x'), null)
    assert.equal(tierBelow('s3'), 'S2')
    assert.equal(tierBelow('S2'), 'S1')
    assert.equal(tierBelow('S1'), 'S1')
  })
})

describe('no copy of the tier settings left in the code', () => {
  const FILES = ['routes/admin.js', 'routes/payments.js', 'routes/pacSupervision.js', 'lib/pacBonusCron.js', 'lib/cronJobs.js', 'lib/mailer.js']

  for (const f of FILES) {
    test(`${f}: no hard-coded commission / capacity / fee table`, () => {
      const src = read(f)
      assert.doesNotMatch(src, /commission_rate:\s*0\.\d/, 'commission rate literal')
      assert.doesNotMatch(src, /max_supervised:\s*\d/, 'capacity literal')
      assert.doesNotMatch(src, /\{\s*S2:\s*(10|399|5|3|'399')\b/, 'per-tier literal table')
      assert.doesNotMatch(src, /L1:\s*0\.05/, 'bonus rate literal')
    })
  }

  test('tier codes are never written in lower case', () => {
    for (const f of ['routes/admin.js', 'routes/payments.js']) {
      assert.doesNotMatch(read(f), /pac_tier\s*=\s*'s[123]'/, f)
      assert.doesNotMatch(read(f), /tier:\s*'s[123]'/, f)
    }
  })

  test('migration 024 normalises stored tiers and guards them with a CHECK', () => {
    const sql = read('migrations/024_pac_tier_uppercase.sql')
    assert.match(sql, /SET pac_tier = UPPER\(TRIM\(pac_tier\)\)/)
    assert.match(sql, /CHECK \(pac_tier IN \('S1', 'S2', 'S3'\)\)/)
  })
})
