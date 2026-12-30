import type { APIRequestContext, APIResponse } from '@playwright/test'
import { randomUUID } from 'node:crypto'

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/** Mirror the UI wake contract without replaying an uncertain power mutation. */
export async function deployedLogin(
  request: Pick<APIRequestContext, 'post'>,
  origin: string,
  accessKey: string,
  wait: (ms: number) => Promise<void> = pause,
  now: () => number = Date.now,
): Promise<void> {
  const deadline = now() + 150_000
  const attempt = randomUUID()
  let mode: 'start' | 'poll' = 'start'
  while (now() < deadline) {
    let response: APIResponse | undefined
    try {
      response = await request.post('/api/auth/login', {
        headers: { origin, 'x-hive-login-wake': mode, 'x-hive-login-attempt': attempt },
        data: { access_key: accessKey },
        timeout: Math.max(1, Math.min(12_000, deadline - now())),
        maxRedirects: 0,
        maxRetries: 0,
      })
    } catch {
      // Lost start/poll response is ambiguous; observe the original attempt only.
    }
    if (response) {
      const status = response.status()
      const payload = await response.json().catch(() => null)
      await response.dispose()
      if (status === 200 && payload?.ok === true && payload?.authenticated === true) return
      if (status !== 202 || payload?.code !== 'hive_waking') {
        // Never echo private response bodies, credentials or request headers.
        throw new Error('Deployed HIVE login returned HTTP ' + status + ' without verified readiness.')
      }
    }
    mode = 'poll'
    const remaining = deadline - now()
    if (remaining > 0) await wait(Math.min(2_000, remaining))
  }
  throw new Error('Deployed HIVE login did not establish a session within the 150-second wake window.')
}
