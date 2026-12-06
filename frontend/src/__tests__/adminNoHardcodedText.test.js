/**
 * The admin area must not contain hard-coded UI text: everything visible goes through t()
 * so it follows the language switcher (it used to mix French and English in every language).
 * Allowed: proper names (MyDD, PAC tiers), acronyms, units and technical placeholders.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const FILES = ['src/pages/AdminPanel.jsx', 'src/components/LiveTestPaymentCard.jsx', 'src/components/AdminTwoFactor.jsx']
const ALLOWED = new Set([
  'MyDD', 'ID', 'KB', 'PAC:', '· PAC:', 'PAC #', '— Mission #', 'Stripe Invoice ID (',
  'S1 Associate', 'S2 Certified', 'S3 Senior', 'in_xxx…', '42',
  'Paris, France', 'supply_chain, esg, finance…',   // example / technical placeholders
])
const WORD = /[A-Za-zÀ-ÿ]{2,}/

function findings (src) {
  const out = []
  const lines = src.split('\n')
  lines.forEach((line, i) => {
    const at = (txt) => out.push(`${i + 1}: ${txt}`)
    // >Text< on one line (JSX text between tags)
    for (const m of line.matchAll(/>([^<>{}]*)</g)) {
      const txt = m[1].trim()
      if (txt && WORD.test(txt) && !ALLOWED.has(txt) && !/=>|&&|\|\|/.test(line.slice(0, m.index))) at(txt)
    }
    // a line that is only JSX text (multi-line element content)
    const bare = line.trim()
    if (bare && WORD.test(bare) && !/[<>{}()=;:'"`,]|^\/\/|^\*|^\/\*/.test(bare) && !/^[a-z]+$/.test(bare)) {
      const prev = lines[i - 1]?.trim() || ''
      if (prev.endsWith('>') && !ALLOWED.has(bare)) at(bare)
    }
    // string placeholders / titles / labels
    for (const m of line.matchAll(/\b(placeholder|title|alt|aria-label)="([^"]*)"/g)) {
      if (WORD.test(m[2]) && !ALLOWED.has(m[2])) at(`${m[1]}="${m[2]}"`)
    }
    for (const m of line.matchAll(/\b(label|hint|ph): '([^']*)'/g)) {
      if (WORD.test(m[2]) && !ALLOWED.has(m[2])) at(`${m[1]}: '${m[2]}'`)
    }
    for (const m of line.matchAll(/\b(confirm|alert|prompt)\('([^']*)'/g)) at(`${m[1]}('${m[2]}')`)
    // fallback text in ternaries / `|| 'text'`, and column-header arrays
    for (const m of line.matchAll(/(?:\? '…' : |\|\| )'([A-Z][^']*)'/g)) if (!ALLOWED.has(m[1])) at(`'${m[1]}'`)
    for (const m of line.matchAll(/\[\s*'([A-Z][A-Za-z ]+)',/g)) if (!ALLOWED.has(m[1])) at(`['${m[1]}', …]`)
  })
  return out
}

describe('admin UI has no hard-coded text', () => {
  for (const f of FILES) {
    test(f, () => {
      expect(findings(readFileSync(resolve(__dirname, '..', '..', f), 'utf8'))).toEqual([])
    })
  }
})
