/** Route-less service binding; never fetch the synthetic hostname on the Internet. */
export interface HiveSageIngressEnv {
  HIVE_SAGE_INGRESS_ENABLED?: string
  HIVE_SAGE_INGRESS?: Fetcher
  HIVE_SAGE_INGRESS_TOKEN?: string
  HIVE_SAGE_WAKE_TOKEN?: string
  HIVE_SAGE_WAKE_ENABLED?: string
  HIVE_ADMIN_TOKEN?: string
  HIVE_API_BASE_URL?: string
  HIVE_API_FALLBACK_URLS?: string
}
export type HiveUpstreamFetch = (input: string | URL, init?: RequestInit) => Promise<Response>
const origin = 'https://hive.sage.internal'
const tokenPattern = /^[A-Za-z0-9_-]{43,128}$/
const wakeHeadersAllowed = new Set(["accept", "x-request-id"])
const headersAllowed = new Set([
  'accept', 'authorization', 'cache-control', 'content-type', 'content-encoding',
  'if-match', 'if-none-match', 'if-modified-since', 'if-unmodified-since',
  'range', 'if-range', 'idempotency-key', 'x-request-id', 'x-hive-ui-version',
  'x-hive-github-owner-token',
])

export function hiveIngress(env: HiveSageIngressEnv) {
  const selected = env.HIVE_SAGE_INGRESS_ENABLED !== undefined && env.HIVE_SAGE_INGRESS_ENABLED !== ''
    && env.HIVE_SAGE_INGRESS_ENABLED !== 'false'
  const token = env.HIVE_SAGE_INGRESS_TOKEN
  const binding = env.HIVE_SAGE_INGRESS
  if (!selected) return {
    selected, base: env.HIVE_API_BASE_URL, fallbacks: env.HIVE_API_FALLBACK_URLS,
    fetcher: ((input, init) => fetch(input, init)) as HiveUpstreamFetch,
  }
  const configured = env.HIVE_SAGE_INGRESS_ENABLED === 'true' && !!binding
    && typeof token === 'string' && tokenPattern.test(token)
  const fetcher: HiveUpstreamFetch = async (input, init = {}) => {
    if (!configured || !binding || !token) throw new Error('SAGE HIVE ingress unavailable')
    const target = new URL(input)
    const method = (init.method ?? 'GET').toUpperCase()
    const path = target.pathname
    if (target.origin !== origin || target.username || target.password || target.hash
      || path.length > 1025 || /\\|\.\.|\/\/|%2f|%5c|%2e/i.test(path)
      || !['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(method)
      || !(['/health', '/livez', '/readyz'].includes(path) || path.startsWith('/v1/')
        || (path === '/_sage/wake' && method === 'POST' && !target.search && !init.body))) {
      throw new Error('SAGE HIVE ingress route denied')
    }
    const wake = path === '/_sage/wake'
    const wakeToken = env.HIVE_SAGE_WAKE_TOKEN
    if (wake && (typeof wakeToken !== 'string' || !tokenPattern.test(wakeToken) || wakeToken === token
      || wakeToken === env.HIVE_ADMIN_TOKEN?.trim())) throw new Error('SAGE HIVE wake unavailable')
    const headers = new Headers()
    new Headers(init.headers).forEach((value, name) => {
      if ((wake ? wakeHeadersAllowed : headersAllowed).has(name) && (name !== 'x-hive-github-owner-token'
        || (path === '/v1/github-approvals/decision' && method === 'POST'))) headers.set(name, value)
    })
    if (wake) headers.set('authorization', `Bearer ${wakeToken}`)
    headers.set('x-sage-hive-ingress-token', token)
    const response = await binding.fetch(new Request(target, { ...init, method, headers, redirect: 'manual' }))
    // Preserve streaming responses, but never allow a redirect to leave the binding.
    if (response.status >= 300 && response.status < 400 && response.status !== 304) {
      await response.body?.cancel()
      throw new Error('SAGE HIVE ingress redirect denied')
    }
    return response
  }
  return { selected, base: configured ? origin : undefined, fallbacks: undefined, fetcher }
}

/** Independently staged wake-only route; never changes the configured application transport. */
export function hiveWakeIngress(env: HiveSageIngressEnv): HiveUpstreamFetch | undefined {
  const selected = env.HIVE_SAGE_WAKE_ENABLED === 'true'
    || (env.HIVE_SAGE_WAKE_ENABLED === undefined && env.HIVE_SAGE_INGRESS_ENABLED === 'true')
  const ingressToken = env.HIVE_SAGE_INGRESS_TOKEN
  const wakeToken = env.HIVE_SAGE_WAKE_TOKEN
  if (!selected || !env.HIVE_SAGE_INGRESS || !ingressToken || !tokenPattern.test(ingressToken)
    || !wakeToken || !tokenPattern.test(wakeToken) || wakeToken === ingressToken
    || wakeToken === env.HIVE_ADMIN_TOKEN?.trim()) return undefined
  const privateIngress = hiveIngress({ ...env, HIVE_SAGE_INGRESS_ENABLED: 'true' })
  return (input, init) => {
    if (String(input) !== origin + '/_sage/wake' || init?.method !== 'POST' || init.body) {
      throw new Error('SAGE HIVE wake route denied')
    }
    return privateIngress.fetcher(input, init)
  }
}
