'use strict'
/**
 * Single source of truth for what Stripe charges (amounts in cents).
 * The prices shown in the app (frontend locales: dashboard.pricing.plans.levelN_price)
 * are checked against these values by tests/pricesAligned.test.js.
 */

// Company certification — one-time payment per year of certification
const PLANS = {
  level1: { name: 'B&E Level 1 — Document Verification',    price: 49900  }, // $499/year
  level2: { name: 'B&E Level 2 — KYC Full Validation',      price: 99900  }, // $999/year
  level3: { name: 'B&E Level 3 — Physical Site Inspection', price: 249900 }, // $2,499/year
}

// Trader Portal subscriptions — recurring
const TRADER_PLANS = {
  trader_monthly: { name: 'MyDD Trader Portal — Monthly', price: 4900,  interval: 'month' },
  trader_annual:  { name: 'MyDD Trader Portal — Annual',  price: 49900, interval: 'year'  },
}

/**
 * Revenue actually collected, in USD: completed payments only (refunded ones are
 * excluded). Same rule as the admin Overview, so Overview and Metrics agree.
 */
const REVENUE_TOTAL_USD_SQL = `(SELECT COALESCE(SUM(amount_cents) FILTER (WHERE status = 'completed'), 0) / 100.0
            FROM payments)`

module.exports = { PLANS, TRADER_PLANS, REVENUE_TOTAL_USD_SQL }
