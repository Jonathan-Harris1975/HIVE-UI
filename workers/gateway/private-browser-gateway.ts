import { redactedTextIssue } from '../../shared/redacted-analysis'
import type { SessionPayload } from './security'

export const privateBrowserRoot = '/api/v1/browser-workspace'
const operatorOrigin = 'https://hive.jonathan-harris.online'
const brokerOrigin = 'https://browser-workspace.internal'
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10]
const maxFrameBytes = 1536 * 1024
const encoder = new TextEncoder()

type Broker = { fetch(request: Request): Promise<Response> }
export interface PrivateBrowserGatewayEnv {
  HIVE_PRIVATE_BROWSER_ENABLED?: string
  HIVE_PRIVATE_BROWSER_SINGLE_OWNER_ACCESS_KEY?: string
  HIVE_PRIVATE_BROWSER_PUBLIC_HTTPS?: string
  HIVE_PRIVATE_BROWSER_AGENT?: string
  HIVE_PRIVATE_BROWSER_BROKER?: Broker
}

type Operation = 'status' | 'open' | 'frame' | 'input' | 'navigate' | 'resize' | 'excerpt' | 'draft-field' | 'draft-fill' | 'close'
  | 'agent-start' | 'agent-observe' | 'agent-follow' | 'agent-stop' | 'agent-search' | 'agent-expand' | 'agent-review-click' | 'agent-approve-click' | 'agent-resume-reviewed' | 'agent-review-fill'
const methods = {
  status: 'GET', open: 'POST', frame: 'GET', input: 'POST', navigate: 'POST', resize: 'POST', excerpt: 'POST',
  'draft-field': 'POST', 'draft-fill': 'POST', close: 'POST', 'agent-start': 'POST', 'agent-observe': 'POST',
  'agent-follow': 'POST', 'agent-stop': 'POST', 'agent-search': 'POST', 'agent-expand': 'POST', 'agent-review-click': 'POST', 'agent-approve-click': 'POST',
  'agent-resume-reviewed': 'POST', 'agent-review-fill': 'POST',
} as const

function securityHeaders(type: string): HeadersInit {
  return {
    'content-type': type,
    'cache-control': 'no-store, max-age=0, no-transform',
    'cross-origin-resource-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
  }
}

function json(payload: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(payload), { status, headers: securityHeaders('application/json; charset=utf-8') })
}

function failure(code: string, status: number): Response {
  return json({ ok: false, code }, status)
}

function parseOperation(request: Request): Operation | null {
  const url = new URL(request.url)
  if (url.origin !== operatorOrigin || url.search || url.hash || !url.pathname.startsWith(privateBrowserRoot + '/')) return null
  const op = url.pathname.slice(privateBrowserRoot.length + 1)
  return Object.hasOwn(methods, op) ? op as Operation : null
}

function browserOriginValid(request: Request, method: 'GET' | 'POST'): boolean {
  const origin = request.headers.get('origin')
  const site = request.headers.get('sec-fetch-site')
  const mode = request.headers.get('sec-fetch-mode')
  return (!site || site === 'same-origin') && mode !== 'navigate'
    && (method === 'POST' ? origin === operatorOrigin : origin === null || origin === operatorOrigin)
}

function accessKeyOperator(session: SessionPayload | null): session is SessionPayload {
  return session?.browser_fixture_operator === true && /^[A-Za-z0-9_-]{16,64}$/.test(session.sid)
}

async function ownerHandle(session: SessionPayload, signingSecret: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(signingSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const digest = await crypto.subtle.sign('HMAC', key, encoder.encode('hive-browser-workspace/v1\0' + session.sid))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function bounded(body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!body) return new Uint8Array(0)
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes || chunks.length >= 2048) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  const output = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength }
  return output
}

function plain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function exact(obj: Record<string, unknown>, names: string[]): boolean {
  return Object.keys(obj).length === names.length && names.every(name => Object.hasOwn(obj, name))
}

