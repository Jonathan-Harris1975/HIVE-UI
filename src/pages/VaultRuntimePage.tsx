import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { LockKeyhole, LoaderCircle, ShieldCheck } from 'lucide-react'
import { StatusBadge } from '../components/StatusBadge'

const base = '/api/v1/vault-runtime'
type Availability = 'off' | 'available' | 'owner_required' | 'reauth' | 'unavailable'
type WakeState = 'starting' | 'ready' | 'blocked' | 'unknown'
type Wake = { state: WakeState; requestId: string; observedAt: string | null; reason: string }
const idPattern = /^[0-9a-f]{32}$/

async function request(path: string, signal: AbortSignal, value?: Record<string, string>) {
  const response = await fetch(base + path, {
    method: value ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    ...(value ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) } : {}),
  })
  const data = await response.json().catch(() => null)
  return { status: response.status, data }
}
function wakeReply(value: unknown): Wake | null {
  if (!value || typeof value !== 'object' || !('state' in value) || !('requestId' in value)) return null
  const item = value as Partial<Wake>
  if (!['starting', 'ready', 'blocked', 'unknown'].includes(String(item.state)) || !idPattern.test(item.requestId || '')
    || typeof item.reason !== 'string' || item.observedAt !== null && typeof item.observedAt !== 'string') return null
  return item as Wake
}
function sleep(signal: AbortSignal, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve() }
    const timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
    if (signal.aborted) finish()
  })
}

