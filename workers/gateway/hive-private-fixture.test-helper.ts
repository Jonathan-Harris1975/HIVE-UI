import { vi } from 'vitest'

/** Local test bridge only; no real network fetch. Calls are recorded with the binding's actual request. */
export const fixturePrivateIngress = {
  HIVE_SAGE_INGRESS_ENABLED: 'true',
  HIVE_SAGE_INGRESS_TOKEN: 'z'.repeat(43),
  HIVE_SAGE_WAKE_TOKEN: 'w'.repeat(43),
  HIVE_SAGE_INGRESS: {
    async fetch(request: Request) {
      if (new URL(request.url).pathname === '/_sage/wake') return Response.json({ ok: true, state: 'starting' }, { status: 202 })
      if (!vi.isMockFunction(globalThis.fetch)) throw new Error('No fixture mock installed')
      return globalThis.fetch(request.url, {
        method: request.method, redirect: request.redirect, cache: request.cache,
        headers: request.headers, signal: request.signal,
        body: request.body ? await request.text() : undefined,
      })
    },
  } as unknown as Fetcher,
}
