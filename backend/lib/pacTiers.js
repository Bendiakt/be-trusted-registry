'use strict'
/**
 * PAC Network tiers — single source of truth.
 *
 * Every rule that depends on a tier (commission, supervision capacity, membership
 * fee, upgrade threshold, bonus eligibility) is read from here. Tier codes are
 * always stored upper-case ('S1' | 'S2' | 'S3'); the database enforces it
 * (CHECK constraint, migrations 010 and 024).
 */

const PAC_TIERS = Object.freeze({
  S1: Object.freeze({
    code: 'S1', name: 'S1 Associate',
    commission_rate: 0.10,     // share of the mission fee paid to the agent
    max_supervised: 0,         // S1 does not supervise
    supervises: null,
    next: 'S2',
    annual_fee_usd: 0,         // no membership fee
    min_missions_to_reach: null,
    min_active_supervisees_for_bonus: null,
    stripe_price_env: null,
  }),
  S2: Object.freeze({
    code: 'S2', name: 'S2 Certified',
    commission_rate: 0.15,
    max_supervised: 10,        // up to 10 S1
    supervises: 'S1',
    next: 'S3',
    annual_fee_usd: 399,
    min_missions_to_reach: 5,  // completed missions required to apply for S2
    min_active_supervisees_for_bonus: 3,
    stripe_price_env: 'STRIPE_PAC_S2_PRICE_ID',
  }),
  S3: Object.freeze({
    code: 'S3', name: 'S3 Senior',
    commission_rate: 0.20,
    max_supervised: 5,         // up to 5 S2 directly
    supervises: 'S2',
    next: null,
    annual_fee_usd: 799,
    min_missions_to_reach: 10,
    min_active_supervisees_for_bonus: 2,
    stripe_price_env: 'STRIPE_PAC_S3_PRICE_ID',
  }),
})

/** Supervision bonus rates on net B&E revenue: L1 = direct supervisees, L2 = S3 over its S1s. */
const BONUS_RATE = Object.freeze({ L1: 0.05, L2: 0.02 })

/** 'S2', 's2', ' s2 ' → 'S2'; anything else → null. */
const normalizeTier = (tier) => {
  const code = typeof tier === 'string' ? tier.trim().toUpperCase() : ''
  return Object.prototype.hasOwnProperty.call(PAC_TIERS, code) ? code : null
}

/** Config of a tier (case-insensitive), or null. */
const tierConfig = (tier) => PAC_TIERS[normalizeTier(tier)] || null

/** The tier below (for licence downgrade): S3 → S2, S2 → S1, S1 → S1. */
const tierBelow = (tier) => {
  const code = normalizeTier(tier)
  return code === 'S3' ? 'S2' : 'S1'
}

module.exports = { PAC_TIERS, BONUS_RATE, normalizeTier, tierConfig, tierBelow }
