'use strict'
/**
 * tests/unitTestRunner.test.js — `npm test` (and CI) run every unit test file.
 * Run: node --test tests/unitTestRunner.test.js
 */
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { listUnitTests } = require('../scripts/run-unit-tests')

test('every tests/*.test.js except smoke is run', () => {
  const all = fs.readdirSync(path.join(__dirname)).filter(f => f.endsWith('.test.js'))
  const run = listUnitTests().map(f => path.basename(f))
  assert.deepEqual(run, all.filter(f => f !== 'smoke.test.js').sort())
  assert.ok(run.includes('unitTestRunner.test.js'))
  assert.ok(!run.includes('smoke.test.js'))
})

test('CI runs the same command as npm test', () => {
  const ci = fs.readFileSync(path.join(__dirname, '..', '..', '.github', 'workflows', 'ci.yml'), 'utf8')
  const pkg = require('../package.json')
  assert.equal(pkg.scripts.test, 'node scripts/run-unit-tests.js')
  assert.match(ci, /- name: Run unit tests\n\s+working-directory: backend\n(?:\s+#.*\n)?\s+run: npm test\n/)
  assert.doesNotMatch(ci, /node --test tests\/(?!smoke)\w+\.test\.js/, 'no hand-kept test list left in CI')
})
