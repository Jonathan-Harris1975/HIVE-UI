import type {
  ChatRequestPayload,
  FileChatResponse,
  FileSourceSelection,
  StreamEvent,
} from '../types/api'

const API_PREFIX = '/api'

export class ApiError extends Error {
  status: number
  payload: unknown
  requestId: string | null
  code: string | null

  constructor(
    message: string,
    status: number,
    payload: unknown,
    requestId: string | null = null,
    code: string | null = null,
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.payload = payload
    this.requestId = requestId
    this.code = code
  }
}

export interface UiSessionResponse {
  ok: boolean
  authenticated: boolean
  expires_at?: string
  idle_expires_at?: string
  idle_timeout_seconds?: number
  hive_state?: string
  hive_release?: string
}

function requestHeaders(headers?: HeadersInit): Headers {
  return new Headers(headers)
}

function isSessionInvalid(response: Response): boolean {
  return response.headers.get('x-hive-auth-state') === 'session-invalid'
}

async function parseResponsePayload(response: Response): Promise<unknown> {
  const contentType = response.headers.get('content-type') ?? ''
  try {
    return contentType.includes('application/json') ? await response.json() : await response.text()
  } catch {
    return null
  }
}

function detailText(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value
  if (!value || typeof value !== 'object') return null

  const record = value as Record<string, unknown>
  for (const key of ['error', 'reason', 'message', 'detail']) {
    const nested = detailText(record[key])
    if (nested) return nested
  }
  try {
    return JSON.stringify(value)
  } catch {
    return null
  }
}

function responseCode(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object' || !('code' in payload)) return null
  const code = (payload as { code?: unknown }).code
  return typeof code === 'string' && code.trim() ? code.trim() : null
}

function responseDetail(response: Response, payload: unknown): string {
  if (typeof payload === 'object' && payload && 'detail' in payload) {
    const detail = detailText((payload as { detail: unknown }).detail)
    if (detail) return detail
  }
  const fallback = detailText(payload)
  return fallback ?? `Request failed with status ${response.status}`
}

async function sameOriginFetch(path: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(`${API_PREFIX}${path}`, {
      ...init,
      headers: requestHeaders(init.headers),
      cache: 'no-store',
      credentials: 'same-origin',
    })
  } catch (caught) {
    const message = navigator.onLine ? 'The HIVE service could not be reached.' : 'The browser is offline.'
    throw new ApiError(message, 0, caught, null, navigator.onLine ? 'network_unreachable' : 'browser_offline')
  }
}

async function authFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await sameOriginFetch(path, init)
  const payload = await parseResponsePayload(response)
  if (!response.ok) {
    throw new ApiError(
      responseDetail(response, payload),
      response.status,
      payload,
      response.headers.get('x-request-id'),
      responseCode(payload),
    )
  }
  return payload as T
}

export async function loginUi(accessKey: string): Promise<UiSessionResponse> {
  const deadline = Date.now() + 150_000
  const attempt = crypto.randomUUID()
  let mode: 'start' | 'poll' = 'start'
  while (Date.now() < deadline) {
    let response: Response
    try {
      response = await sameOriginFetch('/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hive-login-wake': mode, 'x-hive-login-attempt': attempt },
        body: JSON.stringify({ access_key: accessKey }),
        signal: AbortSignal.timeout(Math.max(1, Math.min(12_000, deadline - Date.now()))),
      })
    } catch (error) {
      // Once submitted, never automatically replay the mutating start even if
      // its response was lost. Poll only the same attempt's application readiness.
      if (!(error instanceof ApiError) || error.code !== 'network_unreachable') throw error
      mode = 'poll'
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      await new Promise<void>(resolve => setTimeout(resolve, Math.min(2_000, remaining)))
      continue
    }
    const payload = await parseResponsePayload(response)
    // A verified pending receipt only authorises a read-only readiness poll.
    if (response.status === 202 && responseCode(payload) === 'hive_waking') {
      mode = 'poll'
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      await new Promise<void>(resolve => setTimeout(resolve, Math.min(2_000, remaining)))
      continue
    }
    if (!response.ok) {
      throw new ApiError(responseDetail(response, payload), response.status, payload,
        response.headers.get('x-request-id'), responseCode(payload))
    }
    const session = payload as UiSessionResponse | null
    if (response.status === 200 && session?.ok === true && session.authenticated === true) return session
    throw new ApiError('HIVE returned an unexpected sign-in response.', response.status, payload)
  }
  throw new ApiError('HIVE is taking longer than expected to start. Please try again shortly.', 503, null, null, 'hive_wake_timeout')
}

export function getUiSession(): Promise<UiSessionResponse> {
  return authFetch<UiSessionResponse>('/auth/session')
}

export function recordUiActivity(): Promise<UiSessionResponse> {
  return authFetch<UiSessionResponse>('/auth/activity', { method: 'POST' })
}

