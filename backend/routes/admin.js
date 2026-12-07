'use strict'

const express   = require('express')
const rateLimit = require('express-rate-limit')
const { PAC_TIERS, canWorkTier, tierForLevel } = require('../lib/pacTiers')
const { settleMissionCommission } = require('../lib/missionCommission')
const router    = express.Router()

const { query }                  = require('../db')
const { auth, requireAdmin,
        requireAdminMFA }        = require('../lib/authUtils')
const { logAudit }               = require('../lib/audit')
const { AUDIT }                  = require('../lib/auditActions')
const { notifyUser }             = require('../lib/wsNotify')
const { createNotification }     = require('../lib/notify')
const { parseLevel, feeForLevel } = require('../lib/missionFees')
const { sendCertGranted,
        sendCertRevoked,
        sendPacKycDecision,
        sendFounderWelcome,
        sendS2Promoted,
        sendS3Promoted,
        sendDisputeResolved }    = require('../lib/mailer')
const { dispatchWebhook }        = require('../lib/webhookDispatch')
const { isBlockedCompany }       = require('../lib/blocklist')
const { checkCertificationEligibility, PRO_DOMAIN_MIN_LEVEL } = require('../lib/certEligibility')
const { validate, schemas }      = require('../lib/validators')
const { parseTile, getTile }     = require('../lib/mapTiles')

// ── Rate limiters ────────────────────────────────────────────────────────────
// Admin reads: generous since admins are few and trusted
const adminReadLimiter = rateLimit({
  windowMs: 60 * 1000, max: 300,
  standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `admin:read:${req.user?.id || req.ip}`,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many requests.' },
})
// Admin writes: stricter to guard bulk mutations
const adminWriteLimiter = rateLimit({
  windowMs: 60 * 1000, max: 60,
  standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `admin:write:${req.user?.id || req.ip}`,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many write requests.' },
})

// ── GET /api/admin/stats ──────────────────────────────────────────────────────
router.get('/stats', auth, requireAdmin, adminReadLimiter, async (req, res) => {
  try {
    const [users, companies, revenue, alerts, docs, pacStats, missionStats] = await Promise.all([
      query(`SELECT COUNT(*)::int AS total,
                    COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '30d')::int AS last_30d,
                    COUNT(*) FILTER (WHERE email_verified = FALSE)::int AS unverified
             FROM users`),
      query(`SELECT COUNT(*)::int AS total,
                    COUNT(*) FILTER (WHERE certification_level > 0)::int AS certified,
                    COUNT(*) FILTER (WHERE suspended_at IS NOT NULL)::int AS suspended
             FROM companies`),
      query(`SELECT COALESCE(SUM(amount_cents) FILTER (WHERE status = 'completed'), 0)::bigint AS total_cents,
                    COUNT(*) FILTER (WHERE status = 'completed')::int AS total_payments
             FROM payments`),
      query(`SELECT COUNT(*) FILTER (WHERE resolved = FALSE)::int AS open_alerts FROM fraud_alerts`),
      query(`SELECT COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_docs FROM documents`),
      query(`SELECT
               COUNT(*) FILTER (WHERE pac_tier = 'S1')::int              AS s1,
               COUNT(*) FILTER (WHERE pac_tier = 'S2')::int              AS s2,
               COUNT(*) FILTER (WHERE pac_tier = 'S3')::int              AS s3,
               COUNT(*) FILTER (WHERE eligible_for_s2 OR eligible_for_s3)::int AS eligible_for_upgrade,
               COUNT(*) FILTER (WHERE license_suspended_at IS NOT NULL)::int   AS suspended
             FROM pac_profiles`),
      query(`SELECT
               COUNT(*) FILTER (WHERE status = 'available')::int  AS available,
               COUNT(*) FILTER (WHERE status = 'assigned')::int   AS assigned,
               COUNT(*) FILTER (WHERE status = 'completed')::int  AS completed,
               COUNT(*) FILTER (WHERE status = 'cancelled')::int  AS cancelled
             FROM missions`),
    ])
    res.json({
      users:     users.rows[0],
      companies: companies.rows[0],
      revenue:   {
        total_usd:      (Number(revenue.rows[0].total_cents) / 100).toFixed(2),
        total_payments: revenue.rows[0].total_payments,
      },
      fraud:     { open_alerts:  alerts.rows[0].open_alerts },
      documents: { pending_docs: docs.rows[0].pending_docs },
      pac:       pacStats.rows[0],
      missions:  missionStats.rows[0],
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_stats_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load stats' })
  }
})

// ── GET /api/admin/users/:id — full user detail ───────────────────────────────
router.get('/users/:id', auth, requireAdmin, adminReadLimiter, async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10)
    if (Number.isNaN(userId)) return res.status(400).json({ error: 'Invalid user id' })

    const [userResult, companyResult, auditResult, fraudResult] = await Promise.all([
      query(`SELECT id, name, email, role, created_at, last_login, email_verified FROM users WHERE id = $1 LIMIT 1`, [userId]),
      query(`SELECT id, company_name, certification_level, status, country, sector, suspended_at FROM companies WHERE user_id = $1 LIMIT 1`, [userId]),
      query(`SELECT action, resource, ip_address, created_at FROM audit_log WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`, [userId]),
      query(`SELECT rule, severity, resolved, created_at FROM fraud_alerts WHERE user_id = $1 ORDER BY created_at DESC LIMIT 10`, [userId]),
    ])

    if (!userResult.rows.length) return res.status(404).json({ error: 'User not found' })
    res.json({
      user:    userResult.rows[0],
      company: companyResult.rows[0] || null,
      recentAudit: auditResult.rows,
      fraudAlerts: fraudResult.rows,
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_user_detail_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load user' })
  }
})

// ── PATCH /api/admin/users/:id/role ─────────────────────────────────────────
router.patch('/users/:id/role', auth, requireAdminMFA, adminWriteLimiter, validate(schemas.assignRole), async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10)
    const { role } = req.body
    const VALID_ROLES = ['company', 'trader', 'pac', 'admin']
    if (Number.isNaN(userId) || !VALID_ROLES.includes(role)) {
      return res.status(400).json({ error: 'Invalid user id or role' })
    }
    // Prevent admins from demoting themselves
    if (userId === req.user.id && role !== 'admin') {
      return res.status(400).json({ error: 'Cannot change your own role' })
    }
    const result = await query(
      'UPDATE users SET role = $1 WHERE id = $2 RETURNING id, name, email, role',
      [role, userId],
    )
    if (!result.rows.length) return res.status(404).json({ error: 'User not found' })
    logAudit(req.user.id, 'admin_change_user_role', 'users', req.ip, { userId, role })
    res.json({ user: result.rows[0] })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_change_role_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Update failed' })
  }
})

// ── DELETE /api/admin/users/:id ──────────────────────────────────────────────
router.delete('/users/:id', auth, requireAdminMFA, adminWriteLimiter, async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10)
    if (Number.isNaN(userId)) return res.status(400).json({ error: 'Invalid user id' })
    if (userId === req.user.id) return res.status(400).json({ error: 'Cannot delete your own account' })

    // Soft-delete: anonymise PII rather than hard DELETE so audit log stays intact
    const result = await query(
      `UPDATE users
          SET name     = '[deleted]',
              email    = 'deleted_' || id || '@deleted.invalid',
              password = '',
              email_verified = FALSE,
              email_verify_token = NULL
        WHERE id = $1
       RETURNING id`,
      [userId],
    )
    if (!result.rows.length) return res.status(404).json({ error: 'User not found' })
    // Revoke all active refresh tokens
    await query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL', [userId])
    logAudit(req.user.id, 'admin_delete_user', 'users', req.ip, { userId })
    res.json({ message: 'User anonymised successfully' })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_delete_user_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Delete failed' })
  }
})

