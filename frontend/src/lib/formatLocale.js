// Locale aware formatting. Follows the app language (i18n), not the browser.
// Latin digits are forced so figures stay comparable across all six locales.
// Revenue is stored in USD on the backend (revenue_total_usd).
const toLocaleTag = (lng) => `${(lng || 'en').split('-')[0]}-u-nu-latn`

export const formatCurrency = (value, lng, currency = 'USD') => {
  const n = Number.isFinite(value) ? value : 0
  try {
    return new Intl.NumberFormat(toLocaleTag(lng), {
      style: 'currency', currency, maximumFractionDigits: 0, minimumFractionDigits: 0,
    }).format(Math.round(n))
  } catch {
    return `${currency} ${Math.round(n).toLocaleString('en-US')}`
  }
}

export const formatNumber = (value, lng, opts = {}) => {
  const n = Number.isFinite(value) ? value : 0
  try {
    return new Intl.NumberFormat(toLocaleTag(lng), opts).format(n)
  } catch {
    return String(n)
  }
}

export const formatDateTime = (date, lng, opts) => {
  const d = date instanceof Date ? date : new Date(date)
  if (Number.isNaN(d.getTime())) return ''
  try {
    return d.toLocaleString(toLocaleTag(lng), opts)
  } catch {
    return d.toISOString()
  }
}
