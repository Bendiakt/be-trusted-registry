'use strict'
/**
 * Trader Portal API
 *
 * All routes require authentication (`auth`) + trader/admin role (`requireTrader`),
 * both applied via mount-level middleware in server.js and at route level here.
 *
 * Endpoints:
 *   GET    /api/trader/stats              — dashboard summary
 *   GET    /api/trader/watchlist          — paginated watchlist with live cert status
 *   POST   /api/trader/watchlist/:id      — add company to watchlist
 *   DELETE /api/trader/watchlist/:id      — remove from watchlist
 *   GET    /api/trader/watchlist/export   — CSV download of full watchlist
 */

const express            = require('express')
const rateLimit          = require('express-rate-limit')
const { makeRateLimiter } = require('../lib/rateLimiter')
const { ipKeyGenerator } = require('express-rate-limit')
const { query }          = require('../db')
const { requireRole }    = require('../lib/authUtils')
const { logAudit }       = require('../lib/audit')
const { AUDIT }          = require('../lib/auditActions')

/** Server-side role guard: only trader + admin may access this router. */
const requireTrader = requireRole('trader', 'admin')

/**
 * Subscription gate — ensures trader has an active Trader Portal subscription.
 * Admins bypass this check (they always have access).
 * Returns 402 Payment Required if subscription is inactive/cancelled.
 */
const requireActiveSubscription = async (req, res, next) => {
  if (req.user?.role === 'admin') return next()
  try {
    const result = await query(
      'SELECT subscription_status FROM users WHERE id = $1 LIMIT 1',
      [req.user.id]
    )
    const status = result.rows[0]?.subscription_status
    if (status === 'active') return next()
    return res.status(402).json({
      error: 'Trader Portal subscription required',
      code:  'SUBSCRIPTION_REQUIRED',
      subscriptionStatus: status || 'inactive',
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'trader.subscription_check.error', userId: req.user?.id, err: err.message }))
    return res.status(500).json({ error: 'Failed to verify subscription' })
  }
}

const router = express.Router()

// ── Rate limiters ─────────────────────────────────────────────────────────────
const readLimiter = makeRateLimiter({
  _prefix: 'rl:trader:read:',
  windowMs: 60 * 1000, max: 120,
  standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `trader:read:${req.user?.id || ipKeyGenerator(req)}`,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many requests. Slow down.' },
})

const writeLimiter = makeRateLimiter({
  _prefix: 'rl:trader:write:',
  windowMs: 60 * 1000, max: 60,
  standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `trader:write:${req.user?.id || ipKeyGenerator(req)}`,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many write requests. Slow down.' },
})

// ── GET /api/trader/stats ─────────────────────────────────────────────────────
// Dashboard KPIs for the trader's watchlist. Each watched company falls in exactly
// one certification bucket, from its best certificate (a valid active one first,
// otherwise the latest active/expired one):
//   certified   — active and not past its expiry date
//   expired     — status expired, or active but past its expiry date
//   uncertified — no active or expired certificate at all
// so certified + expired + uncertified = watched_total. expiring_soon is the subset
// of certified that expires within 30 days. Risk and trust come from the latest
// trust_scores row. watched_certified is kept as an alias of certified.
const EXPIRING_DAYS = 30

