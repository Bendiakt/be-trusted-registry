'use strict'

const express   = require('express')
const rateLimit = require('express-rate-limit')
const router    = express.Router()

const { query }              = require('../db')
const { auth }               = require('../lib/authUtils')
const { mapCompanyRow, mapPublicCompanyRow } = require('../lib/mappers')
const { logAudit }           = require('../lib/audit')
const { AUDIT }              = require('../lib/auditActions')
const { checkFraud }         = require('../lib/fraudDetection')
const { computeTrustScore }  = require('../lib/trustScore')
const { validate, schemas }  = require('../lib/validators')
const { sendDisputeSubmitted } = require('../lib/mailer')
const { validateContact }    = require('../lib/companyContact')
const { checkCertificationEligibility } = require('../lib/certEligibility')

/**
 * Merge the contact fields sent in the request with the stored company row and
 * validate the result. Fields omitted from the request keep their stored value,
 * so a partial update still has to leave a complete, valid contact block.
 */
function resolveContact (body, existing) {
  const pick = (k) => (body[k] !== undefined && body[k] !== '' ? body[k] : existing?.[k])
  return validateContact({
    phone:   pick('phone'),
    address: pick('address'),
    city:    pick('city'),
    country: pick('country'),
  })
}

const contactError = (res, r) => res.status(400).json({ error: r.error, code: r.code, field: r.field })

const { geocodeCompanyAddress } = require('../lib/geocode')

/**
 * Locate the address with Google when it changed (or was never located).
 * Returns { refusal } when Google says the address does not exist or is not
 * in the declared city/country; otherwise { geo } to store (or null to skip).
 */
async function locateIfNeeded (contact, existing) {
  const unchanged = existing &&
    existing.address === contact.address && existing.city === contact.city &&
    existing.country === contact.country && existing.geocode_status === 'ok'
  if (unchanged) return { geo: null }
  const g = await geocodeCompanyAddress(contact)
  if (g.status === 'refused') return { refusal: { error: g.error, code: g.code, field: g.code === 'ADDRESS_CITY_MISMATCH' ? 'city' : 'address' } }
  return { geo: g }
}

async function storeGeo (userId, geo) {
  if (!geo) return
  if (geo.status === 'ok') {
    await query(
      `UPDATE companies SET latitude = $2, longitude = $3, geocode_status = 'ok', geocode_precision = $4,
              geocode_place_id = $5, geocode_formatted_address = $6, geocoded_at = NOW()
        WHERE user_id = $1`,
      [userId, geo.lat, geo.lng, geo.precision, geo.placeId, geo.formattedAddress],
    )
  } else {
    // pending / skipped: the address changed, so any previous coordinates are stale
    await query(
      `UPDATE companies SET latitude = NULL, longitude = NULL, geocode_status = $2, geocode_precision = NULL,
              geocode_place_id = NULL, geocode_formatted_address = NULL, geocoded_at = NULL
        WHERE user_id = $1`,
      [userId, geo.status],
    )
    if (geo.status === 'pending') console.warn(JSON.stringify({ event: 'geocode_pending', userId, reason: geo.reason }))
  }
}

const publicReadLimiter = rateLimit({
  windowMs: 60 * 1000, max: 30,
  standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many requests. Slow down.' },
})

// Company profile write actions: register + apply (expensive fraud check + DB write)
const companyWriteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 15,
  standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `company:write:${req.user?.id || req.ip}`,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many company profile submissions. Please wait.' },
})

// Auth'd reads (list, me, mine) — generous
const companyReadLimiter = rateLimit({
  windowMs: 60 * 1000, max: 120,
  standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `company:read:${req.user?.id || req.ip}`,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many requests.' },
})

