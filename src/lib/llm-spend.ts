export interface SpendReport {
  date: string
  timezone: string
  collected_at: string
  usd: number
  gbp: { estimate: number; rate: number; rateDate: string; source: string } | null
  requests: number
  tokens: Record<string, number>
  models: Array<{ model: string; usd: number; requests: number }>
  provisional: boolean
  fresh: boolean
  source: string
  scope: string
  reconciled: boolean
}

export interface SpendResponse {
  ok: boolean
  available: boolean
  expected_date: string
  reason?: string
  report: SpendReport | null
  comparisons: Array<{
    label: string
    date: string
    available: boolean
    usd?: number
    change_usd?: number
    change_percent?: number | null
  }>
}

export function spendMoney(value: number, currency: 'USD' | 'GBP' = 'USD'): string {
  return new Intl.NumberFormat('en-GB', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: currency === 'USD' ? 4 : 2,
  }).format(value)
}

export function spendDate(date: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Europe/London',
  }).format(new Date(`${date}T12:00:00Z`))
}

export function comparisonHint(row: SpendResponse['comparisons'][number]): string {
  if (!row.available || row.usd === undefined) return `${row.date}: no verified comparison snapshot`
  const percentage = row.change_percent === null || row.change_percent === undefined
    ? 'Percentage unavailable'
    : `${row.change_percent > 0 ? '+' : ''}${row.change_percent.toFixed(1)}%`
  return `${row.date}: ${spendMoney(row.usd)} · ${percentage}`
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const nonnegative = (value: unknown): value is number => finite(value) && value >= 0
const dateString = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))

/** Verify the full display contract before formatting; no missing evidence becomes a zero. */
export function verifiedSpendResponse(value: unknown): value is SpendResponse {
  if (!record(value) || value.ok !== true || typeof value.available !== 'boolean'
    || !dateString(value.expected_date) || !Array.isArray(value.comparisons)
    || !value.comparisons.every(row => record(row) && typeof row.label === 'string' && dateString(row.date)
      && typeof row.available === 'boolean' && (!row.available || nonnegative(row.usd) && finite(row.change_usd)
        && (row.change_percent === null || row.change_percent === undefined || finite(row.change_percent))))) return false
  if (!value.available) return value.report === null && (value.reason === undefined || typeof value.reason === 'string')
  const r = value.report
  return record(r) && r.reconciled === true && dateString(r.date) && r.timezone === 'Europe/London'
    && typeof r.collected_at === 'string' && Number.isFinite(Date.parse(r.collected_at))
    && nonnegative(r.usd) && nonnegative(r.requests) && typeof r.fresh === 'boolean' && typeof r.provisional === 'boolean'
    && typeof r.source === 'string' && typeof r.scope === 'string' && record(r.tokens) && Object.values(r.tokens).every(nonnegative)
    && Array.isArray(r.models) && r.models.every(row => record(row) && typeof row.model === 'string'
      && nonnegative(row.usd) && nonnegative(row.requests))
    && (r.gbp === null || record(r.gbp) && nonnegative(r.gbp.estimate) && nonnegative(r.gbp.rate) && r.gbp.rate > 0
      && dateString(r.gbp.rateDate) && typeof r.gbp.source === 'string')
}
