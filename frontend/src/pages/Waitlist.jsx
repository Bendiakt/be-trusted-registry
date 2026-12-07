/**
 * Waitlist.jsx — mydd.work pre-launch waitlist (EN / FR)
 *
 * Sign-ups go to POST /api/waitlist, which forwards them to the
 * "mydd.work waitlist" form of the B&E Consult FZCO HubSpot portal.
 * Language: ?lang=fr|en, else the browser language (French → fr, otherwise en).
 *
 * © 2024–2026 B&E Consult FZCO — All rights reserved.
 */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../lib/api'
import './waitlist.css'
import { COPY, initialLang } from './waitlistCopy'

const T = {
  bg: '#f7f6f2', surface: '#f9f8f5', border: 'rgba(40,37,29,0.1)', text: '#28251d',
  muted: '#6e6a63', faint: '#9b988f', primary: '#01696f', primaryH: '#0c4e54',
  teal10: 'rgba(1,105,111,0.08)', danger: '#a12c2c',
}

const input = {
  width: '100%', boxSizing: 'border-box', padding: '0.7rem 0.85rem', fontSize: '0.95rem',
  border: `1px solid ${T.border}`, borderRadius: '8px', background: 'white', color: T.text, fontFamily: 'inherit',
}
const label = { display: 'block', fontSize: '0.85rem', color: T.muted, marginBottom: '0.35rem' }