function integer(value: unknown, min: number, max: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

function validInput(value: unknown): value is Record<string, unknown> {
  if (!plain(value)) return false
  switch (value.kind) {
    case 'click':
      return exact(value, ['kind','x','y']) && integer(value.x, 0, 1023) && integer(value.y, 0, 767)
    case 'scroll':
      return exact(value, ['kind','x','y','dy']) && integer(value.x, 0, 1023) && integer(value.y, 0, 767) && integer(value.dy, -1200, 1200)
    case 'key':
      return exact(value, ['kind','key']) && typeof value.key === 'string'
        && ['Enter','Backspace','Delete','Tab','Escape','ArrowLeft','ArrowRight','ArrowDown','ArrowUp','Home','End'].includes(value.key)
    case 'text':
      return exact(value, ['kind','text']) && typeof value.text === 'string'
        && value.text.length > 0 && encoder.encode(value.text).length <= 256 && Array.from(value.text).every(char => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127)
    default:
      return false
  }
}

async function postPayload(request: Request, op: Operation, publicHttps: boolean): Promise<Record<string, unknown> | null> {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return null
  const bytes = await bounded(request.body, 1024)
  if (!bytes?.length) return null
  const value: unknown = JSON.parse(new TextDecoder('utf-8',{ fatal: true }).decode(bytes))
  if (op === 'agent-observe' || op === 'agent-stop' || op === 'agent-resume-reviewed') return publicHttps && plain(value) && exact(value,[]) ? value : null
  if (op === 'agent-follow') return publicHttps && plain(value) && exact(value,['ticket','id']) &&
    typeof value.ticket === 'string' && /^[a-f0-9]{48}$/.test(value.ticket) && typeof value.id === 'string' && /^(?:[1-9]|1[0-2])$/.test(value.id) ? value : null
  if (op === 'agent-expand' || op === 'agent-review-click') return publicHttps && plain(value) && exact(value,['ticket','id']) &&
    typeof value.ticket === 'string' && /^[a-f0-9]{48}$/.test(value.ticket) && typeof value.id === 'string' && /^c[1-6]$/.test(value.id) ? value : null
  if (op === 'agent-review-fill') return publicHttps && plain(value) && exact(value,['ticket','id','text']) &&
    typeof value.ticket === 'string' && /^[a-f0-9]{48}$/.test(value.ticket) && typeof value.id === 'string' && /^c[1-6]$/.test(value.id) &&
    typeof value.text === 'string' && encoder.encode(value.text).length <= 600 && !redactedTextIssue(value.text) &&
    [...value.text].every(char => char.charCodeAt(0)>=32 && char.charCodeAt(0)!==127) ? value : null
  if (op === 'agent-approve-click') return publicHttps && plain(value) && exact(value,['ticket']) &&
    typeof value.ticket === 'string' && /^[a-f0-9]{48}$/.test(value.ticket) ? value : null
  if (op === 'agent-search') return publicHttps && plain(value) && exact(value,['ticket','query']) &&
    typeof value.ticket === 'string' && /^[a-f0-9]{48}$/.test(value.ticket) && typeof value.query === 'string' &&
    encoder.encode(value.query).length <= 160 && !redactedTextIssue(value.query) && !value.query.includes("@") &&
      [...value.query].every(char => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127) ? value : null
  if (op === 'draft-field') return publicHttps && plain(value) && exact(value,[]) ? value : null
  if (op === 'draft-fill') {
    if (!publicHttps || !plain(value) || !exact(value,['text','ticket']) || typeof value.ticket !== 'string'
      || !/^[a-f0-9]{48}$/.test(value.ticket) || typeof value.text !== 'string'
      || encoder.encode(value.text).length > 600 || redactedTextIssue(value.text)) return null
    return value
  }
  if (op === 'excerpt') {
    if (!publicHttps || !plain(value) || !exact(value,['x','y'])) return null
    return integer(value.x,0,1023) && integer(value.y,0,767) ? value : null
  }
  if (op === 'resize') {
    if (!publicHttps || !plain(value) || !exact(value,['width','height'])) return null
    return integer(value.width,280,1024) && integer(value.height,220,768) ? value : null
  }
  if (op === 'navigate' || op === 'agent-start') {
    if (!plain(value) || !exact(value,['url']) || typeof value.url !== 'string' ||
        encoder.encode(value.url).length > 512 || value.url.includes('\\') ||
        Array.from(value.url).some(char => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127)) return null
    const url = new URL(value.url)
    if (url.protocol !== 'https:' || url.port || url.username || url.password || encoder.encode(url.href).length > 512) return null
    if (op === 'agent-start' && (!publicHttps || url.search || url.hash)) return null
    if (publicHttps) {
      if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(url.hostname)
        || /(?:^|\.)(?:arpa|localhost|local|localdomain|internal|test|invalid|onion|example|home|corp|lan)$/.test(url.hostname)) return null
    } else if (url.origin !== 'https://github.com') return null
    return { url: url.href }
  }
  return op === 'input' ? validInput(value) ? value : null : plain(value) && exact(value, []) ? value : null
}

