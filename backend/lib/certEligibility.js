'use strict'
/**
 * lib/certEligibility.js — conditions a company must meet before it can pay
 * for (or renew) a certification. Checked server-side right before the Stripe
 * Checkout session is created, so nobody pays and is refused afterwards.
 */

const { missingContactFields } = require('./companyContact')

/**
 * @param {object} company  full companies row
 * @returns {Promise<{ ok: true } | { ok: false, status: number, code: string, error: string, missing?: string[] }>}
 */
async function checkCertificationEligibility (company) {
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
  return { ok: true }
}

/** Express helper: sends the refusal and returns true when the company is not eligible. */
async function refuseIfNotEligible (res, company) {
  const r = await checkCertificationEligibility(company)
  if (r.ok) return false
  res.status(r.status).json({ error: r.error, code: r.code, ...(r.missing ? { missing: r.missing } : {}) })
  return true
}

module.exports = { checkCertificationEligibility, refuseIfNotEligible }
