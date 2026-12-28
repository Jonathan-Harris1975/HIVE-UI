import { restrictedCapabilityPath, restrictedOffReason } from '../../shared/restricted-workspace'
import type { HiveUpstreamFetch } from './hive-sage-ingress'
import { validateBackendBaseUrl } from './upstream'

const maxBytes = 2048
const timeoutMs = 4000

export async function readRestrictedStatus(backend: string | undefined, bearer: string | undefined, request: Request, fetcher: HiveUpstreamFetch = fetch) {
  const base = validateBackendBaseUrl(backend)
  if (!base || base.origin === new URL(request.url).origin || !bearer?.trim()) {
    return 'policy_unavailable'
  }
  try {
    const response = await fetcher(new URL(restrictedCapabilityPath, base), {
      method: 'GET',
      headers: { accept: 'application/json', authorization: `Bearer ${bearer.trim()}` },
      // Workers before the redirect-error compatibility flag reject 'error'
      // before sending the request. Manual never follows; only HTTP 200 is accepted below.
      redirect: 'manual',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]),
    })
    if (response.status !== 200 || !response.headers.get('content-type')?.includes('application/json')
      || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
      await response.body?.cancel().catch(() => undefined)
      return 'policy_unavailable'
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let bytes = 0
    let body = ''
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) return restrictedOffReason(JSON.parse(body + decoder.decode()))
        bytes += value.byteLength
        if (bytes > maxBytes) {
          void reader.cancel().catch(() => undefined)
          return 'policy_unavailable'
        }
        body += decoder.decode(value, { stream: true })
      }
    } finally {
      reader.releaseLock()
    }
  } catch {
    // Never surface upstream response details, metadata, headers or errors.
    return 'policy_unavailable'
  }
}
