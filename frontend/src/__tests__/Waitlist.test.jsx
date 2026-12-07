/**
 * Tests for the mydd.work waitlist page.
 *
 * Covers:
 *  - Language from ?lang= / browser, and the EN/FR switch
 *  - Consent is required before anything is sent
 *  - A valid sign-up posts to /api/waitlist and shows the confirmation
 *  - API errors are shown in the page language
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { vi } from 'vitest'

vi.mock('react-router-dom', () => ({
  Link: ({ children, to }) => <a href={to}>{children}</a>,
}))

const post = vi.fn()
vi.mock('../lib/api', () => ({ default: { post: (...args) => post(...args) } }))

import Waitlist from '../pages/Waitlist'
import { COPY, initialLang } from '../pages/waitlistCopy'

const setUrl = (search) => window.history.replaceState({}, '', `/waitlist${search}`)

describe('initialLang', () => {
  it('uses ?lang= first, then the browser language', () => {
    expect(initialLang('?lang=en', 'fr-FR')).toBe('en')
    expect(initialLang('?lang=fr', 'en-US')).toBe('fr')
    expect(initialLang('', 'fr-CA')).toBe('fr')
    expect(initialLang('', 'de-DE')).toBe('en')
    expect(initialLang('?lang=xx', 'en-GB')).toBe('en')
  })
})

describe('Waitlist', () => {
  beforeEach(() => { post.mockReset(); setUrl('?lang=fr') })

  it('renders the French copy and switches to English', () => {
    render(<Waitlist />)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(COPY.fr.h1)
    fireEvent.click(screen.getByRole('button', { name: COPY.fr.switchLabel }))
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(COPY.en.h1)
    expect(screen.getByText(COPY.en.consent)).toBeInTheDocument()
  })

  it('links to the privacy policy', () => {
    render(<Waitlist />)
    expect(screen.getByText(COPY.fr.privacyLink).closest('a')).toHaveAttribute('href', '/privacy')
  })

  it('requires consent before sending anything', async () => {
    render(<Waitlist />)
    fireEvent.change(screen.getByLabelText(/E-mail professionnel/), { target: { value: 'jane@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: COPY.fr.submit }))
    expect(await screen.findByRole('alert')).toHaveTextContent(COPY.fr.errors.consent_required)
    expect(post).not.toHaveBeenCalled()
  })

  it('posts a valid sign-up and shows the confirmation', async () => {
    post.mockResolvedValue({ data: { ok: true } })
    setUrl('?lang=en')
    render(<Waitlist />)
    fireEvent.change(screen.getByLabelText(/Work e-mail/), { target: { value: 'jane@example.com' } })
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Jane' } })
    fireEvent.change(screen.getByLabelText('You are'), { target: { value: 'buyer' } })
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: COPY.en.submit }))

    expect(await screen.findByText(COPY.en.successTitle)).toBeInTheDocument()
    expect(post).toHaveBeenCalledWith('/api/waitlist', expect.objectContaining({
      email: 'jane@example.com', firstName: 'Jane', profile: 'buyer', language: 'en', consent: true, website: '',
    }))
  })

  it('shows the API error in the page language', async () => {
    post.mockRejectedValue({ response: { status: 400, data: { error: 'invalid_email' } } })
    render(<Waitlist />)
    fireEvent.change(screen.getByLabelText(/E-mail professionnel/), { target: { value: 'x@y' } })
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: COPY.fr.submit }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(COPY.fr.errors.invalid_email))
  })

  it('shows a rate-limit message on 429', async () => {
    post.mockRejectedValue({ response: { status: 429, data: {} } })
    render(<Waitlist />)
    fireEvent.change(screen.getByLabelText(/E-mail professionnel/), { target: { value: 'jane@example.com' } })
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: COPY.fr.submit }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(COPY.fr.errors.rate))
  })
})
