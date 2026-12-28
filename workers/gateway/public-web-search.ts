import { publicSearchProvider, publicSearchAvailable, publicSearchInput, publicSearchResults, webSearchMaxBody, webSearchPath } from '../../shared/public-web-search'
import type { HiveUpstreamFetch } from './hive-sage-ingress'
import { validateBackendBaseUrl } from './upstream'

async function readBoundedJson(message: Request | Response, max: number, signal: AbortSignal): Promise<unknown> {
  const length = message.headers.get('content-length')
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(message.headers.get('content-type') ?? '')
    || message.headers.has('content-encoding') || !message.body
    || (length !== null && (!/^\d+$/.test(length) || Number(length) > max))) {
    void message.body?.cancel().catch(() => undefined)
    return null
  }
  const reader = message.body.getReader()
  const stop = () => { void reader.cancel().catch(() => undefined) }
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  signal.addEventListener('abort', stop, { once: true })
  let count = 0
  let text = ''
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      if (signal.aborted) return null
      if (done) {
        if (length !== null && count !== Number(length)) return null
        const raw = text + decoder.decode()
        const parsed: unknown = JSON.parse(raw)
        // Browser serialisation is fixed; duplicate keys and ambiguous forms are not accepted.
        return message instanceof Request && JSON.stringify(parsed) !== raw ? null : parsed
      }
      count += value.byteLength
      if (count > max) { stop(); return null }
      text += decoder.decode(value, { stream: true })
    }
    return null
  } catch {
    stop()
    return null
  } finally {
    signal.removeEventListener('abort', stop)
    reader.releaseLock()
  }
}

export async function handlePublicWebSearch(
  request: Request, status: boolean, enabled: string | undefined,
  backend: string | undefined, adminToken: string | undefined, fetcher: HiveUpstreamFetch = fetch,
): Promise<Response> {
  const base = enabled === 'true' ? validateBackendBaseUrl(backend) : null
  const token = adminToken?.trim()
  const json = (body: unknown, httpStatus = 200) => Response.json(body, {
    status: httpStatus, headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  })
  if (!base || !token || base.origin === new URL(request.url).origin) {
    return status ? json({ available: false }) : json({ ok: false, code: 'web_search_off' }, 503)
  }
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)])
  const query = status ? null : publicSearchInput(await readBoundedJson(request, webSearchMaxBody, signal))
  if (signal.aborted) return status ? json({ available: false }) : json({ ok: false, code: 'web_search_unverified' }, 502)
  if (!status && !query) return json({ ok: false, code: 'web_search_query_invalid' }, 400)
  try {
    const upstream = await fetcher(new URL(webSearchPath + (status ? '/status' : ''), base).href, {
      method: status ? 'GET' : 'POST',
      signal, redirect: 'manual', cache: 'no-store',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(status ? {} : { 'Content-Type': 'application/json' }) },
      ...(status ? {} : { body: JSON.stringify({ query }) }),
    })
    if (upstream.status !== 200) {
      void upstream.body?.cancel().catch(() => undefined)
      if (status) return json({ available: false })
      if (upstream.status === 400 || upstream.status === 422) return json({ ok: false, code: 'web_search_query_invalid' }, 400)
      if (upstream.status === 429) return json({ ok: false, code: 'web_search_limit' }, 429)
      if ([403, 404, 503].includes(upstream.status)) return json({ ok: false, code: 'web_search_off' }, 503)
      return json({ ok: false, code: 'web_search_unverified' }, 502)
    }
    const body = await readBoundedJson(upstream, status ? 1024 : 32768, signal)
    if (status) return json({ available: publicSearchAvailable(body) })
    const results = publicSearchResults(body)
    if (!results) return json({ ok: false, code: 'web_search_unverified' }, 502)
    return json({ provider: publicSearchProvider, results })
  } catch {
    return status ? json({ available: false }) : json({ ok: false, code: 'web_search_unverified' }, 502)
  }
}
