/**
 * CompanyContactFields — country, phone, street address and city.
 *
 * Shared by Onboarding (step 1), Dashboard settings and the Dashboard company
 * form so the three stay consistent. All four fields are required; the phone
 * must belong to the selected country (the dial code is shown next to it).
 *
 * Props:
 *   value     { country, phone, address, city }
 *   onChange  (patch) => void
 *   styles    { label, input, select, row }   — caller's theme
 *   idPrefix  string used for element ids and data-testid
 *   fieldError optional field name to highlight ('country' | 'phone' | …)
 */
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { countryOptions, dialCode } from '../lib/companyContact'

export default function CompanyContactFields ({ value, onChange, styles, idPrefix = 'contact', fieldError }) {
  const { t, i18n } = useTranslation()
  const lang = i18n?.language || 'en'
  const options = useMemo(() => countryOptions(lang), [lang])
  const dial = dialCode(value.country)
  const errBorder = (f) => (fieldError === f ? { borderColor: '#c0392b' } : null)
  const row = styles.row || { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: '0 1rem' }

  return (
    <>
      <div style={row}>
        <div>
          <label style={styles.label} htmlFor={`${idPrefix}-country`}>{t('company_contact.country')} *</label>
          <select
            id={`${idPrefix}-country`}
            data-testid={`${idPrefix}-country`}
            style={{ ...styles.select, ...errBorder('country') }}
            value={value.country || ''}
            onChange={e => onChange({ country: e.target.value })}
            required
          >
            <option value="">{t('company_contact.country_placeholder')}</option>
            {options.map(o => <option key={o.code} value={o.code}>{o.name} ({o.dial})</option>)}
          </select>
        </div>
        <div>
          <label style={styles.label} htmlFor={`${idPrefix}-phone`}>{t('company_contact.phone')} *</label>
          <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'stretch' }}>
            {dial && (
              <span data-testid={`${idPrefix}-dial`} style={{ ...styles.input, width: 'auto', flex: '0 0 auto', display: 'flex', alignItems: 'center', opacity: 0.75 }}>{dial}</span>
            )}
            <input
              id={`${idPrefix}-phone`}
              data-testid={`${idPrefix}-phone`}
              type="tel"
              autoComplete="tel"
              style={{ ...styles.input, ...errBorder('phone') }}
              value={value.phone || ''}
              onChange={e => onChange({ phone: e.target.value })}
              placeholder={t('company_contact.phone_placeholder')}
              required
            />
          </div>
        </div>
      </div>

      <div>
        <label style={styles.label} htmlFor={`${idPrefix}-address`}>{t('company_contact.address')} *</label>
        <input
          id={`${idPrefix}-address`}
          data-testid={`${idPrefix}-address`}
          autoComplete="street-address"
          style={{ ...styles.input, ...errBorder('address') }}
          value={value.address || ''}
          onChange={e => onChange({ address: e.target.value })}
          placeholder={t('company_contact.address_placeholder')}
          required
        />
      </div>

      <div>
        <label style={styles.label} htmlFor={`${idPrefix}-city`}>{t('company_contact.city')} *</label>
        <input
          id={`${idPrefix}-city`}
          data-testid={`${idPrefix}-city`}
          autoComplete="address-level2"
          style={{ ...styles.input, ...errBorder('city') }}
          value={value.city || ''}
          onChange={e => onChange({ city: e.target.value })}
          placeholder={t('company_contact.city_placeholder')}
          required
        />
      </div>
    </>
  )
}
