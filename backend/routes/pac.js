'use strict'

const express    = require('express')
const rateLimit  = require('express-rate-limit')
const router     = express.Router()

const { query }                           = require('../db')
const { auth, requirePacMFA }             = require('../lib/authUtils')
const { loadProgress }                    = require('../lib/pacProgress')
const { allowedTiers, canWorkTier }       = require('../lib/pacTiers')
const { settleMissionCommission }         = require('../lib/missionCommission')
const referral                           = require('../lib/missionReferral')
const { mapMissionRow }                   = require('../lib/mappers')
const { logAudit }                        = require('../lib/audit')
const { sendMissionAssigned,
        sendMissionCompleted }            = require('../lib/mailer')
const { createNotification }             = require('../lib/notify')
const { validate, schemas }              = require('../lib/validators')

// ── Rate limiters ────────────────────────────────────────────────────────────
// Read-heavy endpoints: list/get missions
const pacReadLimiter = rateLimit({
  windowMs: 60 * 1000, max: 120,
  standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `pac:read:${req.user?.id || req.ip}`,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many requests. Please slow down.' },
})
// Write/action endpoints: accept, complete, save profile
const pacWriteLimiter = rateLimit({
  windowMs: 60 * 1000, max: 30,
  standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `pac:write:${req.user?.id || req.ip}`,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many write requests. Please slow down.' },
})
// Public directory: unauthenticated callers — more lenient but still protected
const pacPublicLimiter = rateLimit({
  windowMs: 60 * 1000, max: 60,
  standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `pac:public:${req.ip}`,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many requests.' },
})

/** Mission tiers the agent may see / take (S1 → S1; S2 → S1, S2; S3 → S1, S2, S3). */
async function agentTiers (userId) {
  const r = await query('SELECT pac_tier FROM pac_profiles WHERE user_id = $1 LIMIT 1', [userId])
  return allowedTiers(r.rows[0]?.pac_tier)
}

// An open mission is visible to an agent only if its tier is one the agent may work;
// a mission assigned to the agent stays visible whatever its tier.
const VISIBLE_SQL = (statusCol, tierCol, assignedCol, userParam, tiersParam) =>
  `((${statusCol} = 'available' AND COALESCE(${tierCol}, 'S1') = ANY(${tiersParam}::text[])) OR ${assignedCol} = ${userParam})`