router.get('/stats', requireTrader, requireActiveSubscription, readLimiter, async (req, res) => {
  try {
    const result = await query(
      `WITH w AS (
         SELECT tw.added_at,
                cert.status AS cert_status, cert.level AS cert_level, cert.expires_at,
                (cert.status = 'active' AND (cert.expires_at IS NULL OR cert.expires_at > NOW())) AS is_valid,
                ts.score, ts.risk_level
           FROM trader_watchlist tw
           JOIN companies c ON c.id = tw.company_id
           LEFT JOIN LATERAL (
             SELECT status, level, expires_at
               FROM certifications
              WHERE company_id = c.id AND status IN ('active', 'expired')
              ORDER BY (status = 'active' AND (expires_at IS NULL OR expires_at > NOW())) DESC,
                       expires_at DESC NULLS LAST, id DESC
              LIMIT 1
           ) cert ON true
           LEFT JOIN LATERAL (
             SELECT score, risk_level FROM trust_scores
              WHERE company_id = c.id ORDER BY computed_at DESC LIMIT 1
           ) ts ON true
          WHERE tw.user_id = $1
       )
       SELECT COUNT(*)::int                                                         AS watched_total,
              COUNT(*) FILTER (WHERE is_valid)::int                                 AS certified,
              COUNT(*) FILTER (WHERE is_valid AND expires_at <= NOW() + make_interval(days => $2::int))::int AS expiring_soon,
              COUNT(*) FILTER (WHERE cert_status IS NOT NULL AND NOT is_valid)::int AS expired,
              COUNT(*) FILTER (WHERE cert_status IS NULL)::int                      AS uncertified,
              COUNT(*) FILTER (WHERE is_valid AND cert_level = 1)::int              AS level_1,
              COUNT(*) FILTER (WHERE is_valid AND cert_level = 2)::int              AS level_2,
              COUNT(*) FILTER (WHERE is_valid AND cert_level >= 3)::int             AS level_3,
              COUNT(*) FILTER (WHERE risk_level = 'high')::int                      AS high_risk,
              ROUND(AVG(score))::int                                                AS avg_trust,
              COUNT(*) FILTER (WHERE added_at > NOW() - INTERVAL '30 days')::int    AS added_30d
         FROM w`,
      [req.user.id, EXPIRING_DAYS]
    )
    const r = result.rows[0] || {}
    const n = (v) => Number(v) || 0
    const certified = n(r.certified)
    res.json({
      watched_total: n(r.watched_total),
      certified,
      watched_certified: certified,
      expiring_soon: n(r.expiring_soon),
      expiring_days: EXPIRING_DAYS,
      expired: n(r.expired),
      uncertified: n(r.uncertified),
      by_level: { 1: n(r.level_1), 2: n(r.level_2), 3: n(r.level_3) },
      high_risk: n(r.high_risk),
      avg_trust: r.avg_trust == null ? null : Number(r.avg_trust),
      added_30d: n(r.added_30d),
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'trader.stats.error', userId: req.user?.id, err: err.message }))
    res.status(500).json({ error: 'Failed to load stats' })
  }
})

// ── GET /api/trader/watchlist ─────────────────────────────────────────────────
// Returns the trader's watched companies with live certification status.
// Query params: page (default 1), limit (default 20, max 100), q (name search)
router.get('/watchlist', requireTrader, requireActiveSubscription, readLimiter, async (req, res) => {
  try {
    const userId = req.user.id
    const page   = Math.max(1, parseInt(req.query.page  || '1', 10))
    const limit  = Math.min(100, Math.max(1, parseInt(req.query.limit || '20', 10)))
    const offset = (page - 1) * limit
    const q      = req.query.q ? `%${req.query.q.trim()}%` : null
    const params = [userId, limit, offset]
    const filter = q ? (params.push(q), `AND (c.name ILIKE $${params.length} OR c.company_name ILIKE $${params.length})`) : ''

    const [rows, count] = await Promise.all([
      query(
        `SELECT
           c.id, c.name, c.company_name, c.industry, c.sector, c.country,
           c.website, c.certification_level AS level, c.status AS company_status,
           tw.added_at,
           cert.status    AS cert_status,
           cert.expires_at,
           cert.granted_at,
           ts.score       AS trust_score
         FROM trader_watchlist tw
         JOIN companies c ON c.id = tw.company_id
         LEFT JOIN LATERAL (
           SELECT status, expires_at, granted_at
             FROM certifications
            WHERE company_id = c.id
            ORDER BY created_at DESC LIMIT 1
         ) cert ON true
         LEFT JOIN LATERAL (
           SELECT score
             FROM trust_scores
            WHERE company_id = c.id
            ORDER BY computed_at DESC LIMIT 1
         ) ts ON true
        WHERE tw.user_id = $1
        ${filter}
        ORDER BY tw.added_at DESC
        LIMIT $2 OFFSET $3`,
        params
      ),
      query(
        `SELECT COUNT(*)::int AS total
           FROM trader_watchlist tw
           JOIN companies c ON c.id = tw.company_id
          WHERE tw.user_id = $1 ${filter}`,
        q ? [userId, `%${req.query.q.trim()}%`] : [userId]
      ),
    ])

    const total = count.rows[0]?.total || 0
    res.json({
      data: rows.rows,
      pagination: { total, page, limit, pages: Math.ceil(total / limit) },
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'trader.watchlist.error', userId: req.user?.id, err: err.message }))
    res.status(500).json({ error: 'Failed to load watchlist' })
  }
})

