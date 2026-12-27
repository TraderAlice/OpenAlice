/** Formatting helpers shared across the TradingView-style Options UI. */

export function formatStrike(strike: number): string {
  if (!Number.isFinite(strike)) return '—'
  if (Math.abs(strike) >= 1000 && Number.isInteger(strike)) {
    return strike.toLocaleString('en-US', { maximumFractionDigits: 0 })
  }
  return Number.isInteger(strike)
    ? String(strike)
    : strike.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 2 })
}

export function formatOptionPrice(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  if (abs >= 1000) return value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 1 })
  if (abs >= 1) return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  if (abs === 0) return '0.00'
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
}

export function formatMoney(value: number, currency = 'USD'): string {
  if (!Number.isFinite(value)) return '—'
  const prefix = currency === 'USD' ? '$' : `${currency} `
  const abs = Math.abs(value)
  const sign = value < 0 ? '-' : ''
  if (abs >= 1_000_000) return `${sign}${prefix}${(abs / 1_000_000).toFixed(2)}M`
  if (abs >= 10_000) return `${sign}${prefix}${abs.toLocaleString('en-US', { maximumFractionDigits: 0 })}`
  if (abs >= 100) return `${sign}${prefix}${abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  return `${sign}${prefix}${abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export function formatSignedMoney(value: number, currency = 'USD'): string {
  if (!Number.isFinite(value)) return '—'
  if (Math.abs(value) < 0.005) return formatMoney(0, currency)
  const sign = value > 0 ? '+' : '-'
  return `${sign}${formatMoney(Math.abs(value), currency)}`
}

export function formatAxisMoney(value: number): string {
  if (!Number.isFinite(value)) return ''
  const abs = Math.abs(value)
  const sign = value > 0 ? '+' : value < 0 ? '-' : ''
  if (abs < 0.5) return '$0'
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(abs >= 10_000 ? 0 : 1)}k`
  return `${sign}$${abs.toFixed(0)}`
}

export function formatIvPct(iv: number | null | undefined): string {
  if (iv == null || !Number.isFinite(iv) || iv <= 0) return '—'
  return `${(iv * 100).toFixed(1)}%`
}

export function formatDelta(delta: number | null | undefined): string {
  if (delta == null || !Number.isFinite(delta)) return '—'
  return delta.toFixed(2)
}

export function formatCompactInt(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  if (value === 0) return '0'
  const abs = Math.abs(value)
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return Math.round(value).toLocaleString('en-US')
}

export function formatExpirationShort(isoDate: string): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return isoDate
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const monthIdx = Number(m[2]) - 1
  const day = Number(m[3])
  const nowYear = new Date().getUTCFullYear()
  const yearSuffix = Number(m[1]) !== nowYear ? ` '${m[1]!.slice(2)}` : ''
  return `${months[monthIdx] ?? m[2]} ${day}${yearSuffix}`
}
