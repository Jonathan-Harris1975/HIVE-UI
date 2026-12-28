import {
  paidRedactedAnalysePath, paidRedactedMode, redactedFailure, redactedGatewayBase, redactedInput, redactedMaxJsonBytes, redactedResult, redactedSchema,
  redactedTextIssue, verifiedRedactedReadiness, type RedactedReason,
} from '../../shared/redacted-analysis'

import type { HiveUpstreamFetch } from './hive-sage-ingress'
import { validateBackendBaseUrl } from './upstream'
const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }

function json(payload: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify({ schema: redactedSchema, ...payload }), { status, headers })
}

function failure(reason: RedactedReason, status: number) {
  return json({ ok: false, reason }, status)
}

async function readSmallJson(message: Request | Response, maxBytes: number, signal: AbortSignal, canonical = false): Promise<unknown> {
  const contentLength = message.headers.get('content-length')
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(message.headers.get('content-type') || '')
    || message.headers.has('content-encoding')
    || (contentLength !== null && (!/^\d+$/.test(contentLength) || Number(contentLength) > maxBytes))
    || !message.body) {
    void message.body?.cancel().catch(() => undefined)
    return null
  }
  const reader = message.body.getReader()
  const abort = () => { void reader.cancel().catch(() => undefined) }
  signal.addEventListener('abort', abort, { once: true })
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: canonical })
  let bytes = 0
  let buffer = ''
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      if (signal.aborted) return null
      if (done) {
        const raw = buffer + text.decode()
        const value = JSON.parse(raw) as unknown
        if (canonical && (JSON.stringify(value) !== raw || (contentLength !== null && Number(contentLength) !== bytes))) return null
        return value
      }
      bytes += value.byteLength
      if (bytes > maxBytes) {
        abort()
        return null
      }
      buffer += text.decode(value, { stream: true })
    }
    return null
  } catch {
    abort()
    return null
  } finally {
    signal.removeEventListener('abort', abort)
    reader.releaseLock()
  }
}

async function bounded<T>(ms: number, fallback: T, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const deadline = new Promise<T>(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve(fallback) }, ms)
    })
    return await Promise.race([deadline, task(controller.signal)])
  } catch {
    return fallback
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function hiveTarget(request: Request, backend: string | undefined, adminToken: string | undefined) {
  const base = validateBackendBaseUrl(backend)
  const bearer = adminToken?.trim()
  if (!base || !bearer || base.origin === new URL(request.url).origin) return null
  return { base, bearer }
}

type HiveTarget = NonNullable<ReturnType<typeof hiveTarget>>

async function hiveReadiness(target: HiveTarget, upstreamTimeoutMs: number, fetcher: HiveUpstreamFetch): Promise<boolean> {
  return bounded(upstreamTimeoutMs, false, async signal => {
    // Use only the existing HIVE primary. Never carry browser metadata or follow a redirect.
    const response = await fetcher(new URL(redactedGatewayBase + '/readiness', target.base).href, {
      method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${target.bearer}` },
      redirect: 'manual', signal, cache: 'no-store',
    })
    if (response.status !== 200 || signal.aborted) {
      void response.body?.cancel().catch(() => undefined)
      return false
    }
    return verifiedRedactedReadiness(await readSmallJson(response, 1024, signal))
  })
}

export async function handleRedactedAnalysis(
  request: Request, action: 'readiness' | 'analyse' | 'paid/availability' | 'paid/analyse', enabled: string | undefined,
  backend: string | undefined, adminToken: string | undefined, upstreamTimeoutMs: number, fetcher: HiveUpstreamFetch = fetch,
): Promise<Response> {
  const target = enabled === 'true' ? hiveTarget(request, backend, adminToken) : null
  if (action === 'paid/availability') {
    // Only offers an explicit choice; AIMS still verifies live eligibility per POST.
    return json({ available: target !== null, mode: paidRedactedMode })
  }
  if (action === 'readiness') {
    const ready = target !== null && await hiveReadiness(target, upstreamTimeoutMs, fetcher)
    return json({ enabled: ready, mode: ready ? 'redacted_only' : 'off',
      reason: ready ? 'ready' : target ? 'unverified' : 'disabled' })
  }
  if (!target) return failure('disabled', 503)

  const paid = action === 'paid/analyse'
  const body = await bounded<unknown>(3000, null, signal => readSmallJson(request, redactedMaxJsonBytes, signal, paid))
  const text = redactedInput(body, paid)
  if (text === null) return failure('invalid', 400)
  const issue = redactedTextIssue(text)
  if (issue !== null) return failure(issue, 400)

  if (!paid && !await hiveReadiness(target, upstreamTimeoutMs, fetcher)) return failure('unverified', 503)
  return bounded(upstreamTimeoutMs, failure('processor_unavailable', 503), async signal => {
    // Exactly one analysis request. An uncertain outcome is not retried.
    const path = paid ? paidRedactedAnalysePath : redactedGatewayBase + '/analyse'
    const payload = { schema: redactedSchema, acknowledged: true, text, ...(paid ? { mode: paidRedactedMode } : {}) }
    const response = await fetcher(new URL(path, target.base).href, {
      method: 'POST', redirect: 'manual', signal, cache: 'no-store',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${target.bearer}` },
      body: JSON.stringify(payload),
    })
    if (![200, 400, 429, 503].includes(response.status) || signal.aborted) {
      void response.body?.cancel().catch(() => undefined)
      return failure('processor_unavailable', 503)
    }
    const value = await readSmallJson(response, redactedMaxJsonBytes, signal)
    if (response.status === 200) {
      const result = redactedResult(value)
      return result === null ? failure('processor_unavailable', 503) : json({ ok: true, result })
    }
    const reason = redactedFailure(value)
    if (response.status === 429 && reason === 'quota_exhausted') return failure(reason, 429)
    if (response.status === 400 && (reason === 'invalid' || reason === 'secret_detected')) return failure(reason, 400)
    if (response.status === 503 && (reason === 'disabled' || reason === 'unverified')) return failure(reason, 503)
    return failure('processor_unavailable', 503)
  })
}
