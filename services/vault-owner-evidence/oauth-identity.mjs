const AUTH = 'https://github.com/login/oauth/authorize'
const TOKEN = 'https://github.com/login/oauth/access_token'
const API = 'https://api.github.com'
const SESSION = /^[A-Za-z0-9_-]{16,64}$/
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/
const REF = /^[0-9a-f]{32}$/
const ID = /^[A-Za-z0-9_]{8,128}$/
const SECRET = /^[A-Za-z0-9_-]{24,256}$/
const OAUTH = /^gho_[A-Za-z0-9]{24,250}$/
const CODE = /^[A-Za-z0-9]{12,256}$/
const NUM = /^[1-9][0-9]{0,19}$/
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/
const enc = new TextEncoder()
function demand(p) { if (!p) throw Error('vault identity denied') }
function has(v,r) { return typeof v === 'string' && r.test(v) }
function ascii(bytes) { return String.fromCharCode(...bytes) }
function b64(bytes) { return btoa(ascii(bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '') }
function random() { return b64(crypto.getRandomValues(new Uint8Array(32))) }
function randRef() { return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('') }
function object(v) { return v && Object.getPrototypeOf(v) === Object.prototype }
function userId(id, expected) { return Number.isSafeInteger(id) && id > 0 && String(id) === expected }

async function checkedJson(response) {
  const max = 24_576
  demand(response.status === 200 && /^application\/json(?:;[^\r\n]*)?$/i.test(response.headers.get('content-type') ?? ''))
  const declared = response.headers.get('content-length')
  demand(!declared || (/^\d{1,6}$/.test(declared) && Number(declared) <= max))
  const reader = response.body?.getReader()
  demand(reader)
  const bytes = new Uint8Array(max)
  let used = 0, complete = false, timer
  try {
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('vault identity denied')), 3000) })
    for (;;) {
      const chunk = await Promise.race([reader.read(), timeout])
      if (chunk.done) break
      demand(used + chunk.value.byteLength <= max)
      bytes.set(chunk.value, used)
      used += chunk.value.byteLength
    }
    complete = true
  } finally {
    clearTimeout(timer)
    if (!complete) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  const value = JSON.parse(new TextDecoder('utf-8',{ fatal:true,ignoreBOM:true }).decode(bytes.subarray(0, used)))
  demand(object(value))
  return value
}
const apiHeaders = { accept:'application/vnd.github+json', 'accept-encoding':'identity',
  'x-github-api-version':'2022-11-28','user-agent':'HIVE-Vault-Identity' }

// Dedicated OAuth corroboration only, never authorization. No request
// handler, redirects or public routes are exported here. Caller supplies an
// existing independently-verified server context, never browser headers.
// OAuth stateStore is a private durable one-use lifecycle. tokenStore is a
// separately bounded private short-TTL secret holder, NOT the evidence DO.
export class GithubVaultIdentity {
  constructor({ config, stateStore, tokenStore, clock = () => Math.floor(Date.now() / 1000), fetcher = fetch }) {
    demand(config?.enabled === true && has(config.owner,NUM) && has(config.clientId,ID) && has(config.clientSecret,SECRET))
    const o = new URL(config.origin)
    demand(o.protocol === 'https:' && o.origin === config.origin && !o.port &&
      /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(o.hostname))
    demand(config.redirect === o.origin + '/vault-identity/callback' && stateStore?.atomic && tokenStore?.stage && tokenStore?.take)
    Object.assign(this,{ config,stateStore,tokenStore,clock,fetcher })
  }
  session(context) {
    demand(object(context) && context.origin === this.config.origin && has(context.session_id,SESSION) &&
      context.owner === this.config.owner)
    return context.session_id
  }
  async start(context) {
    const session = this.session(context)
    const state = random()
    const verifier = random()
    const challenge = b64(new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(verifier))))
    await this.stateStore.atomic((row) => {
      const started = this.clock()
      demand(!row || row.expires <= started)
      return { next:{ state,verifier,session,started,expires:started + 240 },result:null }
    })
    const url = new URL(AUTH)
    url.search = new URLSearchParams({ client_id:this.config.clientId,redirect_uri:this.config.redirect,
      scope:'read:user',state,code_challenge:challenge,code_challenge_method:'S256' }).toString()
    return url.href
  }
  async complete({ context, state, code }) {
    const session = this.session(context)
    demand(has(state,CHALLENGE) && has(code,CODE))
    const grant = await this.stateStore.atomic((row) => {
      const now = this.clock()
      demand(row?.state === state && row.session === session && row.started <= now && now < row.expires)
      return { next:{ expires:row.expires },result:{ verifier:row.verifier,expires:row.expires } }
    })
    const t = await checkedJson(await this.fetcher(TOKEN,{
      method:'POST',redirect:'error',headers:{ accept:'application/json', 'accept-encoding':'identity',
        'content-type':'application/x-www-form-urlencoded','user-agent':'HIVE-Vault-Identity' },
      body:new URLSearchParams({ client_id:this.config.clientId,client_secret:this.config.clientSecret,
        code,code_verifier:grant.verifier,redirect_uri:this.config.redirect }),signal:AbortSignal.timeout(3500),
    }))
    demand(has(t.access_token,OAUTH) && t.token_type === 'bearer' && (t.scope === '' || t.scope === 'read:user'))
    const token = t.access_token
    const [user,checked] = await Promise.all([
      this.fetcher(API + '/user',{ method:'GET',redirect:'error',
        headers:{ ...apiHeaders, authorization:'Bearer ' + token },signal:AbortSignal.timeout(3500) }).then(checkedJson),
      this.fetcher(API + '/applications/' + this.config.clientId + '/token',{ method:'POST',redirect:'error',
        headers:{ ...apiHeaders, 'content-type':'application/json',
          authorization:'Basic ' + btoa(this.config.clientId + ':' + this.config.clientSecret) },
        body:JSON.stringify({ access_token:token }),signal:AbortSignal.timeout(3500) }).then(checkedJson),
    ])
    const now = this.clock()
    const issued = has(checked.created_at,UTC) ? Math.floor(Date.parse(checked.created_at) / 1000) : NaN
    demand(now < grant.expires && userId(user.id,this.config.owner) && userId(checked.user?.id,this.config.owner) &&
      checked.app?.client_id === this.config.clientId && Number.isFinite(issued) && issued <= now && now - issued <= 30 &&
      Array.isArray(checked.scopes) && checked.scopes.every((s) => s === 'read:user'))
    const identity_ref = randRef()
    const descriptor = { identity_ref,identity_at:now,owner_id:this.config.owner,session_id:session }
    // The refresh token (if any) is never kept or used. Holder must wrap the
    // short-lived value with an issuer-only secret and atomically delete on take.
    demand(await this.tokenStore.stage(descriptor,token,now + 90) === true)
    return { status:'identity-corroborated-only',identity_ref,identity_at:now,owner_id:this.config.owner }
  }
  async resolveExport(descriptor) {
    demand(object(descriptor) && Object.keys(descriptor).length === 4 && has(descriptor.identity_ref,REF) &&
      has(descriptor.session_id,SESSION) && descriptor.owner_id === this.config.owner &&
      Number.isSafeInteger(descriptor.identity_at))
    const now = this.clock()
    demand(descriptor.identity_at <= now && now < descriptor.identity_at + 90)
    const token = await this.tokenStore.take(descriptor,now)
    demand(has(token,OAUTH))
    return { status:'verified-purpose-bound',identity_ref:descriptor.identity_ref,
      identity_at:descriptor.identity_at,owner_id:descriptor.owner_id,approval_oauth_token:token }
  }
}
