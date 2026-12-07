const express = require('express')
const router = express.Router()
const Stripe = require('stripe')
const { subscriptionIdOf, invoiceMetadata, invoicePaymentIntent, invoicePeriodEnd, subscriptionPeriodEnd } = require('../lib/stripeInvoice')
const { query } = require('../db')
const { auth, requireAdmin, requireAdminMFA, requirePacMFA } = require('../lib/authUtils')
const { validate, schemas } = require('../lib/validators')
const { checkFraud } = require('../lib/fraudDetection')
const { sendPaymentConfirmation, sendPacMembershipConfirmation, sendPacKycDecision,
        sendLicenseSuspended, sendLicenseReinstated,
        sendMissionFeeReceipt } = require('../lib/mailer')
const { dispatchWebhook } = require('../lib/webhookDispatch')
const { settleMissionCommission } = require('../lib/missionCommission')
const { MISSION_FEES_USD } = require('../lib/missionFees')
const { isBlockedCompany } = require('../lib/blocklist')
const { refuseIfNotEligible } = require('../lib/certEligibility')

const levelFromPlanId = (planId) => {
  const map = { level1: 1, level2: 2, level3: 3 }
  return map[planId] || null
}

let _stripe = null
const getStripe = () => {
  if (!_stripe) {
    if (!process.env.STRIPE_SECRET_KEY) {
      throw new Error('Missing STRIPE_SECRET_KEY')
    }
    _stripe = Stripe(process.env.STRIPE_SECRET_KEY, {
      maxNetworkRetries: 2,
      timeout: 15000,
    })
  }
  return _stripe
}

const { PLANS, TRADER_PLANS } = require('../lib/plans')
const { PAC_TIERS, normalizeTier, tierConfig, tierBelow } = require('../lib/pacTiers')
const { loadProgress, unmetResponse } = require('../lib/pacProgress')


// Records a paid subscription invoice in payments (idempotent: invoice.id is the key),
// so trader and PAC membership revenue shows in the admin figures like certifications.
/**
 * PaymentIntent that paid a subscription invoice. It is absent from a subscription
 * checkout session (session.payment_intent is null in that mode) and from invoice
 * webhook payloads (invoice.payments is only returned when expanded), yet
 * charge.refunded finds the payment row by it. Fetch the invoice with its payments
 * when needed; null if Stripe cannot be reached (the payment is still recorded).
 */
async function resolveInvoicePaymentIntent (invoiceOrId) {
  if (!invoiceOrId) return null
  if (typeof invoiceOrId === 'object') {
    const direct = invoicePaymentIntent(invoiceOrId)
    if (direct) return direct
  }
  const id = typeof invoiceOrId === 'object' ? invoiceOrId.id : invoiceOrId
  try {
    const full = await getStripe().invoices.retrieve(id, { expand: ['payments'] })
    return invoicePaymentIntent(full)
  } catch (err) {
    console.warn(JSON.stringify({ event: 'stripe.invoice.payment_intent_unresolved', invoiceId: id, err: err.message }))
    return null
  }
}

async function recordInvoicePayment (invoice, { userId, companyId = null, planId }) {
  await query(
    `INSERT INTO payments
       (user_id, company_id, stripe_session_id, stripe_payment_intent_id, amount_cents, currency, plan_id, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'completed')
     ON CONFLICT (stripe_session_id) DO NOTHING`,
    [userId, companyId, invoice.id, await resolveInvoicePaymentIntent(invoice),
     invoice.amount_paid || 0, invoice.currency || 'usd', planId]
  )
}

router.post('/create-checkout-session', auth, validate(schemas.createCheckoutSession), async (req, res) => {
  try {
    const { planId, certificationId } = req.body
    const plan = PLANS[planId]
    if (!plan) return res.status(400).json({ error: 'Invalid plan' })

    // Resolve companyId from authenticated user (req.user set by auth middleware)
    const companyResult = await query('SELECT * FROM companies WHERE user_id = $1 LIMIT 1', [req.user.id])
    const userCompany = companyResult.rows[0]
    if (!userCompany) {
      return res.status(400).json({ error: 'Register your company profile before checkout' })
    }

    // Block operator's own entities from purchasing certification
    if (isBlockedCompany(userCompany.name)) {
      return res.status(403).json({ error: 'This company cannot be certified on this platform.' })
    }

    const requestedLevel = parseInt(String(planId).replace('level', ''), 10) || 1
    if (await refuseIfNotEligible(res, userCompany, { level: requestedLevel })) return

    const resolvedCompanyId = String(userCompany.id)

    const session = await getStripe().checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [{
        price_data: {
          currency:     'usd',
          product_data: { name: plan.name, description: 'MyDD Certification — Annual subscription' },
          unit_amount:  plan.price,
          recurring:    { interval: 'year' },
        },
        quantity: 1,
      }],
      mode: 'subscription',
      success_url: `${process.env.FRONTEND_URL || 'http://localhost:5173'}/dashboard?payment=success&plan=${planId}`,
      cancel_url:  `${process.env.FRONTEND_URL || 'http://localhost:5173'}/dashboard?payment=cancelled`,
      subscription_data: {
        metadata: {
          planId,
          companyId:        resolvedCompanyId,
          userId:           String(req.user.id),
          certificationId:  certificationId ? String(certificationId) : '',
          subscriptionType: 'company_certification',
        },
      },
      metadata: {
        planId,
        companyId:        resolvedCompanyId,
        userId:           String(req.user.id),
        certificationId:  certificationId ? String(certificationId) : '',
        subscriptionType: 'company_certification',
      },
      customer_email: req.user.email || undefined,
    })

    await query(
      `INSERT INTO payments (user_id, company_id, stripe_session_id, amount_cents, currency, plan_id, status, certification_id)
       VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7)
       ON CONFLICT (stripe_session_id)
       DO UPDATE SET
         amount_cents = EXCLUDED.amount_cents,
         currency = EXCLUDED.currency,
         plan_id = EXCLUDED.plan_id,
         certification_id = EXCLUDED.certification_id,
         updated_at = NOW()`,
      [req.user.id, parseInt(resolvedCompanyId, 10), session.id, plan.price, 'usd', planId, certificationId || null]
    )

    res.json({ url: session.url })
  } catch (err) {
    console.error(JSON.stringify({ event: 'payments.checkout.error', userId: req.user?.id, err: err.message, code: err.code, type: err.type }))
    if (err.message === 'Missing STRIPE_SECRET_KEY') {
      return res.status(500).json({ error: 'Server payment configuration is incomplete' })
    }

    if (err.type === 'StripeConnectionError' || err.code === 'ECONNRESET' || err.code === 'ETIMEDOUT') {
      return res.status(503).json({ error: 'Payment provider is temporarily unreachable. Please retry in a minute.' })
    }

    if (err.type === 'StripeAuthenticationError') {
      return res.status(500).json({ error: 'Payment configuration is invalid. Please contact support.' })
    }

    if (err.type === 'StripeInvalidRequestError') {
      return res.status(400).json({ error: 'Invalid payment request. Please refresh and try again.' })
    }

    res.status(500).json({ error: 'Payment session failed. Please try again later.' })
  }
})

