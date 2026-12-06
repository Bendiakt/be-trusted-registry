'use strict'
/**
 * lib/certEligibility.js — conditions a company must meet before it can pay
 * for (or renew) a certification. Checked server-side right before the Stripe
 * Checkout session is created, so nobody pays and is refused afterwards.
 *
 *   1. every level: complete contact block (phone matching the country,
 *      address, city).
 *   2. level 2 and above only: professional domain — account email not on a
 *      free provider, website on the same domain, domain has MX, website
 *      reachable — unless an admin recorded an exception on the company
 *      (domain_override_reason). Level 1 stays open to everyone.
 */

/** Lowest certification level that requires a professional domain. */
const PRO_DOMAIN_MIN_LEVEL = 2

const { query } = require('../db')
const { missingContactFields } = require('./companyContact')
const { checkProfessionalDomain } = require('./proDomain')

/**
 * @param {object} company  full companies row
 * @param {object} [deps]   { level, email?, domainDeps? } — level is the certification
 *                          level requested (1-3); email defaults to the owner's users.email
 */
async function checkCertificationEligibility (company, deps = {}) {
  const missing = missingContactFields(company)
  if (missing.length > 0) {
    return {
      ok:      false,
      status:  400,
      code:    'COMPANY_CONTACT_INCOMPLETE',
      error:   'Complete your company phone number, address, city and country before requesting a certification.',
      missing,
    }
  }

  const level = Number(deps.level) || 1
  if (level < PRO_DOMAIN_MIN_LEVEL) return { ok: true }
  if (company.domain_override_reason) return { ok: true, domainOverride: true }

  let email = deps.email
  if (!email) {
    const u = await query('SELECT email FROM users WHERE id = $1 LIMIT 1', [company.user_id])
    email = u.rows[0]?.email
  }
  const domain = await checkProfessionalDomain({ email, website: company.website }, deps.domainDeps)
  if (!domain.ok) return { ...domain, level, maxLevelWithoutDomain: PRO_DOMAIN_MIN_LEVEL - 1 }
  return { ok: true, domain: domain.domain }
}

/** Express helper: sends the refusal and returns true when the company is not eligible. */
async function refuseIfNotEligible (res, company, deps) {
  const r = await checkCertificationEligibility(company, deps)
  if (r.ok) return false
  const { ok, status, ...body } = r
  res.status(status).json(body)
  return true
}

module.exports = { checkCertificationEligibility, refuseIfNotEligible, PRO_DOMAIN_MIN_LEVEL }
