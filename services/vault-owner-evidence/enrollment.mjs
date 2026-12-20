import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server'

const enc = new TextEncoder()
const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const SESSION = /^[A-Za-z0-9_-]{16,64}$/
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/
const JTI = /^[a-f0-9]{32}$/
const FINGERPRINT = /^[a-f0-9]{64}$/
const B64 = /^[A-Za-z0-9_-]+$/
const NUM = /^[1-9][0-9]{0,19}$/
const INSTANCE = /^[a-z0-9-]{1,63}$/

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}'
  }
  return JSON.stringify(value)
}
function requireExact(value, keys) {
  demand(value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).sort().join(',') === [...keys].sort().join(','))
}
function demand(condition) { if (!condition) throw Error('enrollment denied') }
function opt(value, re) { return typeof value === 'string' && re.test(value) }
function b64(bytes) { return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '') }
function raw(value) {
  demand(opt(value, B64) && value.length <= 8192)
  const decoded = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
  demand(b64(decoded) === value)
  return decoded
}
function originOf(input) {
  const url = new URL(input)
  demand(url.protocol === 'https:' && url.origin === input && !url.port && !url.username &&
    !url.password && /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(url.hostname))
  return url
}
function validatePolicy(policy) {
  demand(policy?.enabled === true && opt(policy.owner, NUM) && opt(policy.instance, INSTANCE))
  demand(originOf(policy.origin).hostname === policy.rpId)
  return policy
}
function bound(value, policy) {
  requireExact(value, ['session_id', 'origin', 'owner'])
  demand(opt(value.session_id, SESSION) && value.origin === policy.origin && value.owner === policy.owner)
}
function clientData(response, type, origin) {
  demand(response && typeof response === 'object' && opt(response.id, B64) && response.id.length <= 1400 &&
    response.rawId === response.id && response.type === 'public-key')
  const client = JSON.parse(text.decode(raw(response.response?.clientDataJSON)))
  demand(client && client.type === type && client.origin === origin &&
    client.crossOrigin !== true && !Object.hasOwn(client, 'topOrigin'))
  return client
}
function scope(row, status, session, now) {
  demand(row?.status === status && row.session === session && row.started <= now && now < row.expires)
}
function hex(bytes) { return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('') }

