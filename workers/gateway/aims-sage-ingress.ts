/** AIMS traffic belongs to this server-only binding, never HIVE's backend. */
export interface AimsSageIngressEnv {
  AIMS_SAGE_INGRESS_ENABLED?: string
  AIMS_SAGE?: Fetcher
  AIMS_HIVE_UI_SAGE_BINDING_TOKEN?: string
  AIMS_API_BASE_URL?: string
  AIMS_ADMIN_TOKEN?: string
  TEXTBEE_WEBHOOK_SECRET?: string
}

const origin = 'https://aims.sage.binding.internal'
const prefix = '/ingress/aims/hive-ui'
const tokenPattern = /^[A-Za-z0-9_-]{43,128}$/
const growthPaths = new Set(['/audits/brand-social-council/intelligence', '/ops/commercial-intelligence/monthly'])
const growthHeaders = new Set(['accept', 'authorization'])
const otpHeaders = new Set(['accept', 'authorization', 'content-type', 'x-idempotency-key', 'x-request-id'])

export function aimsSageIngress(env: AimsSageIngressEnv) {
  const flag = env.AIMS_SAGE_INGRESS_ENABLED
  // Only explicit false/unset permits the pre-cutover legacy path. A malformed
  // selector, missing binding or wrong credential never restores direct egress.
  const selected = flag !== undefined && flag !== 'false'
  const token = env.AIMS_HIVE_UI_SAGE_BINDING_TOKEN
  const binding = env.AIMS_SAGE
  const configured = flag === 'true' && typeof binding?.fetch === 'function'
    && typeof token === 'string' && tokenPattern.test(token)
    && !Object.entries(env).some(([name, value]) => name !== 'AIMS_HIVE_UI_SAGE_BINDING_TOKEN'
      && /(?:_TOKEN|_KEY|_SECRET|_HMAC)$/.test(name) && typeof value === 'string' && value.trim() === token)
  const fetcher = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    if (!configured || !binding || !token) throw new Error('SAGE AIMS ingress unavailable')
    const target = new URL(input)
    const method = (init.method ?? 'GET').toUpperCase()
    const path = target.pathname
    const growth = method === 'GET' && growthPaths.has(path)
      && /^\?month=20\d{2}-(?:0[1-9]|1[0-2])$/.test(target.search) && !init.body
    const otp = method === 'POST' && path === '/kdp/otp/textbee' && !target.search && !!init.body
    if (target.origin !== origin || target.username || target.password || target.hash || (!growth && !otp)) {
      throw new Error('SAGE AIMS ingress route denied')
    }
    const headers = new Headers()
    new Headers(init.headers).forEach((value, name) => {
      if ((growth ? growthHeaders : otpHeaders).has(name)) headers.set(name, value)
    })
    headers.set('x-sage-aims-hive-ui-binding-token', token)
    const response = await binding.fetch(new Request(origin + prefix + path + target.search,
      { ...init, method, headers, redirect: 'manual' }))
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error('SAGE AIMS ingress redirect denied')
    }
    return response
  }
  return { selected, base: configured ? origin : undefined, fetcher }
}