router.post('/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  const sig = req.headers['stripe-signature']

  // Early guard: stripe-signature header must be present
  if (!sig) {
    console.warn(JSON.stringify({ event: 'stripe.webhook.rejected', reason: 'missing_header', path: '/api/payments/webhook', ts: new Date().toISOString() }))
    return res.status(400).send('Missing stripe-signature header')
  }

  let event
  try {
    if (!process.env.STRIPE_WEBHOOK_SECRET) {
      return res.status(500).send('Missing STRIPE_WEBHOOK_SECRET')
    }
    event = getStripe().webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET || '')
    console.log(JSON.stringify({
      event: 'stripe.webhook.received',
      stripeEventId: event.id,
      stripeEventType: event.type,
    }))
  } catch (err) {
    console.warn(JSON.stringify({ event: 'stripe.webhook.sig_failed', err: err.message, code: err.code, ts: new Date().toISOString() }))
    return res.status(400).send(`Webhook Error: ${err.message}`)
  }
  try {
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object
      const { planId, companyId, certificationId, userId } = session.metadata || {}
      const planLevel = levelFromPlanId(planId)
      console.log(JSON.stringify({
        event: 'stripe.payment.confirmed',
        message: 'webhook event received',
        stripeEventId: event.id,
        sessionId: session.id,
        planId,
        companyId,
        amountTotal: session.amount_total,
        currency: session.currency,
      }))

      const resolvedCompanyId = companyId ? parseInt(companyId, 10) : null
      const resolvedUserId = userId ? parseInt(userId, 10) : null
      const { subscriptionType: sesSubType, pacProfileId, nextTier, fromTier, missionId: metaMissionId } = session.metadata || {}

      // ── Mission fee payment ───────────────────────────────────────────────────
      if (sesSubType === 'mission_fee' && metaMissionId) {
        const missionId = parseInt(metaMissionId, 10)

        // Mark payment record completed
        await query(
          `UPDATE payments SET status = 'completed', stripe_payment_intent_id = $1, updated_at = NOW()
             WHERE stripe_session_id = $2`,
          [session.payment_intent ? String(session.payment_intent) : null, session.id]
        )

        // Confirm payment on the mission. The PAC commission is settled only once the
        // mission is also completed (lib/missionCommission.js), in either order.
        const mResult = await query(
          `UPDATE missions
              SET payment_confirmed_at = NOW(), updated_at = NOW()
            WHERE id = $1 AND payment_confirmed_at IS NULL
            RETURNING id, fee_usd, company_id, assigned_to, status`,
          [missionId]
        )
        const m = mResult.rows[0]
        console.log(JSON.stringify({
          event: 'mission.fee.confirmed', missionId, sessionId: session.id,
          feeUsd: m?.fee_usd, status: m?.status,
        }))

        if (m) {
          // Notify admin via DB notification
          query(`
            INSERT INTO notifications (user_id, type, title, body)
            SELECT id, 'info', $1, $2 FROM users WHERE role = 'admin' LIMIT 3
          `, [
            `Mission Fee Received: #${missionId}`,
            `Mission #${missionId} fee of $${m.fee_usd} paid and confirmed.`,
          ]).catch(() => {})

          // Email company: payment receipt
          query(
            `SELECT u.email, u.name, c.name AS company_name
               FROM companies c JOIN users u ON u.id = c.user_id
              WHERE c.id = $1`,
            [m.company_id]
          ).then(({ rows }) => {
            if (rows[0]) {
              sendMissionFeeReceipt({
                email:       rows[0].email,
                name:        rows[0].name,
                companyName: rows[0].company_name,
                feeUsd:      m.fee_usd,
                missionId,
              }).catch(() => {})
            }
          }).catch(() => {})

          // Mission already completed -> the commission is due now (the agent is notified there).
          await settleMissionCommission(missionId).catch(e =>
            console.error(JSON.stringify({ event: 'mission.commission.settle_error', missionId, err: e.message })))
        }

        return res.json({ received: true })
      }

      // ── Admin live test payment ($1, no business effect) ─────────────────────
      if (sesSubType === 'live_test') {
        await query(
          `UPDATE payments SET status = 'completed', stripe_payment_intent_id = $1, updated_at = NOW()
             WHERE stripe_session_id = $2`,
          [session.payment_intent ? String(session.payment_intent) : null, session.id]
        )
        console.log(JSON.stringify({
          event: 'payments.live_test.completed', sessionId: session.id,
          paymentIntent: session.payment_intent || null, amountTotal: session.amount_total,
          currency: session.currency, userId: resolvedUserId,
        }))
        return res.json({ received: true })
      }

      // ── PAC membership upgrade ────────────────────────────────────────────────
      if (sesSubType === 'pac_membership' && pacProfileId && nextTier) {
        const pacId = parseInt(pacProfileId, 10)

        // Retrieve subscription to stamp membership_expires + sub ID
        let membershipExpires = null
        const stripeSubId     = session.subscription || null
        if (stripeSubId) {
          try {
            const sub = await getStripe().subscriptions.retrieve(stripeSubId)
            membershipExpires = subscriptionPeriodEnd(sub)
          } catch (_) { /* non-blocking */ }
        }

        await query(
          `UPDATE pac_profiles
             SET pac_tier                 = $1,
                 kyc_status               = 'pending',
                 membership_stripe_sub_id = COALESCE($2, membership_stripe_sub_id),
                 membership_active        = TRUE,
                 membership_expires       = COALESCE($3, membership_expires),
                 updated_at               = NOW()
           WHERE id = $4`,
          [nextTier, stripeSubId, membershipExpires, pacId]
        )

        // Fetch agent info for notifications + email
        const agentResult = await query(
          `SELECT pp.full_name, u.email, u.id AS user_id
             FROM pac_profiles pp JOIN users u ON u.id = pp.user_id
            WHERE pp.id = $1 LIMIT 1`,
          [pacId]
        )
        const agent     = agentResult.rows[0] || {}
        const agentName = agent.full_name || agent.email || `PAC #${pacId}`

        // In-app notification to admins
        query(`
          INSERT INTO notifications (user_id, type, title, body)
          SELECT id, 'info', $1, $2
            FROM users WHERE role = 'admin' LIMIT 3
        `, [
          `PAC Upgrade Payment: ${nextTier}`,
          `${agentName} paid for ${nextTier} membership (from ${fromTier || '?'}). KYC review required.`,
        ]).catch(() => {})

        // Confirmation email to agent
        sendPacMembershipConfirmation({
          email: agent.email, agentName: agent.full_name, tier: nextTier, membershipExpires,
        }).catch(() => {})

        console.log(JSON.stringify({
          event: 'pac.upgrade.paid', pacId, fromTier, nextTier,
          stripeSubId, membershipExpires, sessionId: session.id, stripeEventId: event.id,
        }))

        return res.json({ received: true })
      }

      await query(
        `UPDATE payments
         SET status = 'completed',
             stripe_payment_intent_id = $1,
             updated_at = NOW()
         WHERE stripe_session_id = $2`,
        [session.payment_intent
          ? String(session.payment_intent)
          : await resolveInvoicePaymentIntent(session.invoice && (typeof session.invoice === 'object' ? session.invoice.id : session.invoice)),
         session.id]
      )

      if (!resolvedCompanyId || !planLevel) {
        return res.json({ received: true })
      }

      let effectiveCertificationId = certificationId ? parseInt(certificationId, 10) : null
      if (effectiveCertificationId) {
        await query(
          `UPDATE certifications
           SET status = 'submitted',
               payment_confirmed = TRUE,
               level = GREATEST(level, $1),
               updated_at = NOW()
           WHERE id = $2`,
          [planLevel, effectiveCertificationId]
        )
      } else {
        const createdCert = await query(
          `INSERT INTO certifications (company_id, level, status, payment_confirmed)
           VALUES ($1, $2, 'submitted', TRUE)
           RETURNING id`,
          [resolvedCompanyId, planLevel]
        )
        effectiveCertificationId = createdCert.rows[0].id
      }

      await query(
        `UPDATE payments
         SET certification_id = COALESCE(certification_id, $1),
             updated_at = NOW()
         WHERE stripe_session_id = $2`,
        [effectiveCertificationId, session.id]
      )

      let companyUserId = null

      // Update company certification level + mark verified + store Stripe customer_id
      await query(
        `UPDATE companies
         SET certification_level = GREATEST(certification_level, $1),
             verified_at = COALESCE(verified_at, NOW()),
             stripe_customer_id = COALESCE(stripe_customer_id, $3),
             updated_at = NOW()
         WHERE id = $2`,
        [planLevel, resolvedCompanyId, session.customer || null]
      )

      // Stamp certification with granted_at and expires_at (1 year)
      if (effectiveCertificationId) {
        await query(
          `UPDATE certifications
           SET status = 'active',
               granted_at = COALESCE(granted_at, NOW()),
               expires_at = COALESCE(expires_at, NOW() + INTERVAL '1 year'),
               updated_at = NOW()
           WHERE id = $1`,
          [effectiveCertificationId]
        )
      }

      const companyResult = await query('SELECT user_id FROM companies WHERE id = $1 LIMIT 1', [resolvedCompanyId])
      companyUserId = companyResult.rows[0]?.user_id || resolvedUserId || null

      console.log(JSON.stringify({
        event: 'company.certification.upgraded',
        companyId: resolvedCompanyId,
        certificationLevel: planLevel,
        certificationId: effectiveCertificationId,
        stripeEventId: event.id,
      }))

      const companyNameResult = await query('SELECT name, country FROM companies WHERE id = $1 LIMIT 1', [resolvedCompanyId])
      const companyRow = companyNameResult.rows[0] || {}

      // Level 3: auto-create a PAC site inspection mission (one per company max)
      if (planLevel === 3) {
        await query(
          `INSERT INTO missions (company_id, company_name, location, type, description, status, fee_usd, level, pac_tier_required)
           SELECT $1, $2, $3, 'site_inspection', $4, 'available', $5, 3, 'S3'
           WHERE NOT EXISTS (
             SELECT 1 FROM missions WHERE company_id = $1 AND type = 'site_inspection'
           )`,
          [
            resolvedCompanyId,
            companyRow.name || null,
            companyRow.country || null,
            `Site inspection for Level 3 certification — ${companyRow.name || 'company #' + resolvedCompanyId}`,
            MISSION_FEES_USD[3],
          ]
        ).catch((e) => console.error(JSON.stringify({ event: 'payments.mission_auto_create.error', err: e.message })))
        console.log(JSON.stringify({ event: 'mission.created', companyId: resolvedCompanyId, level: 3 }))
      }

      await sendPaymentConfirmation({
        email: session.customer_details?.email || session.customer_email || null,
        amountCents: session.amount_total || 0,
        level: planLevel,
        companyName: companyRow.name || null,
      })

      // Fire webhook events (fire-and-forget — never block the Stripe response)
      dispatchWebhook('cert.issued', {
        companyId:  resolvedCompanyId,
        level:      planLevel,
        status:     'active',
        certId:     effectiveCertificationId,
      })
      dispatchWebhook('cert.status_changed', {
        companyId:  resolvedCompanyId,
        level:      planLevel,
        oldStatus:  'pending',
        newStatus:  'active',
        certId:     effectiveCertificationId,
      })

      // Stripe Radar + dispute risk signals (if payment_intent is available)
      let stripeRiskLevel = null
      let stripeDisputed = false
      if (session.payment_intent) {
        try {
          const pi = await getStripe().paymentIntents.retrieve(session.payment_intent, { expand: ['latest_charge'] })
          const latestCharge = pi.latest_charge
          stripeRiskLevel = latestCharge?.outcome?.risk_level || null
          stripeDisputed = Boolean(latestCharge?.disputed)
          console.log(JSON.stringify({
            event: 'stripe.risk.signal',
            stripeEventId: event.id,
            paymentIntent: session.payment_intent,
            riskLevel: stripeRiskLevel,
            disputed: stripeDisputed,
          }))
        } catch (riskErr) {
          console.warn(JSON.stringify({ event: 'stripe.risk.fetch_failed', err: riskErr.message }))
        }
      }

      await checkFraud({
        userId: companyUserId,
        companyId: companyId ? parseInt(companyId, 10) : null,
        action: 'stripe_webhook',
        stripeRiskLevel,
        stripeDisputed,
      }).catch((fraudErr) => {
        console.error(JSON.stringify({ event: 'payments.fraud_check.error', err: fraudErr.message }))
      })
    }

    if (event.type === 'payment_intent.payment_failed') {
      const pi = event.data.object
      await query(
        `UPDATE payments
         SET status = 'failed',
             stripe_payment_intent_id = $1,
             updated_at = NOW()
         WHERE stripe_payment_intent_id = $1 OR stripe_session_id = $2`,
        [String(pi.id), pi.metadata?.checkout_session_id || '']
      )
    }

    // ── invoice.payment_failed — PAC membership non-payment ────────────────────
    // Stripe retries 3× over ~14 days by default. On the final failure Stripe
    // sends this event. We record the failure date. A separate nightly cron
    // (or the subscription.deleted event) handles final demotion.
    // We implement immediate demotion on the 4th attempt (dunning exhausted):
    //   attempt_count >= 4 → downgrade + suspend + email
    if (event.type === 'invoice.payment_failed') {
      const invoice = event.data.object
      const failedSubId = subscriptionIdOf(invoice)
      if (!failedSubId) {
        return res.json({ received: true })
      }
      const pacResult = await query(
        `SELECT pp.id, pp.pac_tier, pp.full_name, u.email, u.id AS user_id
         FROM pac_profiles pp
         JOIN users u ON u.id = pp.user_id
         WHERE pp.membership_stripe_sub_id = $1 LIMIT 1`,
        [failedSubId]
      )
      if (!pacResult.rows[0]) {
        return res.json({ received: true }) // not a PAC subscription — ignore
      }
      const pac          = pacResult.rows[0]
      const attemptCount = invoice.attempt_count || 1

      console.log(JSON.stringify({
        event:        'pac.membership.payment_failed',
        pacId:        pac.id,
        tier:         pac.pac_tier,
        attemptCount,
        invoiceId:    invoice.id,
      }))

      // On attempt 3+ (Stripe default max is 4) — downgrade the agent
      if (attemptCount >= 3) {
        const downTier = tierBelow(pac.pac_tier)
        const downCommission = PAC_TIERS[downTier].commission_rate
        const downMaxSup     = PAC_TIERS[downTier].max_supervised

        await query(
          `UPDATE pac_profiles SET
             membership_active         = FALSE,
             pac_tier                  = $1,
             commission_rate           = $2,
             max_supervised            = $3,
             license_suspended_at      = NOW(),
             license_suspended_tier    = $4,
             updated_at                = NOW()
           WHERE id = $5`,
          [downTier, downCommission, downMaxSup, pac.pac_tier, pac.id]
        )
        sendLicenseSuspended({
          email:     pac.email,
          full_name: pac.full_name,
          tier:      pac.pac_tier,
        }).catch(() => {})
        console.log(JSON.stringify({ event: 'pac.membership.demoted', pacId: pac.id, from: pac.pac_tier, to: downTier }))
      }
      return res.json({ received: true })
    }

    if (event.type === 'charge.refunded') {
      const charge = event.data.object
      await query(
        `UPDATE payments
         SET status = 'refunded',
             updated_at = NOW()
         WHERE stripe_payment_intent_id = $1`,
        [String(charge.payment_intent || '')]
      )
    }

    // ── invoice.paid ────────────────────────────────────────────────────────────
    // Fires when a subscription renews automatically (or first invoice on subscribe).
    // Handles two subscription types:
    //   - trader_portal  → activate/renew trader access on users table
    //   - company cert   → extend certification by 1 year on certifications table
    if (event.type === 'invoice.paid') {
      const invoice = event.data.object

      // Only process subscription invoices (not one-time charges). The subscription ID,
      // our metadata and the period end are read in both API shapes (lib/stripeInvoice.js).
      const subscriptionId = subscriptionIdOf(invoice)
      if (!subscriptionId) {
        console.log(JSON.stringify({ event: 'stripe.invoice.paid.skipped', reason: 'no_subscription', invoiceId: invoice.id }))
        return res.json({ received: true })
      }

      const customerId = invoice.customer
      if (!customerId) {
        console.warn(JSON.stringify({ event: 'stripe.invoice.paid.no_customer', invoiceId: invoice.id }))
        return res.json({ received: true })
      }

      // Resolve plan from subscription line items metadata or price metadata
      const meta            = invoiceMetadata(invoice)
      const planId          = meta.planId || null
      const subscriptionType = meta.subscriptionType || null
      // End of the paid period: from the invoice line, else from the subscription.
      const periodEndOf = async () => invoicePeriodEnd(invoice)
        || subscriptionPeriodEnd(await getStripe().subscriptions.retrieve(subscriptionId))
      const isTrader        = subscriptionType === 'trader_portal'
                           || planId === 'trader_monthly'
                           || planId === 'trader_annual'
      const isPacMembership = subscriptionType === 'pac_membership'
                           || planId === 'pac_s2_annual'
                           || planId === 'pac_s3_annual'

      // ── PAC membership renewal ────────────────────────────────────────────────
      if (isPacMembership) {
        const periodEnd = await periodEndOf()
        // By subscription ID; on the first invoice checkout.session.completed may not have
        // stored it yet, so fall back to the profile named in the subscription metadata.
        const pacResult = await query(
          `SELECT pp.id, pp.user_id, pp.pac_tier, pp.full_name, pp.license_suspended_at,
                  pp.license_suspended_tier, pp.membership_active, u.email
           FROM pac_profiles pp
           JOIN users u ON u.id = pp.user_id
           WHERE pp.membership_stripe_sub_id = $1
              OR (pp.membership_stripe_sub_id IS NULL AND pp.id = $2)
           ORDER BY (pp.membership_stripe_sub_id = $1) DESC NULLS LAST
           LIMIT 1`,
          [subscriptionId, parseInt(meta.pacProfileId, 10) || null]
        )
        const pac = pacResult.rows[0]
        if (!pac) {
          console.warn(JSON.stringify({ event: 'stripe.invoice.paid.pac_not_found', subId: subscriptionId, invoiceId: invoice.id }))
          return res.json({ received: true })
        }

        const isReinstatement = !pac.membership_active && pac.license_suspended_at
        const reinstatedTier  = normalizeTier(pac.license_suspended_tier || pac.pac_tier)
        const tierCfg = reinstatedTier && reinstatedTier !== 'S1' ? PAC_TIERS[reinstatedTier] : null

        await query(
          `UPDATE pac_profiles
             SET membership_active         = TRUE,
                 membership_expires        = $1,
                 pac_tier                  = CASE WHEN $3 IS NOT NULL THEN $3 ELSE pac_tier END,
                 commission_rate           = CASE WHEN $4::numeric IS NOT NULL THEN $4 ELSE commission_rate END,
                 max_supervised            = CASE WHEN $5::int IS NOT NULL THEN $5 ELSE max_supervised END,
                 license_suspended_at      = NULL,
                 license_suspended_tier    = NULL,
                 membership_stripe_sub_id  = COALESCE(membership_stripe_sub_id, $6),
                 updated_at                = NOW()
           WHERE id = $2`,
          [periodEnd, pac.id,
           isReinstatement ? reinstatedTier : null,
           isReinstatement ? tierCfg?.commission_rate ?? null : null,
           isReinstatement ? tierCfg?.max_supervised ?? null : null,
           subscriptionId]
        )
        await recordInvoicePayment(invoice, {
          userId: pac.user_id,
          planId: planId || `pac_${String(reinstatedTier || pac.pac_tier || '').toLowerCase()}_annual`,
        })
        if (isReinstatement) {
          sendLicenseReinstated({ email: pac.email, full_name: pac.full_name, tier: reinstatedTier }).catch(() => {})
          console.log(JSON.stringify({ event: 'pac.membership.reinstated', pacId: pac.id, tier: reinstatedTier, invoiceId: invoice.id }))
        } else {
          console.log(JSON.stringify({ event: 'pac.membership.renewed', pacId: pac.id, pac_tier: pac.pac_tier, periodEnd, invoiceId: invoice.id }))
        }
        return res.json({ received: true })
      }

      // ── TRADER subscription ──────────────────────────────────────────────────
      if (isTrader) {
        // The trader named in the subscription metadata first, then by Stripe customer.
        let user = null
        const metaUserId = parseInt(meta.userId, 10)
        if (metaUserId) {
          const byId = await query(
            "SELECT id, email, name FROM users WHERE id = $1 AND role = 'trader' LIMIT 1", [metaUserId])
          user = byId.rows[0] || null
        }
        if (!user) {
          const userResult = await query(
            'SELECT id, email, name FROM users WHERE stripe_customer_id = $1 LIMIT 1',
            [customerId]
          )
          user = userResult.rows[0] || null
        }

        // First invoice: store stripe_customer_id on the user
        if (!user) {
          // Try to find by email from invoice
          const email = invoice.customer_email
          if (email) {
            const byEmail = await query('SELECT id, email, name FROM users WHERE email = $1 LIMIT 1', [email])
            user = byEmail.rows[0]
          }
          if (user) {
            await query('UPDATE users SET stripe_customer_id = $1 WHERE id = $2', [customerId, user.id])
          }
        }

        if (!user) {
          console.warn(JSON.stringify({ event: 'stripe.invoice.paid.trader_not_found', customerId, invoiceId: invoice.id }))
          return res.json({ received: true })
        }

        const periodEnd = await periodEndOf()

        await query(
          `UPDATE users
           SET stripe_customer_id      = $1,
               stripe_subscription_id  = $2,
               subscription_status     = 'active',
               subscription_plan       = $3,
               subscription_period_end = $4,
               updated_at              = NOW()
           WHERE id = $5`,
          [customerId, subscriptionId, planId || 'trader_monthly', periodEnd, user.id]
        )

        await recordInvoicePayment(invoice, { userId: user.id, planId: planId || 'trader_monthly' })

        console.log(JSON.stringify({
          event:          'trader.subscription.activated',
          userId:         user.id,
          planId,
          invoiceId:      invoice.id,
          subscriptionId,
          periodEnd,
        }))

        return res.json({ received: true })
      }

      // ── COMPANY certification subscription ───────────────────────────────────
      // The first invoice of a certification subscription is the payment that
      // checkout.session.completed already recorded (payment row + active certificate
      // valid one year). Handling it here too would record the money twice and push
      // the expiry to two years, so only renewals are processed.
      if (invoice.billing_reason === 'subscription_create') {
        console.log(JSON.stringify({
          event: 'stripe.invoice.paid.first_certification_invoice', invoiceId: invoice.id,
          subscriptionId, handledBy: 'checkout.session.completed',
        }))
        return res.json({ received: true })
      }

      const planLevel = levelFromPlanId(planId)

      const companyResult = await query(
        `SELECT id, name, user_id FROM companies
          WHERE stripe_customer_id = $1 OR id = $2
          ORDER BY (stripe_customer_id = $1) DESC NULLS LAST
          LIMIT 1`,
        [customerId, parseInt(meta.companyId, 10) || null]
      )
      const company = companyResult.rows[0]

      if (!company) {
        console.warn(JSON.stringify({
          event:      'stripe.invoice.paid.company_not_found',
          customerId,
          invoiceId:  invoice.id,
        }))
        return res.json({ received: true })
      }

      console.log(JSON.stringify({
        event:          'stripe.invoice.paid',
        invoiceId:      invoice.id,
        customerId,
        companyId:      company.id,
        subscriptionId,
        amountPaid:     invoice.amount_paid,
        planId,
        planLevel,
      }))

      // Record the payment row (idempotent via invoice.id as unique key)
      await query(
        `INSERT INTO payments
           (user_id, company_id, stripe_session_id, stripe_payment_intent_id,
            amount_cents, currency, plan_id, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'completed')
         ON CONFLICT (stripe_session_id) DO NOTHING`,
        [
          company.user_id,
          company.id,
          invoice.id,
          await resolveInvoicePaymentIntent(invoice),
          invoice.amount_paid || 0,
          invoice.currency || 'usd',
          planId || null,
        ]
      )

      // Extend or create certification: push expires_at forward by 1 year
      if (planLevel) {
        const certResult = await query(
          `SELECT id, expires_at FROM certifications
           WHERE company_id = $1
             AND level = $2
             AND status IN ('active', 'expired')
           ORDER BY created_at DESC
           LIMIT 1`,
          [company.id, planLevel]
        )
        const cert = certResult.rows[0]

        if (cert) {
          await query(
            `UPDATE certifications
             SET expires_at  = GREATEST(expires_at, NOW()) + INTERVAL '1 year',
                 status      = 'active',
                 updated_at  = NOW()
             WHERE id = $1`,
            [cert.id]
          )
          console.log(JSON.stringify({
            event:           'certification.renewed',
            companyId:       company.id,
            certificationId: cert.id,
            planLevel,
            invoiceId:       invoice.id,
          }))
          await query(
            `UPDATE payments SET certification_id = $1 WHERE stripe_session_id = $2`,
            [cert.id, invoice.id]
          )
        } else {
          const newCert = await query(
            `INSERT INTO certifications (company_id, level, status, payment_confirmed, granted_at, expires_at)
             VALUES ($1, $2, 'active', TRUE, NOW(), NOW() + INTERVAL '1 year')
             RETURNING id`,
            [company.id, planLevel]
          )
          const newCertId = newCert.rows[0]?.id
          console.log(JSON.stringify({
            event:           'certification.created_via_subscription',
            companyId:       company.id,
            certificationId: newCertId,
            planLevel,
            invoiceId:       invoice.id,
          }))
          await query(
            `UPDATE payments SET certification_id = $1 WHERE stripe_session_id = $2`,
            [newCertId, invoice.id]
          )
        }

        await query(
          `UPDATE companies
           SET certification_level = GREATEST(certification_level, $1),
               updated_at          = NOW()
           WHERE id = $2`,
          [planLevel, company.id]
        )
      }

      await sendPaymentConfirmation({
        email:       invoice.customer_email || null,
        amountCents: invoice.amount_paid || 0,
        level:       planLevel,
        companyName: company.name || null,
      }).catch((mailErr) => {
        console.error(JSON.stringify({ event: 'invoice.paid.mail_failed', err: mailErr.message }))
      })
    }

    // ── customer.subscription.deleted ───────────────────────────────────────────
    // Fires when a subscription is cancelled (immediately or at period end).
    // Handles both trader portal cancellation and company certification expiry.
    if (event.type === 'customer.subscription.deleted') {
      const subscription = event.data.object
      const customerId   = subscription.customer

      if (!customerId) {
        console.warn(JSON.stringify({ event: 'stripe.subscription.deleted.no_customer', subscriptionId: subscription.id }))
        return res.json({ received: true })
      }

      // Check if this is a PAC membership subscription (match by sub ID directly)
      const pacSubResult = await query(
        `SELECT id, pac_tier, full_name FROM pac_profiles
          WHERE membership_stripe_sub_id = $1 LIMIT 1`,
        [subscription.id]
      )
      if (pacSubResult.rows[0]) {
        const pac = pacSubResult.rows[0]
        await query(
          `UPDATE pac_profiles
             SET membership_active = FALSE,
                 kyc_status        = 'suspended',
                 updated_at        = NOW()
           WHERE id = $1`,
          [pac.id]
        )
        console.log(JSON.stringify({ event: 'pac.membership.cancelled', pacId: pac.id, pac_tier: pac.pac_tier, subscriptionId: subscription.id }))
        return res.json({ received: true })
      }

      // Check if this is a trader subscription
      const traderResult = await query(
        'SELECT id, name FROM users WHERE stripe_customer_id = $1 AND role = $2 LIMIT 1',
        [customerId, 'trader']
      )
      const traderUser = traderResult.rows[0]

      if (traderUser) {
        await query(
          `UPDATE users
           SET subscription_status    = 'cancelled',
               stripe_subscription_id = NULL,
               updated_at             = NOW()
           WHERE id = $1`,
          [traderUser.id]
        )
        console.log(JSON.stringify({
          event:          'trader.subscription.cancelled',
          userId:         traderUser.id,
          subscriptionId: subscription.id,
        }))
        return res.json({ received: true })
      }

      // Otherwise treat as company certification subscription
      const companyResult = await query(
        'SELECT id, name FROM companies WHERE stripe_customer_id = $1 LIMIT 1',
        [customerId]
      )
      const company = companyResult.rows[0]

      if (!company) {
        console.warn(JSON.stringify({
          event:          'stripe.subscription.deleted.entity_not_found',
          customerId,
          subscriptionId: subscription.id,
        }))
        return res.json({ received: true })
      }

      await query(
        `UPDATE certifications
         SET status     = 'expired',
             updated_at = NOW()
         WHERE company_id = $1
           AND status = 'active'`,
        [company.id]
      )

      await query(
        `UPDATE companies
         SET certification_level = 0,
             updated_at          = NOW()
         WHERE id = $1`,
        [company.id]
      )

      console.log(JSON.stringify({
        event:          'subscription.cancelled',
        companyId:      company.id,
        companyName:    company.name,
        subscriptionId: subscription.id,
        customerId,
      }))
    }

    res.json({ received: true })
  } catch (err) {
    console.error(JSON.stringify({ event: 'stripe.webhook.processing_error', err: err.message }))
    res.status(500).send('Webhook processing failed')
  }
})