// Private candidate creation only. A deployment must expose stage exclusively
// to a separately authenticated intake entrypoint, not to browser redirects.
// The store atomically claims one active, bounded candidate transaction. No
// authority in this module can activate a profile or issue an export.
export class VaultEnrollment {
  constructor({ policy, store, clock = () => Math.floor(Date.now() / 1000),
    makeRegistration = generateRegistrationOptions, checkRegistration = verifyRegistrationResponse,
    makeAssertion = generateAuthenticationOptions, checkAssertion = verifyAuthenticationResponse }) {
    this.policy = validatePolicy(policy)
    demand(store && typeof store.atomic === 'function')
    Object.assign(this, { store, clock, makeRegistration, checkRegistration, makeAssertion, checkAssertion })
  }
  async stage(context) {
    bound(context, this.policy)
    const id = hex(crypto.getRandomValues(new Uint8Array(16)))
    return this.store.atomic((row) => {
      const at = this.clock()
      // Staging cannot replace a still-live candidate.
      demand(!row || row.expires <= at)
      return { next: { id, status: 'staged', session: context.session_id, started: at, expires: at + 240 }, result: id }
    })
  }
  async begin({ id, context }) {
    bound(context, this.policy)
    demand(opt(id, JTI))
    const userID = crypto.getRandomValues(new Uint8Array(32))
    const options = await this.makeRegistration({
      rpName: 'HIVE vault export', rpID: this.policy.rpId, userName: 'Vault owner', userID,
      attestationType: 'none', supportedAlgorithmIDs: [-7, -257],
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' }, timeout: 90_000,
    })
    demand(opt(options.challenge, CHALLENGE) && options.user?.id === b64(userID) &&
      options.rp.id === this.policy.rpId && options.authenticatorSelection?.userVerification === 'required')
    return this.store.atomic((row) => {
      const at = this.clock()
      scope(row, 'staged', context.session_id, at)
      demand(row.id === id)
      return { next: { ...row, status: 'registration', expires: Math.min(at + 90, row.expires),
        challenge: options.challenge, user_handle: b64(userID) }, result: options }
    })
  }
  async register({ id, context, response }) {
    bound(context, this.policy)
    demand(opt(id, JTI))
    const client = clientData(response, 'webauthn.create', this.policy.origin)
    const leased = await this.store.atomic((row) => {
      scope(row, 'registration', context.session_id, this.clock())
      demand(row.id === id && row.challenge === client.challenge)
      return { next: { id, status: 'verifying-registration', expires: row.expires }, result: row }
    })
    const result = await this.checkRegistration({ response, expectedChallenge: leased.challenge, expectedOrigin: this.policy.origin,
      expectedRPID: this.policy.rpId, requireUserPresence: true, requireUserVerification: true, supportedAlgorithmIDs: [-7, -257] })
    const cred = result.registrationInfo?.credential
    demand(result.verified === true && cred?.id === response.id && cred.publicKey instanceof Uint8Array &&
      cred.publicKey.length > 0 && cred.publicKey.length <= 2048 && Number.isSafeInteger(cred.counter) && cred.counter >= 0)
    // A 'none' attestation alone is not proof of possession. Demand a
    // second, fresh UV-required assertion against the exact candidate key.
    const options = await this.makeAssertion({ rpID: this.policy.rpId, timeout: 60_000, userVerification: 'required',
      allowCredentials: [{ id: cred.id }] })
    demand(opt(options.challenge, CHALLENGE) && options.challenge !== leased.challenge &&
      options.rpId === this.policy.rpId && options.userVerification === 'required')
    return this.store.atomic((row) => {
      const at = this.clock()
      demand(row?.id === id && row.status === 'verifying-registration' && leased.started <= at && at < row.expires)
      return { next: { ...leased, status: 'proof', challenge: options.challenge,
        key: b64(cred.publicKey), counter: cred.counter, credential_id: cred.id,
        expires: Math.min(at + 60, leased.expires) }, result: options }
    })
  }
  async confirmCandidate({ id, context, response }) {
    bound(context, this.policy)
    demand(opt(id, JTI))
    const client = clientData(response, 'webauthn.get', this.policy.origin)
    const leased = await this.store.atomic((row) => {
      scope(row, 'proof', context.session_id, this.clock())
      demand(row.id === id && row.challenge === client.challenge && row.credential_id === response.id &&
        row.user_handle === response.response.userHandle)
      return { next: { id, status: 'verifying-proof', expires: row.expires }, result: row }
    })
    const checked = await this.checkAssertion({ response, expectedChallenge: leased.challenge, expectedOrigin: this.policy.origin,
      expectedRPID: this.policy.rpId, requireUserVerification: true, credential: {
        id: leased.credential_id, publicKey: raw(leased.key), counter: leased.counter,
      } })
    const counter = checked.authenticationInfo?.newCounter
    demand(checked.verified === true && Number.isSafeInteger(counter) && counter >= 0 &&
      (counter > leased.counter || (counter === 0 && leased.counter === 0)))
    const candidate = { origin: this.policy.origin, rp_id: this.policy.rpId, instance: this.policy.instance,
      owner: this.policy.owner, id: leased.credential_id, public_key: leased.key, user_handle: leased.user_handle, counter }
    const fingerprint = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(canonical(candidate)))))
    // Proposal only: the browser is shown just the fingerprint. An exact
    // out-of-band admin read is possible through a separate named private
    // binding, but there is no API to install, rotate or activate a key.
    return this.store.atomic((row) => {
      const now = this.clock()
      demand(row?.id === id && row.status === 'verifying-proof' && now < row.expires)
      return { next: { status: 'candidate', fingerprint, candidate, proposed: now, expires: now + 600,
        admin_reads: 0 }, result: { status: 'public-credential-proposed', fingerprint } }
    })
  }
  async readCandidate(input) {
    requireExact(input, ['fingerprint'])
    demand(opt(input.fingerprint, FINGERPRINT))
    return this.store.atomic((row) => {
      const now = this.clock()
      demand(row?.status === 'candidate' && row.fingerprint === input.fingerprint &&
        row.proposed <= now && now < row.expires && row.admin_reads < 8)
      // Minimal short-lived audit receipt on the exact row; no raw cookie,
      // OAuth bearer, private credential or fingerprint copied into logs.
      return { next: { ...row, admin_reads: row.admin_reads + 1, admin_last_read: now }, result: {
        status: 'public-credential-candidate', fingerprint: row.fingerprint, candidate: row.candidate,
        proposed_at: row.proposed, expires_at: row.expires,
      } }
    })
  }
  async abortUnscheduledCandidate(fingerprint) {
    return this.store.atomic((row) => ({
      next: row?.status === 'candidate' && row.fingerprint === fingerprint ? undefined : row,
      result: null,
    }))
  }
}
