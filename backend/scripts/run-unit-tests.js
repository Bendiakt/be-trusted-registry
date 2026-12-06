#!/usr/bin/env node
'use strict'
/**
 * Runs every backend unit test: tests/*.test.js except the smoke suite, which
 * needs a running API and runs in its own CI job against staging.
 *
 * Used by `npm test` locally and by CI, so a new test file is picked up
 * everywhere without editing two hand-kept lists (they had drifted: some files
 * ran only locally, others only in CI).
 */
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const EXCLUDED = new Set(['smoke.test.js'])

const listUnitTests = (dir = path.join(__dirname, '..', 'tests')) =>
  fs.readdirSync(dir)
    .filter(f => f.endsWith('.test.js') && !EXCLUDED.has(f))
    .sort()
    .map(f => path.join('tests', f))

if (require.main === module) {
  const files = listUnitTests()
  console.log(`Running ${files.length} unit test files`)
  const r = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', cwd: path.join(__dirname, '..') })
  process.exit(r.status ?? 1)
}

module.exports = { listUnitTests, EXCLUDED }
