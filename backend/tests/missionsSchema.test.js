'use strict'
/**
 * tests/missionsSchema.test.js — every column the code writes to `missions` exists in the
 * schema production really has: db.js initDb + numbered migrations. 000_baseline.sql is
 * left out on purpose: its CREATE TABLE IF NOT EXISTS missions was skipped in production
 * (the table already existed), which is how `title` / `updated_at` went missing (42703).
 * Run: node --test tests/missionsSchema.test.js
 */
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs   = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8')

function productionColumns () {
  const cols = new Set()
  const dbjs = read('db.js')
  const create = dbjs.match(/CREATE TABLE IF NOT EXISTS missions \(([\s\S]*?)\n\s*\)/)
  assert.ok(create, 'initDb must create missions')
  for (const line of create[1].split('\n')) {
    const m = line.trim().match(/^([a-z_]+)\s+[A-Z]/)
    if (m) cols.add(m[1])
  }
  const sources = [dbjs, ...fs.readdirSync(path.join(root, 'migrations'))
    .filter((f) => /^\d{3}_.*\.sql$/.test(f) && !f.startsWith('000_'))
    .map((f) => read(`migrations/${f}`))]
  for (const src of sources) {
    // One ALTER TABLE missions may add several columns (013): read the whole statement
    for (const stmt of src.matchAll(/ALTER TABLE missions\b([^;"`]*)/g)) {
      for (const m of stmt[1].matchAll(/ADD COLUMN IF NOT EXISTS\s+([a-z_]+)/g)) cols.add(m[1])
    }
  }
  return cols
}

function writtenColumns () {
  const used = new Map()
  const dir = path.join(root, 'routes')
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8')
    for (const m of src.matchAll(/INSERT INTO missions\s*\(([^)]*)\)/g)) {
      for (const c of m[1].split(',').map((s) => s.trim()).filter(Boolean)) used.set(c, f)
    }
    for (const m of src.matchAll(/UPDATE missions\s+SET\s+([\s\S]*?)\s+WHERE/g)) {
      for (const a of m[1].matchAll(/([a-z_]+)\s*=/g)) used.set(a[1], f)
    }
    if (/\bm\.title\b/.test(src)) used.set('title', f)
  }
  return used
}

test('every column written to missions (or read as m.title) exists in production', () => {
  const cols = productionColumns()
  const missing = [...writtenColumns()].filter(([c]) => !cols.has(c)).map(([c, f]) => `${c} (${f})`)
  assert.deepEqual(missing, [], `missions columns used by routes but never created: ${missing.join(', ')}`)
})

test('the production schema includes title and updated_at', () => {
  const cols = productionColumns()
  assert.ok(cols.has('title'))
  assert.ok(cols.has('updated_at'))
})
