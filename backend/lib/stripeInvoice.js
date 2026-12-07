'use strict'
/**
 * lib/stripeInvoice.js — read Stripe invoices and subscriptions in both API shapes.
 *
 * Stripe API 2025-03-31.basil moved several fields our webhook relies on. Both live
 * webhook endpoints (2025-12-15.clover, 2026-04-22.dahlia) send the new shape, so
 * reading only the old fields made every invoice.paid / invoice.payment_failed look
 * like a one-time charge and get ignored.
 *
 *   old (≤ acacia)                     new (≥ basil)
 *   invoice.subscription               invoice.parent.subscription_details.subscription
 *   (subscription metadata on lines)   invoice.parent.subscription_details.metadata
 *   invoice.payment_intent             invoice.payments.data[].payment.payment_intent
 *                                      (only when payments is included)
 *   subscription.current_period_end    subscription.items.data[].current_period_end
 *
 * Every helper accepts either shape and returns null when the value is absent.
 */

const idOf = (v) => (v && typeof v === 'object' ? v.id : v) || null

/** Subscription ID the invoice belongs to, or null for a one-time invoice. */
function subscriptionIdOf (invoice) {
  if (!invoice) return null
  return idOf(invoice.subscription)
      || idOf(invoice.parent?.subscription_details?.subscription)
      || idOf(invoice.lines?.data?.[0]?.parent?.subscription_item_details?.subscription)
      || null
}

/**
 * Our metadata (planId, subscriptionType, companyId, userId, pacProfileId) for the
 * invoice. Subscription metadata wins over line and price metadata.
 */
function invoiceMetadata (invoice) {
  const line = invoice?.lines?.data?.[0]
  return {
    ...(line?.price?.metadata || {}),
    ...(line?.metadata || {}),
    ...(invoice?.subscription_details?.metadata || {}),
    ...(invoice?.parent?.subscription_details?.metadata || {}),
  }
}

/** PaymentIntent ID that paid the invoice, when the payload carries it. */
function invoicePaymentIntent (invoice) {
  const direct = idOf(invoice?.payment_intent)
  if (direct) return String(direct)
  const paid = (invoice?.payments?.data || []).find(p => p?.payment?.payment_intent)
  return paid ? String(idOf(paid.payment.payment_intent)) : null
}

const toIso = (unix) => (unix ? new Date(unix * 1000).toISOString() : null)

/** End of the period the invoice paid for (from its subscription line), ISO or null. */
function invoicePeriodEnd (invoice) {
  const lines = invoice?.lines?.data || []
  const ends = lines.map(l => l?.period?.end).filter(Boolean)
  return ends.length ? toIso(Math.max(...ends)) : null
}

/** Current period end of a subscription object, ISO or null. */
function subscriptionPeriodEnd (sub) {
  if (!sub) return null
  if (sub.current_period_end) return toIso(sub.current_period_end)
  const ends = (sub.items?.data || []).map(i => i?.current_period_end).filter(Boolean)
  return ends.length ? toIso(Math.max(...ends)) : null
}

module.exports = { subscriptionIdOf, invoiceMetadata, invoicePaymentIntent, invoicePeriodEnd, subscriptionPeriodEnd }