router.get('/stats', async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' })
  try {
    const stats = await query('SELECT * FROM revenue_stats LIMIT 1')
    const row = stats.rows[0] || {
      revenue_total_cents: 0,
      revenue_total_usd: 0,
      payments_completed: 0,
    }
    res.json({
      revenue_total_cents: parseInt(row.revenue_total_cents || '0', 10),
      revenue_total_usd: parseFloat(row.revenue_total_usd || 0),
      payments_completed: parseInt(row.payments_completed || '0', 10),
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'payments.stats.error', err: err.message }))
    res.status(500).json({ error: 'Failed to load payment stats' })
  }
})

// POST /api/payments/portal — Stripe Customer Portal for billing history & receipts
router.post('/portal', auth, async (req, res) => {
  try {
    const stripe = getStripe()

    // Look up stripe_customer_id stored on their company
    const companyResult = await query(
      'SELECT stripe_customer_id FROM companies WHERE user_id = $1 LIMIT 1',
      [req.user.id]
    )
    let customerId = companyResult.rows[0]?.stripe_customer_id

    // Fallback: search Stripe by email
    if (!customerId && req.user.email) {
      const customers = await stripe.customers.list({ email: req.user.email, limit: 1 })
      if (customers.data.length) {
        customerId = customers.data[0].id
        // Persist for next time
        if (companyResult.rows[0]) {
          await query(
            'UPDATE companies SET stripe_customer_id = $1 WHERE user_id = $2',
            [customerId, req.user.id]
          ).catch(() => {})
        }
      }
    }

    if (!customerId) {
      return res.status(404).json({ error: 'No billing account found. Complete a payment first.' })
    }

    const session = await stripe.billingPortal.sessions.create({
      customer:   customerId,
      return_url: `${process.env.FRONTEND_URL || 'http://localhost:5173'}/dashboard`,
    })
    res.json({ url: session.url })
  } catch (err) {
    console.error(JSON.stringify({ event: 'payments.portal.error', userId: req.user?.id, err: err.message }))
    if (err.type === 'StripeInvalidRequestError') {
      return res.status(400).json({ error: 'Billing portal unavailable. Please contact support.' })
    }
    res.status(500).json({ error: 'Failed to open billing portal' })
  }
})

