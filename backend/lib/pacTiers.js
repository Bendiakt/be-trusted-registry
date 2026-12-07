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
    // Every criterion must be met to upgrade S1 → S2 (lib/pacProgress.js).
    upgrade_criteria: Object.freeze({
      missions: 10,            // completed missions
      admin_score: 4.0,        // average B&E score /5
      on_time_rate: 0.85,      // share of missions delivered on time
      double_rejections: 0,    // reports rejected twice (maximum)
      seniority_months: 3,     // months on the platform
    }),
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
    // Every criterion must be met to upgrade S2 → S3 (lib/pacProgress.js).
    upgrade_criteria: Object.freeze({
      missions: 25,            // completed missions
      l2_missions: 10,         // completed missions that required S2 or S3
      admin_score: 4.5,
      client_score: 4.3,
      on_time_rate: 0.90,
      supervised_s1: 3,        // missions completed by the S1 agents supervised
      double_rejections: 0,
      months_as_s2: 6,
    }),
    min_active_supervisees_for_bonus: 2,
    stripe_price_env: 'STRIPE_PAC_S3_PRICE_ID',
  }),
})

/** Supervision bonus rates on net B&E revenue: L1 = direct supervisees, L2 = S3 over its S1s. */
const BONUS_RATE = Object.freeze({ L1: 0.05, L2: 0.02 })

/**
 * S3 → S3 mission referral (lib/missionReferral.js): who may refer and be referred,
 * the referrer's commission on the mission fee (paid by B&E, on top of the executing
 * agent's commission) and how long a proposal stays open.
 */
const REFERRAL = Object.freeze({ tier: 'S3', rate: 0.05, expiry_hours: 72 })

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

const TIER_ORDER = Object.freeze(['S1', 'S2', 'S3'])

/**
 * Mission tiers an agent may work: S1 → [S1], S2 → [S1, S2], S3 → [S1, S2, S3].
 * Unknown / missing tier → [] (no mission).
 */
const allowedTiers = (tier) => {
  const code = normalizeTier(tier)
  return code ? TIER_ORDER.slice(0, TIER_ORDER.indexOf(code) + 1) : []
}

/** True when an agent of `agentTier` may work a mission requiring `requiredTier` (missing → S1). */
const canWorkTier = (agentTier, requiredTier) =>
  allowedTiers(agentTier).includes(normalizeTier(requiredTier) || 'S1')

/** Tier a mission requires by default: the mission level (1, 2, 3) maps to S1, S2, S3. */
const tierForLevel = (level) => {
  const n = Number(level)
  return Number.isInteger(n) && n >= 1 && n <= 3 ? `S${n}` : 'S1'
}

module.exports = { PAC_TIERS, BONUS_RATE, REFERRAL, TIER_ORDER, normalizeTier, tierConfig, tierBelow, allowedTiers, canWorkTier, tierForLevel }