function brokerRequest(op: Operation | 'revoke', handle: string, exp: number, payload?: Record<string, unknown>): Request {
  const headers = new Headers({ 'x-hive-workspace-owner': handle, 'x-hive-workspace-expires': String(exp) })
  if (payload) headers.set('content-type','application/json')
  const timeout = op === 'open' ? 43000 : ['navigate','agent-start','agent-follow','agent-search'].includes(op) ? 14000 : op === 'resize' ? 12000
    : op === 'frame' ? 9000 : ['excerpt','draft-field','draft-fill','agent-observe','agent-stop','agent-expand',
      'agent-review-click','agent-approve-click','agent-resume-reviewed','agent-review-fill'].includes(op) ? 13500 : 3500
  return new Request(brokerOrigin + '/' + op, {
    method: op === 'revoke' ? 'POST' : methods[op], headers, body: payload ? JSON.stringify(payload) : undefined,
    redirect: 'manual', signal: AbortSignal.timeout(timeout),
  })
}

export async function privateBrowserGateway(request: Request, env: PrivateBrowserGatewayEnv, session: SessionPayload | null, sessionSecret: string): Promise<Response> {
  const op = parseOperation(request)
  if (!op) return failure('browser_workspace_not_found',404)
  if (request.method !== methods[op]) return failure('browser_workspace_method_denied',405)
  if (!browserOriginValid(request, methods[op])) return failure('browser_workspace_cross_origin_denied',403)
  if (!session || sessionSecret.length < 24) return failure('browser_workspace_sign_in_required',401)
  if (!accessKeyOperator(session) || (!session.hive_owner && env.HIVE_PRIVATE_BROWSER_SINGLE_OWNER_ACCESS_KEY !== 'true')) {
    return failure('browser_workspace_owner_only',403)
  }

  const broker = env.HIVE_PRIVATE_BROWSER_ENABLED === 'true' ? env.HIVE_PRIVATE_BROWSER_BROKER : undefined
  if (!broker) return op === 'status' ? json({ available: false }, 200) : failure('browser_workspace_off',503)
  if (op.startsWith('agent-') && (env.HIVE_PRIVATE_BROWSER_AGENT !== 'true' || env.HIVE_PRIVATE_BROWSER_PUBLIC_HTTPS !== 'true')) return failure('browser_agent_off',503)
  let body: Record<string, unknown> | undefined
  if (methods[op] === 'POST') {
    try {
      const payload = await postPayload(request, op, env.HIVE_PRIVATE_BROWSER_PUBLIC_HTTPS === 'true')
      if (payload === null) return failure('browser_workspace_invalid_input',400)
      body = payload
    } catch { return failure('browser_workspace_invalid_input',400) }
  }
  try {
    const reply = await broker.fetch(brokerRequest(op, await ownerHandle(session, sessionSecret), Math.min(session.exp, session.idle_exp), body))
    if (op === 'frame' && reply.status === 200 && reply.headers.get('content-type') === 'image/png') {
      const bytes = await bounded(reply.body, maxFrameBytes)
      if (!bytes || !pngSignature.every((byte, i) => bytes[i] === byte)) return failure('browser_workspace_frame_invalid',502)
      return new Response(bytes, { headers: securityHeaders('image/png') })
    }
    if (op === 'agent-observe' && reply.status === 200 && reply.headers.get('content-type') === 'application/json') {
      const data = await bounded(reply.body, 8192)
      if (!data) return failure('browser_agent_observation_invalid',502)
      const value: unknown = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data))
      if (!plain(value) || !exact(value,['ticket','source','text','links','controls','search','remaining','reviewed']) ||
        typeof value.ticket !== 'string' || !/^[a-f0-9]{48}$/.test(value.ticket) ||
        typeof value.source !== 'string' || encoder.encode(value.source).length > 512 ||
        typeof value.text !== 'string' || redactedTextIssue(value.text) || typeof value.reviewed !== 'boolean' ||
        !integer(value.remaining,0,5) || !Array.isArray(value.links) || value.links.length > 12 || !Array.isArray(value.controls) || value.controls.length > 6 || typeof value.search !== 'boolean')
        return failure('browser_agent_observation_rejected',400)
      const source = new URL(value.source)
      const allowedSearch = !source.search || (Array.from(source.searchParams).length === 1
        && ['q','query','search','keywords','keyword','term','searchTerm'].includes(Array.from(source.searchParams.keys())[0] ?? '')
        && /\/search(?:[/-]|$)/i.test(source.pathname))
      if (source.protocol !== 'https:' || source.username || source.password || source.port || source.hash || !allowedSearch)
        return failure('browser_agent_observation_rejected',400)
      // A page can contain sensitive material even in a fresh session. Fail
      // closed for apparent identifiers, secrets and non-public text.
      const sensitive = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?:\b(?:confidential|internal use only|private key|access token|verification code|password)\b)/i
      if (sensitive.test(value.text)) return failure('browser_agent_observation_rejected',400)
      const ids = new Set<string>()
      const links = []
      for (const link of value.links) {
        if (!plain(link) || !exact(link,['id','label']) || typeof link.id !== 'string' ||
          !/^(?:[1-9]|1[0-2])$/.test(link.id) || ids.has(link.id) || typeof link.label !== 'string' ||
          encoder.encode(link.label).length > 260 || redactedTextIssue(link.label) || sensitive.test(link.label))
          return failure('browser_agent_observation_rejected',400)
        ids.add(link.id); links.push({id:link.id,label:link.label})
      }
      const controls = []
      for (const control of value.controls) {
        if (!plain(control) || !exact(control,['id','kind','label']) || typeof control.id !== 'string' ||
          !/^c[1-6]$/.test(control.id) || ids.has(control.id) || !['expand','click','fill'].includes(String(control.kind)) ||
          typeof control.label !== 'string' || encoder.encode(control.label).length > 260 || redactedTextIssue(control.label) || sensitive.test(control.label))
          return failure('browser_agent_observation_rejected',400)
        ids.add(control.id); controls.push({id:control.id,kind:control.kind,label:control.label})
      }
      return json({ticket:value.ticket,source:source.href,text:value.text,links,controls,search:value.search,remaining:value.remaining,reviewed:value.reviewed},200)
    }
    if (['agent-review-click','agent-review-fill'].includes(op) && reply.status === 200 && reply.headers.get('content-type') === 'application/json') {
      const bytes = await bounded(reply.body,2048)
      if (!bytes) return failure('browser_agent_review_invalid',502)
      const v: unknown = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
      if (!plain(v) || !exact(v,op==='agent-review-fill'?['ticket','source','label','text']:['ticket','source','label']) || typeof v.ticket !== 'string' || !/^[a-f0-9]{48}$/.test(v.ticket) ||
        typeof v.source !== 'string' || encoder.encode(v.source).length > 512 || typeof v.label !== 'string' ||
        encoder.encode(v.label).length > 260 || redactedTextIssue(v.label)) return failure('browser_agent_review_rejected',400)
      const u = new URL(v.source)
      if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash) return failure('browser_agent_review_rejected',400)
      if (op==='agent-review-fill' && (typeof v.text !== 'string' || v.text!==body?.text || redactedTextIssue(v.text)))
        return failure('browser_agent_review_rejected',400)
      return json({ticket:v.ticket,source:u.origin+u.pathname,label:v.label,...(op==='agent-review-fill'?{text:v.text}:{})},200)
    }
    if (op === 'draft-field' && reply.status === 200 && reply.headers.get('content-type') === 'application/json') {
      const data = await bounded(reply.body, 512)
      if (!data) return failure('browser_field_unavailable', 502)
      const v: unknown = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data))
      if (!plain(v) || !exact(v,['origin','label','ticket']) || typeof v.ticket !== 'string' || !/^[a-f0-9]{48}$/.test(v.ticket)
        || typeof v.origin !== 'string' || !/^https:\/\/[A-Za-z0-9.-]{1,253}$/.test(v.origin)
        || typeof v.label !== 'string' || encoder.encode(v.label).length > 320) return failure('browser_field_rejected',400)
      return json({origin:v.origin,label:v.label,ticket:v.ticket},200)
    }
    if (op === 'excerpt' && reply.status === 200 && reply.headers.get('content-type') === 'application/json') {
      const data = await bounded(reply.body, 4096)
      if (!data) return failure('browser_excerpt_unavailable', 502)
      const v: unknown = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data))
      if (!plain(v) || !exact(v,['text']) || typeof v.text !== 'string' || encoder.encode(v.text).length > 1800
        || redactedTextIssue(v.text) !== null) return failure('browser_excerpt_rejected', 400)
      return json({ text: v.text },200)
    }
    const relayFailure = reply.headers.get('x-hive-browser-relay-failure')
    await reply.body?.cancel()
    if (op === 'navigate' && reply.status === 502) {
      if (relayFailure === 'relay-http-404') return failure('browser_workspace_relay_expired',503)
      if (relayFailure === 'relay-io-error' || /^relay-http-5\d{2}$/.test(relayFailure ?? '')) {
        return failure('browser_workspace_relay_unavailable',503)
      }
    }
    if (reply.status === 400) return failure('browser_workspace_invalid_input',400)
    if (reply.status === 409) return failure('browser_workspace_busy',409)
    if (reply.status === 404) return failure('browser_workspace_closed',404)
    if (op !== 'frame' && reply.status === 204) {
      if (op !== 'status') return json({ ok: true },200)
      const publicHttps = env.HIVE_PRIVATE_BROWSER_PUBLIC_HTTPS === 'true'
        && reply.headers.get('x-hive-browser-scope') === 'public-https'
      const viewport = publicHttps && reply.headers.get('x-hive-browser-viewport') === 'dynamic-v1'
      const excerpt = publicHttps && reply.headers.get('x-hive-browser-excerpt') === 'review-v1'
      const actions = publicHttps && reply.headers.get('x-hive-browser-actions') === 'approve-v1'
      const agent = publicHttps && env.HIVE_PRIVATE_BROWSER_AGENT === 'true' && reply.headers.get('x-hive-browser-agent') === 'public-task-v1'
      return json({ available: true, public_https: publicHttps, ...(agent ? { public_task_agent:true } : {}), ...(viewport ? { dynamic_viewport: true } : {}),
        ...(actions ? { approved_actions:true } : {}),
        ...(excerpt ? { excerpt_review:true } : {}) },200)
    }
    return failure('browser_workspace_unavailable',503)
  } catch { return failure('browser_workspace_unavailable',503) }
}

// A logout can end a bound session even after the UI flag is turned off.
export async function releasePrivateBrowser(env: PrivateBrowserGatewayEnv, session: SessionPayload | null, sessionSecret: string): Promise<'not-configured' | 'closed' | 'unconfirmed'> {
  if (!accessKeyOperator(session) || !env.HIVE_PRIVATE_BROWSER_BROKER || sessionSecret.length < 24) return 'not-configured'
  try {
    const result = await env.HIVE_PRIVATE_BROWSER_BROKER.fetch(brokerRequest('revoke', await ownerHandle(session, sessionSecret), session.exp, {}))
    await result.body?.cancel()
    return result.status === 204 || result.status === 404 ? 'closed' : 'unconfirmed'
  } catch { return 'unconfirmed' }
}
