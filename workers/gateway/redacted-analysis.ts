import {
  redactedFailure, redactedInput, redactedMaxJsonBytes, redactedResult, redactedSchema,
  redactedTextIssue, verifiedRedactedReadiness, type RedactedReason,
} from '../../shared/redacted-analysis'

const privateBase = 'https://redacted-analysis.internal/v1/redacted'
const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
const lookupTimeoutMs = 2500
const workTimeoutMs = 18_000

function json(payload: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify({ schema: redactedSchema, ...payload }), { status, headers })
}

function failure(reason: RedactedReason, status: number) {
  return json({ ok: false, reason }, status)
}

async function readSmallJson(message: Request | Response, maxBytes: number, signal: AbortSignal): Promise<unknown> {
  if (!/^application\/json(?:\s*;|$)/i.test(message.headers.get('content-type') || '')
    || Number(message.headers.get('content-length')) > maxBytes || !message.body) {
    void message.body?.cancel().catch(() => undefined)
    return null
  }
  const reader = message.body.getReader()
  const abort = () => { void reader.cancel().catch(() => undefined) }
  signal.addEventListener('abort', abort, { once: true })
  const text = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let buffer = ''
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      if (signal.aborted) return null
      if (done) return JSON.parse(buffer + text.decode()) as unknown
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

async function bindingReady(binding: Fetcher): Promise<boolean> {
  return bounded(lookupTimeoutMs, false, async signal => {
    // Only a fixed private Worker service binding. No browser cookies, headers or fallback.
    const response = await binding.fetch(privateBase + '/readiness', {
      method: 'GET', headers: { Accept: 'application/json' }, redirect: 'manual',
    })
    if (response.status !== 200 || signal.aborted) {
      void response.body?.cancel().catch(() => undefined)
      return false
    }
    return verifiedRedactedReadiness(await readSmallJson(response, 1024, signal))
  })
}

export async function handleRedactedAnalysis(
  request: Request, action: 'readiness' | 'analyse', enabled: string | undefined, binding: Fetcher | undefined,
): Promise<Response> {
  const configured = enabled === 'true' && binding !== undefined
  if (action === 'readiness') {
    const ready = configured && await bindingReady(binding)
    return json({ enabled: ready, mode: ready ? 'redacted_only' : 'off',
      reason: ready ? 'ready' : configured ? 'unverified' : 'disabled' })
  }
  if (!configured) return failure('disabled', 503)

  const body = await bounded<unknown>(3000, null, signal => readSmallJson(request, redactedMaxJsonBytes, signal))
  const text = redactedInput(body)
  if (text === null) return failure('invalid', 400)
  const issue = redactedTextIssue(text)
  if (issue !== null) return failure(issue, 400)

  if (!await bindingReady(binding)) return failure('unverified', 503)
  return bounded(workTimeoutMs, failure('processor_unavailable', 503), async signal => {
    // Exactly one analysis request. An uncertain outcome is not retried.
    const response = await binding.fetch(privateBase + '/analyse', {
      method: 'POST', redirect: 'manual',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ schema: redactedSchema, acknowledged: true, text }),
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
