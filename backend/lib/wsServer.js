'use strict'
/**
 * lib/wsServer.js — WebSocket server for real-time metric broadcasts.
 *
 * Handles the /ws/metrics upgrade path.
 * Authenticates via httpOnly JWT cookie (no token in URL).
 * Anonymous connections are closed. Business metrics (they include revenue)
 * go to admin connections only, every 10 s; every authenticated user still
 * receives their own notifications through notifyUser().
 *
 * Usage (server.js):
 *   const { setupWsServer, notifyUser } = require('./lib/wsServer')
 *   setupWsServer(httpServer)
 *   notifyUser(userId, { type: 'notification', ... })
 */

const { WebSocketServer } = require('ws')
const jwt                 = require('jsonwebtoken')
const { query }           = require('../db')
const { SECRET }          = require('./auth')
const { getRuntimeMetrics } = require('./runtimeMetrics')
const { AVG_LATEST_TRUST_SQL, parseAvgTrust } = require('./trustScore')
// Canonical user-notification registry shared with admin routes
const { userWsClients, notifyUser } = require('./wsNotify')

// ── Business metrics query ────────────────────────────────────────────────────
const getBusinessMetrics = async () => {
  try {
    const { requestCount } = getRuntimeMetrics()
    const combined = await query(
      `SELECT
         (SELECT COUNT(*) FROM users)                                          AS users_total,
         (SELECT COUNT(*) FROM companies)                                      AS companies_total,
         (SELECT COUNT(*) FROM companies WHERE certification_level > 0)        AS certified_total,
         (SELECT COUNT(*) FROM fraud_alerts WHERE resolved = FALSE)            AS fraud_alerts_active,
         ${AVG_LATEST_TRUST_SQL}                                                AS avg_trust_score,
         (SELECT COALESCE(SUM(
           CASE certification_level
             WHEN 1 THEN 490
             WHEN 2 THEN 990
             WHEN 3 THEN 2490
             ELSE 0
           END
         ), 0)
            FROM companies
           WHERE certification_level > 0)                                     AS revenue_total_usd`
    )
    const row          = combined.rows[0] || {}
    const usersTotal   = parseInt(row.users_total      || '0', 10)
    const compTotal    = parseInt(row.companies_total  || '0', 10)
    const certTotal    = parseInt(row.certified_total  || '0', 10)
    return {
      timestamp:           new Date().toISOString(),
      users_total:         usersTotal,
      companies_total:     compTotal,
      certified_total:     certTotal,
      cert_rate_pct:       compTotal > 0 ? Math.round((certTotal / compTotal) * 100) : 0,
      fraud_alerts_active: parseInt(row.fraud_alerts_active || '0', 10),
      avg_trust_score:     parseAvgTrust(row.avg_trust_score),
      revenue_total_usd:   parseFloat(row.revenue_total_usd || 0),
      requests_total:      requestCount,
    }
  } catch (e) {
    console.error(JSON.stringify({ event: 'ws.business_metrics.error', err: e.message }))
    return null
  }
}

// ── Setup ─────────────────────────────────────────────────────────────────────
const setupWsServer = (httpServer) => {
  const wss = new WebSocketServer({ server: httpServer, path: '/ws/metrics' })

  wss.on('connection', (ws, req) => {
    let wsUserId = null
    let wsRole   = null
    try {
      const rawCookies = req.headers.cookie || ''
      const cookieMap  = Object.fromEntries(
        rawCookies.split(';').map(c => c.trim().split('=').map(decodeURIComponent))
      )
      const token = cookieMap['token']
      if (token) {
        const decoded = jwt.verify(token, SECRET)
        wsUserId = decoded?.id ? Number(decoded.id) : null
        wsRole   = decoded?.role || null
      }
    } catch { /* invalid or expired token — treated as anonymous */ }

    if (wsUserId === null) {
      ws.close(4401, 'Unauthorized')
      return
    }
    ws.isAdmin = wsRole === 'admin'

    if (wsUserId !== null) {
      if (!userWsClients.has(wsUserId)) userWsClients.set(wsUserId, new Set())
      userWsClients.get(wsUserId).add(ws)
    }

    // Admins get an initial metrics snapshot immediately
    if (ws.isAdmin) {
      getBusinessMetrics().then(data => {
        if (data && ws.readyState === 1) ws.send(JSON.stringify({ type: 'metrics', data }))
      }).catch(() => {})
    }

    ws.on('close', () => {
      if (wsUserId !== null) {
        const clients = userWsClients.get(wsUserId)
        if (clients) {
          clients.delete(ws)
          if (clients.size === 0) userWsClients.delete(wsUserId)
        }
      }
    })
  })

  // Broadcast business metrics every 10 s
  const broadcast = setInterval(async () => {
    const admins = [...wss.clients].filter(c => c.isAdmin && c.readyState === 1)
    if (admins.length === 0) return
    try {
      const data = await getBusinessMetrics()
      if (!data) return
      const msg = JSON.stringify({ type: 'metrics', data })
      for (const ws of admins) ws.send(msg)
    } catch (e) {
      console.error(JSON.stringify({ event: 'ws.broadcast.error', err: e.message }))
    }
  }, 10 * 1000)

  if (typeof broadcast.unref === 'function') broadcast.unref()

  return wss
}

module.exports = { setupWsServer, notifyUser }
