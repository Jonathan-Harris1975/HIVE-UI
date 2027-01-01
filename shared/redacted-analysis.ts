export const redactedSchema = 'redacted-analysis/v1'
export const redactedMaxTextBytes = 4096
export const redactedMaxJsonBytes = 8192
export const redactedGatewayBase = '/v1/system/redacted-analysis'
export const paidRedactedMode = 'paid_zdr'
export const paidRedactedAvailabilityPath = redactedGatewayBase + '/paid/availability'
export const paidRedactedAnalysePath = redactedGatewayBase + '/paid/analyse'

const encoder = new TextEncoder()
const keyPatterns = [
  /-----BEGIN [A-Z0-9 ]{0,55}PRIVATE KEY(?: BLOCK)?-----/i,
  /(?:^|[^a-z0-9])(?:gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{26,}|sk-[a-z0-9_-]{20,})/i,
  /\bcfut_[A-Za-z0-9_-]{40,}\b/,
  /(?:^|[^a-z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\bxox[baprs]-[a-z0-9-]{18,}/i,
  /\beyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}/i,
  /(?:^|[^a-z0-9])(?:bearer|basic)[ \t]+[a-z0-9_./+=~-]{12,}/i,
]
const literalKeys = [
  'api[_-]?key', 'access[_-]?token', 'auth[_-]?token', 'service[_-]?token', 'client[_-]?secret', 'password',
  'passwd', 'private[_-]?key', 'secret[_-]?key', 'authorization', 'cookie',
].join('|')
const literalPattern = new RegExp(
  '(?:^|[^a-z0-9])(?:' + literalKeys + String.raw`)["']?[ \t]*[:=][ \t]*["']?([a-z0-9_!#$%&*+./=@~-]{8,})`,
  'gi',
)
const placeholder = /^(?:redacted|placeholder|replace[_-]?me|change[_-]?me|example|your[_-](?:api[_-]key|access[_-]token|token|password|secret))$/i

export type RedactedIssue = 'invalid' | 'secret_detected'
export type RedactedReason = RedactedIssue | 'disabled' | 'unverified' | 'quota_exhausted' | 'processor_unavailable'

export function redactedBytes(text: string): number {
  return encoder.encode(text).byteLength
}

function isHiddenCharacter(char: string): boolean {
  const code = char.codePointAt(0)!
  return (code < 32 && code !== 9 && code !== 10 && code !== 13) || (code >= 127 && code <= 159)
    || (code >= 0x200b && code <= 0x200f) || (code >= 0x202a && code <= 0x202e)
    || (code >= 0x2060 && code <= 0x206f) || (code >= 0xd800 && code <= 0xdfff) || code === 0xfeff
}

export function redactedTextIssue(value: unknown): RedactedIssue | null {
  if (typeof value !== 'string' || !value.trim() || redactedBytes(value) > redactedMaxTextBytes) return 'invalid'
  const candidate = value.normalize('NFKC')
  if (redactedBytes(candidate) > redactedMaxTextBytes || [...candidate].some(isHiddenCharacter)) {
    return 'invalid'
  }
  if (keyPatterns.some(pattern => pattern.test(candidate))
    || [...candidate.matchAll(literalPattern)].some(match => !placeholder.test(match[1]!))
    || /[a-z][a-z0-9+.-]{0,18}:\/\/[^/\s:@]{1,256}:[^/\s@]{1,256}@/i.test(candidate)) return 'secret_detected'
  if (/(?:[a-z][a-z0-9+.-]{0,18}:\/\/|\bwww\.|\bmailto:|\bdata:[^,\s]{0,100},)/i.test(candidate)) return 'invalid'
  return null
}

function exactKeys(value: unknown, keys: string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.keys(value).length === keys.length
    && keys.every(key => Object.hasOwn(value, key))
}

export function verifiedRedactedReadiness(value: unknown): boolean {
  return exactKeys(value, ['schema', 'enabled', 'mode', 'reason'])
    && value.schema === redactedSchema && value.enabled === true
    && value.mode === 'redacted_only' && value.reason === 'ready'
}

export function paidRedactedAvailability(value: unknown): boolean {
  return exactKeys(value, ['schema', 'available', 'mode'])
    && value.schema === redactedSchema && value.available === true && value.mode === paidRedactedMode
}

export function redactedInput(value: unknown, paid = false): string | null {
  const fields = paid ? ['schema', 'acknowledged', 'text', 'mode'] : ['schema', 'acknowledged', 'text']
  if (!exactKeys(value, fields) || (paid && value.mode !== paidRedactedMode)
    || value.schema !== redactedSchema || value.acknowledged !== true || typeof value.text !== 'string') return null
  return value.text
}

export function redactedResult(value: unknown): string | null {
  if (!exactKeys(value, ['schema', 'ok', 'result']) || value.schema !== redactedSchema || value.ok !== true
    || typeof value.result !== 'string' || redactedTextIssue(value.result) !== null) return null
  return value.result
}

export function redactedFailure(value: unknown): RedactedReason | null {
  if (!exactKeys(value, ['schema', 'ok', 'reason']) || value.schema !== redactedSchema || value.ok !== false) return null
  switch (value.reason) {
    case 'disabled': case 'unverified': case 'invalid': case 'secret_detected':
    case 'quota_exhausted': case 'processor_unavailable':
      return value.reason
    default:
      return null
  }
}

export const redactedFreeChatPath = '/v1/chat/redacted-free'
export const redactedFreeChatModel = '@cf/openai/gpt-oss-120b'

export function redactedFreeChatInput(value: unknown): string | null {
  if (!exactKeys(value, ['text', 'acknowledged']) || value.acknowledged !== true ||
    typeof value.text !== 'string' || redactedTextIssue(value.text) !== null) return null
  return value.text
}

export function redactedFreeChatEnabled(value: unknown): boolean {
  return exactKeys(value, ['enabled']) && value.enabled === true
}

export function redactedFreeChatReply(value: unknown): string | null {
  if (!exactKeys(value, ['ok', 'reply', 'model']) || value.ok !== true ||
    value.model !== redactedFreeChatModel || typeof value.reply !== 'string' ||
    redactedTextIssue(value.reply) !== null) return null
  return value.reply
}
