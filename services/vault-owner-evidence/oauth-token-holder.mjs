const REF = /^[a-f0-9]{32}$/
const SESSION = /^[A-Za-z0-9_-]{16,64}$/
const OWNER = /^[1-9][0-9]{0,19}$/
const TOKEN = /^gho_[A-Za-z0-9]{24,250}$/
const enc = new TextEncoder()
const dec = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function fits(value, re) { return typeof value === 'string' && re.test(value) }
function descriptor(value) {
  if (!value || Object.keys(value).sort().join() !== 'identity_at,identity_ref,owner_id,session_id' ||
    !fits(value.identity_ref, REF) || !fits(value.session_id, SESSION) || !fits(value.owner_id, OWNER) ||
    !Number.isSafeInteger(value.identity_at) || value.identity_at <= 0) throw Error('identity denied')
  return JSON.stringify([value.identity_ref, value.owner_id, value.session_id, value.identity_at])
}

// One issuer-only slot. Storage contains neither plaintext bearer nor user
// profile; the exact context and expiry are authenticated by Web Crypto.
// Durable adapter owns an alarm guarantee; synchronous purge remains part
// of stage/take. Key is supplied by a dedicated secret, never source or DO.
export class OAuthTokenHolder {
  constructor({ enabled, key, database, clock = () => Math.floor(Date.now() / 1000) }) {
    if (enabled !== true || key?.type !== 'secret' || key.extractable !== false || key.algorithm?.name !== 'AES-GCM' ||
      key.algorithm.length !== 256 || !key.usages.includes('encrypt') || !key.usages.includes('decrypt') ||
      typeof database?.atomic !== 'function') throw Error('identity denied')
    Object.assign(this, { key, database, clock })
  }
  async stage(d, token, expires) {
    const exact = descriptor(d)
    const at = this.clock()
    if (!fits(token, TOKEN) || expires !== d.identity_at + 90 || d.identity_at > at || at >= expires) return false
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const aad = enc.encode(JSON.stringify([exact, expires]))
    const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, this.key, enc.encode(token))
    return this.database.atomic((row) => {
      const now = this.clock()
      if ((row && now < row.expires) || now < at || now >= expires) return { next: row, result: false }
      return { next: { iv, sealed, exact, expires }, result: true }
    })
  }
  async take(d, callerTime) {
    const exact = descriptor(d)
    const claimed = await this.database.atomic((row) => {
      const now = this.clock()
      if (!row || row.expires <= now) return { next: undefined, result: null }
      if (callerTime > now || now - callerTime > 5 || !row.sealed || row.exact !== exact ||
        row.expires !== d.identity_at + 90 || d.identity_at > now) return { next: row, result: null }
      return { next: { expires: row.expires }, result: row }
    })
    if (!claimed) return
    const aad = enc.encode(JSON.stringify([exact, claimed.expires]))
    const token = dec.decode(await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: claimed.iv, additionalData: aad, tagLength: 128,
    }, this.key, claimed.sealed))
    if (this.clock() < claimed.expires && fits(token, TOKEN)) return token
  }
  async cancelUnscheduled(d) {
    const exact = descriptor(d)
    return this.database.atomic((row) => ({
      next: row?.exact === exact ? { expires: row.expires } : row,
      result: null,
    }))
  }
  async purgeExpired() {
    return this.database.atomic((row) => ({
      next: row && this.clock() < row.expires ? row : undefined,
      result: null,
    }))
  }
}
