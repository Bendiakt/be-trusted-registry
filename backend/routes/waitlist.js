'use strict'
/**
 * routes/waitlist.js — mydd.work pre-launch waitlist
 *
 * POST /api/waitlist
 * Body: { email, firstName?, lastName?, company?, profile?, language, consent, website? }
 *
 * Forwards the sign-up to the "mydd.work waitlist" form of the B&E Consult FZCO
 * HubSpot portal (Forms API v3). HubSpot creates/updates the contact, records
 * the marketing consent and adds it to the "mydd.work waitlist" list, which is
 * filtered on submissions of that form.
 *
 * Nothing is stored in the MyDD database. No HubSpot secret is needed: the
 * Forms submission endpoint only takes the portal ID and form GUID.
 *
 * Config (Railway variables, not secrets):
 *   HUBSPOT_FZCO_PORTAL_ID                 portal (hub) ID of HubSpot FZCO
 *   HUBSPOT_WAITLIST_FORM_ID               GUID of the "mydd.work waitlist" form
 *   HUBSPOT_WAITLIST_SUBSCRIPTION_TYPE_ID  optional: subscription type the consent
 *                                          opts the contact into (GDPR portals)
 *   HUBSPOT_FORMS_BASE_URL                 optional, default https://api.hsforms.com
 *
 * Rate-limited: 5 sign-ups per IP per 10 minutes. A hidden "website" field
 * (honeypot) silently drops bot submissions.
 */

const express = require('express')
const { z } = require('zod')
const { makeRateLimiter } = require('../lib/rateLimiter')

const PROFILES = ['company', 'buyer', 'pac', 'other']

// Shown next to the checkbox on /waitlist; HubSpot stores the exact wording
// the contact agreed to, so keep it identical to the frontend copy.
const CONSENT_TEXT = {
  en: 'I agree that B&E Consult FZCO may email me information about the launch of MyDD. I can unsubscribe at any time.',
  fr: "J'accepte que B&E Consult FZCO m'envoie par e-mail les informations relatives au lancement de MyDD. Je peux me désinscrire à tout moment.",
}
const PROCESSING_TEXT = {
  en: 'B&E Consult FZCO processes your data to manage your waitlist registration, in line with the MyDD privacy policy.',
  fr: 'B&E Consult FZCO traite vos données pour gérer votre inscription à la liste d\'attente, conformément à la politique de confidentialité de MyDD.',
}

const optionalText = (max) => z.string().trim().max(max).optional().or(z.literal('').transform(() => undefined))

const schema = z.object({
  email:     z.string().trim().toLowerCase().email('Invalid email address').max(254),
  firstName: optionalText(100),
  lastName:  optionalText(100),
  company:   optionalText(200),
  profile:   z.enum(PROFILES).optional(),
  language:  z.enum(['en', 'fr']),
  consent:   z.literal(true, { error: 'Consent is required' }),
  website:   z.string().max(500).optional(), // honeypot, must stay empty
})

function readConfig (env = process.env) {
  return {
    portalId:           env.HUBSPOT_FZCO_PORTAL_ID || '',
    formId:             env.HUBSPOT_WAITLIST_FORM_ID || '',
    subscriptionTypeId: env.HUBSPOT_WAITLIST_SUBSCRIPTION_TYPE_ID || '',
    baseUrl:            (env.HUBSPOT_FORMS_BASE_URL || 'https://api.hsforms.com').replace(/\/+$/, ''),
  }
}

