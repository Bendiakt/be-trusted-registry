'use strict'
/**
 * tests/pricesAligned.test.js — the prices shown are the prices charged.
 *
 * Stripe charged $499 / $999 / $2,499 (lib/plans.js) while the app showed
 * $490 / $990 / $2,490 in every language, and the admin revenue metric was an
 * estimate built on the displayed prices. The locales must now match PLANS, and
 * revenue is read from completed payments (same rule as the admin Overview).
 * Run: node --test tests/pricesAligned.test.js
 */
const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const fs     = require('node:fs')
const path   = require('node:path')

const { PLANS, TRADER_PLANS, REVENUE_TOTAL_USD_SQL } = require('../lib/plans')

const LOCALES = ['fr', 'en', 'es', 'pt', 'ar', 'zh']
const localeDir = path.join(__dirname, '..', '..', 'frontend', 'src', 'locales')
const digits = (s) => Number(String(s).replace(/\D/g, ''))

describe('certification prices shown = prices charged', () => {
  for (const lang of LOCALES) {
    test(`${lang}: level 1-3 prices match lib/plans.js`, () => {
      const plans = JSON.parse(fs.readFileSync(path.join(localeDir, `${lang}.json`), 'utf8')).dashboard.pricing.plans
      for (const level of ['level1', 'level2', 'level3']) {
        assert.equal(digits(plans[`${level}_price`]), PLANS[level].price / 100, `${lang} ${level}_price`)
      }
    })
  }

  test('no hard-coded certification price left in the frontend pages ($499 alone is also the Trader annual plan)', () => {
    const dir = path.join(__dirname, '..', '..', 'frontend', 'src')
    const offenders = []
    const walk = (d) => {
      for (const f of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, f.name)
        if (f.isDirectory()) { if (!['locales', '__tests__'].includes(f.name)) walk(p) }
        else if (/\.(jsx?|tsx?)$/.test(f.name) && /['"`]\$\s?(490|990|2,?490|999|2,?499)\b/.test(fs.readFileSync(p, 'utf8'))) offenders.push(p)
      }
    }
    walk(dir)
    assert.deepEqual(offenders, [])
  })
})

describe('onboarding level picker', () => {
  test('shows the plan prices from the locales, never a hard-coded amount', () => {
    // It showed "From $299 / $499 / $899" while Stripe charges $499 / $999 / $2,499.
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'Onboarding.jsx'), 'utf8')
    assert.doesNotMatch(src, /\$\s?\d/, 'hard-coded dollar amount in Onboarding.jsx')
    assert.match(src, /dashboard\.pricing\.plans\.level\$\{lv\.n\}_price/)
  })
})

describe('trader subscription prices shown = prices charged', () => {
  for (const lang of LOCALES) {
    test(`${lang}: monthly / annual match TRADER_PLANS`, () => {
      const tr = JSON.parse(fs.readFileSync(path.join(localeDir, `${lang}.json`), 'utf8')).trader
      assert.equal(digits(tr.plan_monthly_price), TRADER_PLANS.trader_monthly.price / 100, `${lang} plan_monthly_price`)
      assert.equal(digits(tr.plan_annual_price), TRADER_PLANS.trader_annual.price / 100, `${lang} plan_annual_price`)
    })
  }

  test('TraderPortal.jsx has no hard-coded dollar amount', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'TraderPortal.jsx'), 'utf8')
    assert.doesNotMatch(src, /\$\s?\d/)
  })
})

describe('revenue metric', () => {
  test('reads completed payments, not an estimate from certification levels', () => {
    assert.match(REVENUE_TOTAL_USD_SQL, /FROM payments/)
    assert.match(REVENUE_TOTAL_USD_SQL, /status = 'completed'/)
    for (const f of ['routes/metrics.js', 'lib/wsServer.js']) {
      const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8')
      assert.doesNotMatch(src, /CASE certification_level/, f)
      assert.match(src, /REVENUE_TOTAL_USD_SQL/, f)
    }
  })
})
