/**
 * Transport boundary for a browser container with direct internet disabled.
 * No worker route or container binding is installed by this module.
 * The caller supplies a policy selected from trusted session state, not a
 * browser header, request parameter, or remote page.
 */
export type BrowserOutboundTarget = {
  readonly origin: string
  readonly requestAllowed: (method: string, canonicalUrl: string) => boolean
}

const forbiddenRequestHeaders = [
  'authorization', 'proxy-authorization', 'proxy-connection', 'connection',
  'upgrade', 'forwarded', 'x-forwarded-for', 'x-forwarded-host',
  'x-forwarded-proto', 'cf-access-client-id', 'cf-access-client-secret', 'cf-access-jwt-assertion',
  'x-hive-session', 'x-hive-browser-lease',
]
const redirectCodes = new Set([301, 302, 303, 307, 308])
const deny = () => new Response(null, { status: 403, headers: { 'cache-control': 'no-store' } })

function destination(targets: readonly BrowserOutboundTarget[], url: string, method: string) {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password ||
        parsed.port || parsed.hash || parsed.href !== url) return false
    const rules = targets.filter(target => target.origin === parsed.origin)
    return rules.length === 1 && rules[0].requestAllowed(method, url) === true
  } catch { return false }
}

function redirectedMethod(method: string, status: number) {
  if ((status === 301 || status === 302) && method === 'POST') return 'GET'
  if (status === 303 && method !== 'HEAD') return 'GET'
  return method
}

/** Forwards one allowed request without following redirects server-side. */
export async function forwardBrowserHttps(
  input: Request,
  targets: readonly BrowserOutboundTarget[],
  upstream: (request: Request) => Promise<Response> = fetch,
): Promise<Response> {
  if (input.headers.has('upgrade') || !destination(targets, input.url, input.method)) return deny()
  const headers = new Headers(input.headers)
  // Remove application, edge, and transport credentials. Site cookies and
  // form bodies go only to the explicitly authorised origin/path/method.
  for (const token of (headers.get('connection') ?? '').split(',')) {
    if (/^[!#$%&'*+.\-^_`|~0-9A-Za-z]+$/.test(token.trim())) headers.delete(token.trim())
  }
  for (const name of forbiddenRequestHeaders) headers.delete(name)
  for (const [name] of [...headers]) {
    if (name.startsWith('cf-') || name.startsWith('x-hive-')) headers.delete(name)
  }
  try {
    const response = await upstream(new Request(input, { headers, redirect: 'manual', cache: 'no-store' }))
    if (redirectCodes.has(response.status)) {
      const location = response.headers.get('location')
      if (!location || !destination(targets, new URL(location, input.url).href,
         redirectedMethod(input.method, response.status))) {
        await response.body?.cancel().catch(() => {})
        return deny()
      }
      // Never replay a non-idempotent form body to a different origin.
      if (redirectedMethod(input.method, response.status) === input.method &&
          input.method !== 'GET' && input.method !== 'HEAD' &&
          new URL(location, input.url).origin !== new URL(input.url).origin) {
        await response.body?.cancel().catch(() => {})
        return deny()
      }
    }
    return response
  } catch {
    return new Response(null, { status: 502, headers: { 'cache-control': 'no-store' } })
  }
}