// ── GET /api/admin/users ──────────────────────────────────────────────────────
router.get('/users', auth, requireAdmin, adminReadLimiter, async (req, res) => {
  try {
    const page   = Math.max(parseInt(req.query.page  || '1',  10) || 1, 1)
    const limit  = Math.min(Math.max(parseInt(req.query.limit || '50', 10) || 50, 1), 200)
    const offset = (page - 1) * limit
    const search = String(req.query.q || '').trim()

    let rowsResult, totalResult
    if (search) {
      const like   = `%${search}%`
      rowsResult   = await query(`SELECT id, name, email, role, created_at, last_login FROM users WHERE name ILIKE $1 OR email ILIKE $1 ORDER BY id DESC LIMIT $2 OFFSET $3`, [like, limit, offset])
      totalResult  = await query(`SELECT COUNT(*)::int AS total FROM users WHERE name ILIKE $1 OR email ILIKE $1`, [like])
    } else {
      rowsResult   = await query(`SELECT id, name, email, role, created_at, last_login FROM users ORDER BY id DESC LIMIT $1 OFFSET $2`, [limit, offset])
      totalResult  = await query(`SELECT COUNT(*)::int AS total FROM users`)
    }
    const total = totalResult.rows[0]?.total || 0
    res.json({ data: rowsResult.rows, pagination: { page, limit, total, pages: Math.max(Math.ceil(total / limit), 1) } })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_users_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load users' })
  }
})