// ── POST /api/payments/renewal-checkout ──────────────────────────────────────
// Creates a Stripe Checkout session specifically for renewing an active or
// recently-expired certification. The new session links to the existing cert
// so the webhook can extend expires_at rather than creating a duplicate cert.
router.post('/renewal-checkout', auth, validate(schemas.renewalCheckout), async (req, res) => {
  try {
    const companyResult = await query(
      'SELECT * FROM companies WHERE user_id = $1 LIMIT 1',
      [req.user.id]
    )
    const company = companyResult.rows[0]
    if (!company) return res.status(400).json({ error: 'No company profile found' })

    if (isBlockedCompany(company.name)) {
      return res.status(403).json({ error: 'This company cannot be certified on this platform.' })
    }

    // Find the most recent cert that is active or expired (reneweable)
    const certResult = await query(
      `SELECT id, level, status, expires_at
         FROM certifications
        WHERE company_id = $1
          AND status IN ('active', 'expired')
        ORDER BY created_at DESC
        LIMIT 1`,
      [company.id]
    )
    const cert = certResult.rows[0]
    if (!cert) return res.status(404).json({ error: 'No certification eligible for renewal' })

    if (await refuseIfNotEligible(res, company, { level: cert.level })) return

    const planMap = { 1: 'level1', 2: 'level2', 3: 'level3' }
    const planId  = planMap[cert.level]
    const plan    = PLANS[planId]
    if (!plan) return res.status(400).json({ error: 'Unknown certification level' })

    const session = await getStripe().checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [{
        price_data: {
          currency:     'usd',
          product_data: {
            name:        `${plan.name} — Renewal`,
            description: `Renewing annual certification for ${company.name}`,
          },
          unit_amount: plan.price,
          recurring:   { interval: 'year' },
        },
        quantity: 1,
      }],
      mode: 'subscription',
      success_url: `${process.env.FRONTEND_URL || 'http://localhost:5173'}/dashboard?payment=success&plan=${planId}&renewal=1`,
      cancel_url:  `${process.env.FRONTEND_URL || 'http://localhost:5173'}/dashboard?payment=cancelled`,
      subscription_data: {
        metadata: {
          planId,
          companyId:        String(company.id),
          userId:           String(req.user.id),
          certificationId:  String(cert.id),
          isRenewal:        'true',
          subscriptionType: 'company_certification',
        },
      },
      metadata: {
        planId,
        companyId:        String(company.id),
        userId:           String(req.user.id),
        certificationId:  String(cert.id),
        isRenewal:        'true',
        subscriptionType: 'company_certification',
      },
      customer_email: req.user.email || undefined,
    })

    await query(
      `INSERT INTO payments (user_id, company_id, stripe_session_id, amount_cents, currency, plan_id, status, certification_id)
       VALUES ($1, $2, $3, $4, 'usd', $5, 'pending', $6)
       ON CONFLICT (stripe_session_id) DO NOTHING`,
      [req.user.id, company.id, session.id, plan.price, planId, cert.id]
    )

    res.json({ url: session.url, certId: cert.id, level: cert.level })
  } catch (err) {
    console.error(JSON.stringify({ event: 'payments.renewal_checkout.error', userId: req.user?.id, err: err.message }))
    if (err.message === 'Missing STRIPE_SECRET_KEY') {
      return res.status(500).json({ error: 'Server payment configuration is incomplete' })
    }
    res.status(500).json({ error: 'Failed to create renewal session' })
  }
})

