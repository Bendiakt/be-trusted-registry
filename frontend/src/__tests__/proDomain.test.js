import { describe, it, expect } from 'vitest'
import { isFreeEmail, websiteMatchesEmail, emailDomainOf } from '../lib/proDomain'

describe('lib/proDomain (client hints)', () => {
  it('detects consumer email providers, including country variants', () => {
    for (const e of ['a@gmail.com', 'a@yahoo.fr', 'a@hotmail.co.uk', 'a@outlook.com', 'a@orange.fr', 'a@icloud.com']) {
      expect(isFreeEmail(e)).toBe(true)
    }
    expect(isFreeEmail('ceo@b-econsult.com')).toBe(false)
    expect(isFreeEmail('')).toBe(false)
  })

  it('matches the website to the email domain', () => {
    expect(websiteMatchesEmail('https://www.acme.com', 'ceo@acme.com')).toBe(true)
    expect(websiteMatchesEmail('https://acme.com/fr', 'ceo@acme.com')).toBe(true)
    expect(websiteMatchesEmail('https://acme-group.com', 'ceo@acme.com')).toBe(false)
    expect(websiteMatchesEmail('not a url', 'ceo@acme.com')).toBe(false)
  })

  it('extracts the email domain', () => {
    expect(emailDomainOf('CEO@Acme.COM')).toBe('acme.com')
    expect(emailDomainOf('nope')).toBe('')
  })
})