export function logoutUi(): Promise<UiSessionResponse> {
  return authFetch<UiSessionResponse>('/auth/logout', { method: 'POST' })
}

export interface ApiResponseWithMetadata<T> {
  data: T
  requestId: string | null
  contentType: string | null
}

export async function apiFetchWithMetadata<T>(path: string, init: RequestInit = {}): Promise<ApiResponseWithMetadata<T>> {
  const headers = requestHeaders(init.headers)
  if (init.body && !(init.body instanceof FormData) && !headers.has('content-type')) {
    headers.set('content-type', 'application/json')
  }

  const response = await sameOriginFetch(path, { ...init, headers })
  const payload = await parseResponsePayload(response)

  if (!response.ok) {
    if (isSessionInvalid(response)) {
      window.dispatchEvent(new CustomEvent('hive:unauthorised'))
    }
    throw new ApiError(
      responseDetail(response, payload),
      response.status,
      payload,
      response.headers.get('x-request-id'),
      responseCode(payload),
    )
  }
  return {
    data: payload as T,
    requestId: response.headers.get('x-request-id'),
    contentType: response.headers.get('content-type'),
  }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  return (await apiFetchWithMetadata<T>(path, init)).data
}

interface StreamHandlers {
  onEvent: (event: StreamEvent) => void
}

function parseFrame(frame: string): StreamEvent | null {
  let eventName = 'message'
  const dataLines: string[] = []

  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith('event:')) eventName = line.slice(6).trim()
    if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
  }
  if (!dataLines.length) return null

  const raw = dataLines.join('\n')
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    return { event: eventName, ...parsed }
  } catch {
    return { event: eventName, message: raw }
  }
}

export async function streamChat(
  payload: ChatRequestPayload,
  handlers: StreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  let response: Response
  try {
    response = await fetch(`${API_PREFIX}/v1/chat/stream`, {
      method: 'POST',
      headers: requestHeaders({ 'content-type': 'application/json', accept: 'text/event-stream' }),
      body: JSON.stringify(payload),
      signal,
      cache: 'no-store',
      credentials: 'same-origin',
    })
  } catch (caught) {
    if (caught instanceof DOMException && caught.name === 'AbortError') throw caught
    const message = navigator.onLine ? 'The HIVE chat stream could not be reached.' : 'The browser is offline.'
    throw new ApiError(message, 0, caught, null, navigator.onLine ? 'network_unreachable' : 'browser_offline')
  }

  if (!response.ok || !response.body) {
    const payload = await parseResponsePayload(response)
    const detail = response.ok
      ? 'The HIVE chat stream did not return a readable response.'
      : responseDetail(response, payload)
    if (isSessionInvalid(response)) {
      window.dispatchEvent(new CustomEvent('hive:unauthorised'))
    }
    throw new ApiError(
      detail,
      response.status,
      payload,
      response.headers.get('x-request-id'),
      responseCode(payload) ?? (response.ok ? 'stream_unavailable' : null),
    )
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  while (true) {
    const { done, value } = await reader.read()
    buffer += decoder.decode(value, { stream: !done })
    const frames = buffer.split(/\r?\n\r?\n/)
    buffer = frames.pop() ?? ''
    for (const frame of frames) {
      const event = parseFrame(frame)
      if (event) handlers.onEvent(event)
    }
    if (done) break
  }

  if (buffer.trim()) {
    const event = parseFrame(buffer)
    if (event) handlers.onEvent(event)
  }
}

export function chatWithFiles(
  files: FileSourceSelection[],
  payload: ChatRequestPayload & { workflow_preset?: string | null },
  signal?: AbortSignal,
): Promise<FileChatResponse> {
  const cleanFiles = files
    .filter((file) => file.object_key && file.lane)
    .map((file) => ({ lane: file.lane, object_key: file.object_key, name: file.name ?? undefined }))
  const singleUploadsFile = cleanFiles.length === 1 && cleanFiles[0]?.lane === 'uploads'

  return apiFetch<FileChatResponse>('/v1/chat/with-file', {
    method: 'POST',
    signal,
    body: JSON.stringify({
      files: cleanFiles,
      message: payload.message,
      mode: payload.mode === 'auto' ? 'file_analysis' : payload.mode,
      model: payload.model,
      conversation_id: payload.conversation_id,
      history: payload.history ?? [],
      workflow_preset: payload.workflow_preset ?? null,
      include_source_evidence: true,
      use_chunks: singleUploadsFile,
      use_vectorize: singleUploadsFile,
      vectorize_fallback_sql: true,
      auto_chunk: singleUploadsFile,
    }),
  })
}

export function chatWithFile(
  lane: string,
  objectKey: string,
  payload: ChatRequestPayload & { workflow_preset?: string | null },
  signal?: AbortSignal,
): Promise<FileChatResponse> {
  return chatWithFiles([{ lane, object_key: objectKey }], payload, signal)
}
