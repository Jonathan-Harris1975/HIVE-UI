import { projectBrandReport, projectCommercialReport, type GrowthKind } from '../../shared/growth-intelligence'
import { validateBackendBaseUrl } from './upstream'

const endpoints: Record<GrowthKind, string> = {
  brand: '/audits/brand-social-council/intelligence',
  commercial: '/ops/commercial-intelligence/monthly',
}

const MAX_REPORT_BYTES = 128 * 1024
const REPORT_TIMEOUT_MS = 8_000

async function readAggregate(response: Response) {
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json') || !response.body) return null
  if (Number(response.headers.get('content-length')) > MAX_REPORT_BYTES) return null
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let body = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return JSON.parse(body + decoder.decode()) as unknown
      bytes += value.byteLength
      if (bytes > MAX_REPORT_BYTES) {
        void reader.cancel().catch(() => undefined)
        return null
      }
      body += decoder.decode(value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
}

export async function readGrowthIntelligence(
  kind: GrowthKind, month: string, backend: string | undefined, token: string | undefined, requestOrigin: string,
) {
  const base = validateBackendBaseUrl(backend?.trim())
  if (!base || base.origin === requestOrigin || !token?.trim()) return null
  const url = new URL(endpoints[kind], base)
  url.searchParams.set('month', month)
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { accept: 'application/json', authorization: `Bearer ${token.trim()}` },
      redirect: 'error',
      signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
    })
    const payload = await readAggregate(response)
    return kind === 'brand' ? projectBrandReport(payload, month) : projectCommercialReport(payload, month)
  } catch {
    return null
  }
}
