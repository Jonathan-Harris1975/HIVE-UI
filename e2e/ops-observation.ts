import type { Page, Request, Response } from '@playwright/test'

const LANES = {
  '/api/auth/session': 'session',
  '/api/health': 'health',
  '/api/v1/system/llm-spend': 'spend',
  '/api/v1/workflow-graphs/templates': 'templates',
  '/api/v1/system/ops-events': 'alerts',
  '/api/v1/system/lifecycle-reviews': 'reviews',
  '/api/v1/system/lifecycle-reports/current': 'weekly',
  '/api/v1/system/lifecycle-reports/history': 'history',
  '/api/v1/system/repo-health': 'scheduler',
  '/api/v1/db/purge-reset/targets': 'preview-targets',
} as const
type Lane = typeof LANES[keyof typeof LANES]
type Shape = 'not-sampled' | 'verified' | 'unverified'
type Evidence = { lane: Lane; status: number | 'network-failure'; shape: Shape }

export function opsLane(url: string, origin: string, method: string): Lane | null {
  const parsed = new URL(url)
  if (parsed.origin !== origin || method !== 'GET' || !Object.hasOwn(LANES, parsed.pathname)) return null
  return LANES[parsed.pathname as keyof typeof LANES]
}

export function mandatoryShape(lane: Lane, body: unknown): Shape {
  if (lane !== 'session' && lane !== 'health' && lane !== 'templates' && lane !== 'spend') return 'not-sampled'
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'unverified'
  const item = body as Record<string, unknown>
  if (lane === 'session') return item.ok === true && item.authenticated === true ? 'verified' : 'unverified'
  if (lane === 'health') return typeof item.ok === 'boolean' ? 'verified' : 'unverified'
  if (lane === 'spend') {
    const report = item.report as Record<string, unknown> | null
    return item.ok === true && item.available === true && report?.reconciled === true
      && typeof report.usd === 'number' && Number.isFinite(report.usd)
      && Array.isArray(item.comparisons) && Array.isArray(report.models)
      && !!report.tokens && typeof report.tokens === 'object' && !Array.isArray(report.tokens)
      ? 'verified' : 'unverified'
  }
  return item.ok === true && !!item.templates && typeof item.templates === 'object'
    && !Array.isArray(item.templates) ? 'verified' : 'unverified'
}

/** Capture only allowlisted GET route labels, HTTP status and mandatory shape. */
export function observeOpsEvidence(page: Page, origin: string) {
  const rows: Evidence[] = []
  const pending: Promise<void>[] = []
  const maxRows = 40
  let pageErrorCount = 0
  const onResponse = (response: Response) => {
    const lane = opsLane(response.url(), origin, response.request().method())
    if (!lane || rows.length >= maxRows) return
    const row: Evidence = { lane, status: response.status(), shape: 'not-sampled' }
    rows.push(row)
    if (row.status === 200 && ['session', 'health', 'templates', 'spend'].includes(lane)) {
      // No body properties, values, headers, URLs, IDs or error messages
      // are retained. A fixed shape verdict is sufficient to debug the contract.
      pending.push(response.json().then(body => {
        row.shape = mandatoryShape(lane, body)
      }).catch(() => { row.shape = 'unverified' }))
    }
  }
  const onFailure = (request: Request) => {
    const lane = opsLane(request.url(), origin, request.method())
    if (lane && rows.length < maxRows) rows.push({ lane, status: 'network-failure', shape: 'not-sampled' })
  }
  const onPageError = () => { pageErrorCount = Math.min(pageErrorCount + 1, maxRows) }
  page.on('pageerror', onPageError)
  page.on('response', onResponse)
  page.on('requestfailed', onFailure)
  return async () => {
    page.off('pageerror', onPageError)
    page.off('response', onResponse)
    page.off('requestfailed', onFailure)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([Promise.allSettled(pending), new Promise<void>(resolve => { timer = setTimeout(resolve, 2_000) })])
    } finally { clearTimeout(timer) }
    console.info('Operations/spend redacted evidence:', JSON.stringify({ reads: rows, pageErrorCount }))
  }
}