// ── GET /api/companies — paginated list (auth required) ───────────────────────
router.get('/', auth, companyReadLimiter, async (req, res) => {
  try {
    const page   = Math.max(parseInt(req.query.page  || '1',  10) || 1, 1)
    const limit  = Math.min(Math.max(parseInt(req.query.limit || '20', 10) || 20, 1), 100)
    const offset = (page - 1) * limit
    const search = String(req.query.search || '').trim()

    let rowsResult, totalResult
    if (search) {
      const like   = `%${search}%`
      rowsResult   = await query(
        `SELECT * FROM companies
         WHERE company_name ILIKE $1 OR name ILIKE $1 OR country ILIKE $1 OR sector ILIKE $1
         ORDER BY id DESC LIMIT $2 OFFSET $3`,
        [like, limit, offset],
      )
      totalResult  = await query(
        `SELECT COUNT(*)::int AS total FROM companies
         WHERE company_name ILIKE $1 OR name ILIKE $1 OR country ILIKE $1 OR sector ILIKE $1`,
        [like],
      )
    } else {
      rowsResult  = await query('SELECT * FROM companies ORDER BY id DESC LIMIT $1 OFFSET $2', [limit, offset])
      totalResult = await query('SELECT COUNT(*)::int AS total FROM companies')
    }

    const total = totalResult.rows[0]?.total || 0
    res.json({
      data:       rowsResult.rows.map(req.user.role === 'admin' ? mapCompanyRow : mapPublicCompanyRow),
      pagination: { page, limit, total, pages: Math.max(Math.ceil(total / limit), 1) },
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'list_companies_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load companies' })
  }
})

// ── GET /api/companies/me — current user's company + certInfo ─────────────────
router.get('/me', auth, companyReadLimiter, async (req, res) => {
  try {
    const companyResult = await query('SELECT * FROM companies WHERE user_id = $1 LIMIT 1', [req.user.id])
    const companyRow    = companyResult.rows[0]
    const company       = mapCompanyRow(companyRow)

    let certInfo = null
    if (companyRow?.id) {
      const certResult = await query(
        `SELECT level, status, granted_at, expires_at
         FROM certifications
         WHERE company_id = $1 AND status IN ('active', 'submitted')
         ORDER BY level DESC, id DESC LIMIT 1`,
        [companyRow.id],
      )
      if (certResult.rows.length > 0) {
        const c        = certResult.rows[0]
        const expiresAt = c.expires_at ? new Date(c.expires_at) : null
        const daysLeft  = expiresAt ? Math.ceil((expiresAt - Date.now()) / 86400000) : null
        certInfo = {
          level:        c.level,
          status:       c.status,
          grantedAt:    c.granted_at,
          expiresAt:    c.expires_at,
          daysLeft,
          expiringSoon: daysLeft !== null && daysLeft <= 60,
          expired:      daysLeft !== null && daysLeft <= 0,
        }
      }
    }

    // Docs count + open disputes count for onboarding stepper
    let docsCount    = 0
    let disputeCount = 0
    if (companyRow?.id) {
      const [docsRes, disputeRes] = await Promise.all([
        query(`SELECT COUNT(*)::int AS n FROM documents WHERE company_id = $1`, [companyRow.id]),
        query(`SELECT COUNT(*)::int AS n FROM mission_disputes WHERE company_id = $1 AND status != 'resolved'`, [companyRow.id]),
      ])
      docsCount    = docsRes.rows[0]?.n    || 0
      disputeCount = disputeRes.rows[0]?.n || 0
    }

    const userRow = await query('SELECT id, name, email, role, email_verified FROM users WHERE id = $1 LIMIT 1', [req.user.id])
    const u       = userRow.rows[0] || req.user
    res.json({
      company: company ? { ...company, certInfo, docsCount, openDisputeCount: disputeCount } : null,
      user:    { id: u.id, name: u.name, email: u.email, role: u.role, emailVerified: u.email_verified ?? false },
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'my_company_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load profile' })
  }
})

// ── GET /api/companies/me/counters — dashboard counters for the company portal ─
// One round trip for the overview tiles: certification countdown, latest trust
// score, document completeness, missions (open / completed / awaiting payment),
// what the company has paid, and how many traders watch it. Read-only.
const OPEN_MISSION_STATUSES = ['pending', 'assigned', 'submitted']