/** Build the HubSpot Forms API v3 payload for a validated sign-up. */
function buildSubmission (data, { subscriptionTypeId, pageUri, hutk }) {
  const fields = [
    ['email', data.email],
    ['firstname', data.firstName],
    ['lastname', data.lastName],
    ['company', data.company],
    ['mydd_waitlist_profile', data.profile],
    ['hs_language', data.language],
  ]
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([name, value]) => ({ objectTypeId: '0-1', name, value }))

  const consent = {
    consentToProcess: true,
    text: PROCESSING_TEXT[data.language],
  }
  if (subscriptionTypeId) {
    consent.communications = [{
      value: true,
      subscriptionTypeId: Number(subscriptionTypeId),
      text: CONSENT_TEXT[data.language],
    }]
  }

  const context = { pageUri: pageUri || 'https://mydd.work/waitlist', pageName: 'mydd.work waitlist' }
  if (hutk) context.hutk = hutk

  return {
    submittedAt: String(Date.now()),
    fields,
    context,
    legalConsentOptions: { consent },
  }
}

/** POST the submission to HubSpot. Returns { ok, status, errors }. */
async function submitToHubSpot (config, payload, fetchImpl = fetch) {
  const url = `${config.baseUrl}/submissions/v3/integration/submit/${encodeURIComponent(config.portalId)}/${encodeURIComponent(config.formId)}`
  const res = await fetchImpl(url, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify(payload),
    signal:  AbortSignal.timeout(10_000),
  })
  if (res.ok) return { ok: true, status: res.status, errors: [] }
  let body = {}
  try { body = await res.json() } catch { /* non-JSON error body */ }
  return { ok: false, status: res.status, errors: Array.isArray(body.errors) ? body.errors : [] }
}

/**
 * Router factory. `submit` and `env` are injectable for tests.
 */
function createWaitlistRouter ({ submit = submitToHubSpot, env = process.env, limiter } = {}) {
  const router = express.Router()

  const waitlistLimiter = limiter || makeRateLimiter({
    _prefix:  'rl:waitlist:',
    windowMs: 10 * 60 * 1000,
    max:      5,
    message:  { error: 'Too many sign-up attempts. Please try again later.' },
  })

  router.post('/', waitlistLimiter, async (req, res) => {
    const parsed = schema.safeParse(req.body || {})
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      return res.status(400).json({
        error: issue?.path?.[0] === 'email' ? 'invalid_email'
          : issue?.path?.[0] === 'consent' ? 'consent_required'
          : 'invalid_input',
      })
    }
    const data = parsed.data

    // Honeypot: pretend success so bots learn nothing.
    if (data.website) {
      console.warn(JSON.stringify({ event: 'waitlist.honeypot' }))
      return res.status(201).json({ ok: true })
    }

    const config = readConfig(env)
    if (!config.portalId || !config.formId) {
      console.error(JSON.stringify({ event: 'waitlist.not_configured' }))
      return res.status(503).json({ error: 'unavailable' })
    }

    const payload = buildSubmission(data, {
      subscriptionTypeId: config.subscriptionTypeId,
      pageUri: typeof req.headers.referer === 'string' ? req.headers.referer.slice(0, 500) : undefined,
      hutk:    req.cookies?.hubspotutk,
    })

    try {
      const result = await submit(config, payload)
      if (result.ok) {
        console.log(JSON.stringify({ event: 'waitlist.submitted', language: data.language, profile: data.profile || null }))
        return res.status(201).json({ ok: true })
      }
      const types = result.errors.map((e) => e.errorType).filter(Boolean)
      // Never log the e-mail address: types and status are enough to diagnose.
      console.error(JSON.stringify({ event: 'waitlist.hubspot_rejected', status: result.status, error_types: types }))
      if (types.includes('INVALID_EMAIL') || types.includes('BLOCKED_EMAIL')) {
        return res.status(400).json({ error: 'invalid_email' })
      }
      return res.status(502).json({ error: 'unavailable' })
    } catch (err) {
      console.error(JSON.stringify({ event: 'waitlist.hubspot_unreachable', message: err.message }))
      return res.status(502).json({ error: 'unavailable' })
    }
  })

  return router
}

module.exports = createWaitlistRouter()
module.exports.createWaitlistRouter = createWaitlistRouter
module.exports._internal = { buildSubmission, readConfig, submitToHubSpot, CONSENT_TEXT, PROCESSING_TEXT, PROFILES }