// ── GET /api/pac/missions ─────────────────────────────────────────────────────
router.get('/missions', auth, requirePacMFA, pacReadLimiter, async (req, res) => {
  try {
    if (req.user.role !== 'pac') return res.status(403).json({ error: 'Forbidden' })
    const result = await query(
      `SELECT * FROM missions
       WHERE ${VISIBLE_SQL('status', 'pac_tier_required', 'assigned_to', '$1', '$2')}
       ORDER BY CASE status WHEN 'assigned' THEN 0 WHEN 'available' THEN 1 ELSE 2 END, id DESC
       LIMIT 200`,
      [req.user.id, await agentTiers(req.user.id)],
    )
    res.json(result.rows.map(mapMissionRow))
  } catch (err) {
    console.error(JSON.stringify({ event: 'list_missions_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load missions' })
  }
})

// ── GET /api/pac/missions/:id ─────────────────────────────────────────────────
router.get('/missions/:id', auth, requirePacMFA, pacReadLimiter, async (req, res) => {
  try {
    if (req.user.role !== 'pac') return res.status(403).json({ error: 'Forbidden' })
    const missionId = parseInt(req.params.id, 10)
    if (isNaN(missionId)) return res.status(400).json({ error: 'Invalid mission id' })

    const result = await query(
      `SELECT m.*, u.name AS pac_agent_name, u.email AS pac_agent_email,
              pp.full_name AS pac_full_name, pp.location AS pac_location
         FROM missions m
         LEFT JOIN users u      ON u.id     = m.assigned_to
         LEFT JOIN pac_profiles pp ON pp.user_id = m.assigned_to
        WHERE m.id = $1 AND ${VISIBLE_SQL('m.status', 'm.pac_tier_required', 'm.assigned_to', '$2', '$3')}
        LIMIT 1`,
      [missionId, req.user.id, await agentTiers(req.user.id)],
    )
    const row = result.rows[0]
    if (!row) return res.status(404).json({ error: 'Mission not found' })
    res.json({
      ...mapMissionRow(row),
      pacAgentName:  row.pac_agent_name  || row.pac_full_name || null,
      pacAgentEmail: row.pac_agent_email || null,
      pacLocation:   row.pac_location    || null,
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'get_mission_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load mission' })
  }
})

// ── GET /api/pac/missions/:id/pdf ─────────────────────────────────────────────
router.get('/missions/:id/pdf', auth, requirePacMFA, pacReadLimiter, async (req, res) => {
  try {
    if (req.user.role !== 'pac' && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Forbidden' })
    }
    const missionId = parseInt(req.params.id, 10)
    if (isNaN(missionId)) return res.status(400).json({ error: 'Invalid mission id' })

    const result = await query(
      `SELECT m.*, u.name AS pac_agent_name,
              pp.full_name AS pac_full_name, pp.location AS pac_location
         FROM missions m
         LEFT JOIN users u         ON u.id      = m.assigned_to
         LEFT JOIN pac_profiles pp ON pp.user_id = m.assigned_to
        WHERE m.id = $1
          AND ($2 = 'admin' OR ${VISIBLE_SQL('m.status', 'm.pac_tier_required', 'm.assigned_to', '$3', '$4')})
        LIMIT 1`,
      [missionId, req.user.role, req.user.id, req.user.role === 'admin' ? [] : await agentTiers(req.user.id)],
    )
    if (!result.rows.length) return res.status(404).json({ error: 'Mission not found' })

    const row = result.rows[0]
    const m   = { ...mapMissionRow(row), pacAgentName: row.pac_agent_name || row.pac_full_name || null, pacLocation: row.pac_location || null }

    // Extra data for v2 PDF: rating + dispute count
    const [ratingRes, disputeRes] = await Promise.all([
      query(`SELECT score FROM mission_ratings WHERE mission_id = $1 LIMIT 1`, [missionId]).catch(() => ({ rows: [] })),
      query(`SELECT COUNT(*) AS cnt FROM mission_disputes WHERE mission_id = $1`, [missionId]).catch(() => ({ rows: [{ cnt: 0 }] })),
    ])
    const clientRating   = ratingRes.rows[0]?.score ?? null
    const disputeCount   = parseInt(disputeRes.rows[0]?.cnt || 0, 10)
    const commissionUsd  = m.commission_amount_cents ? (m.commission_amount_cents / 100).toFixed(2) : null

    let PDFDocument
    try { PDFDocument = require('pdfkit') } catch {
      return res.status(503).json({ error: 'PDF generation unavailable — run npm install in backend' })
    }

    const OUTCOME_COLOR = { pass: '#27ae60', fail: '#e74c3c', conditional: '#f39c12' }
    const accentColor   = OUTCOME_COLOR[m.outcome] || '#555555'
    const now = new Date()

    const doc = new PDFDocument({ size: 'A4', margin: 0, info: {
      Title:  `Mission Report #${String(m.id).padStart(6, '0')}`,
      Author: 'MyDD',
    }})

    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="mission-report-${String(m.id).padStart(6, '0')}.pdf"`)
    doc.pipe(res)

    const W = 595.28
    const M = 48

    doc.rect(0, 0, W, 36).fill(accentColor)
    doc.fontSize(7).fillColor('#ffffff').font('Helvetica-Bold')
       .text('MyDD — PAC AUDIT REPORT', M, 14, { align: 'center', width: W - M * 2, characterSpacing: 1.5 })

    let y = 52
    doc.roundedRect(M, y, 32, 32, 5).fill(accentColor)
    doc.fontSize(14).fillColor('#111111').font('Helvetica-Bold').text('M', M, y + 9, { width: 32, align: 'center' })
    doc.fontSize(13).fillColor('#111111').font('Helvetica-Bold').text('MyDD', M + 40, y + 4)
    doc.fontSize(7).fillColor('#999999').font('Helvetica').text('MY DUE DILIGENCE', M + 40, y + 20, { characterSpacing: 1 })

    const dateStr = now.toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' })
    doc.fontSize(8).fillColor('#aaaaaa').font('Helvetica').text('Report Date', 0, y + 4, { align: 'right', width: W - M })
    doc.fontSize(9).fillColor('#333333').font('Helvetica').text(dateStr, 0, y + 16, { align: 'right', width: W - M })

    y = 110
    doc.fontSize(7.5).fillColor('#aaaaaa').font('Helvetica').text('FIELD AUDIT REPORT', 0, y, { align: 'center', width: W, characterSpacing: 1.8 })
    y += 14
    doc.fontSize(20).fillColor('#111111').font('Helvetica-Bold').text(m.company_name || `Company #${m.company_id}`, 0, y, { align: 'center', width: W })
    y += 28
    if (m.location) {
      doc.fontSize(9).fillColor('#888888').font('Helvetica').text(m.location, 0, y, { align: 'center', width: W })
      y += 14
    }
    y += 8
    doc.rect(W / 2 - 28, y, 56, 2).fill(accentColor)
    y += 16

    if (m.outcome) {
      const OUTCOME_LABEL = { pass: 'PASS', fail: 'FAIL', conditional: 'CONDITIONAL' }
      const badgeW = m.outcome === 'conditional' ? 140 : 100
      const badgeX = (W - badgeW) / 2
      doc.roundedRect(badgeX, y, badgeW, 34, 6).fillAndStroke('#ffffff', accentColor)
      doc.fontSize(16).fillColor(accentColor).font('Helvetica-Bold')
         .text(OUTCOME_LABEL[m.outcome] || m.outcome.toUpperCase(), badgeX, y + 9, { align: 'center', width: badgeW })
      y += 52
    }

    const tableRows = [
      ['Mission ID',     `#${String(m.id).padStart(5, '0')}`],
      ['Type',           m.type ? m.type.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : '—'],
      ['Status',         (m.status || '').toUpperCase()],
      ['Assigned Agent', m.pacAgentName || '—'],
      ['Completed On',   m.completedAt ? new Date(m.completedAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' }) : '—'],
      ['Fee',            m.feeUsd ? `$${m.feeUsd} USD` : (m.fee ? `$${m.fee} USD` : '—')],
      ['Commission',     commissionUsd ? `$${commissionUsd} USD` : '—'],
      ['Client Rating',  clientRating !== null ? `${clientRating} / 5` : '—'],
      ['Disputes',       disputeCount > 0 ? String(disputeCount) : 'None'],
    ]
    const colW = (W - M * 2) / 2
    doc.roundedRect(M, y, W - M * 2, tableRows.length * 22, 4).fill('#f9f9f9')
    tableRows.forEach(([label, val], i) => {
      const rowY = y + i * 22 + 6
      if (i > 0) doc.moveTo(M + 8, y + i * 22).lineTo(W - M - 8, y + i * 22).stroke('#eeeeee')
      doc.fontSize(8.5).fillColor('#999999').font('Helvetica').text(label, M + 10, rowY, { width: colW - 10 })
      doc.fontSize(8.5).fillColor('#333333').font('Helvetica-Bold').text(val, M + colW, rowY, { width: colW - 10, align: 'right' })
    })
    y += tableRows.length * 22 + 16

    if (m.description) {
      doc.fontSize(7).fillColor('#aaaaaa').font('Helvetica').text('MISSION SCOPE', M, y, { characterSpacing: 1.5 })
      y += 12
      doc.fontSize(9).fillColor('#444444').font('Helvetica').text(m.description, M, y, { width: W - M * 2, lineGap: 3 })
      y += doc.heightOfString(m.description, { width: W - M * 2, lineGap: 3 }) + 14
    }

    if (m.reportText) {
      doc.fontSize(7).fillColor('#aaaaaa').font('Helvetica').text('AUDIT FINDINGS', M, y, { characterSpacing: 1.5 })
      y += 12
      doc.fontSize(9).fillColor('#222222').font('Helvetica').text(m.reportText, M, y, { width: W - M * 2, lineGap: 3 })
      y += doc.heightOfString(m.reportText, { width: W - M * 2, lineGap: 3 }) + 20
    }

    doc.moveTo(M, y).lineTo(W - M, y).stroke('#eeeeee')
    y += 12
    doc.fontSize(7).fillColor('#aaaaaa').font('Helvetica').text('PAC AGENT', M, y, { characterSpacing: 1.2 })
    doc.fontSize(7).fillColor('#aaaaaa').font('Helvetica').text('ISSUED BY', W / 2, y, { align: 'right', width: W / 2 - M, characterSpacing: 1.2 })
    y += 12
    doc.fontSize(9).fillColor('#333333').font('Helvetica-Bold').text(m.pacAgentName || 'MyDD PAC Agent', M, y)
    doc.fontSize(9).fillColor('#333333').font('Helvetica-Bold').text('MyDD', W / 2, y, { align: 'right', width: W / 2 - M })
    if (m.pacLocation) {
      y += 13
      doc.fontSize(8).fillColor('#aaaaaa').font('Helvetica').text(m.pacLocation, M, y)
    }

    const pageH = 841.89
    doc.rect(0, pageH - 30, W, 30).fill('#111111')
    doc.fontSize(7).fillColor('#555555').font('Helvetica').text(`© ${now.getFullYear()} MyDD · mydd.work`, M, pageH - 19)
    doc.fontSize(7).fillColor('#444444').font('Helvetica').text(`REPORT-${String(m.id).padStart(6, '0')} · Confidential`, 0, pageH - 19, { align: 'right', width: W - M })
    doc.end()
  } catch (err) {
    console.error(JSON.stringify({ event: 'pdf_generation_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    if (!res.headersSent) res.status(500).json({ error: 'PDF generation failed' })
  }
})

// ── GET /api/pac/profile ──────────────────────────────────────────────────────
router.get('/profile', auth, pacReadLimiter, async (req, res) => {
  if (req.user.role !== 'pac') return res.status(403).json({ error: 'Forbidden' })
  try {
    const result = await query('SELECT * FROM pac_profiles WHERE user_id = $1 LIMIT 1', [req.user.id])
    const row    = result.rows[0] || null
    res.json(row ? {
      name:               row.full_name           || '',
      location:           row.location            || '',
      languages:          row.languages           || '',
      certifications:     row.certifications      || '',
      bio:                row.bio                 || '',
      pac_tier:           row.pac_tier            || 'S1',
      kyc_status:         row.kyc_status          || 'pending',
      membership_active:  row.membership_active   || false,
      membership_expires: row.membership_expires  || null,
      commission_rate:    row.commission_rate      || 0.10,
      max_supervised:     row.max_supervised       || 0,
      supervision_score:  row.supervision_score    || null,
    } : {})
  } catch (err) {
    console.error(JSON.stringify({ event: 'pac_profile_get_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load profile' })
  }
})

// ── POST /api/pac/profile ─────────────────────────────────────────────────────
router.post('/profile', auth, requirePacMFA, pacWriteLimiter, validate(schemas.updatePacProfile), async (req, res) => {
  if (req.user.role !== 'pac') return res.status(403).json({ error: 'Forbidden' })
  try {
    const { name, location, languages, certifications, bio } = req.body
    const clean = (v, max) => (v ? String(v).trim().slice(0, max) || null : null)
    await query(
      `INSERT INTO pac_profiles (user_id, full_name, location, languages, certifications, bio, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         full_name = EXCLUDED.full_name, location = EXCLUDED.location,
         languages = EXCLUDED.languages, certifications = EXCLUDED.certifications,
         bio = EXCLUDED.bio, updated_at = NOW()`,
      [
        req.user.id,
        clean(name, 150),
        clean(location, 150),
        clean(languages, 300),
        clean(certifications, 500),
        clean(bio, 3000),
      ],
    )
    res.json({ message: 'Profile saved' })
    logAudit(req.user.id, 'pac_profile_update', 'pac_profiles', req.ip, { name, location })
  } catch (err) {
    console.error(JSON.stringify({ event: 'pac_profile_save_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to save profile' })
  }
})

// ── POST /api/pac/missions/:id/accept ────────────────────────────────────────
router.post('/missions/:id/accept', auth, requirePacMFA, pacWriteLimiter, async (req, res) => {
  try {
    if (req.user.role !== 'pac') return res.status(403).json({ error: 'Forbidden' })
    const missionId = parseInt(req.params.id, 10)
    if (Number.isNaN(missionId)) return res.status(400).json({ error: 'Invalid mission id' })

    // Same rule as the public directory and supervision: only KYC-approved agents work missions.
    const prof = await query('SELECT kyc_status, pac_tier FROM pac_profiles WHERE user_id = $1 LIMIT 1', [req.user.id])
    const agent = prof.rows[0]
    if (agent?.kyc_status !== 'approved') {
      return res.status(403).json({ error: 'KYC must be approved before accepting missions', code: 'KYC_NOT_APPROVED' })
    }

    // The tier check is in the UPDATE itself, so it cannot race with a tier change.
    const result  = await query(
      `UPDATE missions SET assigned_to = $1, status = 'assigned', updated_at = NOW()
       WHERE id = $2 AND status = 'available' AND COALESCE(pac_tier_required, 'S1') = ANY($3::text[])
       RETURNING *`,
      [req.user.id, missionId, allowedTiers(agent.pac_tier)],
    )
    const mission = mapMissionRow(result.rows[0])
    if (!mission) {
      const m = await query('SELECT status, pac_tier_required FROM missions WHERE id = $1 LIMIT 1', [missionId])
      const row = m.rows[0]
      if (row && row.status === 'available' && !canWorkTier(agent.pac_tier, row.pac_tier_required)) {
        return res.status(403).json({
          error: `This mission requires a ${row.pac_tier_required} agent`,
          code: 'TIER_NOT_ALLOWED', required_tier: row.pac_tier_required, your_tier: agent.pac_tier,
        })
      }
      return res.status(404).json({ error: 'Mission not found or already assigned' })
    }

    res.json({ message: 'Mission accepted', mission })
    logAudit(req.user.id, 'mission_accepted', 'missions', req.ip, { missionId })

    const pacUser = await query('SELECT name, email FROM users WHERE id = $1 LIMIT 1', [req.user.id])
    const pac     = pacUser.rows[0] || {}
    sendMissionAssigned({ email: pac.email, name: pac.name, companyName: mission.company_name, location: mission.location, fee: mission.fee, missionId: mission.id }).catch(() => {})
    // Persist in-app notification for the PAC agent
    createNotification(req.user.id, {
      type:  'mission_assigned',
      title: `Mission #${mission.id} assigned to you`,
      body:  `${mission.company_name} — ${mission.location || 'Location TBD'}`,
      link:  '/pac',
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'accept_mission_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to accept mission' })
  }
})

// ── POST /api/pac/missions/:id/complete ──────────────────────────────────────
router.post('/missions/:id/complete', auth, requirePacMFA, pacWriteLimiter, validate(schemas.submitMissionReport), async (req, res) => {
  try {
    if (req.user.role !== 'pac') return res.status(403).json({ error: 'Forbidden' })
    const missionId = parseInt(req.params.id, 10)
    if (Number.isNaN(missionId)) return res.status(400).json({ error: 'Invalid mission id' })

    const { report_text, outcome } = req.body
    const VALID_OUTCOMES = ['pass', 'fail', 'conditional']
    if (!report_text || !outcome || !VALID_OUTCOMES.includes(outcome)) {
      return res.status(400).json({ error: 'report_text and outcome (pass|fail|conditional) are required' })
    }
    const cleanReport = String(report_text).trim().slice(0, 20_000)
    if (cleanReport.length < 10) {
      return res.status(400).json({ error: 'Report text is too short (min 10 characters)' })
    }

    const result  = await query(
      `UPDATE missions SET status = 'completed', report_text = $1, outcome = $2, completed_at = NOW()
       WHERE id = $3 AND assigned_to = $4 AND status = 'assigned'
       RETURNING *, (completed_at <= due_date OR due_date IS NULL) AS on_time`,
      [cleanReport, outcome, missionId, req.user.id],
    )
    const missionRow = result.rows[0]
    const mission = mapMissionRow(missionRow)
    if (!mission) return res.status(404).json({ error: 'Mission not found or not assigned to you' })

    res.json({ message: 'Mission completed', mission })
    logAudit(req.user.id, 'mission_completed', 'missions', req.ip, { missionId, outcome })

    // Fee already paid → the commission is due now (no-op otherwise; settled at payment).
    settleMissionCommission(missionId).catch(e =>
      console.error(JSON.stringify({ event: 'mission.commission.settle_error', missionId, err: e.message })))

    // ── Update achievement counters on pac_profiles (fire-and-forget) ────────
    const isOnTime  = missionRow?.on_time !== false  // NULL due_date → on time
    const isL2      = ['S2', 'S3'].includes(missionRow?.pac_tier_required)
    query(`
      UPDATE pac_profiles SET
        missions_completed    = missions_completed + 1,
        missions_on_time      = missions_on_time + $1,
        l2_missions_completed = l2_missions_completed + $2,
        updated_at            = NOW()
      WHERE user_id = $3
    `, [isOnTime ? 1 : 0, isL2 ? 1 : 0, req.user.id]).catch(e =>
      console.error(JSON.stringify({ event: 'achievement_counter_error', message: e.message }))
    )

    // ── Increment supervisor's supervised_s1_completed (if agent is S1 with supervisor) ─
    query(`
      UPDATE pac_profiles SET
        supervised_s1_completed = supervised_s1_completed + 1,
        updated_at = NOW()
      WHERE id = (
        SELECT ps.supervisor_id
        FROM pac_supervision ps
        JOIN pac_profiles supervised ON supervised.id = ps.supervised_id
        WHERE supervised.user_id = $1
          AND ps.status = 'active'
        LIMIT 1
      )
      AND pac_tier IN ('S2','S3')
    `, [req.user.id]).catch(e =>
      console.error(JSON.stringify({ event: 'supervisor_counter_error', message: e.message }))
    )

    const companyUserQ = await query(
      `SELECT u.id, u.name, u.email FROM users u JOIN companies c ON c.user_id = u.id WHERE c.id = $1 LIMIT 1`,
      [mission.company_id],
    )
    const companyUser = companyUserQ.rows[0] || {}
    sendMissionCompleted({ email: companyUser.email, name: companyUser.name, companyName: mission.company_name, outcome, missionId: mission.id }).catch(() => {})
    // Persist in-app notification for the company
    if (companyUser.id) {
      createNotification(companyUser.id, {
        type:  'mission_completed',
        title: `Mission #${mission.id} completed — ${outcome}`,
        body:  `Your audit mission has been completed with outcome: ${outcome}.`,
        link:  '/dashboard?tab=missions',
      })
    }
  } catch (err) {
    console.error(JSON.stringify({ event: 'complete_mission_error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to complete mission' })
  }
})

// ── GET /api/pac/progress — achievement progress for the logged-in agent ──────
// Returns current stats vs. the next-tier thresholds so the frontend
// can render the progress bars without computing anything.
router.get('/progress', auth, requirePacMFA, pacReadLimiter, async (req, res) => {
  try {
    if (req.user.role !== 'pac') return res.status(403).json({ error: 'PAC agents only' })

    const progress = await loadProgress(query, req.user.id)
    if (!progress) return res.status(404).json({ error: 'PAC profile not found' })
    const p = progress.row

    const { tier, targetTier, criteria, pct, eligible } = progress

    res.json({
      current_tier:    tier,
      target_tier:     targetTier,
      eligible_for_s2: p.eligible_for_s2,
      eligible_for_s3: p.eligible_for_s3,
      progress_pct:    pct,
      eligible,
      criteria,
      tier_anniversary: p.tier_anniversary,
      membership_active: p.membership_active,
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'pac.progress.error', message: err.message }))
    res.status(500).json({ error: 'Failed to load progress' })
  }
})

// ── GET /api/pac/directory — public agent directory ──────────────────────────
// No auth required. Returns approved, active PAC agents only.
// Sorted S3 → S2 → S1, then missions_completed DESC within each tier.
// Filters: tier, q (name/location/bio search).
router.get('/directory', pacPublicLimiter, async (req, res) => {
  try {
    const page   = Math.max(1, parseInt(req.query.page  || '1',  10) || 1)
    const limit  = Math.min(50, Math.max(1, parseInt(req.query.limit || '20', 10) || 20))
    const offset = (page - 1) * limit
    const tier   = req.query.tier ? String(req.query.tier).trim() : null
    const q      = req.query.q    ? String(req.query.q).trim()    : null

    const params = []
    const where  = [`pp.kyc_status = 'approved'`, `pp.membership_active = TRUE`]

    if (tier && ['S1','S2','S3'].includes(tier)) {
      params.push(tier)
      where.push(`pp.pac_tier = $${params.length}`)
    }
    if (q) {
      params.push(`%${q}%`)
      where.push(`(pp.full_name ILIKE $${params.length} OR pp.location ILIKE $${params.length} OR pp.bio ILIKE $${params.length} OR pp.expertise ILIKE $${params.length})`)
    }

    const whereClause  = `WHERE ${where.join(' AND ')}`
    const dataParams   = [...params, limit, offset]

    const TIER_ORDER = `CASE pp.pac_tier WHEN 'S3' THEN 1 WHEN 'S2' THEN 2 ELSE 3 END`

    const [rows, countRow] = await Promise.all([
      query(`
        SELECT
          pp.id,
          COALESCE(pp.full_name, u.name)               AS name,
          pp.pac_tier,
          pp.location,
          pp.bio,
          pp.expertise,
          pp.languages,
          pp.certifications,
          pp.missions_completed,
          pp.missions_on_time,
          CASE WHEN pp.admin_score_count > 0
               THEN ROUND(pp.admin_score_total::numeric / pp.admin_score_count, 2)
               ELSE NULL END                            AS avg_admin_score,
          CASE WHEN pp.client_score_count > 0
               THEN ROUND(pp.client_score_total::numeric / pp.client_score_count, 2)
               ELSE NULL END                            AS avg_client_score,
          pp.promotion_date_s2,
          pp.promotion_date_s3
        FROM pac_profiles pp
        JOIN users u ON u.id = pp.user_id
        ${whereClause}
        ORDER BY ${TIER_ORDER}, pp.missions_completed DESC
        LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}
      `, dataParams),
      query(`SELECT COUNT(*)::int AS total FROM pac_profiles pp ${whereClause}`, params),
    ])

    const total = countRow.rows[0]?.total || 0
    res.json({
      agents: rows.rows.map(r => ({
        id:               r.id,
        name:             r.name             || null,
        tier:             r.pac_tier,
        location:         r.location         || null,
        bio:              r.bio              || null,
        expertise:        r.expertise        || null,
        languages:        r.languages        || null,
        certifications:   r.certifications   || null,
        missionsCompleted: r.missions_completed,
        missionsOnTime:    r.missions_on_time,
        avgAdminScore:    r.avg_admin_score  ? Number(r.avg_admin_score)  : null,
        avgClientScore:   r.avg_client_score ? Number(r.avg_client_score) : null,
        promotedS2:       r.promotion_date_s2 || null,
        promotedS3:       r.promotion_date_s3 || null,
      })),
      pagination: { page, limit, total, pages: Math.max(Math.ceil(total / limit), 1) },
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'pac.directory.error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load directory' })
  }
})

// ── GET /api/pac/directory/:id — public single agent profile ─────────────────
// Returns full profile for one approved+active agent.
// Includes anonymised mission history (company_name hidden, report_text hidden).
router.get('/directory/:id', pacPublicLimiter, async (req, res) => {
  try {
    const agentId = parseInt(req.params.id, 10)
    if (Number.isNaN(agentId)) return res.status(400).json({ error: 'Invalid agent id' })

    const agentRes = await query(`
      SELECT
        pp.id,
        COALESCE(pp.full_name, u.name)                AS name,
        pp.pac_tier,
        pp.location,
        pp.bio,
        pp.expertise,
        pp.languages,
        pp.certifications,
        pp.missions_completed,
        pp.missions_on_time,
        pp.l2_missions_completed,
        CASE WHEN pp.admin_score_count > 0
             THEN ROUND(pp.admin_score_total::numeric / pp.admin_score_count, 2)
             ELSE NULL END                            AS avg_admin_score,
        CASE WHEN pp.client_score_count > 0
             THEN ROUND(pp.client_score_total::numeric / pp.client_score_count, 2)
             ELSE NULL END                            AS avg_client_score,
        pp.promotion_date_s2,
        pp.promotion_date_s3,
        pp.created_at                                 AS member_since
      FROM pac_profiles pp
      JOIN users u ON u.id = pp.user_id
      WHERE pp.id = $1
        AND pp.kyc_status = 'approved'
        AND pp.membership_active = TRUE
      LIMIT 1
    `, [agentId])

    if (!agentRes.rows.length) return res.status(404).json({ error: 'Agent not found' })
    const agent = agentRes.rows[0]

    // Anonymised mission history — no company names, no report text
    const missionsRes = await query(`
      SELECT
        m.type,
        m.location,
        m.pac_tier_required,
        m.status,
        m.outcome,
        m.admin_score,
        m.client_score,
        m.completed_at,
        CASE WHEN m.due_date IS NULL OR m.completed_at IS NULL THEN NULL
             WHEN m.completed_at::date <= m.due_date THEN true
             ELSE false END AS on_time
      FROM missions m
      WHERE m.assigned_to = (SELECT user_id FROM pac_profiles WHERE id = $1)
        AND m.status = 'completed'
      ORDER BY m.completed_at DESC
      LIMIT 20
    `, [agentId])

    res.json({
      agent: {
        id:               agent.id,
        name:             agent.name             || null,
        tier:             agent.pac_tier,
        location:         agent.location         || null,
        bio:              agent.bio              || null,
        expertise:        agent.expertise        || null,
        languages:        agent.languages        || null,
        certifications:   agent.certifications   || null,
        missionsCompleted: agent.missions_completed,
        missionsOnTime:    agent.missions_on_time,
        l2MissionsCompleted: agent.l2_missions_completed,
        avgAdminScore:    agent.avg_admin_score  ? Number(agent.avg_admin_score)  : null,
        avgClientScore:   agent.avg_client_score ? Number(agent.avg_client_score) : null,
        promotedS2:       agent.promotion_date_s2 || null,
        promotedS3:       agent.promotion_date_s3 || null,
        memberSince:      agent.member_since,
      },
      missionHistory: missionsRes.rows.map(m => ({
        type:        m.type        || null,
        location:    m.location    || null,
        tierRequired: m.pac_tier_required,
        outcome:     m.outcome     || null,
        adminScore:  m.admin_score || null,
        clientScore: m.client_score || null,
        completedAt: m.completed_at,
        onTime:      m.on_time,
      })),
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'pac.directory.agent.error', reqId: req.reqId, message: err.message, stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined }))
    res.status(500).json({ error: 'Failed to load agent profile' })
  }
})

// ── GET /api/pac/earnings ─────────────────────────────────────────────────────
// Returns the agent's commission earnings per completed mission, plus aggregate
// totals. Only missions assigned to the requesting PAC user are returned.
router.get('/earnings', auth, requirePacMFA, pacReadLimiter, async (req, res) => {
  try {
    if (req.user.role !== 'pac') return res.status(403).json({ error: 'Forbidden' })

    const [missionsResult, profileResult] = await Promise.all([
      query(
        `SELECT m.id, m.company_name, m.location, m.type,
                m.fee_usd, m.commission_amount_cents,
                m.payment_confirmed_at, m.status, m.outcome,
                m.completed_at, m.created_at
           FROM missions m
          WHERE m.assigned_to = $1
            AND m.status IN ('completed', 'in_progress', 'assigned')
          ORDER BY m.created_at DESC
          LIMIT 200`,
        [req.user.id]
      ),
      query(
        `SELECT commission_rate, pac_tier FROM pac_profiles WHERE user_id = $1 LIMIT 1`,
        [req.user.id]
      ),
    ])

    const rows           = missionsResult.rows
    const profile        = profileResult.rows[0] || {}
    const commissionRate = parseFloat(profile.commission_rate || 0.10)

    // Same rule as the dashboard (routes/pacDashboard.js) and lib/missionCommission.js:
    // earned = completed AND paid (amount fixed at settlement); pending = completed,
    // fee not paid yet (estimate at the current tier rate). Anything else is an estimate.
    const isEarned   = (r) => r.status === 'completed' && !!r.payment_confirmed_at
    const estimate   = (r) => Math.round((r.fee_usd || 0) * commissionRate * 100)
    const commission = (r) => (isEarned(r) && r.commission_amount_cents != null ? Number(r.commission_amount_cents) : estimate(r))

    const totalEarnedCents = rows.filter(isEarned).reduce((sum, r) => sum + commission(r), 0)
    const pendingCents     = rows.filter(r => r.status === 'completed' && !r.payment_confirmed_at)
      .reduce((sum, r) => sum + estimate(r), 0)
    const completedCount = rows.filter(r => r.status === 'completed').length
    const paidCount      = rows.filter(r => r.payment_confirmed_at).length

    res.json({
      summary: {
        totalEarnedCents,
        totalEarnedUsd:  +(totalEarnedCents / 100).toFixed(2),
        pendingCents,
        pendingUsd:      +(pendingCents / 100).toFixed(2),
        commissionRate,
        commissionPct:   Math.round(commissionRate * 100),
        pacTier:         profile.pac_tier || 'S1',
        completedCount,
        paidCount,
      },
      missions: rows.map(r => ({
        id:                   r.id,
        companyName:          r.company_name || '',
        location:             r.location     || '',
        type:                 r.type         || '',
        feeUsd:               r.fee_usd      ?? null,
        commissionCents:      commission(r),
        commissionUsd:        +(commission(r) / 100).toFixed(2),
        commissionEarned:     isEarned(r),
        paymentConfirmedAt:   r.payment_confirmed_at || null,
        status:               r.status,
        outcome:              r.outcome      || null,
        completedAt:          r.completed_at || null,
        createdAt:            r.created_at,
      })),
    })
  } catch (err) {
    console.error(JSON.stringify({ event: 'pac.earnings.error', reqId: req.reqId, message: err.message }))
    res.status(500).json({ error: 'Failed to load earnings' })
  }
})

// ── S3 → S3 mission referral (lib/missionReferral.js) ─────────────────────────
const referralSend = (res) => (out) => res.status(out.status).json(out.body)
const referralError = (res, event) => (err) => {
  console.error(JSON.stringify({ event, message: err.message }))
  res.status(500).json({ error: 'Referral request failed' })
}
const pacOnly = (req, res, next) => (req.user.role === 'pac' ? next() : res.status(403).json({ error: 'Forbidden' }))

// S3 agents the viewer can propose a mission to (no e-mail: other organisations)
router.get('/referrals/candidates', auth, requirePacMFA, pacReadLimiter, pacOnly, (req, res) => {
  referral.listCandidates(req.user.id, { q: req.query.q || null })
    .then(candidates => res.json({ candidates }))
    .catch(referralError(res, 'pac.referral.candidates.error'))
})

// Proposals I sent and received
router.get('/referrals', auth, requirePacMFA, pacReadLimiter, pacOnly, (req, res) => {
  referral.listForUser(req.user.id).then(d => res.json(d)).catch(referralError(res, 'pac.referral.list.error'))
})

// Propose one of my missions to another S3
router.post('/missions/:id/refer', auth, requirePacMFA, pacWriteLimiter, pacOnly, (req, res) => {
  const missionId = parseInt(req.params.id, 10)
  const refereeId = parseInt(req.body?.referee_user_id, 10)
  referral.propose({ referrerId: req.user.id, missionId, refereeId, message: req.body?.message })
    .then(out => {
      if (out.status === 201) logAudit(req.user.id, 'mission_referral_proposed', 'mission_referrals', req.ip, { missionId, refereeId })
      referralSend(res)(out)
    })
    .catch(referralError(res, 'pac.referral.propose.error'))
})

for (const [action, fn] of [
  ['accept',  (id, uid) => referral.respond({ referralId: id, refereeId: uid, accept: true })],
  ['decline', (id, uid) => referral.respond({ referralId: id, refereeId: uid, accept: false })],
  ['cancel',  (id, uid) => referral.cancel({ referralId: id, referrerId: uid })],
]) {
  router.post(`/referrals/:id/${action}`, auth, requirePacMFA, pacWriteLimiter, pacOnly, (req, res) => {
    const referralId = parseInt(req.params.id, 10)
    if (Number.isNaN(referralId)) return res.status(400).json({ error: 'Invalid referral id' })
    fn(referralId, req.user.id)
      .then(out => {
        if (out.status === 200) logAudit(req.user.id, `mission_referral_${action}`, 'mission_referrals', req.ip, { referralId })
        referralSend(res)(out)
      })
      .catch(referralError(res, `pac.referral.${action}.error`))
  })
}

module.exports = router
