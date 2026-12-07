import { GOVERNED_REPOSITORIES } from './repositories'

const REPOSITORY_REPORT_PATH = '/v1/system/lifecycle-reports/repository-html'
const REPOSITORY_REPORT_NAMES = new Set(
  GOVERNED_REPOSITORIES.map((name) => name === 'Website' ? 'jonathan-harris-website' : name),
)
const MIN_REPORT_YEAR = 2000
const MAX_REPORT_YEAR = 9999

function isoPeriodNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isInteger(value) ? value : null
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return null
  const parsed = Number(value.trim())
  return Number.isInteger(parsed) ? parsed : null
}

function reportPeriodQuery(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const report = value as Record<string, unknown>
  const period = report.period
  if (!period || typeof period !== 'object' || Array.isArray(period)) return null

  const periodRecord = period as Record<string, unknown>
  const year = isoPeriodNumber(periodRecord.iso_year)
  const week = isoPeriodNumber(periodRecord.iso_week)
  if (year === null || week === null || year < MIN_REPORT_YEAR || year > MAX_REPORT_YEAR || week < 1 || week > 53) {
    return null
  }

  return `year=${year}&week=${week}`
}

/** Build the HIVE report route only from a valid ISO year/week pair. */
export function weeklyReportHtmlHref(report: unknown): string | null {
  const period = reportPeriodQuery(report)
  return period ? `/v1/system/lifecycle-reports/html?${period}` : null
}

/** Validate the persisted link against its row and period; never navigate to its raw URL. */
export function weeklyRepositoryReportHtmlHref(report: unknown, row: Record<string, unknown>): string | null {
  const period = reportPeriodQuery(report)
  const repository = row.repository
  const href = row.report_url
  if (!period || typeof repository !== 'string' || !REPOSITORY_REPORT_NAMES.has(repository) || typeof href !== 'string') return null
  const path = href.startsWith('/api/') ? href.slice(4) : href
  if (!path.startsWith(`${REPOSITORY_REPORT_PATH}?`) || path.includes('#')) return null
  const params = new URLSearchParams(path.slice(REPOSITORY_REPORT_PATH.length + 1))
  const expected = new URLSearchParams(period)
  expected.set('repository', repository)
  const entries = Array.from(params)
  if (entries.length !== 3 || entries.some(([key, value]) => expected.get(key) !== value)
    || Array.from(expected.keys()).some((key) => params.getAll(key).length !== 1)) return null
  return `${REPOSITORY_REPORT_PATH}?${expected}`
}

/** Only flat report summaries identify a paired overview document. */
export function weeklyHistoryHtmlHref(row: Record<string, unknown>): string | null {
  const query = reportPeriodQuery(row)
  if (!query) return null
  const params = new URLSearchParams(query)
  const key = `reports/weekly/${params.get('year')}-W${params.get('week')?.padStart(2, '0')}.html`
  return row.html_r2_key === key ? weeklyReportHtmlHref(row) : null
}

/** Unknown or legacy values are not proof. Keep each result attached to its own evidence dimension. */
export function weeklyEvidenceLabel(row: Record<string, unknown>, dimension: 'deployment' | 'required_checks' | 'coverage'): string {
  const summary = row.evidence_summary
  const value = summary && typeof summary === 'object' && !Array.isArray(summary)
    ? (summary as Record<string, unknown>)[dimension]
    : null
  switch (value) {
    case 'verified': return dimension === 'deployment' ? 'Verified at observation' : 'Not verified'
    case 'pass': return dimension === 'deployment' ? 'Not verified' : 'Passed'
    case 'fail': return 'Failed'
    case 'running': return 'Pending'
    case 'not_applicable': return 'Not applicable'
    default: return 'Not verified'
  }
}