// ── POST /api/payments/trader-checkout ───────────────────────────────────────
// Creates a Stripe Subscription Checkout session for Trader Portal access.
// planId: 'trader_monthly' ($49/mo) or 'trader_annual' ($499/yr)
// On success Stripe fires invoice.paid → we activate the user's subscription.
router.post('/trader-checkout', auth, async (req, res) => {
  try {
    if (req.user.role !== 'trader') {
      return res.status(403).json({ error: 'Only trader accounts can subscribe to the Trader Portal' })
    }

    const { planId } = req.body
    if (!planId || !TRADER_PLANS[planId]) {
      return res.status(400).json({ error: 'Invalid planId. Use trader_monthly or trader_annual' })
    }

    const plan = TRADER_PLANS[planId]

    const session = await getStripe().checkout.sessions.create({
      payment_method_types: ['card'],
      mode: 'subscription',
      line_items: [{
        price_data: {
          currency:    'usd',
          product_data: { name: plan.name, description: 'MyDD Trader Portal access' },
          unit_amount:  plan.price,
          recurring:    { interval: plan.interval },
        },
        quantity: 1,
      }],
      success_url: `${process.env.FRONTEND_URL || 'http://localhost:5173'}/trader?subscription=success&plan=${planId}`,
      cancel_url:  `${process.env.FRONTEND_URL || 'http://localhost:5173'}/trader?subscription=cancelled`,
      customer_email: req.user.email || undefined,
      metadata: {
        userId: String(req.user.id),
        planId,
        subscriptionType: 'trader_portal',
      },
      // Copied onto the subscription so invoice.paid can tell it is a trader plan.
      subscription_data: {
        metadata: { userId: String(req.user.id), planId, subscriptionType: 'trader_portal' },
      },
    })

    console.log(JSON.stringify({
      event:   'trader.checkout.created',
      userId:  req.user.id,
      planId,
      session: session.id,
    }))

    res.json({ url: session.url })
  } catch (err) {
    console.error(JSON.stringify({ event: 'payments.trader_checkout.error', userId: req.user?.id, err: err.message }))
    if (err.message === 'Missing STRIPE_SECRET_KEY') {
      return res.status(500).json({ error: 'Server payment configuration is incomplete' })
    }
    res.status(500).json({ error: 'Failed to create trader subscription session' })
  }
})