export function VaultRuntimePage() {
  const [availability, setAvailability] = useState<Availability | null>(null)
  const [loginOnly, setLoginOnly] = useState(false)
  const [availabilityAttempt, setAvailabilityAttempt] = useState(0)
  const [state, setState] = useState<WakeState | 'idle'>('idle')
  const [busy, setBusy] = useState(false)
  const [reviewAttempt, setReviewAttempt] = useState<string | null>(null)
  const reviewRequired = useRef(false)
  const [waitingForWindow, setWaitingForWindow] = useState(false)
  const [detail, setDetail] = useState('Vault services are started only when explicitly requested.')
  const active = useRef<AbortController | null>(null)
  const expiry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    const controller = new AbortController()
    request('/availability', controller.signal).then(({ status, data }) => {
      if (controller.signal.aborted) return
      if (status === 200 && data?.ok === true && ['off', 'available', 'owner_required', 'reauth'].includes(data.state)) {setAvailability(data.state);setLoginOnly(data.authorization==='hive-login')}
      else setAvailability('unavailable')
    }).catch(() => { if (!controller.signal.aborted) setAvailability('unavailable') })
    return () => { controller.abort(); active.current?.abort(); clearTimeout(expiry.current) }
  }, [availabilityAttempt])

  async function prepare() {
    if (active.current || availability !== 'available' || reviewRequired.current || waitingForWindow) return
    const controller = new AbortController()
    const signal = controller.signal
    active.current = controller
    clearTimeout(expiry.current)
    setBusy(true)
    setState('starting')
    setDetail(loginOnly?'Verifying your signed-in HIVE session and preparing the private runtimes.':'Verifying the enrolled owner and preparing the private runtimes.')
    let attempt = crypto.randomUUID().replaceAll('-', '')
    let wakeAttempted = false
    const deadline = Date.now() + 300_000
    let firstVerifiedAttemptAt: number | null = null
    // A terminal or uncertain attempt is not permission to create another ID.
    // SAGE independently retains the original durable pointer across page loads.
    const hold = (message: string, status: WakeState = 'blocked') => {
      reviewRequired.current = true
      setReviewAttempt(attempt)
      setState(status)
      setDetail(message + ' Review the original attempt before any new preparation. No wake request will be replayed and no file operation is authorised.')
    }
    const verifiedReadyExpired = () => {
      setState('blocked')
      const newAttemptNotBefore = (firstVerifiedAttemptAt ?? deadline) + 300_000
      if (Date.now() < newAttemptNotBefore) {
        setWaitingForWindow(true)
        setDetail('Readiness proof has expired. Wait for the original preparation window to close before requesting preparation again.')
        expiry.current = setTimeout(verifiedReadyExpired, newAttemptNotBefore - Date.now())
      } else {
        setWaitingForWindow(false)
        setDetail('Readiness proof has expired. Request preparation again before using Vault.')
      }
    }
    try {
      const auth = await request('/authorize', signal, { action: 'authorize-vault-prepare', requestId: attempt })
      if (auth.status !== 200 || auth.data?.requestId !== attempt || auth.data?.state !== 'authorized') {
        setState('blocked')
        setDetail(auth.data?.reason === 'vault_fresh_session_required'
          ? 'Sign out and back into HIVE to renew the private session.' : loginOnly?'Your HIVE session could not authorize this preparation. Review the original attempt or sign in again.'
            :'The enrolled owner could not be verified. Connect the owner account before preparing Vault.')
        return
      }
      let result: Wake | null
      try {
        wakeAttempted = true
        const started = await request('/prepare', signal, { requestId: attempt })
        result = wakeReply(started.data)
        if (!result && ([400, 401, 403, 404, 409].includes(started.status) || started.data?.reason === 'vault_wake_disabled')) {
          hold('This preparation was denied.'); return
        }
      } catch {
        // A lost start response is uncertain. Never repeat the mutating POST.
        result = null
      }
      if (result) { attempt = result.requestId; firstVerifiedAttemptAt = Date.now() }
      while (!signal.aborted && Date.now() < deadline) {
        if (result?.state === 'ready') {
          const validUntil = Date.parse(result.observedAt || '') + 60_000
          if (!Number.isFinite(validUntil) || validUntil <= Date.now()) {
            hold('A current readiness proof could not be verified.'); return
          }
          setState('ready')
          setDetail(loginOnly?'Vault is ready. Your HIVE session authorises use; any encrypted-file download requires explicit approval.'
            :'Vault is ready. Existing encrypted-file approvals will recheck the verified owner and current readiness.')
          expiry.current = setTimeout(verifiedReadyExpired, validUntil - Date.now())
          return
        }
        if (result?.state === 'blocked') {
          hold(result.reason === 'vault-attempt-expired'
            ? 'The original Vault preparation expired without verified readiness.'
            : 'Vault preparation is blocked without verified readiness.')
          return
        }
        // In-window unknown outcomes are read-only observations, not retries.
        setState(result?.state === 'unknown' ? 'unknown' : 'starting')
        setDetail(result?.state === 'unknown'
          ? 'Readiness is uncertain. Checking this same attempt only; no wake is being repeated.'
          : 'Waiting for authenticated transport and crypto readiness. No file is being transferred.')
        await sleep(signal, Math.min(2_000, Math.max(0, deadline - Date.now())))
        if (signal.aborted || Date.now() >= deadline) break
        try {
          const status = await request('/status/' + attempt, signal)
          result = wakeReply(status.data)
          if (result && firstVerifiedAttemptAt === null) firstVerifiedAttemptAt = Date.now()
          if (!result && [401, 403, 404].includes(status.status)) {
            hold('This exact attempt could not be verified.'); return
          }
        } catch { result = null }
      }
      if (!signal.aborted) {
        hold('Readiness was not proved in the allotted time.', 'unknown')
      }
    } catch {
      if (!signal.aborted) {
        if (wakeAttempted) hold('Owner preparation could not be verified.', 'unknown')
        else { setState('unknown'); setDetail('Owner verification could not be completed. No wake was attempted. Try owner verification again.') }
      }
    } finally {
      if (active.current === controller) { active.current = null; if (!signal.aborted) setBusy(false) }
    }
  }

  return (
    <div className="hive-console-page h-full overflow-y-auto">
      <div className="mx-auto max-w-7xl">
        <section className="hive-page-intro">
          <div className="hive-page-toolbar">
            <div>
              <h2 className="hive-page-title">Private Vault</h2>
              <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-500">On-demand encrypted storage and owner-controlled release.
                Prepare both private services before using an existing Vault invitation or exact file approval.</p>
            </div>
            <StatusBadge status={state !== 'idle' ? state : availability === 'off' ? 'disabled'
              : availability === 'unavailable' ? 'unavailable' : availability === null ? 'checking' : 'unknown'}
              label={state === 'idle' && availability === 'available' ? 'Not prepared' : undefined} variant="readiness" />
          </div>
        </section>
        <section className="rounded-hive-lg border border-hive-border bg-hive-surface p-5">
          <div className="flex items-start gap-3">
            <LockKeyhole className="h-5 w-5 shrink-0 text-hive-muted" aria-hidden="true" />
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-hive-text">Secure runtime preparation</h3>
              <p role="status" aria-live="polite" className="mt-2 text-sm leading-6 text-hive-muted">
                {availability === null ? 'Checking availability.' : availability === 'off' ? 'Vault wake is not enabled.'
                  : availability === 'unavailable' ? 'Vault availability could not be verified. No wake request has been sent.'
                  : availability === 'reauth' ? 'Sign out and back into HIVE to renew the private session.'
                    : availability === 'owner_required' ? 'Connect the enrolled owner account before requesting Vault preparation.' : detail}
              </p>
              {reviewAttempt && <p className="mt-2 break-all text-xs leading-5 text-hive-muted">Original attempt reference: <code>{reviewAttempt}</code></p>}
              {availability === 'unavailable' && <button
                type="button" className="mt-3 inline-flex min-h-11 items-center rounded-hive-md border border-hive-border px-3 text-sm text-cyan-200"
                onClick={() => { setAvailability(null); setAvailabilityAttempt(value => value + 1) }}>
                Retry availability check
              </button>}
              {loginOnly && state === 'ready' && <a href="/vault-approval" className="mt-3 inline-block text-sm text-cyan-200 underline">Review an encrypted file for download</a>}
              {availability === 'owner_required' && <Link to="/github-approvals" className="mt-3 inline-block text-sm text-cyan-200 underline">Connect GitHub owner</Link>}
              {availability === 'available' && <button
                className="mt-4 flex items-center gap-2 rounded-hive-md border border-cyan-300/20 bg-cyan-300/8 px-4 py-2 text-sm text-cyan-100 disabled:opacity-50"
                type="button" onClick={() => void prepare()} disabled={busy || state === 'ready' || reviewAttempt !== null || waitingForWindow}>
                {busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ShieldCheck className="h-4 w-4" aria-hidden="true" />}
                {busy ? 'Preparing Vault' : reviewAttempt ? 'Review required' : waitingForWindow ? 'Waiting for preparation window' : 'Prepare private Vault'}
              </button>}
            </div>
          </div>
          <p className="mt-5 border-t border-hive-border pt-4 text-xs leading-5 text-hive-muted">
            {loginOnly?'Preparation is not file approval. The exact file and one-use release must still be explicitly approved.'
              :'Preparation is not file approval. Existing passkey, exact manifest and one-use release checks remain required.'}
            Never use ordinary Files uploads for unredacted sensitive material.
          </p>
        </section>
      </div>
    </div>
  )
}