export default function Waitlist () {
  const [lang, setLang] = useState(() => initialLang())
  const [form, setForm] = useState({ firstName: '', lastName: '', email: '', company: '', profile: '', consent: false, website: '' })
  const [status, setStatus] = useState('idle') // idle | sending | done
  const [error, setError] = useState('')
  const C = COPY[lang]

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }))

  const onSubmit = async (e) => {
    e.preventDefault()
    setError('')
    if (!form.consent) { setError(C.errors.consent_required); return }
    setStatus('sending')
    try {
      await api.post('/api/waitlist', {
        email: form.email,
        firstName: form.firstName,
        lastName: form.lastName,
        company: form.company,
        profile: form.profile || undefined,
        language: lang,
        consent: true,
        website: form.website,
      })
      setStatus('done')
    } catch (err) {
      const code = err?.response?.data?.error
      const statusCode = err?.response?.status
      setError(statusCode === 429 ? C.errors.rate : (C.errors[code] || C.errors.generic))
      setStatus('idle')
    }
  }

  return (
    <div lang={lang} className="wl-page" style={{ minHeight: '100vh', background: T.bg, color: T.text }}>
      <header style={{ borderBottom: `1px solid ${T.border}` }}>
        <div style={{ maxWidth: 1080, margin: '0 auto', padding: '1rem 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem' }}>
          <Link to="/" style={{ textDecoration: 'none', color: T.text }}>
            <div style={{ fontWeight: 700, fontSize: '1.15rem' }}>MyDD</div>
            <div style={{ fontSize: '0.72rem', color: T.faint }}>B&amp;E Consult FZCO</div>
          </Link>
          <button
            type="button"
            onClick={() => setLang(lang === 'fr' ? 'en' : 'fr')}
            style={{ background: 'transparent', border: `1px solid ${T.border}`, borderRadius: 999, padding: '0.35rem 0.85rem', color: T.muted, cursor: 'pointer', fontFamily: 'inherit', fontSize: '0.85rem' }}
          >
            {C.switchLabel}
          </button>
        </div>
      </header>

      <main style={{ maxWidth: 1080, margin: '0 auto', padding: '2.5rem 16px 3rem', display: 'grid', gap: '2.5rem', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 380px), 1fr))', alignItems: 'start' }}>
        <section>
          <p style={{ color: T.primary, fontSize: '0.8rem', fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', margin: 0 }}>{C.eyebrow}</p>
          <h1 style={{ fontSize: 'clamp(1.7rem, 4vw, 2.5rem)', lineHeight: 1.15, margin: '0.75rem 0 1rem' }}>{C.h1}</h1>
          <p style={{ color: T.muted, fontSize: '1.02rem', lineHeight: 1.6, margin: 0 }}>{C.sub}</p>

          <p style={{ margin: '1.75rem 0 0.5rem', fontWeight: 600 }}>{C.listIntro}</p>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '0.5rem' }}>
            {C.list.map((item) => (
              <li key={item} style={{ display: 'flex', gap: '0.6rem', color: T.muted }}>
                <span aria-hidden="true" style={{ color: T.primary }}>✓</span><span>{item}</span>
              </li>
            ))}
          </ul>

          <h2 style={{ fontSize: '1.05rem', margin: '2rem 0 0.75rem' }}>{C.audienceTitle}</h2>
          <div style={{ display: 'grid', gap: '0.75rem' }}>
            {C.audience.map(([who, why]) => (
              <p key={who} style={{ margin: 0, color: T.muted, lineHeight: 1.5 }}><strong style={{ color: T.text }}>{who}</strong> {why}</p>
            ))}
          </div>
        </section>

        <section aria-labelledby="waitlist-form-title" style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 14, padding: '1.5rem' }}>
          {status === 'done' ? (
            <div role="status">
              <h2 id="waitlist-form-title" style={{ fontSize: '1.25rem', marginTop: 0 }}>{C.successTitle}</h2>
              <p style={{ color: T.muted, lineHeight: 1.6 }}>{C.successBody}</p>
              <Link to="/registry" style={{ display: 'inline-block', marginTop: '0.5rem', background: T.primary, color: 'white', padding: '0.7rem 1.2rem', borderRadius: 8, textDecoration: 'none' }}>{C.successCta}</Link>
            </div>
          ) : (
            <form onSubmit={onSubmit} noValidate>
              <h2 id="waitlist-form-title" style={{ fontSize: '1.25rem', marginTop: 0 }}>{C.formTitle}</h2>

              <div style={{ display: 'grid', gap: '0.9rem', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 160px), 1fr))' }}>
                <div>
                  <label htmlFor="wl-first" style={label}>{C.firstName}</label>
                  <input id="wl-first" autoComplete="given-name" maxLength={100} value={form.firstName} onChange={set('firstName')} style={input} />
                </div>
                <div>
                  <label htmlFor="wl-last" style={label}>{C.lastName}</label>
                  <input id="wl-last" autoComplete="family-name" maxLength={100} value={form.lastName} onChange={set('lastName')} style={input} />
                </div>
              </div>

              <div style={{ marginTop: '0.9rem' }}>
                <label htmlFor="wl-email" style={label}>{C.email} <span style={{ color: T.faint }}>({C.required})</span></label>
                <input id="wl-email" type="email" required autoComplete="email" maxLength={254} value={form.email} onChange={set('email')} style={input} />
              </div>

              <div style={{ marginTop: '0.9rem' }}>
                <label htmlFor="wl-company" style={label}>{C.company}</label>
                <input id="wl-company" autoComplete="organization" maxLength={200} value={form.company} onChange={set('company')} style={input} />
              </div>

              <div style={{ marginTop: '0.9rem' }}>
                <label htmlFor="wl-profile" style={label}>{C.profile}</label>
                <select id="wl-profile" value={form.profile} onChange={set('profile')} style={input}>
                  {Object.entries(C.profileOptions).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
                </select>
              </div>

              {/* Honeypot: hidden from people, filled by bots. */}
              <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
                <label htmlFor="wl-website">Website</label>
                <input id="wl-website" tabIndex={-1} autoComplete="off" value={form.website} onChange={set('website')} />
              </div>

              <label style={{ display: 'flex', gap: '0.6rem', alignItems: 'flex-start', marginTop: '1.1rem', fontSize: '0.88rem', lineHeight: 1.5, cursor: 'pointer' }}>
                <input type="checkbox" checked={form.consent} onChange={set('consent')} style={{ marginTop: '0.2rem', flexShrink: 0 }} />
                <span>{C.consent}</span>
              </label>
              <p style={{ fontSize: '0.8rem', color: T.faint, margin: '0.6rem 0 0', lineHeight: 1.5 }}>
                {C.privacyBefore}<Link to="/privacy" style={{ color: T.primary }}>{C.privacyLink}</Link>{C.privacyAfter}
              </p>

              {error && <p role="alert" style={{ color: T.danger, fontSize: '0.9rem', margin: '0.9rem 0 0' }}>{error}</p>}

              <button
                type="submit"
                disabled={status === 'sending'}
                style={{ width: '100%', marginTop: '1.1rem', background: T.primary, color: 'white', border: 'none', borderRadius: 8, padding: '0.8rem 1rem', fontSize: '1rem', fontFamily: 'inherit', cursor: status === 'sending' ? 'wait' : 'pointer', opacity: status === 'sending' ? 0.7 : 1 }}
              >
                {status === 'sending' ? C.sending : C.submit}
              </button>
            </form>
          )}
        </section>
      </main>

      <footer style={{ borderTop: `1px solid ${T.border}`, padding: '1.25rem 16px', textAlign: 'center', fontSize: '0.82rem', color: T.faint }}>
        <Link to="/" style={{ color: T.muted, marginRight: '1rem' }}>{C.back}</Link>
        {C.operated}
      </footer>
    </div>
  )
}