// ── GET /api/payments/trader-subscription ────────────────────────────────────
// Returns the current trader's subscription status (used by frontend gating).
router.get('/trader-subscription', auth, async (req, res) => {
  try {
    if (req.user.role !== 'trader' && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Forbidden' })
    }
    const result = await query(
      `SELECT subscription_status, subscription_plan, subscription_period_end
         FROM users WHERE id = $1`,
      [req.user.id]
    )
    const row = result.rows[0] || {}
    res.json({
      status:    row.subscription_status    || 'inactive',
      plan:      row.subscription_plan      || null,
      periodEnd: row.subscription_period_end || null,
      active:    row.subscription_status === 'active',
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'payments.trader_subscription.error', userId: req.user?.id, err: err.message }))
    res.status(500).json({ error: 'Failed to load subscription status' })
  }
})

// ── POST /api/payments/pac-upgrade-checkout ──────────────────────────────────
// Creates a Stripe Checkout Session for a PAC tier upgrade (S1→S2 or S2→S3).
// The agent is redirected to Stripe; on payment the webhook sets
// kyc_status='pending' and notifies admins.
// ─────────────────────────────────────────────────────────────────────────────
const PAC_PRICE_IDS = {
  S2: process.env[PAC_TIERS.S2.stripe_price_env],
  S3: process.env[PAC_TIERS.S3.stripe_price_env],
}
const PAC_UPGRADE_NAMES = {
  S2: `MyDD PAC Certified S2 — Annual Membership ($${PAC_TIERS.S2.annual_fee_usd}/yr)`,
  S3: `MyDD PAC Senior S3 — Annual Membership ($${PAC_TIERS.S3.annual_fee_usd}/yr)`,
}

