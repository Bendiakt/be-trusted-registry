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

// Keep the consent sentence identical to CONSENT_TEXT in backend/routes/waitlist.js:
// HubSpot records the wording the contact agreed to.
export const COPY = {
  fr: {
    switchLabel: 'English',
    eyebrow:  'Lancement officiel en préparation',
    h1:       'MyDD ouvre bientôt. Soyez informé dès l\'ouverture.',
    sub:      'MyDD est la plateforme privée de vérification commerciale opérée par B&E Consult FZCO : certification progressive des entreprises, registre public consultable et réseau d\'experts PAC sur le terrain.',
    listIntro: 'En vous inscrivant, vous recevez :',
    list: [
      'Un e-mail dès l\'ouverture officielle de mydd.work',
      'Les informations de lancement : niveaux de certification, modalités et calendrier',
      'Aucun engagement : désinscription possible à tout moment',
    ],
    audienceTitle: 'Pour qui ?',
    audience: [
      ['Entreprises et fournisseurs', 'qui veulent rendre leur dossier lisible et vérifiable par leurs contreparties.'],
      ['Acheteurs et partenaires', 'qui doivent documenter une contrepartie avant de s\'engager.'],
      ['Experts PAC', 'qui souhaitent rejoindre le réseau de vérification sur le terrain.'],
    ],
    formTitle: 'Rejoindre la liste d\'attente',
    firstName: 'Prénom',
    lastName:  'Nom',
    email:     'E-mail professionnel',
    company:   'Entreprise',
    profile:   'Vous êtes',
    profileOptions: {
      '':      'Choisir (facultatif)',
      company: 'Entreprise à certifier',
      buyer:   'Acheteur ou partenaire',
      pac:     'Expert PAC',
      other:   'Autre',
    },
    required: 'obligatoire',
    consent:  'J\'accepte que B&E Consult FZCO m\'envoie par e-mail les informations relatives au lancement de MyDD. Je peux me désinscrire à tout moment.',
    privacyBefore: 'Vos données sont traitées conformément à notre ',
    privacyLink:   'politique de confidentialité',
    privacyAfter:  '. Elles ne sont ni vendues ni partagées.',
    submit:   'M\'inscrire à la liste d\'attente',
    sending:  'Envoi…',
    successTitle: 'Merci, votre inscription est enregistrée.',
    successBody:  'Nous vous écrirons dès l\'ouverture de MyDD. En attendant, vous pouvez consulter le registre public.',
    successCta:   'Voir le registre',
    errors: {
      invalid_email:    'Cette adresse e-mail ne semble pas valide.',
      consent_required: 'Cochez la case pour recevoir les informations de lancement.',
      rate:             'Trop de tentatives. Réessayez dans quelques minutes.',
      generic:          'L\'inscription n\'a pas pu être enregistrée. Réessayez dans un instant ou écrivez-nous à support@mydd.work.',
    },
    back: '← Retour à l\'accueil',
    operated: 'MyDD est un service opéré par B&E Consult FZCO.',
  },
  en: {
    switchLabel: 'Français',
    eyebrow:  'Official launch in preparation',
    h1:       'MyDD opens soon. Be the first to know.',
    sub:      'MyDD is the private business verification platform operated by B&E Consult FZCO: progressive company certification, a searchable public registry and a network of PAC experts in the field.',
    listIntro: 'When you sign up, you get:',
    list: [
      'An e-mail as soon as mydd.work officially opens',
      'Launch information: certification levels, terms and timeline',
      'No commitment: unsubscribe at any time',
    ],
    audienceTitle: 'Who is it for?',
    audience: [
      ['Companies and suppliers', 'who want their file to be readable and verifiable by their counterparties.'],
      ['Buyers and partners', 'who need to document a counterparty before committing.'],
      ['PAC experts', 'who want to join the field verification network.'],
    ],
    formTitle: 'Join the waitlist',
    firstName: 'First name',
    lastName:  'Last name',
    email:     'Work e-mail',
    company:   'Company',
    profile:   'You are',
    profileOptions: {
      '':      'Select (optional)',
      company: 'A company seeking certification',
      buyer:   'A buyer or partner',
      pac:     'A PAC expert',
      other:   'Other',
    },
    required: 'required',
    consent:  'I agree that B&E Consult FZCO may email me information about the launch of MyDD. I can unsubscribe at any time.',
    privacyBefore: 'Your data is processed in line with our ',
    privacyLink:   'privacy policy',
    privacyAfter:  '. It is never sold or shared.',
    submit:   'Join the waitlist',
    sending:  'Sending…',
    successTitle: 'Thank you, you are on the list.',
    successBody:  'We will e-mail you as soon as MyDD opens. Meanwhile, you can browse the public registry.',
    successCta:   'Browse the registry',
    errors: {
      invalid_email:    'This e-mail address does not look valid.',
      consent_required: 'Tick the box to receive launch information.',
      rate:             'Too many attempts. Please try again in a few minutes.',
      generic:          'Your sign-up could not be saved. Please try again shortly or write to support@mydd.work.',
    },
    back: '← Back to home',
    operated: 'MyDD is a service operated by B&E Consult FZCO.',
  },
}

const T = {
  bg: '#f7f6f2', surface: '#f9f8f5', border: 'rgba(40,37,29,0.1)', text: '#28251d',
  muted: '#6e6a63', faint: '#9b988f', primary: '#01696f', primaryH: '#0c4e54',
  teal10: 'rgba(1,105,111,0.08)', danger: '#a12c2c',
}

export function initialLang (search = window.location.search, navLang = navigator.language) {
  const q = new URLSearchParams(search).get('lang')
  if (q === 'fr' || q === 'en') return q
  return String(navLang || '').toLowerCase().startsWith('fr') ? 'fr' : 'en'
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
