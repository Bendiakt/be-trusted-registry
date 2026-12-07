/** Cents → "$1,234" (or "$1,234.50"). */
export const fmtUsd = (cents) => {
  const v = (Number(cents) || 0) / 100
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })}`
}