router.post('/pac-upgrade-checkout', auth, requirePacMFA, async (req, res) => {
  try {
    if (req.user.role !== 'pac') {
      return res.status(403).json({ error: 'Only PAC agents can upgrade' })
    }

    // Fetch current PAC profile (include founder fields for bypass check)
    const { rows: pacRows } = await query(
      `SELECT pp.id, pp.pac_tier, pp.kyc_status, pp.is_founder,
              pp.founder_exemption_expires, u.email
         FROM pac_profiles pp JOIN users u ON u.id = pp.user_id
        WHERE pp.user_id = $1 LIMIT 1`,
      [req.user.id]
    )
    const pac = pacRows[0]
    if (!pac) return res.status(403).json({ error: 'PAC profile not found' })

    const nextTier = tierConfig(pac.pac_tier)?.next ?? null
    if (!nextTier) return res.status(400).json({ error: 'Already at maximum tier (S3)' })

    // ── Founder bypass — skip Stripe for S3 if active Y1 exemption ───────────
    if (nextTier === 'S3' && pac.is_founder && pac.founder_exemption_expires > new Date()) {
      await query(
        `UPDATE pac_profiles SET
           pac_tier          = 'S3',
           membership_active = TRUE,
           membership_expires = founder_exemption_expires,
           kyc_status        = 'pending',
           updated_at        = NOW()
         WHERE user_id = $1`,
        [req.user.id]
      )
      return res.json({
        activated: true,
        founder:   true,
        message:   'S3 Founder membership activated — KYC review in progress',
      })
    }

    // Every upgrade criterion must be met (lib/pacProgress.js — same checklist as /api/pac/progress)
    const progress = await loadProgress(query, req.user.id)
    if (!progress || !progress.eligible) {
      return res.status(400).json(progress ? unmetResponse(progress) : { error: 'PAC profile not found' })
    }

    const priceId = PAC_PRICE_IDS[nextTier]
    if (!priceId) {
      console.error(JSON.stringify({ event: 'pac.upgrade_checkout.missing_price', nextTier }))
      return res.status(500).json({ error: 'Membership price not configured. Please contact support.' })
    }

    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173'
    const session = await getStripe().checkout.sessions.create({
      payment_method_types: ['card'],
      mode: 'subscription',
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${frontendUrl}/pac?upgrade=success&tier=${nextTier}`,
      cancel_url:  `${frontendUrl}/pac?upgrade=cancelled`,
      customer_email: pac.email || undefined,
      metadata: {
        userId:           String(req.user.id),
        pacProfileId:     String(pac.id),
        fromTier:         pac.pac_tier,
        nextTier,
        subscriptionType: 'pac_membership',
      },
      // Copied onto the subscription so invoice.paid can find the agent and the plan.
      subscription_data: {
        metadata: {
          userId:           String(req.user.id),
          pacProfileId:     String(pac.id),
          planId:           `pac_${String(nextTier).toLowerCase()}_annual`,
          subscriptionType: 'pac_membership',
        },
      },
    })

    console.log(JSON.stringify({
      event:     'pac.upgrade_checkout.created',
      userId:    req.user.id,
      fromTier:  pac.pac_tier,
      nextTier,
      sessionId: session.id,
    }))

    res.json({ url: session.url })
  } catch (err) {
    console.error(JSON.stringify({ event: 'pac.upgrade_checkout.error', userId: req.user?.id, err: err.message }))
    if (err.message === 'Missing STRIPE_SECRET_KEY') {
      return res.status(500).json({ error: 'Server payment configuration is incomplete' })
    }
    res.status(500).json({ error: 'Failed to create upgrade session. Please try again.' })
  }
})

// ── GET /api/payments/history ────────────────────────────────────────────────
// Returns the authenticated company's own payment history.
// Companies only see their own payments; no admin required.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/history', auth, async (req, res) => {
  try {
    if (req.user.role !== 'company' && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Only company accounts can access payment history' })
    }

    // Resolve company_id for this user
    const companyResult = await query(
      `SELECT id FROM companies WHERE user_id = $1 LIMIT 1`,
      [req.user.id]
    )
    const company = companyResult.rows[0]
    if (!company) return res.json({ payments: [], total: 0 })

    const { rows } = await query(
      `SELECT
           p.id,
           p.amount_cents,
           p.currency,
           p.status,
           p.plan_id,
           p.stripe_session_id,
           p.stripe_payment_intent_id,
           p.created_at,
           c.level  AS certification_level
         FROM payments p
         LEFT JOIN certifications c ON c.id = p.certification_id
        WHERE p.company_id = $1
        ORDER BY p.created_at DESC
        LIMIT 50`,
      [company.id]
    )

    const PLAN_LABELS = { level1: 'Level 1 — Document Verification', level2: 'Level 2 — KYC Full Validation', level3: 'Level 3 — Physical Site Inspection' }

    res.json({
      payments: rows.map(r => ({
        id:                 r.id,
        amount_usd:         (Number(r.amount_cents) / 100).toFixed(2),
        currency:           r.currency || 'usd',
        status:             r.status,
        plan_id:            r.plan_id,
        plan_label:         PLAN_LABELS[r.plan_id] || r.plan_id || 'Certification',
        certification_level: r.certification_level,
        stripe_session_id:  r.stripe_session_id,
        created_at:         r.created_at,
      })),
      total: rows.length,
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'payments.history.error', userId: req.user?.id, err: err.message }))
    res.status(500).json({ error: 'Failed to load payment history' })
  }
})

// ── POST /api/payments/mission-checkout ──────────────────────────────────────
// Creates a Stripe one-time Checkout session for a PAC mission fee.
// The company must own the mission. On success the webhook sets payment_confirmed_at.
/**
 * POST /api/payments/live-test-checkout
 * Admin-only $1.00 USD one-time payment to verify the live payment chain
 * (Checkout → webhook → payments row → refund → status 'refunded').
 * Grants nothing: no plan level, no subscription, no company.
 */
const LIVE_TEST_AMOUNT_CENTS = 100

router.post('/live-test-checkout', auth, requireAdminMFA, async (req, res) => {
  try {
    const frontend = process.env.FRONTEND_URL || 'http://localhost:5173'
    const session = await getStripe().checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [{
        price_data: {
          currency:     'usd',
          product_data: { name: 'MyDD — Live payment test', description: 'Internal test, refunded' },
          unit_amount:  LIVE_TEST_AMOUNT_CENTS,
        },
        quantity: 1,
      }],
      mode: 'payment',
      success_url: `${frontend}/admin?payment=live_test_success`,
      cancel_url:  `${frontend}/admin?payment=cancelled`,
      metadata: { subscriptionType: 'live_test', userId: String(req.user.id) },
      customer_email: req.user.email || undefined,
    })

    await query(
      `INSERT INTO payments (user_id, stripe_session_id, amount_cents, currency, plan_id, status)
       VALUES ($1, $2, $3, 'usd', 'live_test', 'pending')
       ON CONFLICT (stripe_session_id) DO NOTHING`,
      [req.user.id, session.id, LIVE_TEST_AMOUNT_CENTS]
    )
    console.log(JSON.stringify({ event: 'payments.live_test.checkout', userId: req.user.id, sessionId: session.id }))
    res.json({ url: session.url })
  } catch (err) {
    console.error(JSON.stringify({ event: 'payments.live_test.error', userId: req.user?.id, err: err.message, type: err.type }))
    res.status(500).json({ error: 'Could not start the test payment' })
  }
})

router.post('/mission-checkout', auth, validate(schemas.missionCheckout), async (req, res) => {
  try {
    const { missionId } = req.body

    // Only company role can pay mission fees
    if (req.user.role !== 'company') {
      return res.status(403).json({ error: 'Only company accounts can pay mission fees' })
    }

    const companyResult = await query(
      'SELECT id, name FROM companies WHERE user_id = $1 LIMIT 1',
      [req.user.id]
    )
    const company = companyResult.rows[0]
    if (!company) return res.status(400).json({ error: 'No company profile found' })

    // Verify the mission belongs to this company and is payable
    const missionResult = await query(
      `SELECT id, title, fee_usd, payment_confirmed_at, status
         FROM missions
        WHERE id = $1 AND company_id = $2
        LIMIT 1`,
      [missionId, company.id]
    )
    const mission = missionResult.rows[0]
    if (!mission) return res.status(404).json({ error: 'Mission not found' })
    if (mission.payment_confirmed_at) {
      return res.status(409).json({ error: 'Mission fee already paid' })
    }
    if (mission.status === 'cancelled') {
      return res.status(409).json({ error: 'Mission cancelled', code: 'MISSION_CANCELLED' })
    }

    // No silent default: a mission without a fee is not payable (fees come from
    // lib/missionFees.js when the mission is created).
    const feeUsd = Number(mission.fee_usd)
    if (!(feeUsd > 0)) return res.status(409).json({ error: 'Mission fee not set' })
    const amountCents = feeUsd * 100
    const missionLabel = mission.title || `Mission #${mission.id}`

    const session = await getStripe().checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [{
        price_data: {
          currency:     'usd',
          product_data: {
            name:        `MyDD Audit Fee — ${missionLabel}`,
            description: `On-site audit mission for ${company.name}`,
          },
          unit_amount: amountCents,
        },
        quantity: 1,
      }],
      mode: 'payment',
      success_url: `${process.env.FRONTEND_URL || 'http://localhost:5173'}/dashboard?payment=success&mission=${mission.id}`,
      cancel_url:  `${process.env.FRONTEND_URL || 'http://localhost:5173'}/dashboard?payment=cancelled`,
      metadata: {
        subscriptionType: 'mission_fee',
        missionId:        String(mission.id),
        companyId:        String(company.id),
        userId:           String(req.user.id),
      },
      customer_email: req.user.email || undefined,
    })

    await query(
      `INSERT INTO payments (user_id, company_id, mission_id, stripe_session_id, amount_cents, currency, plan_id, status)
       VALUES ($1, $2, $3, $4, $5, 'usd', 'mission_fee', 'pending')
       ON CONFLICT (stripe_session_id) DO NOTHING`,
      [req.user.id, company.id, mission.id, session.id, amountCents]
    )

    console.log(JSON.stringify({
      event: 'mission.checkout.created', missionId: mission.id,
      companyId: company.id, feeUsd, sessionId: session.id,
    }))

    res.json({ url: session.url, missionId: mission.id, feeUsd })
  } catch (err) {
    console.error(JSON.stringify({ event: 'payments.mission_checkout.error', userId: req.user?.id, err: err.message }))
    if (err.message === 'Missing STRIPE_SECRET_KEY') {
      return res.status(500).json({ error: 'Server payment configuration is incomplete' })
    }
    res.status(500).json({ error: 'Failed to create mission checkout session' })
  }
})

module.exports = { router, TRADER_PLANS }
