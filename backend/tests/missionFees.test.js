'use strict'
/**
 * tests/missionFees.test.js — mission fee paid by the company, by certification level.
 * Grid: level 1 = 299, level 2 = 499, level 3 = 899 USD (lib/missionFees.js). An explicit
 * fee_usd still wins. This is not the certification price (lib/plans.js).
 * Run: node --test tests/missionFees.test.js
 */
const { test, describe, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const path   = require('node:path')

process.env.JWT_SECRET         = process.env.JWT_SECRET || 'test-secret-mission-fees'
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-mission-fees'

let inserted = null
const fakeQuery = async (q, params = []) => {
  const sql = typeof q === 'string' ? q : q?.text || ''
  if (sql.includes('token_blacklist')) return { rows: [] }
  if (sql.includes('totp_enabled')) return { rows: [{ totp_enabled: true }] }
  if (sql.includes('SELECT * FROM pac_profiles WHERE user_id')) {
    return { rows: [{ id: 50, user_id: params[0], pac_tier: params[0] === 7 ? 'S3' : 'S2', totp_enabled: true }] }
  }
  if (sql.includes('INSERT INTO missions')) {
    inserted = { sql, params }
    return { rows: [{ id: 9, fee_usd: params[6], level: params[7] }] }
  }
  return { rows: [] }
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'))
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: fakeQuery, getPool: () => ({ query: fakeQuery }) } }

const fs      = require('node:fs')
const express = require('express')
const jwt     = require('jsonwebtoken')
const { MISSION_FEES_USD, feeForLevel, parseLevel } = require('../lib/missionFees')
const { PLANS } = require('../lib/plans')

describe('grid', () => {
  test('299 / 499 / 899 by level', () => {
    assert.deepEqual({ ...MISSION_FEES_USD }, { 1: 299, 2: 499, 3: 899 })
    assert.equal(feeForLevel('3'), 899)
    assert.equal(feeForLevel(0), null)
    assert.equal(feeForLevel(undefined), null)
    assert.equal(parseLevel('4'), null)
  })
  test('is distinct from the certification prices', () => {
    for (const l of [1, 2, 3]) assert.notEqual(MISSION_FEES_USD[l] * 100, PLANS[`level${l}`].price)
  })
})

describe('admin form labels show the grid fees', () => {
  for (const lang of ['fr', 'en', 'es', 'pt', 'ar', 'zh']) {
    test(`${lang}: level_1..3 labels contain 299 / 499 / 899`, () => {
      const ui = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'locales', `${lang}.json`), 'utf8')).admin.ui
      for (const l of [1, 2, 3]) assert.match(ui[`level_${l}`], new RegExp(`\\b${MISSION_FEES_USD[l]}\\b`), `${lang} level_${l}`)
    })
  }
})

describe('POST /api/admin/missions', () => {
  let server, base
  before(async () => {
    const app = express()
    app.use(express.json())
    app.use('/api/admin', require('../routes/admin'))
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => { await new Promise((r) => server.close(r)) })
  beforeEach(() => { inserted = null })

  const create = (body) => fetch(`${base}/api/admin/missions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${jwt.sign({ id: 1, role: 'admin' }, process.env.JWT_SECRET)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Visit', ...body }),
  })

  for (const [level, fee] of [[1, 299], [2, 499], [3, 899]]) {
    test(`level ${level} without fee_usd → ${fee} USD, level stored`, async () => {
      const res = await create({ level })
      assert.equal(res.status, 201)
      assert.equal(inserted.params[6], fee)
      assert.equal(inserted.params[7], level)
    })
  }
  test('empty fee_usd string behaves like no fee', async () => {
    assert.equal((await create({ level: 2, fee_usd: '' })).status, 201)
    assert.equal(inserted.params[6], 499)
  })
  test('explicit fee_usd overrides the grid', async () => {
    assert.equal((await create({ level: 3, fee_usd: 1200 })).status, 201)
    assert.equal(inserted.params[6], 1200)
    assert.equal(inserted.params[7], 3)
  })
  test('neither level nor fee → 400', async () => {
    assert.equal((await create({})).status, 400)
    assert.equal(inserted, null)
  })
  test('invalid level → 400', async () => {
    assert.equal((await create({ level: 7 })).status, 400)
  })
})

describe('no 500 USD default left', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')
  test('no fee fallback to 500 in the source; the auto-created level-3 mission uses the grid', () => {
    for (const f of ['routes/payments.js', 'routes/pac.js', 'lib/mappers.js', 'lib/mailer.js', 'db.js']) {
      assert.doesNotMatch(read(f), /fee(_usd|Usd)?\s*\|\|\s*500|DEFAULT 500/, f)
    }
    assert.doesNotMatch(read('routes/payments.js'), /'available', 500/)
    assert.match(read('routes/payments.js'), /MISSION_FEES_USD\[3\]/)
  })
})

describe('GET /api/pac/supervision/simulator — values from the grid only', () => {
  let server, base
  before(async () => {
    const app = express()
    app.use(express.json())
    app.use('/api/pac', require('../routes/pacSupervision'))
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => { await new Promise((r) => server.close(r)) })

  const sim = async (qs = '', id = 6) => (await fetch(`${base}/api/pac/supervision/simulator${qs}`, {
    headers: { Authorization: `Bearer ${jwt.sign({ id, role: 'pac' }, process.env.JWT_SECRET)}` },
  })).json()

  test('S2 default: level 1 ($299), 10 S1 × 4 missions, S1 commission 10 %', async () => {
    const d = await sim()
    assert.equal(d.inputs.mission_level, 1)
    assert.equal(d.inputs.avg_fee_usd, 299)
    assert.equal(d.monthly.total_missions, 40)
    assert.equal(d.monthly.gross_revenue_usd, 40 * 299)
    assert.equal(d.monthly.commissions_usd, Math.round(40 * 299 * 0.10))
    assert.equal(d.monthly.estimated_bonus_usd, Math.round((40 * 299 - Math.round(40 * 299 * 0.10)) * 0.05))
    assert.deepEqual(d.fee_grid, { 1: 299, 2: 499, 3: 899 })
    assert.match(d.note, /not a promise of income/)
  })
  for (const [level, fee] of [[2, 499], [3, 899]]) {
    test(`mission_level=${level} → $${fee}`, async () => {
      assert.equal((await sim(`?mission_level=${level}`)).inputs.avg_fee_usd, fee)
    })
  }
  test('a free-form avg_fee_usd is ignored', async () => {
    assert.equal((await sim('?avg_fee_usd=5000')).inputs.avg_fee_usd, 299)
  })
  test('S3: supervises S2 (15 % commission), capped at 5', async () => {
    const d = await sim('?supervisees=9', 7)
    assert.equal(d.inputs.supervisees, 5)
    assert.equal(d.inputs.supervisee_commission_rate, 0.15)
  })
})
