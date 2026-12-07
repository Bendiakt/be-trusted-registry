'use strict'
/**
 * tests/pacOrgEmails.test.js — PAC e-mails are shared inside one organisation
 * (downline ↔ upline, active supervision links) and never with another one
 * (crossline), nor with agents whose link is pending, suspended or terminated.
 * Run: node --test tests/pacOrgEmails.test.js
 */
const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')
const fs     = require('node:fs')

process.env.JWT_SECRET         = process.env.JWT_SECRET || 'test-secret-pac-org-emails'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-pac-org-emails'

// S3 Sam (pac 1, user 101) supervises: Bob S2 (active), Eve S2 (terminated: left the org).
// Bob supervises Ana S1 (active) and Zoe S1 (pending request).
const PROFILES = { 101: { id: 1, user_id: 101, pac_tier: 'S3', kyc_status: 'approved' }, 102: { id: 2, user_id: 102, pac_tier: 'S2', kyc_status: 'approved' } }
const LINKS = {
  1: [{ id: 2, full_name: 'Bob', pac_tier: 'S2', status: 'active', email: 'bob@pac.test' },
      { id: 5, full_name: 'Eve', pac_tier: 'S2', status: 'terminated', email: 'eve@pac.test' }],
  2: [{ id: 3, full_name: 'Ana', pac_tier: 'S1', status: 'active', email: 'ana@pac.test' },
      { id: 6, full_name: 'Zoe', pac_tier: 'S1', status: 'pending', email: 'zoe@pac.test' }],
  5: [{ id: 7, full_name: 'Max', pac_tier: 'S1', status: 'active', email: 'max@pac.test' }],
}
const ACTIVE_ONLY = "CASE WHEN ps.status = 'active' THEN u.email END AS email"
const asRows = (sql, links) => links.map(l => ({
  id: l.id, pac_id: l.id, full_name: l.full_name, pac_tier: l.pac_tier,
  supervision_status: l.status,
  // emulate the SQL: the email is hidden unless the query restricts it to active links
  email: sql.includes(ACTIVE_ONLY) ? (l.status === 'active' ? l.email : null) : l.email,
  gross_revenue_cents_month: '0', missions_total: '0',
}))
const fakeQuery = async (q, params = []) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  if (sql.includes('token_blacklist')) return { rows: [] }
  if (sql.includes('totp_enabled')) return { rows: [{ totp_enabled: true }] }
  if (sql.includes('SELECT * FROM pac_profiles WHERE user_id')) return { rows: PROFILES[params[0]] ? [{ ...PROFILES[params[0]] }] : [] }
  if (sql.includes("pp.pac_tier = 'S2'")) return { rows: asRows(sql, LINKS[params[0]] || []) }
  if (sql.includes("pp.pac_tier = 'S1'")) return { rows: asRows(sql, LINKS[params[0]] || []) }
  if (sql.includes('JOIN pac_profiles pp ON pp.id = ps.supervised_id') && sql.includes('GROUP BY ps.id')) return { rows: asRows(sql, LINKS[params[0]] || []) }
  if (sql.includes('gross_cents')) return { rows: [{ gross_cents: '0', commissions_cents: '0' }] }
  return { rows: [] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) } }

const express = require('express')
const jwt     = require('jsonwebtoken')
const bearer  = (id) => ({ Authorization: `Bearer ${jwt.sign({ id, role: 'pac' }, process.env.JWT_SECRET)}` })
const src     = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')

describe('supervision endpoints', () => {
  let server, base
  before(async () => {
    const app = express()
    app.use(express.json())
    app.use('/api/pac', require('../routes/pacSupervision'))
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => { await new Promise((r) => server.close(r)) })

  test('team of an S2: the active member e-mail is shown, the pending one is not', async () => {
    const d = await (await fetch(`${base}/api/pac/supervision/team`, { headers: bearer(102) })).json()
    const byName = Object.fromEntries(d.team.map(m => [m.full_name, m.email]))
    assert.equal(byName.Ana, 'ana@pac.test')
    assert.equal(byName.Zoe, null)
  })

  test('org of an S3: no e-mail of a former S2, and none of the S1s that S2 brought along', async () => {
    const d = await (await fetch(`${base}/api/pac/supervision/org`, { headers: bearer(101) })).json()
    const bob = d.s2s.find(s => s.full_name === 'Bob')
    const eve = d.s2s.find(s => s.full_name === 'Eve')
    assert.equal(bob.email, 'bob@pac.test')
    assert.deepEqual(bob.s1s.map(s => [s.full_name, s.email]), [['Ana', 'ana@pac.test'], ['Zoe', null]])
    assert.equal(eve.email, null)
    assert.deepEqual(eve.s1s, [])            // Max is in Eve's organisation now, not Sam's
    assert.doesNotMatch(JSON.stringify(d), /max@pac\.test|eve@pac\.test|zoe@pac\.test/)
  })
})

describe('the other places a PAC can see agents', () => {
  test('network tree: built from the viewer down, active links only', () => {
    const s = src('lib/pacNetwork.js')
    const q = s.slice(s.indexOf('WITH RECURSIVE org'), s.indexOf('ORDER BY org.depth'))
    assert.match(q, /WHERE ps\.supervisor_id = \$1 AND ps\.status = 'active'/)
    assert.match(q, /JOIN org ON ps\.supervisor_id = org\.id\s+WHERE ps\.status = 'active'/)
    assert.match(q, /u\.email/)
  })
  test('dashboard upline: from the viewer up, active links only', () => {
    const s = src('routes/pacDashboard.js')
    const q = s.slice(s.indexOf('WITH RECURSIVE up'), s.indexOf('ORDER BY up.depth'))
    assert.match(q, /WHERE ps\.supervised_id = \$1 AND ps\.status = 'active'/)
    assert.match(q, /JOIN up ON ps\.supervised_id = up\.id\s+WHERE ps\.status = 'active'/)
  })
  test('public directory never returns an e-mail', () => {
    const s = src('routes/pac.js')
    const dir = s.slice(s.indexOf("router.get('/directory'"), s.indexOf("router.get('/earnings'"))
    assert.doesNotMatch(dir, /email/i)
  })
  test('mission detail: the assigned agent e-mail only for the viewer own or open missions', () => {
    // VISIBLE_SQL: an open mission (no agent yet) of an allowed tier, or one assigned to the viewer
    assert.match(src('routes/pac.js'), /u\.email AS pac_agent_email[\s\S]{0,400}VISIBLE_SQL\('m\.status', 'm\.pac_tier_required', 'm\.assigned_to', '\$2', '\$3'\)/)
  })
})
