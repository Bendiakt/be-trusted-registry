'use strict'
/**
 * tests/schemaColumns.test.js — every column the code writes must exist in the
 * schema production actually has.
 *
 * Production tables were created by db.js initDb; a later migration's
 * CREATE TABLE IF NOT EXISTS for the same table is skipped there. So the schema of a
 * table is: its db.js CREATE (else its first migration CREATE) + every
 * ALTER TABLE … ADD COLUMN in db.js and the migrations. 000_baseline / PROD_SETUP are
 * not used as a source: they never ran on a database initDb had already built.
 *
 * Caught: notifications.title/body/link/read (migration 025) — every notification
 * INSERT failed and the GDPR export returned 500.
 * Run: node --test tests/schemaColumns.test.js
 */
const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const fs   = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const MIGRATIONS = fs.readdirSync(path.join(ROOT, 'migrations'))
  .filter((f) => /^\d{3}_.*\.sql$/.test(f) && !f.startsWith('000_')).sort()
  .map((f) => read(`migrations/${f}`))
const DBJS = read('db.js')

function splitTopLevel(s) {
  const parts = []; let depth = 0, cur = ''
  for (const ch of s) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) { parts.push(cur); cur = '' } else cur += ch
  }
  parts.push(cur)
  return parts.map((p) => p.trim()).filter(Boolean)
}

function createColumns(src, table) {
  const m = new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\s*\\(`).exec(src)
  if (!m) return null
  let depth = 1, i = m.index + m[0].length
  const start = i
  while (depth && i < src.length) { if (src[i] === '(') depth++; else if (src[i] === ')') depth--; i++ }
  const body = src.slice(start, i - 1).replace(/--[^\n]*/g, '')
  const cols = new Set()
  for (const part of splitTopLevel(body)) {
    const w = part.match(/^"?([a-z_][a-z0-9_]*)"?\s+/i)
    if (w && !/^(PRIMARY|UNIQUE|CONSTRAINT|FOREIGN|CHECK|EXCLUDE)$/i.test(w[1])) cols.add(w[1].toLowerCase())
  }
  return cols
}

function productionSchema() {
  const sources = [DBJS, ...MIGRATIONS]
  const tables = new Set()
  for (const s of sources) for (const m of s.matchAll(/CREATE TABLE IF NOT EXISTS ([a-z_]+)/g)) tables.add(m[1])
  const schema = {}
  for (const t of tables) {
    let cols = createColumns(DBJS, t)
    if (!cols) for (const s of MIGRATIONS) { cols = createColumns(s, t); if (cols) break }
    cols = cols || new Set()
    for (const s of sources) {
      for (const st of s.matchAll(new RegExp(`ALTER TABLE (?:IF EXISTS )?${t}\\b([^;\`']*)`, 'g'))) {
        for (const m of st[1].matchAll(/ADD COLUMN (?:IF NOT EXISTS\s+)?"?([a-z_][a-z0-9_]*)/gi)) cols.add(m[1].toLowerCase())
      }
    }
    schema[t] = cols
  }
  return schema
}

function sourceFiles() {
  const files = ['server.js', 'db.js']
  for (const d of ['routes', 'lib', 'scripts']) {
    for (const f of fs.readdirSync(path.join(ROOT, d))) if (f.endsWith('.js')) files.push(`${d}/${f}`)
  }
  return files.filter((f) => fs.existsSync(path.join(ROOT, f)))
}

describe('code ↔ production schema', () => {
  const schema = productionSchema()

  test('the model sees the production notifications table (db.js) plus migration 025', () => {
    for (const c of ['id', 'user_id', 'type', 'payload', 'read_at', 'created_at', 'title', 'body', 'link']) {
      assert.ok(schema.notifications.has(c), `notifications.${c} missing from the model`)
    }
    assert.ok(!schema.notifications.has('read'), 'there is no boolean read column')
  })

  test('every INSERT / UPDATE column exists', () => {
    const missing = []
    for (const f of sourceFiles()) {
      const src = read(f)
      for (const m of src.matchAll(/INSERT INTO ([a-z_]+)\s*\(([^)]*)\)/g)) {
        const cols = schema[m[1]]
        if (!cols) continue
        for (const c of m[2].split(',').map((x) => x.trim().replace(/"/g, '').toLowerCase()).filter(Boolean)) {
          if (!cols.has(c)) missing.push(`${f}: INSERT ${m[1]}.${c}`)
        }
      }
      for (const m of src.matchAll(/UPDATE ([a-z_]+)\s+SET\s+([\s\S]*?)\s+WHERE\b/g)) {
        const cols = schema[m[1]]
        if (!cols) continue
        for (const part of splitTopLevel(m[2])) {
          const a = part.match(/^([a-z_][a-z0-9_]*)\s*=/)
          if (a && !cols.has(a[1])) missing.push(`${f}: UPDATE ${m[1]}.${a[1]}`)
        }
      }
    }
    assert.deepEqual(missing, [], `columns written but never created:\n${missing.join('\n')}`)
  })

  test('SELECT / WHERE / RETURNING on notifications use real columns only', () => {
    const bad = []
    for (const f of sourceFiles()) {
      const src = read(f)
      for (const m of src.matchAll(/`[^`]*\bnotifications\b[^`]*`|'[^'\n]*\bnotifications\b[^'\n]*'/g)) {
        const sql = m[0].slice(1, -1).trim()
        if (!/^(SELECT|UPDATE|DELETE|INSERT|WITH)\b/i.test(sql)) continue
        // bare boolean `read` column or legacy `message` column
        if (/(^|[\s,(])read\s*(=|,|\s+FROM\b|\s+IS\b)/i.test(sql.replace(/AS read\b/gi, ''))) bad.push(`${f}: ${sql.slice(0, 80)}`)
        if (/\bmessage\b/i.test(sql)) bad.push(`${f}: ${sql.slice(0, 80)}`)
      }
    }
    assert.deepEqual(bad, [], `notifications SQL uses a column production lacks:\n${bad.join('\n')}`)
  })
})