router.get('/me/counters', auth, companyReadLimiter, async (req, res) => {
  try {
    if (req.user.role !== 'company') return res.status(403).json({ error: 'Company accounts only', code: 'COMPANY_ONLY' })
    const compRes = await query('SELECT id FROM companies WHERE user_id = $1 LIMIT 1', [req.user.id])
    const companyId = compRes.rows[0]?.id
    if (!companyId) return res.json({ counters: null })

    const [cert, trust, docs, missions, paid, watchers] = await Promise.all([
      query(
        `SELECT level, status, expires_at FROM certifications
          WHERE company_id = $1 AND status IN ('active', 'submitted')
          ORDER BY level DESC, id DESC LIMIT 1`, [companyId]),
      query(
        `SELECT score, risk_level, computed_at FROM trust_scores
          WHERE company_id = $1 ORDER BY computed_at DESC LIMIT 1`, [companyId]),
      query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status = 'approved')::int AS approved,
                COUNT(*) FILTER (WHERE status = 'rejected')::int AS rejected,
                COUNT(*) FILTER (WHERE status IS NULL OR status NOT IN ('approved', 'rejected'))::int AS pending
           FROM documents WHERE company_id = $1`, [companyId]),
      query(
        `SELECT COUNT(*) FILTER (WHERE status = ANY($2::text[]))::int AS open,
                COUNT(*) FILTER (WHERE status = 'completed')::int AS completed,
                COUNT(*) FILTER (WHERE status <> 'cancelled' AND fee_usd IS NOT NULL
                                   AND payment_confirmed_at IS NULL)::int AS awaiting_payment,
                COALESCE(ROUND(SUM(fee_usd * 100) FILTER (WHERE status <> 'cancelled' AND fee_usd IS NOT NULL
                                   AND payment_confirmed_at IS NULL)), 0)::bigint AS due_cents,
                COALESCE(ROUND(SUM(fee_usd * 100) FILTER (WHERE payment_confirmed_at IS NOT NULL)), 0)::bigint AS fees_paid_cents
           FROM missions WHERE company_id = $1`, [companyId, OPEN_MISSION_STATUSES]),
      query(
        `SELECT COALESCE(SUM(amount_cents), 0)::bigint AS total_cents, COUNT(*)::int AS n
           FROM payments
          WHERE status = 'completed' AND (company_id = $1 OR (company_id IS NULL AND user_id = $2))`,
        [companyId, req.user.id]),
      query('SELECT COUNT(*)::int AS n FROM trader_watchlist WHERE company_id = $1', [companyId]),
    ])

    const c = cert.rows[0]
    const daysLeft = c?.expires_at ? Math.ceil((new Date(c.expires_at) - Date.now()) / 86400000) : null
    const t = trust.rows[0]
    const d = docs.rows[0] || {}
    const m = missions.rows[0] || {}
    const p = paid.rows[0] || {}
    res.json({
      counters: {
        certification: c ? { level: c.level, status: c.status, expires_at: c.expires_at, days_left: daysLeft } : null,
        trust:     t ? { score: t.score != null ? Number(t.score) : null, risk_level: t.risk_level || null, computed_at: t.computed_at } : null,
        documents: { total: d.total || 0, approved: d.approved || 0, pending: d.pending || 0, rejected: d.rejected || 0 },
        missions:  {
          open: m.open || 0, completed: m.completed || 0, awaiting_payment: m.awaiting_payment || 0,
          due_cents: Number(m.due_cents || 0), fees_paid_cents: Number(m.fees_paid_cents || 0),
        },
        payments:  { total_cents: Number(p.total_cents || 0), count: p.n || 0 },
        watchers:  watchers.rows[0]?.n || 0,
      },
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'company_counters_error', reqId: req.reqId, message: err.message }))
    res.status(500).json({ error: 'Failed to load counters' })
  }
})

// ── PATCH /api/companies/me — onboarding profile update ──────────────────────
// Used by the Onboarding wizard (step 1) to save companyName, sector, country, website.
// Creates the company row if the user has no company yet (new registration flow).
router.patch('/me', auth, companyWriteLimiter, validate(schemas.updateCompany), async (req, res) => {
  try {
    if (req.user.role !== 'company') return res.status(403).json({ error: 'Only company accounts can update their profile.' })

    const { companyName, sector, website } = req.body

    let cleanWebsite = null
    if (website) {
      const w = String(website).trim().slice(0, 500)
      if (w && !/^https?:\/\/.+/i.test(w)) {
        return res.status(400).json({ error: 'Website must start with http:// or https://' })
      }
      cleanWebsite = w || null
    }

    const existingRes = await query('SELECT phone, address, city, country, geocode_status FROM companies WHERE user_id = $1 LIMIT 1', [req.user.id])
    const contact     = resolveContact(req.body, existingRes.rows[0])
    if (!contact.ok) return contactError(res, contact)
    const { phone, address, city, country } = contact.value
    const located = await locateIfNeeded(contact.value, existingRes.rows[0])
    if (located.refusal) return res.status(400).json(located.refusal)

    // Upsert: update if company exists, insert if not
    const result = await query(
      `INSERT INTO companies (user_id, name, company_name, industry, sector, country, website, phone, address, city, status, certification_level)
         VALUES ($1, $2, $2, $3, $3, $4, $5, $6, $7, $8, 'pending', 0)
       ON CONFLICT (user_id) DO UPDATE
         SET company_name = COALESCE($2, companies.company_name),
             name         = COALESCE($2, companies.name),
             sector       = COALESCE($3, companies.sector),
             industry     = COALESCE($3, companies.industry),
             country      = $4,
             website      = COALESCE($5, companies.website),
             phone        = $6,
             address      = $7,
             city         = $8,
             updated_at   = NOW()
       RETURNING *`,
      [req.user.id, companyName || null, sector || null, country, cleanWebsite, phone, address, city],
    )

    await storeGeo(req.user.id, located.geo)
    if (located.geo?.status === 'ok') Object.assign(result.rows[0], { latitude: located.geo.lat, longitude: located.geo.lng, geocode_status: 'ok' })

    // Also update the user.name to match company name if provided
    if (companyName) {
      await query('UPDATE users SET name = $1, updated_at = NOW() WHERE id = $2', [
        String(companyName).trim().slice(0, 200),
        req.user.id,
      ])
    }

    res.json({ company: mapCompanyRow(result.rows[0]) })
  } catch (err) {
    console.error(JSON.stringify({ event: 'patch_me_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to update profile' })
  }
})

// ── GET /api/companies/me/eligibility — can this company request a certification? ──
// Same checks as the checkout (contact block + professional domain), so the
// dashboard can show what is missing before the user tries to pay.
router.get('/me/eligibility', auth, companyWriteLimiter, async (req, res) => {
  try {
    const r = await query('SELECT * FROM companies WHERE user_id = $1 LIMIT 1', [req.user.id])
    if (!r.rows[0]) return res.json({ ok: false, code: 'NO_COMPANY', error: 'Register your company profile first.' })
    // Eligibility per level: level 1 needs the contact block only, 2-3 also the domain rule.
    const [level1, level2] = await Promise.all([
      checkCertificationEligibility(r.rows[0], { level: 1 }),
      checkCertificationEligibility(r.rows[0], { level: 2 }),
    ])
    const strip = ({ status, ...b }) => b
    if (level2.status >= 500) return res.status(level2.status).json(strip(level2))
    res.json({ ok: level1.ok, levels: { 1: strip(level1), 2: strip(level2), 3: strip(level2) } })
  } catch (err) {
    console.error(JSON.stringify({ event: 'eligibility_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Eligibility check failed' })
  }
})

// ── GET /api/companies/mine — alias ──────────────────────────────────────────
router.get('/mine', auth, companyReadLimiter, async (req, res) => {
  try {
    const companyResult = await query('SELECT * FROM companies WHERE user_id = $1 LIMIT 1', [req.user.id])
    res.json(mapCompanyRow(companyResult.rows[0]) || null)
  } catch (err) {
    console.error(JSON.stringify({ event: 'mine_company_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load company' })
  }
})

// ── POST /api/companies/register — create or update company profile ───────────
router.post('/register', auth, companyWriteLimiter, validate(schemas.createCompany), async (req, res) => {
  try {
    const { name, industry, sector, description, website } = req.body
    if (!name) return res.status(400).json({ error: 'Company name is required' })

    const userVerifyRow = await query('SELECT email_verified FROM users WHERE id = $1 LIMIT 1', [req.user.id])
    if (!userVerifyRow.rows[0]?.email_verified) {
      return res.status(403).json({ error: 'Please verify your email address before creating a company profile.' })
    }

    const companyName = String(name).trim().slice(0, 200)
    if (companyName.length < 2) return res.status(400).json({ error: 'Company name too short' })

    const clean = (v, max = 100) => (v || '').toString().trim().slice(0, max) || null
    // Store industry and sector independently — sector preferred, fallback to industry
    const cleanIndustry = clean(industry)
    const cleanSector   = clean(sector) || cleanIndustry  // sector shown publicly; inherit from industry if blank

    let cleanWebsite = null
    if (website) {
      const w = String(website).trim().slice(0, 500)
      if (w && !/^https?:\/\/.+/i.test(w)) return res.status(400).json({ error: 'Website must start with http:// or https://' })
      cleanWebsite = w || null
    }

    const existingRes = await query('SELECT phone, address, city, country, geocode_status FROM companies WHERE user_id = $1 LIMIT 1', [req.user.id])
    const contact     = resolveContact(req.body, existingRes.rows[0])
    if (!contact.ok) return contactError(res, contact)
    const located = await locateIfNeeded(contact.value, existingRes.rows[0])
    if (located.refusal) return res.status(400).json(located.refusal)

    const result = await query(
      `INSERT INTO companies (user_id, name, company_name, industry, sector, country, description, website, phone, address, city, status, certification_level)
       VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending', 0)
       ON CONFLICT (user_id) DO UPDATE SET
         name = EXCLUDED.name, company_name = EXCLUDED.company_name,
         industry = EXCLUDED.industry, sector = EXCLUDED.sector,
         country = EXCLUDED.country, description = EXCLUDED.description,
         website = EXCLUDED.website, phone = EXCLUDED.phone,
         address = EXCLUDED.address, city = EXCLUDED.city, updated_at = NOW()
       RETURNING *`,
      [req.user.id, companyName, cleanIndustry, cleanSector, contact.value.country, clean(description, 2000), cleanWebsite,
       contact.value.phone, contact.value.address, contact.value.city],
    )

    await storeGeo(req.user.id, located.geo)
    if (located.geo?.status === 'ok') Object.assign(result.rows[0], { latitude: located.geo.lat, longitude: located.geo.lng, geocode_status: 'ok' })
    res.json({ company: mapCompanyRow(result.rows[0]) })
    logAudit(req.user.id, 'company_profile_update', 'companies', req.ip, { name, industry: cleanIndustry, sector: cleanSector, country: contact.value.country })
    checkFraud({ userId: req.user.id, email: req.user.email, ip: req.ip, action: 'company_profile_update', companyId: result.rows[0].id }).catch(() => {})
    computeTrustScore(req.user.id).catch(() => {})
  } catch (err) {
    console.error(JSON.stringify({ event: 'register_company_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Save failed' })
  }
})

// ── POST /api/companies/apply — legacy endpoint ───────────────────────────────
router.post('/apply', auth, companyWriteLimiter, validate(schemas.updateCompany), async (req, res) => {
  try {
    const { companyName, sector, website } = req.body

    const userVerifyRow = await query('SELECT email_verified FROM users WHERE id = $1 LIMIT 1', [req.user.id])
    if (!userVerifyRow.rows[0]?.email_verified) {
      return res.status(403).json({ error: 'Please verify your email address before creating a company profile.' })
    }

    const existing = await query('SELECT id FROM companies WHERE user_id = $1 LIMIT 1', [req.user.id])
    if (existing.rows.length > 0) return res.status(400).json({ error: 'Application already submitted' })

    let applyWebsite = null
    if (website) {
      const w = String(website).trim().slice(0, 500)
      if (w && !/^https?:\/\/.+/i.test(w)) return res.status(400).json({ error: 'Website must start with http:// or https://' })
      applyWebsite = w || null
    }

    const contact = resolveContact(req.body, null)
    if (!contact.ok) return contactError(res, contact)
    const located = await locateIfNeeded(contact.value, null)
    if (located.refusal) return res.status(400).json(located.refusal)

    const result = await query(
      `INSERT INTO companies (user_id, name, company_name, industry, sector, country, website, phone, address, city, status, certification_level)
       VALUES ($1, $2, $2, $3, $3, $4, $5, $6, $7, $8, 'pending', 0) RETURNING *`,
      [req.user.id, companyName || null, sector || null, contact.value.country, applyWebsite,
       contact.value.phone, contact.value.address, contact.value.city],
    )
    await storeGeo(req.user.id, located.geo)
    res.json(mapCompanyRow(result.rows[0]))
  } catch (err) {
    console.error(JSON.stringify({ event: 'legacy_apply_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Application failed' })
  }
})

// ── GET /api/verify/:id — public company verification ────────────────────────
router.get('/verify/:id', publicReadLimiter, async (req, res) => {
  try {
    const companyId = parseInt(req.params.id, 10)
    if (Number.isNaN(companyId)) return res.status(400).json({ error: 'Invalid company id' })

    const result  = await query('SELECT * FROM companies WHERE id = $1 LIMIT 1', [companyId])
    const company = mapPublicCompanyRow(result.rows[0])
    if (!company) return res.status(404).json({ error: 'Company not found' })

    let certInfo = null
    const certResult = await query(
      `SELECT level, status, granted_at, expires_at FROM certifications
       WHERE company_id = $1 AND status IN ('active', 'submitted')
       ORDER BY level DESC, id DESC LIMIT 1`,
      [companyId],
    )
    if (certResult.rows.length > 0) {
      const c        = certResult.rows[0]
      const expiresAt = c.expires_at ? new Date(c.expires_at) : null
      const daysLeft  = expiresAt ? Math.ceil((expiresAt - Date.now()) / 86400000) : null
      certInfo = {
        level:        c.level,
        status:       c.status,
        grantedAt:    c.granted_at,
        expiresAt:    c.expires_at,
        daysLeft,
        expiringSoon: daysLeft !== null && daysLeft <= 60,
        expired:      daysLeft !== null && daysLeft <= 0,
      }
    }
    res.json({ ...company, certInfo })
  } catch (err) {
    console.error(JSON.stringify({ event: 'verify_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Verification failed' })
  }
})

// ── GET /api/registry — public certified supplier search (via companiesRouter, NOT active) ──
router.get('/registry', publicReadLimiter, async (req, res) => {
  try {
    const page    = Math.max(parseInt(req.query.page  || '1',  10) || 1, 1)
    const limit   = Math.min(Math.max(parseInt(req.query.limit || '20', 10) || 20, 1), 100)
    const offset  = (page - 1) * limit
    const search  = String(req.query.q || req.query.search || '').trim()
    const country = String(req.query.country || '').trim()
    const level   = parseInt(req.query.level || '0', 10) || 0

    const conditions = ['certification_level > 0']
    const params     = []
    let pi           = 1

    if (search)  { conditions.push(`(company_name ILIKE $${pi} OR name ILIKE $${pi} OR sector ILIKE $${pi} OR industry ILIKE $${pi})`); params.push(`%${search}%`); pi++ }
    if (country) { conditions.push(`country ILIKE $${pi}`);              params.push(`%${country}%`); pi++ }
    if (level > 0) { conditions.push(`certification_level >= $${pi}`);   params.push(level); pi++ }

    const where = conditions.join(' AND ')
    const [rowsResult, totalResult] = await Promise.all([
      query(
        `SELECT c.id, c.name, c.company_name, c.sector, c.industry, c.country, c.website,
                c.certification_level, c.status,
                ts.score AS trust_score, ts.risk_level AS trust_risk
         FROM companies c
         LEFT JOIN LATERAL (
           SELECT score, risk_level FROM trust_scores WHERE company_id = c.id ORDER BY computed_at DESC LIMIT 1
         ) ts ON TRUE
         WHERE ${where}
         ORDER BY c.certification_level DESC, c.id DESC
         LIMIT $${pi} OFFSET $${pi + 1}`,
        [...params, limit, offset],
      ),
      query(`SELECT COUNT(*)::int AS total FROM companies WHERE ${where}`, params),
    ])

    const total = totalResult.rows[0]?.total || 0
    // Public registry is cacheable for 60 s; CDN can serve stale for 5 min while revalidating
    res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
    res.json({
      data: rowsResult.rows.map(r => ({
        id:         r.id,
        name:       r.company_name || r.name || '',
        sector:     r.sector || r.industry || '',
        country:    r.country || '',
        website:    r.website || '',
        level:      r.certification_level || 0,
        status:     r.status,
        trustScore: r.trust_score != null ? parseInt(r.trust_score, 10) : null,
        trustRisk:  r.trust_risk || null,
      })),
      pagination: { page, limit, total, pages: Math.max(Math.ceil(total / limit), 1) },
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'registry_search_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load registry' })
  }
})

// ── GET /api/companies/missions — company-side view of their PAC missions ─────
router.get('/missions', auth, companyReadLimiter, async (req, res) => {
  try {
    // Only company role; return empty for others (graceful)
    if (req.user.role !== 'company') return res.json({ missions: [], pagination: { page: 1, limit: 20, total: 0, pages: 1 } })

    const compResult = await query('SELECT id FROM companies WHERE user_id = $1 LIMIT 1', [req.user.id])
    if (!compResult.rows.length) return res.json({ missions: [], pagination: { page: 1, limit: 20, total: 0, pages: 1 } })

    const companyId = compResult.rows[0].id
    const page  = Math.max(1, parseInt(req.query.page  || '1',  10))
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit || '20', 10)))
    const offset = (page - 1) * limit

    const [result, countResult] = await Promise.all([
      query(
        `SELECT m.id, m.title, m.status, m.outcome, m.report_text,
                m.location, m.type, m.description,
                m.fee_usd, m.pac_tier_required, m.due_date,
                m.payment_confirmed_at,
                m.admin_score, m.admin_scored_at,
                m.client_score, m.client_scored_at,
                m.created_at, m.completed_at,
                pp.full_name AS pac_name,
                pp.location  AS pac_location,
                pp.pac_tier  AS pac_tier
           FROM missions m
           LEFT JOIN pac_profiles pp ON pp.user_id = m.assigned_to
          WHERE m.company_id = $1
          ORDER BY m.created_at DESC
          LIMIT $2 OFFSET $3`,
        [companyId, limit, offset],
      ),
      query(
        `SELECT COUNT(*)::int AS total FROM missions WHERE company_id = $1`,
        [companyId],
      ),
    ])

    const total = countResult.rows[0]?.total || 0
    res.json({
      missions: result.rows.map(r => ({
        id:              r.id,
        title:           r.title           || null,
        status:          r.status,
        outcome:         r.outcome         || null,
        reportText:      r.report_text     || null,
        location:        r.location        || '',
        type:            r.type            || '',
        description:     r.description     || '',
        feeUsd:              r.fee_usd              || null,
        paymentConfirmedAt:  r.payment_confirmed_at || null,
        tierRequired:    r.pac_tier_required || 'S1',
        dueDate:         r.due_date        || null,
        adminScore:      r.admin_score     || null,
        adminScoredAt:   r.admin_scored_at || null,
        clientScore:     r.client_score    || null,
        clientScoredAt:  r.client_scored_at || null,
        createdAt:       r.created_at,
        completedAt:     r.completed_at    || null,
        pacName:         r.pac_name        || null,
        pacLocation:     r.pac_location    || null,
        pacTier:         r.pac_tier        || null,
      })),
      pagination: { page, limit, total, pages: Math.max(Math.ceil(total / limit), 1) },
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'company_missions_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load missions' })
  }
})

// ── PATCH /api/companies/missions/:id/rate — company rates the PAC agent ──────
// One-time: company submits a 1–5 score after mission completion.
// Writes client_score on the mission, updates pac_profiles counters,
// and checks for double_rejections (two consecutive scores < 2 on this agent).
router.patch('/missions/:id/rate', auth, async (req, res) => {
  try {
    if (req.user.role !== 'company') return res.status(403).json({ error: 'Only company accounts can rate missions' })

    const missionId = parseInt(req.params.id, 10)
    if (Number.isNaN(missionId)) return res.status(400).json({ error: 'Invalid mission id' })

    const { client_score } = req.body
    const score = parseInt(client_score, 10)
    if (!score || score < 1 || score > 5) return res.status(400).json({ error: 'client_score must be 1–5' })

    // Resolve company_id from logged-in user
    const compResult = await query('SELECT id FROM companies WHERE user_id = $1 LIMIT 1', [req.user.id])
    if (!compResult.rows.length) return res.status(404).json({ error: 'Company not found' })
    const companyId = compResult.rows[0].id

    // Load mission — must belong to this company, be completed, and unscored
    const mRes = await query(
      `SELECT m.id, m.assigned_to, m.client_score AS prev_score, pp.double_rejections
         FROM missions m
         LEFT JOIN pac_profiles pp ON pp.user_id = m.assigned_to
        WHERE m.id = $1
          AND m.company_id = $2
          AND m.status = 'completed'
        LIMIT 1`,
      [missionId, companyId]
    )
    if (!mRes.rows.length) return res.status(404).json({ error: 'Mission not found, not yours, or not completed' })

    const { assigned_to, prev_score } = mRes.rows[0]

    // Idempotency — already scored?
    if (prev_score !== null) return res.status(409).json({ error: 'Mission already rated' })

    // Stamp score
    const { rows } = await query(
      `UPDATE missions SET client_score = $1, client_scored_at = NOW(), updated_at = NOW()
        WHERE id = $2
        RETURNING id, client_score, client_scored_at`,
      [score, missionId]
    )

    // Update pac_profiles counters (fire-and-forget, do not block response)
    if (assigned_to) {
      const isLow        = score < 2
      const prevWasLow   = prev_score !== null && prev_score < 2
      const newDoubleRej = isLow && prevWasLow ? 1 : 0

      query(
        `UPDATE pac_profiles SET
           client_score_total = client_score_total + $1,
           client_score_count = client_score_count + 1,
           double_rejections  = double_rejections + $2,
           updated_at         = NOW()
         WHERE user_id = $3`,
        [score, newDoubleRej, assigned_to]
      ).catch(err => console.error(JSON.stringify({ event: 'company_rate_counter_error', message: err.message })))
    }

    logAudit(req.user.id, AUDIT.COMPANY_MISSION_RATED, 'missions', req.ip, { missionId, score, companyId })
    res.json({ message: 'Rating submitted', missionId, clientScore: rows[0].client_score })
  } catch (err) {
    console.error(JSON.stringify({ event: 'company_mission_rate_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to submit rating' })
  }
})

// ── POST /api/companies/missions/:id/dispute — open a dispute on a mission ────
// Company can dispute a completed mission outcome (e.g. contested fail).
// One dispute per mission maximum (409 if already open).
router.patch('/missions/:id/dispute', auth, companyWriteLimiter, async (req, res) => {
  try {
    if (req.user.role !== 'company') return res.status(403).json({ error: 'Only company accounts can open disputes' })

    const missionId = parseInt(req.params.id, 10)
    if (Number.isNaN(missionId)) return res.status(400).json({ error: 'Invalid mission id' })

    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : ''
    if (!reason || reason.length < 20) return res.status(400).json({ error: 'reason must be at least 20 characters' })
    if (reason.length > 2000)          return res.status(400).json({ error: 'reason too long (max 2000 chars)' })

    const compResult = await query('SELECT id FROM companies WHERE user_id = $1 LIMIT 1', [req.user.id])
    if (!compResult.rows.length) return res.status(404).json({ error: 'Company not found' })
    const companyId = compResult.rows[0].id

    // Verify mission belongs to company and is completed
    const mRes = await query(
      `SELECT id FROM missions WHERE id = $1 AND company_id = $2 AND status = 'completed' LIMIT 1`,
      [missionId, companyId]
    )
    if (!mRes.rows.length) return res.status(404).json({ error: 'Mission not found, not yours, or not completed' })

    // Idempotency — one dispute per mission
    const existing = await query(
      `SELECT id, status FROM mission_disputes WHERE mission_id = $1 AND company_id = $2 LIMIT 1`,
      [missionId, companyId]
    )
    if (existing.rows.length) return res.status(409).json({ error: 'A dispute is already open for this mission', dispute: existing.rows[0] })

    const { rows } = await query(
      `INSERT INTO mission_disputes (mission_id, company_id, opened_by, reason)
       VALUES ($1, $2, $3, $4)
       RETURNING id, status, created_at`,
      [missionId, companyId, req.user.id, reason]
    )

    logAudit(req.user.id, AUDIT.COMPANY_DISPUTE_OPENED, 'mission_disputes', req.ip, { missionId, companyId, disputeId: rows[0].id })

    // Notify admin via email (non-blocking)
    query(`SELECT email FROM users WHERE role = 'admin' LIMIT 1`).then(({ rows: admins }) => {
      if (admins[0]) {
        sendDisputeSubmitted({
          adminEmail: admins[0].email,
          companyName: req.user.name || `Company #${companyId}`,
          reason,
          missionId,
          disputeId: rows[0].id,
        }).catch(() => {})
      }
    }).catch(() => {})

    res.status(201).json({ message: 'Dispute opened', dispute: rows[0] })
  } catch (err) {
    console.error(JSON.stringify({ event: 'company_dispute_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to open dispute' })
  }
})

module.exports = router