// ── GET /api/trader/watchlist/export ─────────────────────────────────────────
// CSV download — full watchlist, no pagination.
router.get('/watchlist/export', requireTrader, requireActiveSubscription, readLimiter, async (req, res) => {
  try {
    const userId = req.user.id
    const rows = await query(
      `SELECT
         c.name, c.company_name, c.country, c.sector, c.website,
         c.certification_level AS level,
         cert.status    AS cert_status,
         cert.granted_at,
         cert.expires_at,
         ts.score       AS trust_score,
         tw.added_at
       FROM trader_watchlist tw
       JOIN companies c ON c.id = tw.company_id
       LEFT JOIN LATERAL (
         SELECT status, granted_at, expires_at
           FROM certifications
          WHERE company_id = c.id
          ORDER BY created_at DESC LIMIT 1
       ) cert ON true
       LEFT JOIN LATERAL (
         SELECT score FROM trust_scores
          WHERE company_id = c.id
          ORDER BY computed_at DESC LIMIT 1
       ) ts ON true
      WHERE tw.user_id = $1
      ORDER BY c.name ASC`,
      [userId]
    )

    const header = ['Name', 'Legal Name', 'Country', 'Sector', 'Website', 'Cert Level', 'Cert Status', 'Granted At', 'Expires At', 'Trust Score', 'Watched Since']
    const escape = (v) => (v == null ? '' : `"${String(v).replace(/"/g, '""')}"`)
    const lines = [
      header.join(','),
      ...rows.rows.map(r => [
        r.name, r.company_name, r.country, r.sector, r.website,
        r.level, r.cert_status,
        r.granted_at ? new Date(r.granted_at).toISOString().slice(0, 10) : '',
        r.expires_at ? new Date(r.expires_at).toISOString().slice(0, 10) : '',
        r.trust_score,
        r.added_at ? new Date(r.added_at).toISOString().slice(0, 10) : '',
      ].map(escape).join(',')),
    ]

    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename="watchlist-${new Date().toISOString().slice(0, 10)}.csv"`)
    res.send(lines.join('\r\n'))
  } catch (err) {
    console.error(JSON.stringify({ event: 'trader.watchlist.export.error', userId: req.user?.id, err: err.message }))
    res.status(500).json({ error: 'Export failed' })
  }
})

// ── POST /api/trader/watchlist/:id ───────────────────────────────────────────
// Add a company to the trader's watchlist. Silently idempotent (ON CONFLICT).
router.post('/watchlist/:id', requireTrader, requireActiveSubscription, writeLimiter, async (req, res) => {
  try {
    const userId    = req.user.id
    const companyId = parseInt(req.params.id, 10)
    if (Number.isNaN(companyId)) return res.status(400).json({ error: 'Invalid company id' })

    // Verify company exists
    const exists = await query('SELECT id FROM companies WHERE id = $1 LIMIT 1', [companyId])
    if (!exists.rows.length) return res.status(404).json({ error: 'Company not found' })

    await query(
      `INSERT INTO trader_watchlist (user_id, company_id)
       VALUES ($1, $2)
       ON CONFLICT (user_id, company_id) DO NOTHING`,
      [userId, companyId]
    )
    logAudit(userId, AUDIT.WATCHLIST_ADD, 'trader_watchlist', req.ip, { companyId })
    res.status(201).json({ watched: true, companyId })
  } catch (err) {
    console.error(JSON.stringify({ event: 'trader.watchlist.add.error', userId: req.user?.id, companyId: req.params.id, err: err.message }))
    res.status(500).json({ error: 'Failed to add to watchlist' })
  }
})

// ── DELETE /api/trader/watchlist/:id ─────────────────────────────────────────
// Remove a company from the trader's watchlist.
router.delete('/watchlist/:id', requireTrader, requireActiveSubscription, writeLimiter, async (req, res) => {
  try {
    const userId    = req.user.id
    const companyId = parseInt(req.params.id, 10)
    if (Number.isNaN(companyId)) return res.status(400).json({ error: 'Invalid company id' })

    await query(
      'DELETE FROM trader_watchlist WHERE user_id = $1 AND company_id = $2',
      [userId, companyId]
    )
    logAudit(userId, AUDIT.WATCHLIST_REMOVE, 'trader_watchlist', req.ip, { companyId })
    res.json({ watched: false, companyId })
  } catch (err) {
    console.error(JSON.stringify({ event: 'trader.watchlist.remove.error', userId: req.user?.id, companyId: req.params.id, err: err.message }))
    res.status(500).json({ error: 'Failed to remove from watchlist' })
  }
})

module.exports = router