// ── GET /api/admin/companies/map — located companies for the admin map ──────
// Must be declared before /companies/:id. Admin-only: coordinates reveal the address.
router.get('/companies/map', auth, requireAdmin, adminReadLimiter, async (req, res) => {
  try {
    const [points, counts] = await Promise.all([
      query(`SELECT id, COALESCE(company_name, name) AS name, country, city, certification_level,
                    latitude, longitude, geocode_precision, geocode_formatted_address
               FROM companies
              WHERE latitude IS NOT NULL AND longitude IS NOT NULL
              ORDER BY id DESC
              LIMIT 5000`),
      query(`SELECT COUNT(*) FILTER (WHERE latitude IS NOT NULL)::int AS located,
                    COUNT(*) FILTER (WHERE geocode_status = 'pending')::int AS pending,
                    COUNT(*) FILTER (WHERE latitude IS NULL)::int AS not_located
               FROM companies`),
    ])
    res.json({
      data: points.rows.map(r => ({
        id: r.id, name: r.name, country: r.country, city: r.city, level: r.certification_level || 0,
        lat: r.latitude, lng: r.longitude, precision: r.geocode_precision, address: r.geocode_formatted_address,
      })),
      counts: counts.rows[0] || { located: 0, pending: 0, not_located: 0 },
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_company_map_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load map' })
  }
})

// ── GET /api/admin/companies/:id — full company detail ───────────────────────
// ── GET /api/admin/map-tiles/:z/:x/:y.png ─────────────────────────────────────
// Admin map tiles, fetched with the server key so no Geoapify key reaches the browser.
// Loaded by <img> tags from mydd.work: the SameSite=Strict session cookie is sent (same site).
const tileLimiter = rateLimit({
  windowMs: 60 * 1000, max: 1200,
  standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `admin:tiles:${req.user?.id || req.ip}`,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many requests.' },
})
router.get('/map-tiles/:z/:x/:y', auth, requireAdmin, tileLimiter, async (req, res) => {
  const tile = parseTile(req.params.z, req.params.x, req.params.y)
  if (!tile) return res.status(400).json({ error: 'Invalid tile.' })
  const out = await getTile(tile)
  if (out.status !== 200) return res.status(out.status).end()
  res.setHeader('Content-Type', 'image/png')
  res.setHeader('Cache-Control', 'private, max-age=86400')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site')
  return res.end(out.body)
})

router.get('/companies/:id', auth, requireAdmin, adminReadLimiter, async (req, res) => {
  try {
    const companyId = parseInt(req.params.id, 10)
    if (Number.isNaN(companyId)) return res.status(400).json({ error: 'Invalid company id' })

    const [companyResult, certsResult, paymentsResult, trustResult, fraudResult, docsResult] = await Promise.all([
      query(`SELECT c.*, u.email, u.name AS owner_name, u.email_verified
             FROM companies c JOIN users u ON u.id = c.user_id
             WHERE c.id = $1 LIMIT 1`, [companyId]),
      query(`SELECT id, level, status, granted_at, expires_at, payment_confirmed, created_at
             FROM certifications WHERE company_id = $1 ORDER BY created_at DESC`, [companyId]),
      query(`SELECT id, amount_cents, currency, status, plan_id, created_at
             FROM payments WHERE company_id = $1 ORDER BY created_at DESC LIMIT 10`, [companyId]),
      query(`SELECT score, risk_level, indicators, computed_at
             FROM trust_scores WHERE company_id = $1 ORDER BY computed_at DESC LIMIT 1`, [companyId]),
      query(`SELECT rule, severity, resolved, created_at
             FROM fraud_alerts WHERE company_id = $1 ORDER BY created_at DESC LIMIT 10`, [companyId]),
      query(`SELECT id, original_name, doc_type, status, size_bytes, uploaded_at
             FROM documents WHERE company_id = $1 ORDER BY uploaded_at DESC`, [companyId]),
    ])

    if (!companyResult.rows.length) return res.status(404).json({ error: 'Company not found' })
    res.json({
      company:     companyResult.rows[0],
      certs:       certsResult.rows,
      payments:    paymentsResult.rows,
      trust:       trustResult.rows[0] || null,
      fraudAlerts: fraudResult.rows,
      documents:   docsResult.rows,
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_company_detail_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load company' })
  }
})

// ── GET /api/admin/companies ──────────────────────────────────────────────────
router.get('/companies', auth, requireAdmin, adminReadLimiter, async (req, res) => {
  try {
    const page   = Math.max(parseInt(req.query.page  || '1',  10) || 1, 1)
    const limit  = Math.min(Math.max(parseInt(req.query.limit || '50', 10) || 50, 1), 200)
    const offset = (page - 1) * limit
    const search = String(req.query.q || '').trim()

    let rowsResult, totalResult
    if (search) {
      const like   = `%${search}%`
      rowsResult   = await query(`SELECT c.id, c.company_name, c.name, c.country, c.sector, c.industry, c.certification_level, c.status, c.created_at, c.website, c.domain_override_reason, c.suspended_at, c.suspended_reason, u.email FROM companies c LEFT JOIN users u ON u.id = c.user_id WHERE c.company_name ILIKE $1 OR c.name ILIKE $1 OR u.email ILIKE $1 ORDER BY c.id DESC LIMIT $2 OFFSET $3`, [like, limit, offset])
      totalResult  = await query(`SELECT COUNT(*)::int AS total FROM companies c LEFT JOIN users u ON u.id = c.user_id WHERE c.company_name ILIKE $1 OR c.name ILIKE $1 OR u.email ILIKE $1`, [like])
    } else {
      rowsResult   = await query(`SELECT c.id, c.company_name, c.name, c.country, c.sector, c.industry, c.certification_level, c.status, c.created_at, c.website, c.domain_override_reason, c.suspended_at, c.suspended_reason, u.email FROM companies c LEFT JOIN users u ON u.id = c.user_id ORDER BY c.id DESC LIMIT $1 OFFSET $2`, [limit, offset])
      totalResult  = await query(`SELECT COUNT(*)::int AS total FROM companies`)
    }
    const total = totalResult.rows[0]?.total || 0
    res.json({ data: rowsResult.rows, pagination: { page, limit, total, pages: Math.max(Math.ceil(total / limit), 1) } })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_companies_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load companies' })
  }
})

// ── PATCH /api/admin/companies/:id/level ─────────────────────────────────────
router.patch('/companies/:id/level', auth, requireAdminMFA, adminWriteLimiter, validate(schemas.certifyCompany), async (req, res) => {
  try {
    const companyId = parseInt(req.params.id, 10)
    const level     = parseInt(req.body?.level, 10)
    if (Number.isNaN(companyId) || Number.isNaN(level) || level < 0 || level > 3) {
      return res.status(400).json({ error: 'Invalid company id or level (0-3)' })
    }

    // Level 2+ requires the professional-domain rule (or a recorded exception),
    // the same as a paid checkout — an admin cannot grant it around the rule.
    if (level >= PRO_DOMAIN_MIN_LEVEL) {
      const current = await query('SELECT * FROM companies WHERE id = $1 LIMIT 1', [companyId])
      if (!current.rows.length) return res.status(404).json({ error: 'Company not found' })
      const elig = await checkCertificationEligibility(current.rows[0], { level })
      if (!elig.ok) {
        const { ok, status, ...body } = elig
        return res.status(status >= 500 ? status : 409).json({
          ...body,
          error: `Cannot grant level ${level}: ${elig.error} Record a domain exception first if this is justified.`,
        })
      }
    }

    const result = await query(
      `UPDATE companies SET certification_level = $1, updated_at = NOW()
       WHERE id = $2 RETURNING id, company_name, certification_level, user_id`,
      [level, companyId],
    )
    if (!result.rows.length) return res.status(404).json({ error: 'Company not found' })
    const company = result.rows[0]

    // Prevent certification of the platform operator's own entities
    if (level > 0 && isBlockedCompany(company.company_name)) {
      // Roll back — set level back to 0 silently
      await query('UPDATE companies SET certification_level = 0, updated_at = NOW() WHERE id = $1', [companyId])
      return res.status(403).json({ error: 'This company cannot be certified on this platform.' })
    }

    logAudit(req.user.id, 'admin_set_cert_level', 'companies', req.ip, { companyId, level })

    if (company.user_id) {
      if (level > 0) {
        notifyUser(company.user_id, { type: 'cert_granted', level, companyId })
        createNotification(company.user_id, {
          type:  'cert_granted',
          title: `Certification Level ${level} granted — ${company.company_name}`,
          body:  `Your company has been awarded MyDD Level ${level} certification.`,
          link:  '/dashboard',
        })
        // Upsert certification record, send email, fire webhooks
        query(
          `INSERT INTO certifications (company_id, level, status, granted_at, expires_at)
           VALUES ($1, $2, 'active', NOW(), NOW() + INTERVAL '1 year')
           ON CONFLICT (company_id, level) DO UPDATE
             SET status = 'active', granted_at = NOW(), expires_at = NOW() + INTERVAL '1 year',
                 updated_at = NOW()
           RETURNING id, granted_at`,
          [companyId, level],
        ).then(async ({ rows: certRows }) => {
          const certId   = certRows[0]?.id
          const grantedAt = certRows[0]?.granted_at
          const userRows = await query('SELECT email, name FROM users WHERE id = $1 LIMIT 1', [company.user_id])
          if (!userRows.rows.length) return
          const frontendUrl = process.env.FRONTEND_URL || 'https://mydd.work'
          sendCertGranted({
            email: userRows.rows[0].email,
            name:  userRows.rows[0].name,
            companyName: company.company_name,
            level,
            verifyUrl: `${frontendUrl}/verify/${companyId}`,
            grantedAt,
            certId,
          }).catch(() => {})
          // Webhook fan-out (fire-and-forget)
          dispatchWebhook('cert.issued', { companyId, level, status: 'active', certId })
          dispatchWebhook('cert.status_changed', { companyId, level, oldStatus: 'pending', newStatus: 'active', certId })
        }).catch(() => {})
      } else {
        // Level set to 0 = certification revoked
        notifyUser(company.user_id, { type: 'cert_revoked', companyId })
        createNotification(company.user_id, {
          type:  'info',
          title: `Certification revoked — ${company.company_name}`,
          body:  'Your MyDD certification has been revoked. Contact support for details.',
          link:  '/dashboard',
        })
        query('SELECT email, name FROM users WHERE id = $1 LIMIT 1', [company.user_id])
          .then(({ rows }) => {
            if (!rows.length) return
            sendCertRevoked({ email: rows[0].email, name: rows[0].name, companyName: company.company_name }).catch(() => {})
          }).catch(() => {})
        // Webhook fan-out for revocation (fire-and-forget)
        dispatchWebhook('cert.revoked', { companyId, level: company.certification_level, status: 'revoked' })
        dispatchWebhook('cert.status_changed', { companyId, level: company.certification_level, oldStatus: 'active', newStatus: 'revoked' })
      }
    }
    res.json({ company })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_set_level_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Update failed' })
  }
})

// ── PATCH /api/admin/companies/:id/suspend ────────────────────────────────────
router.patch('/companies/:id/suspend', auth, requireAdminMFA, adminWriteLimiter, validate(schemas.suspendCompany), async (req, res) => {
  try {
    const companyId = parseInt(req.params.id, 10)
    if (Number.isNaN(companyId)) return res.status(400).json({ error: 'Invalid company id' })

    const { suspend, reason } = req.body
    const isSuspend = Boolean(suspend)
    const result    = await query(
      `UPDATE companies
          SET suspended_at     = ${isSuspend ? 'NOW()' : 'NULL'},
              suspended_reason = ${isSuspend ? '$2' : 'NULL'},
              updated_at       = NOW()
        WHERE id = $1
       RETURNING id, company_name, suspended_at, suspended_reason`,
      isSuspend ? [companyId, String(reason || '').slice(0, 500)] : [companyId],
    )
    if (!result.rows.length) return res.status(404).json({ error: 'Company not found' })
    logAudit(req.user.id, isSuspend ? 'admin_suspend_company' : 'admin_unsuspend_company', 'companies', req.ip, { companyId, reason })
    res.json({ company: result.rows[0] })
  } catch (err) {
    console.error(JSON.stringify({ event: 'suspend_company_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Update failed' })
  }
})

// ── PATCH /api/admin/companies/:id/domain-override ───────────────────────────
// Records (or clears) an exception to the professional-domain certification
// rule. Setting it requires a written reason (≥ 10 chars); every change is audited.
router.patch('/companies/:id/domain-override', auth, requireAdminMFA, adminWriteLimiter, validate(schemas.domainOverride), async (req, res) => {
  try {
    const companyId = parseInt(req.params.id, 10)
    if (Number.isNaN(companyId)) return res.status(400).json({ error: 'Invalid company id' })

    const reason = req.body.reason ? String(req.body.reason).trim() : ''
    const clear  = reason === ''
    if (!clear && reason.length < 10) {
      return res.status(400).json({ error: 'Explain the exception (at least 10 characters).' })
    }
    const result = await query(
      clear
        ? `UPDATE companies SET domain_override_reason = NULL, domain_override_by = NULL, domain_override_at = NULL, updated_at = NOW()
            WHERE id = $1 RETURNING id, company_name, domain_override_reason, domain_override_by, domain_override_at`
        : `UPDATE companies SET domain_override_reason = $2, domain_override_by = $3, domain_override_at = NOW(), updated_at = NOW()
            WHERE id = $1 RETURNING id, company_name, domain_override_reason, domain_override_by, domain_override_at`,
      clear ? [companyId] : [companyId, reason.slice(0, 500), req.user.id],
    )
    if (!result.rows.length) return res.status(404).json({ error: 'Company not found' })
    logAudit(req.user.id, clear ? AUDIT.DOMAIN_OVERRIDE_CLEARED : AUDIT.DOMAIN_OVERRIDE_SET, 'companies', req.ip, { companyId, reason: clear ? null : reason })
    res.json({ company: result.rows[0] })
  } catch (err) {
    console.error(JSON.stringify({ event: 'domain_override_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Update failed' })
  }
})

// ── POST /api/admin/missions — create a new mission ──────────────────────────
router.post('/missions', auth, requireAdminMFA, adminWriteLimiter, async (req, res) => {
  try {
    const { title, description, company_id, company_name, location, type,
            fee_usd, level, pac_tier_required, due_date } = req.body

    if (!title || typeof title !== 'string' || !title.trim()) {
      return res.status(400).json({ error: 'title is required' })
    }
    const missionLevel = parseLevel(level)
    if (level != null && level !== '' && missionLevel === null) {
      return res.status(400).json({ error: 'level must be 1, 2 or 3' })
    }
    // Explicit fee wins; otherwise the grid fee of the level (lib/missionFees.js).
    const hasFee = fee_usd != null && fee_usd !== ''
    const feeNum = hasFee ? parseInt(fee_usd, 10) : feeForLevel(missionLevel)
    if (feeNum == null) {
      return res.status(400).json({ error: 'fee_usd or level is required' })
    }
    if (Number.isNaN(feeNum) || feeNum < 0) {
      return res.status(400).json({ error: 'fee_usd must be a non-negative integer (USD)' })
    }
    const VALID_TIERS = ['S1', 'S2', 'S3']
    // Default: the tier of the mission level (level 1 → S1, 2 → S2, 3 → S3).
    const tier = pac_tier_required || tierForLevel(missionLevel)
    if (!VALID_TIERS.includes(tier)) {
      return res.status(400).json({ error: 'pac_tier_required must be S1, S2 or S3' })
    }

    const { rows } = await query(`
      INSERT INTO missions
        (title, description, company_id, company_name, location, type,
         fee_usd, level, pac_tier_required, due_date, status, created_at, updated_at)
      VALUES
        ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, 'available', NOW(), NOW())
      RETURNING *
    `, [
      title.trim(), description || null,
      company_id   ? parseInt(company_id, 10) : null,
      company_name || null,
      location     || null,
      type         || null,
      feeNum,
      missionLevel,
      tier,
      due_date     || null,
    ])

    logAudit(req.user.id, 'admin_mission_created', 'missions', req.ip, { missionId: rows[0].id, title, tier })
    res.status(201).json({ mission: rows[0] })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_mission_create_error', message: err.message }))
    res.status(500).json({ error: 'Failed to create mission' })
  }
})

// ── PATCH /api/admin/missions/:id/assign — assign to a PAC agent ─────────────
router.patch('/missions/:id/assign', auth, requireAdminMFA, adminWriteLimiter, async (req, res) => {
  try {
    const missionId = parseInt(req.params.id, 10)
    const { pac_user_id } = req.body

    if (Number.isNaN(missionId)) return res.status(400).json({ error: 'Invalid mission id' })
    const agentId = parseInt(pac_user_id, 10)
    if (Number.isNaN(agentId))   return res.status(400).json({ error: 'pac_user_id is required' })

    // Verify agent is an active PAC user
    const agentQ = await query(
      `SELECT u.id, u.name, u.email, pp.pac_tier, pp.kyc_status FROM users u
       JOIN pac_profiles pp ON pp.user_id = u.id
       WHERE u.id = $1 AND u.role = 'pac'
       LIMIT 1`,
      [agentId]
    )
    if (!agentQ.rows.length) return res.status(404).json({ error: 'PAC agent not found' })
    const agent = agentQ.rows[0]
    if (agent.kyc_status !== 'approved') {
      return res.status(409).json({ error: 'This agent\'s KYC is not approved', code: 'KYC_NOT_APPROVED' })
    }

    const cur = await query('SELECT status, pac_tier_required FROM missions WHERE id = $1 LIMIT 1', [missionId])
    if (!cur.rows.length) return res.status(404).json({ error: 'Mission not found' })
    if (!canWorkTier(agent.pac_tier, cur.rows[0].pac_tier_required)) {
      return res.status(409).json({
        error: `This mission requires a ${cur.rows[0].pac_tier_required} agent; ${agent.name} is ${agent.pac_tier}`,
        code: 'TIER_NOT_ALLOWED', required_tier: cur.rows[0].pac_tier_required, agent_tier: agent.pac_tier,
      })
    }

    const { rows } = await query(`
      UPDATE missions SET
        assigned_to = $1,
        status      = 'assigned',
        updated_at  = NOW()
      WHERE id = $2 AND status IN ('available','assigned')
      RETURNING *
    `, [agentId, missionId])

    if (!rows.length) return res.status(404).json({ error: 'Mission not found or not assignable' })

    logAudit(req.user.id, 'admin_mission_assigned', 'missions', req.ip, { missionId, agentId, agentName: agent.name })

    // Notify the agent (email + in-app), same as when the agent accepts a mission.
    const { sendMissionAssigned } = require('../lib/mailer')
    sendMissionAssigned({
      email: agent.email, name: agent.name, missionId, companyName: rows[0].company_name,
      location: rows[0].location, fee: rows[0].fee_usd,
    }).catch(() => {})
    createNotification(agent.id, {
      type:  'mission_assigned',
      title: `Mission #${missionId} assigned to you`,
      body:  `${rows[0].company_name || ''} — ${rows[0].location || 'Location TBD'}`,
      link:  '/pac',
    })

    res.json({ mission: rows[0], agent: { id: agent.id, name: agent.name, tier: agent.pac_tier } })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_mission_assign_error', message: err.message }))
    res.status(500).json({ error: 'Failed to assign mission' })
  }
})

// ── PATCH /api/admin/missions/:id/cancel — cancel a mission ──────────────────
router.patch('/missions/:id/cancel', auth, requireAdminMFA, adminWriteLimiter, async (req, res) => {
  try {
    const missionId = parseInt(req.params.id, 10)
    if (Number.isNaN(missionId)) return res.status(400).json({ error: 'Invalid mission id' })

    const { rows } = await query(`
      UPDATE missions SET
        status     = 'cancelled',
        updated_at = NOW()
      WHERE id = $1 AND status NOT IN ('completed','cancelled')
      RETURNING id, status, title
    `, [missionId])

    if (!rows.length) return res.status(404).json({ error: 'Mission not found or already completed/cancelled' })
    logAudit(req.user.id, 'admin_mission_cancelled', 'missions', req.ip, { missionId })
    res.json({ mission: rows[0] })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_mission_cancel_error', message: err.message }))
    res.status(500).json({ error: 'Failed to cancel mission' })
  }
})

// ── PATCH /api/admin/missions/:id/client-score — company rates agent ──────────
// Called by admin on behalf of company (or by company if company portal is wired).
// Updates client_score_total/count on pac_profiles.
// If score < 2 and agent already has a prior low score on this mission → double_rejection.
router.patch('/missions/:id/client-score', auth, requireAdminMFA, adminWriteLimiter, async (req, res) => {
  try {
    const missionId = parseInt(req.params.id, 10)
    const { client_score } = req.body

    if (Number.isNaN(missionId)) return res.status(400).json({ error: 'Invalid mission id' })
    if (!client_score || client_score < 1 || client_score > 5) {
      return res.status(400).json({ error: 'client_score must be 1–5' })
    }

    const mRes = await query(
      `SELECT m.assigned_to, m.client_score AS prev_score, pp.double_rejections
       FROM missions m
       LEFT JOIN pac_profiles pp ON pp.user_id = m.assigned_to
       WHERE m.id = $1 AND m.status = 'completed'
       LIMIT 1`,
      [missionId]
    )
    if (!mRes.rows.length) return res.status(404).json({ error: 'Mission not found or not completed' })
    const { assigned_to, prev_score, double_rejections } = mRes.rows[0]

    // Stamp client_score on mission
    await query(
      `UPDATE missions SET client_score = $1, client_scored_at = NOW(), updated_at = NOW() WHERE id = $2`,
      [client_score, missionId]
    )

    if (assigned_to) {
      // Is this a second consecutive low-score (< 2)?
      const isLowScore   = client_score < 2
      const prevWasLow   = prev_score !== null && prev_score < 2
      const newDoubleRej = isLowScore && prevWasLow ? 1 : 0

      await query(`
        UPDATE pac_profiles SET
          client_score_total  = client_score_total + $1,
          client_score_count  = client_score_count + 1,
          double_rejections   = double_rejections + $2,
          updated_at          = NOW()
        WHERE user_id = $3
      `, [client_score, newDoubleRej, assigned_to])
    }

    logAudit(req.user.id, 'admin_mission_client_scored', 'missions', req.ip, { missionId, client_score })
    res.json({ message: 'Client score recorded', missionId, client_score })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_client_score_error', message: err.message }))
    res.status(500).json({ error: 'Failed to record client score' })
  }
})

// ── PATCH /api/admin/missions/:id/status ─────────────────────────────────────
router.patch('/missions/:id/status', auth, requireAdminMFA, adminWriteLimiter, validate(schemas.updateCompanyStatus), async (req, res) => {
  try {
    const missionId = parseInt(req.params.id, 10)
    const { status }  = req.body
    const VALID       = ['available', 'assigned', 'completed', 'cancelled']
    if (Number.isNaN(missionId) || !VALID.includes(status)) {
      return res.status(400).json({ error: 'Invalid mission id or status' })
    }
    const result = await query(
      'UPDATE missions SET status = $1 WHERE id = $2 RETURNING id, status',
      [status, missionId],
    )
    if (!result.rows.length) return res.status(404).json({ error: 'Mission not found' })
    logAudit(req.user.id, 'admin_mission_status_update', 'missions', req.ip, { missionId, status })
    res.json({ mission: result.rows[0] })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_mission_status_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Update failed' })
  }
})

// ── GET /api/admin/missions ───────────────────────────────────────────────────
router.get('/missions', auth, requireAdmin, adminReadLimiter, async (req, res) => {
  try {
    const page       = Math.max(parseInt(req.query.page  || '1',  10) || 1, 1)
    const limit      = Math.min(Math.max(parseInt(req.query.limit || '50', 10) || 50, 1), 200)
    const offset     = (page - 1) * limit
    const status     = req.query.status     ? String(req.query.status).trim()     : null
    const q          = req.query.q          ? String(req.query.q).trim()          : null
    const unassigned = req.query.unassigned === '1'
    const tierReq    = req.query.tier_required ? String(req.query.tier_required).trim() : null

    const params  = []
    const where   = []

    if (status) {
      params.push(status)
      where.push(`m.status = $${params.length}`)
    }
    if (q) {
      params.push(`%${q}%`)
      where.push(`(m.company_name ILIKE $${params.length} OR m.title ILIKE $${params.length})`)
    }
    if (unassigned) {
      where.push(`m.assigned_to IS NULL`)
    }
    if (tierReq) {
      params.push(tierReq)
      where.push(`m.pac_tier_required = $${params.length}`)
    }

    const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : ''

    // Build queries with shared filter
    const dataParams  = [...params, limit, offset]
    const countParams = [...params]

    const [rowsResult, totalResult] = await Promise.all([
      query(`
        SELECT m.*, u.name AS pac_name, u.email AS pac_email,
               cu.email AS company_email
        FROM missions m
        LEFT JOIN users u  ON u.id  = m.assigned_to
        LEFT JOIN companies c ON c.id = m.company_id
        LEFT JOIN users cu ON cu.id = c.user_id
        ${whereClause}
        ORDER BY m.id DESC
        LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}
      `, dataParams),
      query(`SELECT COUNT(*)::int AS total FROM missions m ${whereClause}`, countParams),
    ])

    const total = totalResult.rows[0]?.total || 0
    res.json({ data: rowsResult.rows, pagination: { page, limit, total, pages: Math.max(Math.ceil(total / limit), 1) } })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_missions_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load missions' })
  }
})

// ── GET /api/admin/audit-log — paginated, filterable global audit trail ───────
router.get('/audit-log', auth, requireAdmin, adminReadLimiter, async (req, res) => {
  try {
    const page   = Math.max(parseInt(req.query.page  || '1',  10) || 1, 1)
    const limit  = Math.min(Math.max(parseInt(req.query.limit || '50', 10) || 50, 1), 200)
    const offset = (page - 1) * limit
    const userId = req.query.user_id ? parseInt(req.query.user_id, 10) : null
    const action = String(req.query.action || '').trim()

    const conditions = []
    const params     = []

    if (userId && !Number.isNaN(userId)) {
      params.push(userId)
      conditions.push(`a.user_id = $${params.length}`)
    }
    if (action) {
      params.push(`%${action}%`)
      conditions.push(`a.action ILIKE $${params.length}`)
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''

    const [rowsResult, totalResult] = await Promise.all([
      query(
        `SELECT a.id, a.user_id, a.action, a.resource, a.ip_address, a.created_at,
                u.name AS user_name, u.email AS user_email
           FROM audit_log a
           LEFT JOIN users u ON u.id = a.user_id
           ${where}
           ORDER BY a.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset],
      ),
      query(
        `SELECT COUNT(*)::int AS total FROM audit_log a ${where}`,
        params,
      ),
    ])
    const total = totalResult.rows[0]?.total || 0
    res.json({ data: rowsResult.rows, pagination: { page, limit, total, pages: Math.max(Math.ceil(total / limit), 1) } })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_audit_log_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load audit log' })
  }
})

// ── GET /api/admin/fraud-alerts — all unresolved fraud alerts ─────────────────
router.get('/fraud-alerts', auth, requireAdmin, adminReadLimiter, async (req, res) => {
  try {
    const page     = Math.max(parseInt(req.query.page  || '1',  10) || 1, 1)
    const limit    = Math.min(Math.max(parseInt(req.query.limit || '50', 10) || 50, 1), 200)
    const offset   = (page - 1) * limit
    const resolved = req.query.resolved === 'true'

    const [rowsResult, totalResult] = await Promise.all([
      query(
        `SELECT f.id, f.user_id, f.company_id, f.rule, f.severity, f.resolved, f.created_at,
                u.name AS user_name, u.email AS user_email
           FROM fraud_alerts f
           LEFT JOIN users u ON u.id = f.user_id
           WHERE f.resolved = $1
           ORDER BY f.id DESC LIMIT $2 OFFSET $3`,
        [resolved, limit, offset],
      ),
      query('SELECT COUNT(*)::int AS total FROM fraud_alerts WHERE resolved = $1', [resolved]),
    ])
    const total = totalResult.rows[0]?.total || 0
    res.json({ data: rowsResult.rows, pagination: { page, limit, total, pages: Math.max(Math.ceil(total / limit), 1) } })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_fraud_alerts_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load fraud alerts' })
  }
})

// ── PATCH /api/admin/fraud-alerts/:id/resolve ─────────────────────────────────
router.patch('/fraud-alerts/:id/resolve', auth, requireAdminMFA, adminWriteLimiter, async (req, res) => {
  try {
    const alertId = parseInt(req.params.id, 10)
    if (Number.isNaN(alertId)) return res.status(400).json({ error: 'Invalid alert id' })
    const result = await query(
      'UPDATE fraud_alerts SET resolved = TRUE WHERE id = $1 RETURNING id, rule, resolved',
      [alertId],
    )
    if (!result.rows.length) return res.status(404).json({ error: 'Alert not found' })
    logAudit(req.user.id, 'admin_resolve_fraud_alert', 'fraud_alerts', req.ip, { alertId })
    res.json({ alert: result.rows[0] })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_resolve_alert_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Update failed' })
  }
})

// ── GET /api/admin/documents — paginated queue of all documents ───────────────
// Optional filters: status (pending|approved|rejected), page, limit
router.get('/documents', auth, requireAdmin, adminReadLimiter, async (req, res) => {
  try {
    const page   = Math.max(parseInt(req.query.page  || '1',  10) || 1, 1)
    const limit  = Math.min(Math.max(parseInt(req.query.limit || '50', 10) || 50, 1), 200)
    const offset = (page - 1) * limit
    const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : null

    // Build separate param lists: main query uses $1=limit $2=offset [$3=status]
    // count query uses $1=status (if filtered) or no params
    const mainWhere  = status ? 'WHERE d.status = $3' : ''
    const mainParams = status ? [limit, offset, status] : [limit, offset]
    const cntWhere   = status ? 'WHERE d.status = $1' : ''
    const cntParams  = status ? [status] : []

    const [rowsResult, totalResult] = await Promise.all([
      query(
        `SELECT d.id, d.original_name, d.doc_type, d.status, d.size_bytes,
                d.review_note, d.uploaded_at, d.reviewed_at,
                c.id AS company_id, c.company_name,
                u.email AS owner_email
           FROM documents d
           JOIN companies c ON c.id = d.company_id
           JOIN users     u ON u.id = d.user_id
           ${mainWhere}
          ORDER BY
            CASE d.status WHEN 'pending' THEN 0 WHEN 'rejected' THEN 1 ELSE 2 END,
            d.uploaded_at DESC
          LIMIT $1 OFFSET $2`,
        mainParams,
      ),
      query(
        `SELECT COUNT(*)::int AS total FROM documents d ${cntWhere}`,
        cntParams,
      ),
    ])

    const total = totalResult.rows[0]?.total || 0
    res.json({
      data: rowsResult.rows,
      pagination: { page, limit, total, pages: Math.max(Math.ceil(total / limit), 1) },
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_documents_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load documents' })
  }
})

// ── GET /api/admin/export/companies — CSV export of all companies ─────────────
router.get('/export/companies', auth, requireAdmin, adminReadLimiter, async (req, res) => {
  try {
    const result = await query(`
      SELECT
        c.id,
        c.company_name,
        c.name        AS contact_name,
        u.email,
        c.country,
        c.sector,
        c.industry,
        c.certification_level,
        c.status,
        ts.score      AS trust_score,
        ts.risk_level AS trust_risk,
        c.created_at
      FROM companies c
      LEFT JOIN users    u  ON u.id  = c.user_id
      LEFT JOIN LATERAL (
        SELECT score, risk_level FROM trust_scores
        WHERE company_id = c.id
        ORDER BY computed_at DESC LIMIT 1
      ) ts ON true
      ORDER BY c.id ASC
    `)

    const HEADERS = [
      'id', 'company_name', 'contact_name', 'email',
      'country', 'sector', 'industry',
      'certification_level', 'status',
      'trust_score', 'trust_risk', 'created_at',
    ]

    const escape = (v) => {
      if (v == null) return ''
      const s = String(v)
      if (s.includes(',') || s.includes('"') || s.includes('\n')) {
        return `"${s.replace(/"/g, '""')}"`
      }
      return s
    }

    const lines = [
      HEADERS.join(','),
      ...result.rows.map(row =>
        HEADERS.map(h => escape(row[h])).join(',')
      ),
    ]

    const filename = `mydd-companies-${new Date().toISOString().slice(0, 10)}.csv`
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
    res.setHeader('Cache-Control', 'no-store')
    res.send('\uFEFF' + lines.join('\r\n'))   // BOM for Excel UTF-8
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_csv_export_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Export failed' })
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// PAC v3 — Mission scoring + payment confirmation
// ─────────────────────────────────────────────────────────────────────────────

// PATCH /api/admin/missions/:id/score
// Admin scores a completed mission (1–5) and optionally confirms client payment.
// Setting payment_confirmed=true stamps payment_confirmed_at; the commission is settled
// once the mission is also completed (lib/missionCommission.js).
router.patch('/missions/:id/score', auth, requireAdminMFA, adminWriteLimiter, async (req, res) => {
  try {
    const missionId = parseInt(req.params.id, 10)
    const { admin_score, payment_confirmed, stripe_invoice_id } = req.body

    if (Number.isNaN(missionId)) return res.status(400).json({ error: 'Invalid mission id' })
    if (admin_score !== undefined && (admin_score < 1 || admin_score > 5)) {
      return res.status(400).json({ error: 'admin_score must be 1–5' })
    }

    // Fetch current mission + PAC profile for commission calculation
    const mRes = await query(`
      SELECT m.*, pp.pac_tier, pp.commission_rate, pp.id AS pac_id
      FROM missions m
      LEFT JOIN users u   ON u.id  = m.assigned_to
      LEFT JOIN pac_profiles pp ON pp.user_id = m.assigned_to
      WHERE m.id = $1
    `, [missionId])

    if (!mRes.rows.length) return res.status(404).json({ error: 'Mission not found' })
    const mission = mRes.rows[0]

    const result = await query(`
      UPDATE missions SET
        admin_score            = COALESCE($1, admin_score),
        admin_scored_at        = CASE WHEN $1 IS NOT NULL THEN NOW() ELSE admin_scored_at END,
        payment_confirmed_at   = CASE WHEN $2 THEN COALESCE(payment_confirmed_at, NOW()) ELSE payment_confirmed_at END,
        stripe_invoice_id      = COALESCE($3, stripe_invoice_id),
        updated_at             = NOW()
      WHERE id = $4
      RETURNING *
    `, [
      admin_score || null,
      payment_confirmed || false,
      stripe_invoice_id || null,
      missionId
    ])

    // Payment just confirmed by hand: settle the commission if the mission is done
    // (lib/missionCommission.js — same rule as the Stripe webhook, settled once).
    let settled = null
    if (payment_confirmed && !mission.payment_confirmed_at) {
      settled = await settleMissionCommission(missionId).catch(e => {
        console.error(JSON.stringify({ event: 'mission.commission.settle_error', missionId, err: e.message }))
        return null
      })
    }

    logAudit(req.user.id, 'admin_mission_scored', 'missions', req.ip, {
      missionId, admin_score, payment_confirmed, commissionCents: settled?.commission_amount_cents ?? null
    })

    // ── Update admin_score counters on pac_profiles (fire-and-forget) ────────
    if (admin_score !== undefined && admin_score !== null && mission.assigned_to) {
      query(`
        UPDATE pac_profiles SET
          admin_score_total = admin_score_total + $1,
          admin_score_count = admin_score_count + 1,
          updated_at        = NOW()
        WHERE user_id = $2
      `, [admin_score, mission.assigned_to]).catch(e =>
        console.error(JSON.stringify({ event: 'admin_score_counter_error', message: e.message }))
      )
    }

    res.json({ mission: settled ? { ...result.rows[0], ...settled } : result.rows[0] })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_mission_score_error', message: err.message }))
    res.status(500).json({ error: 'Update failed' })
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// PAC v3 — KYC / tier management
// ─────────────────────────────────────────────────────────────────────────────

// GET /api/admin/pac/agents — list all PAC agents with tier + KYC status
router.get('/pac/agents', auth, requireAdmin, adminReadLimiter, async (req, res) => {
  try {
    const { tier, kyc_status, eligible, page = 1, limit = 50 } = req.query
    const offset = (Math.max(parseInt(page,10),1) - 1) * Math.min(parseInt(limit,10),200)
    const eligibleOnly = eligible === '1'

    const { rows } = await query(`
      SELECT
        pp.*,
        u.email, u.name AS user_name, u.created_at AS user_created_at,
        -- Active supervisees count
        (SELECT COUNT(*) FROM pac_supervision ps WHERE ps.supervisor_id = pp.id AND ps.status = 'active') AS active_supervisees,
        -- Completed missions (from counter column — faster than subquery)
        pp.missions_completed,
        -- Pending bonus (draft statements)
        (SELECT COALESCE(SUM(final_bonus_cents),0) FROM pac_bonus_payouts pb WHERE pb.supervisor_id = pp.id AND pb.status = 'draft') AS pending_bonus_cents
      FROM pac_profiles pp
      JOIN users u ON u.id = pp.user_id
      WHERE ($1::text IS NULL OR pp.pac_tier = $1)
        AND ($2::text IS NULL OR pp.kyc_status = $2)
        AND ($3::boolean IS FALSE OR (pp.eligible_for_s2 = TRUE OR pp.eligible_for_s3 = TRUE))
      ORDER BY (pp.eligible_for_s2 OR pp.eligible_for_s3) DESC, pp.pac_tier DESC, pp.created_at DESC
      LIMIT $4 OFFSET $5
    `, [tier || null, kyc_status || null, eligibleOnly, Math.min(parseInt(limit,10),200), offset])

    res.json({ agents: rows })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_pac_agents_error', message: err.message }))
    res.status(500).json({ error: 'Failed to load PAC agents' })
  }
})

// PATCH /api/admin/pac/agents/:id/kyc — approve or reject KYC + optionally set tier
router.patch('/pac/agents/:id/kyc', auth, requireAdminMFA, adminWriteLimiter, async (req, res) => {
  try {
    const pacId = parseInt(req.params.id, 10)
    const { kyc_status, pac_tier, notes } = req.body

    const VALID_KYC  = ['approved','rejected','suspended']
    const VALID_TIER = ['S1','S2','S3']

    if (!VALID_KYC.includes(kyc_status)) return res.status(400).json({ error: 'Invalid kyc_status' })
    if (pac_tier && !VALID_TIER.includes(pac_tier)) return res.status(400).json({ error: 'Invalid pac_tier' })

    // Set commission_rate and max_supervised based on tier
    const cfg = pac_tier ? PAC_TIERS[pac_tier] : null

    const { rows } = await query(`
      UPDATE pac_profiles SET
        kyc_status      = $1,
        pac_tier        = COALESCE($2, pac_tier),
        commission_rate = COALESCE($3, commission_rate),
        max_supervised  = COALESCE($4, max_supervised),
        updated_at      = NOW()
      WHERE id = $5
      RETURNING *
    `, [kyc_status, pac_tier || null, cfg?.commission_rate ?? null, cfg?.max_supervised ?? null, pacId])

    if (!rows.length) return res.status(404).json({ error: 'PAC agent not found' })

    logAudit(req.user.id, 'admin_pac_kyc_update', 'pac_profiles', req.ip, { pacId, kyc_status, pac_tier, notes })

    // Send in-app notification to the PAC agent
    const pac = rows[0]
    const notifTitle = kyc_status === 'approved'
      ? `KYC approved — you are now ${pac.pac_tier}`
      : `KYC status update: ${kyc_status}`
    const notifBody  = kyc_status === 'approved'
      ? `Your MyDD PAC profile has been verified. You can now accept missions as a ${pac.pac_tier} agent.`
      : `Your KYC application has been ${kyc_status}. ${notes || ''}`

    await query(`
      INSERT INTO notifications (user_id, type, title, body)
      VALUES ($1, $2, $3, $4)
    `, [pac.user_id, kyc_status === 'approved' ? 'success' : 'warning', notifTitle, notifBody]).catch(() => {})

    // Email the agent with the KYC decision
    const agentEmailResult = await query(
      'SELECT email FROM users WHERE id = $1 LIMIT 1',
      [pac.user_id]
    ).catch(() => ({ rows: [] }))
    sendPacKycDecision({
      email:      agentEmailResult.rows[0]?.email,
      agentName:  pac.full_name,
      kyc_status,
      pac_tier:   pac.pac_tier,
      notes,
    }).catch(() => {})

    res.json({ agent: rows[0] })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_pac_kyc_error', message: err.message }))
    res.status(500).json({ error: 'Update failed' })
  }
})

// PATCH /api/admin/pac/:id/approve-upgrade — approve an S1→S2 or S2→S3 promotion
// Requires: agent must have eligible_for_s2 or eligible_for_s3 = TRUE (set by nightly cron).
// Creates a Stripe subscription with 365-day free trial.
// Body: { tier: 'S2'|'S3' }
router.patch('/pac/:id/approve-upgrade', auth, requireAdminMFA, adminWriteLimiter, async (req, res) => {
  const { tier } = req.body
  const userId   = parseInt(req.params.id, 10)
  const VALID_UPGRADE_TIERS = ['S2', 'S3']

  if (!userId) return res.status(400).json({ error: 'Invalid user id' })
  if (!VALID_UPGRADE_TIERS.includes(tier)) {
    return res.status(400).json({ error: 'tier must be S2 or S3' })
  }

  const client = await require('../db').getPool().connect()
  try {
    await client.query('BEGIN')

    // Fetch agent profile
    const { rows: pacRows } = await client.query(
      `SELECT pp.*, u.email, u.name, u.stripe_customer_id
       FROM pac_profiles pp
       JOIN users u ON u.id = pp.user_id
       WHERE pp.user_id = $1 LIMIT 1`,
      [userId]
    )
    if (!pacRows.length) {
      await client.query('ROLLBACK')
      return res.status(404).json({ error: 'PAC profile not found' })
    }
    const pac = pacRows[0]

    // Verify eligibility flag
    const eligibleField = tier === 'S2' ? 'eligible_for_s2' : 'eligible_for_s3'
    if (!pac[eligibleField]) {
      await client.query('ROLLBACK')
      return res.status(400).json({ error: `Agent is not flagged eligible_for_${tier.toLowerCase()}` })
    }

    // Tier config
    const t   = PAC_TIERS[tier]
    const cfg = { commission_rate: t.commission_rate, max_supervised: t.max_supervised, priceEnvKey: t.stripe_price_env, amountUsd: t.annual_fee_usd }

    // Create Stripe subscription with 365-day free trial
    let stripeSubId = null
    const priceId = process.env[cfg.priceEnvKey]
    if (priceId) {
      try {
        const Stripe = require('stripe')
        const stripe = Stripe(process.env.STRIPE_SECRET_KEY)

        // Ensure Stripe customer exists
        let customerId = pac.stripe_customer_id
        if (!customerId && pac.email) {
          const customer = await stripe.customers.create({
            email: pac.email,
            metadata: { userId: String(userId) },
          })
          customerId = customer.id
          await client.query('UPDATE users SET stripe_customer_id = $1 WHERE id = $2', [customerId, userId])
        }

        const promotionDate = new Date()
        const trialEnd = Math.floor((promotionDate.getTime() + 365 * 24 * 60 * 60 * 1000) / 1000)
        const sub = await stripe.subscriptions.create({
          customer: customerId,
          items: [{ price: priceId }],
          trial_end: trialEnd,
          metadata: {
            pac_user_id:      String(userId),
            pac_tier:         tier.toLowerCase(),
            promotion_date:   promotionDate.toISOString(),
            subscriptionType: 'pac_membership',
          },
        })
        stripeSubId = sub.id
      } catch (stripeErr) {
        console.error(JSON.stringify({ event: 'admin.pac.approve_upgrade.stripe_error', err: stripeErr.message }))
        // Non-fatal: proceed without Stripe — admin can fix later
      }
    }

    const now = new Date()
    const anniversary = new Date(now)
    anniversary.setFullYear(anniversary.getFullYear() + 1)

    // Promote the agent
    await client.query(
      `UPDATE pac_profiles SET
         pac_tier                  = $1,
         kyc_status                = 'approved',
         commission_rate           = $2,
         max_supervised            = $3,
         membership_active         = TRUE,
         membership_expires        = $4,
         membership_stripe_sub_id  = COALESCE($5, membership_stripe_sub_id),
         promotion_date_s2         = CASE WHEN $1 = 'S2' THEN NOW() ELSE promotion_date_s2 END,
         promotion_date_s3         = CASE WHEN $1 = 'S3' THEN NOW() ELSE promotion_date_s3 END,
         tier_anniversary          = $6,
         eligible_for_s2           = CASE WHEN $1 = 'S2' THEN FALSE ELSE eligible_for_s2 END,
         eligible_for_s3           = CASE WHEN $1 = 'S3' THEN FALSE ELSE eligible_for_s3 END,
         updated_at                = NOW()
       WHERE user_id = $7`,
      [tier, cfg.commission_rate, cfg.max_supervised, anniversary.toISOString(),
       stripeSubId, anniversary.toDateString(), userId]
    )

    await client.query('COMMIT')

    await logAudit(req.user.id, AUDIT.PAC_UPGRADE_APPROVED, 'pac_profiles', req.ip, {
      targetUserId: userId, tier, stripeSubId,
    })

    // Fire promotion email (non-blocking)
    const emailFn = tier === 'S2' ? sendS2Promoted : sendS3Promoted
    emailFn({
      email:            pac.email,
      full_name:        pac.full_name,
      anniversary_date: anniversary,
    }).catch(() => {})

    res.json({
      message:          `Agent promoted to ${tier}`,
      tier,
      anniversary_date: anniversary,
      stripe_sub_id:    stripeSubId,
    })
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    console.error(JSON.stringify({ event: 'admin_pac_approve_upgrade_error', message: err.message }))
    res.status(500).json({ error: 'Server error' })
  } finally {
    client.release()
  }
})

// PATCH /api/admin/pac/:id/founder — grant S3 Founder status (B&E mgmt only)
// Body: { region: 'west_africa'|'central_east_africa'|'mena'|'europe'|'asia' }
// - Caps active founders at 5
// - Sets pac_tier='S3', membership_active=true, membership_expires=+1yr, kyc_status='pending'
// - Bypasses Stripe entirely — no charge for Y1
router.patch('/pac/:id/founder', auth, requireAdminMFA, adminWriteLimiter, async (req, res) => {
  const VALID_REGIONS = ['west_africa', 'central_east_africa', 'mena', 'europe', 'asia']
  const { region } = req.body
  const userId = parseInt(req.params.id, 10)

  if (!userId) return res.status(400).json({ error: 'Invalid user id' })
  if (!region || !VALID_REGIONS.includes(region)) {
    return res.status(400).json({ error: `region must be one of: ${VALID_REGIONS.join(', ')}` })
  }

  const client = await require('../db').getPool().connect()
  try {
    await client.query('BEGIN')

    // Enforce max 5 active founders
    const { rows: countRows } = await client.query(
      `SELECT COUNT(*) FROM pac_profiles
       WHERE is_founder = TRUE AND founder_exemption_expires > NOW()`
    )
    if (parseInt(countRows[0].count, 10) >= 5) {
      await client.query('ROLLBACK')
      return res.status(400).json({ error: 'Maximum 5 active founders already reached' })
    }

    // Verify target user exists and has a PAC profile
    const { rows: pacRows } = await client.query(
      `SELECT pp.id, pp.full_name, u.email
       FROM pac_profiles pp
       JOIN users u ON u.id = pp.user_id
       WHERE pp.user_id = $1`,
      [userId]
    )
    if (!pacRows.length) {
      await client.query('ROLLBACK')
      return res.status(404).json({ error: 'PAC profile not found for this user' })
    }
    const pac = pacRows[0]

    // S3 Fondateurs get 24 months free (Y0 + Y1 per PAC Network v4.0 spec)
    const exemptionExpires = new Date()
    exemptionExpires.setFullYear(exemptionExpires.getFullYear() + 2)

    // Upgrade pac_profiles
    await client.query(
      `UPDATE pac_profiles SET
         is_founder               = TRUE,
         founder_exemption_expires = $1,
         founder_region           = $2,
         pac_tier                 = 'S3',
         membership_active        = TRUE,
         membership_expires       = $1,
         kyc_status               = 'pending',
         updated_at               = NOW()
       WHERE user_id = $3`,
      [exemptionExpires, region, userId]
    )

    await client.query('COMMIT')

    await logAudit(req.user.id, AUDIT.PAC_FOUNDER_GRANTED, 'pac_profiles', req.ip, {
      targetUserId: userId,
      region,
      exemptionExpires,
    })

    // Fire welcome email (non-blocking)
    sendFounderWelcome({
      email:             pac.email,
      full_name:         pac.full_name,
      region,
      exemption_expires: exemptionExpires,
    }).catch(() => {})

    res.json({
      message:          'Founder status granted',
      tier:             'S3',
      region,
      exemption_expires: exemptionExpires,
      kyc_status:       'pending',
    })
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    console.error(JSON.stringify({ event: 'admin_pac_founder_error', message: err.message }))
    res.status(500).json({ error: 'Server error' })
  } finally {
    client.release()
  }
})

// GET /api/admin/pac/supervision/pending — all pending supervision requests
router.get('/pac/supervision/pending', auth, requireAdmin, adminReadLimiter, async (req, res) => {
  try {
    const { rows } = await query(`
      SELECT
        ps.*,
        sup_pp.pac_tier AS supervisor_tier, sup_pp.full_name AS supervisor_name, sup_u.email AS supervisor_email,
        sub_pp.pac_tier AS supervised_tier, sub_pp.full_name AS supervised_name, sub_u.email AS supervised_email
      FROM pac_supervision ps
      JOIN pac_profiles sup_pp ON sup_pp.id = ps.supervisor_id
      JOIN users sup_u          ON sup_u.id  = sup_pp.user_id
      JOIN pac_profiles sub_pp ON sub_pp.id = ps.supervised_id
      JOIN users sub_u          ON sub_u.id  = sub_pp.user_id
      WHERE ps.status = 'pending'
      ORDER BY ps.requested_at ASC
    `)
    res.json({ requests: rows })
  } catch (err) {
    res.status(500).json({ error: 'Failed to load pending requests' })
  }
})

// ── GET /api/admin/disputes — list all mission disputes ──────────────────────
router.get('/disputes', auth, requireAdmin, adminReadLimiter, async (req, res) => {
  try {
    const status = req.query.status ? String(req.query.status).trim() : null
    const page   = Math.max(1, parseInt(req.query.page || '1', 10) || 1)
    const limit  = Math.min(100, Math.max(1, parseInt(req.query.limit || '50', 10) || 50))
    const offset = (page - 1) * limit

    const params = []
    const where  = []
    if (status && ['open','under_review','resolved'].includes(status)) {
      params.push(status)
      where.push(`d.status = $${params.length}`)
    }
    const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const dataParams  = [...params, limit, offset]

    const [rows, countRow] = await Promise.all([
      query(`
        SELECT d.*, m.title AS mission_title, m.outcome AS mission_outcome,
               c.name AS company_name, uc.email AS company_email,
               ua.email AS resolver_email
        FROM mission_disputes d
        JOIN missions  m  ON m.id  = d.mission_id
        JOIN companies c  ON c.id  = d.company_id
        JOIN users     uc ON uc.id = d.opened_by
        LEFT JOIN users ua ON ua.id = d.resolved_by
        ${whereClause}
        ORDER BY d.created_at DESC
        LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}
      `, dataParams),
      query(`SELECT COUNT(*)::int AS total FROM mission_disputes d ${whereClause}`, params),
    ])

    res.json({ data: rows.rows, pagination: { page, limit, total: countRow.rows[0]?.total || 0 } })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_disputes_error', message: err.message }))
    res.status(500).json({ error: 'Failed to load disputes' })
  }
})

// ── PATCH /api/admin/disputes/:id/resolve — admin resolves a dispute ─────────
router.patch('/disputes/:id/resolve', auth, requireAdminMFA, adminWriteLimiter, async (req, res) => {
  try {
    const disputeId = parseInt(req.params.id, 10)
    if (Number.isNaN(disputeId)) return res.status(400).json({ error: 'Invalid dispute id' })

    const { resolution, resolution_note } = req.body
    if (!resolution || !['upheld','dismissed','second_audit'].includes(resolution)) {
      return res.status(400).json({ error: 'resolution must be: upheld | dismissed | second_audit' })
    }

    const { rows } = await query(`
      UPDATE mission_disputes SET
        status          = 'resolved',
        resolution      = $1,
        resolution_note = $2,
        resolved_by     = $3,
        resolved_at     = NOW(),
        updated_at      = NOW()
      WHERE id = $4 AND status != 'resolved'
      RETURNING *
    `, [resolution, resolution_note || null, req.user.id, disputeId])

    if (!rows.length) return res.status(404).json({ error: 'Dispute not found or already resolved' })

    // If second_audit: re-open the mission as available
    if (resolution === 'second_audit') {
      await query(
        `UPDATE missions SET status = 'available', assigned_to = NULL, updated_at = NOW() WHERE id = $1`,
        [rows[0].mission_id]
      )
    }

    logAudit(req.user.id, AUDIT.ADMIN_DISPUTE_RESOLVED, 'mission_disputes', req.ip, { disputeId, resolution })

    // Email company with decision (non-blocking)
    const d = rows[0]
    query(`
      SELECT u.email, u.name, c.name AS company_name, m.id AS mission_id
        FROM mission_disputes md
        JOIN companies c ON c.id = md.company_id
        JOIN users u     ON u.id = c.user_id
        JOIN missions m  ON m.id = md.mission_id
       WHERE md.id = $1
    `, [disputeId]).then(({ rows: info }) => {
      if (info[0]) {
        sendDisputeResolved({
          email:       info[0].email,
          name:        info[0].name,
          companyName: info[0].company_name,
          missionId:   info[0].mission_id,
          disputeId,
          resolution,
          notes:       d.resolution_note || null,
        }).catch(() => {})
      }
    }).catch(() => {})

    res.json({ dispute: rows[0] })
  } catch (err) {
    console.error(JSON.stringify({ event: 'admin_dispute_resolve_error', message: err.message }))
    res.status(500).json({ error: 'Failed to resolve dispute' })
  }
})

module.exports = router
