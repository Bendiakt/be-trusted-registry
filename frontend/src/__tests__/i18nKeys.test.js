/**
 * Every static translation key used in the app exists in all 6 languages,
 * so users never see raw keys such as "dashboard.onboarding.step_docs".
 * Keys built dynamically (t(`x.${y}`)) are not covered.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')
const LANGS = ['fr', 'en', 'es', 'pt', 'ar', 'zh']

function flatten (obj, prefix = '', out = new Set()) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object') flatten(v, key, out)
    else out.add(key)
  }
  return out
}

function sourceFiles (dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) { if (name !== '__tests__' && name !== 'locales') sourceFiles(p, out) }
    else if (/\.(jsx?|tsx?)$/.test(name) && !/\.test\./.test(name)) out.push(p)
  }
  return out
}

const used = new Map()
for (const file of sourceFiles(SRC)) {
  const text = readFileSync(file, 'utf8')
  for (const m of text.matchAll(/\bt\(\s*['"]([a-z0-9_]+(?:\.[a-zA-Z0-9_]+)+)['"]/g)) {
    if (!used.has(m[1])) used.set(m[1], file.replace(SRC + '/', ''))
  }
}
// OnboardingProgress builds keys as `dashboard.onboarding.${step.key}`
for (const m of readFileSync(join(SRC, 'pages/Dashboard.jsx'), 'utf8').matchAll(/key:\s*'(step_[a-z_]+)'/g)) {
  used.set(`dashboard.onboarding.${m[1]}`, 'pages/Dashboard.jsx')
}

describe('translation keys', () => {
  it('finds keys to check', () => {
    expect(used.size).toBeGreaterThan(100)
  })

  for (const lang of LANGS) {
    it(`${lang}: every key used in the code exists`, () => {
      const keys = flatten(JSON.parse(readFileSync(join(SRC, 'locales', `${lang}.json`), 'utf8')))
      const has = (k) => keys.has(k) || keys.has(`${k}_one`) || keys.has(`${k}_other`)
      const missing = [...used].filter(([k]) => !has(k)).map(([k, f]) => `${k} (${f})`)
      expect(missing).toEqual([])
    })
  }
})
