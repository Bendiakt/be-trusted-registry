'use strict'
/**
 * lib/missionFees.js — mission fee paid by the company, by certification level.
 *
 * The fee is what the company pays for a PAC field mission; the PAC's share is a
 * commission on it (lib/pacTiers.js: 10 / 15 / 20 %). It is NOT the certification
 * price (lib/plans.js) nor a PAC membership fee.
 * An admin can still override the amount when creating a mission.
 */
const MISSION_FEES_USD = Object.freeze({ 1: 299, 2: 499, 3: 899 })
const LEVELS = Object.freeze([1, 2, 3])

/** Parses a level (1-3) from any input; null when absent or invalid. */
const parseLevel = (v) => {
  const n = Number.parseInt(v, 10)
  return LEVELS.includes(n) ? n : null
}

const feeForLevel = (level) => MISSION_FEES_USD[parseLevel(level)] ?? null

module.exports = { MISSION_FEES_USD, LEVELS, parseLevel, feeForLevel }
