const utf8 = new TextEncoder()

export const vaultApprovalPath = 'v1/vault-approvals/issue'
export const gatewayToSignerUrl = 'https://vault-approval-signer.internal/v1/issue'
export const evidenceConsumeUrl = 'https://vault-approval-evidence.internal/v1/consume'
export const intentAction = 'approve-exact-ciphertext'
export const proofType = 'hive-vault-approval+jwt'
export const proofMaxSeconds = 90
export const hex32 = /^[a-f0-9]{32}$/
export const hex64 = /^[a-f0-9]{64}$/
export const sessionId = /^[A-Za-z0-9_-]{16,64}$/
export const numericOwner = /^[1-9][0-9]{0,15}$/
export const pinnedWord = /^[a-zA-Z0-9._:-]{1,96}$/

export type JsonRecord = Record<string, unknown>
export type BrowserApprovalIntent = {
  challenge: string
  confirmation: typeof intentAction
  manifest_sha256: string
}

export function record(raw: unknown): JsonRecord | undefined {
  if (!raw || Array.isArray(raw) || typeof raw !== 'object' || Object.getPrototypeOf(raw) !== Object.prototype) return
  return raw as JsonRecord
}

export function exact(raw: JsonRecord, fields: readonly string[]): boolean {
  return Object.keys(raw).length === fields.length && fields.every((key) => Object.hasOwn(raw, key))
}

export function valid(rule: RegExp, value: unknown): value is string {
  return typeof value === 'string' && rule.test(value)
}

export function sec(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function encodeBase64Url(value: Uint8Array): string {
  return btoa(Array.from(value, (byte) => String.fromCharCode(byte)).join(''))
    .replace(/=+$/g, '').replaceAll('+', '-').replaceAll('/', '_')
}

export function decodeBase64Url(value: string, max: number): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length > max) throw new Error('approval unavailable')
  const data = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0))
  if (encodeBase64Url(data) !== value) throw new Error('approval unavailable')
  return data
}

export function nonce(value: unknown): value is string {
  if (!valid(/^[A-Za-z0-9_-]{43}$/, value)) return false
  try { return decodeBase64Url(value, 43).length === 32 } catch { return false }
}

export function canonical(value: JsonRecord): string {
  return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)))
}

export function validOrigin(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const parsed = new URL(value)
    const dns = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/
    return parsed.protocol === 'https:' && parsed.origin === value && !parsed.port && dns.test(parsed.hostname)
  } catch { return false }
}

export function browserIntent(raw: unknown): BrowserApprovalIntent | undefined {
  const data = record(raw)
  if (!data || !exact(data, ['challenge', 'confirmation', 'manifest_sha256']) || !nonce(data.challenge)
    || data.confirmation !== intentAction || !valid(hex64, data.manifest_sha256)) return
  return { challenge: data.challenge, confirmation: intentAction, manifest_sha256: data.manifest_sha256 }
}

export async function boundedJson(message: Request | Response, max: number, requireCanonical = true): Promise<unknown> {
  const type = message.headers.get('content-type')
  if (!type || !/^application\/json(?:; charset=utf-8)?$/i.test(type)
    || message.headers.has('content-encoding') || message.headers.has('transfer-encoding')) throw new Error('approval unavailable')
  const declared = message.headers.get('content-length')
  if (declared !== null && (!/^[1-9][0-9]{0,5}$/.test(declared) || Number(declared) > max)) throw new Error('approval unavailable')
  const reader = message.body?.getReader()
  if (!reader) throw new Error('approval unavailable')
  const output = new Uint8Array(max)
  let size = 0
  let complete = false
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('approval unavailable')), 4000) })
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), timeout])
      if (done) break
      if (size + value.length > max) throw new Error('approval unavailable')
      output.set(value, size)
      size += value.length
    }
    complete = true
  } finally {
    clearTimeout(timer)
    if (!complete) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  if (!size || (declared !== null && Number(declared) !== size)) throw new Error('approval unavailable')
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(output.subarray(0, size))
  const parsed: unknown = JSON.parse(text)
  const parsedRecord = record(parsed)
  if (requireCanonical && (!parsedRecord || canonical(parsedRecord) !== text)) throw new Error('approval unavailable')
  return parsed
}

export function jsonResult(status: number, data: JsonRecord): Response {
  const body = canonical(data)
  return new Response(body, {
    status,
    headers: {
      'cache-control': 'no-store, max-age=0',
      'content-length': String(utf8.encode(body).length),
      'content-type': 'application/json',
      'cross-origin-resource-policy': 'same-origin',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    },
  })
}

export type ApprovalBinding = { fetch(request: Request): Promise<Response> }
