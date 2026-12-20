import { useEffect, useId, useRef, useState } from 'react'
import { ApiError, apiFetch } from '../lib/api'

const path = '/private-browser-fixture'
type View = { title: string; page: 'start' | 'details'; action: 'open_details' | 'go_back'; seq: number }
type Lease = { lease: string; expires: number; view: View }

export function PrivateBrowserTest() {
  const panelId = useId()
  const [available, setAvailable] = useState(false)
  const [lease, setLease] = useState<Lease | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const inFlight = useRef(false)
  const start = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const controller = new AbortController()
    void apiFetch<{ available?: boolean }>(path + '/status', { signal: controller.signal, redirect: 'error' })
      .then(r => { if (!controller.signal.aborted) setAvailable(r.available === true) })
      .catch(() => undefined)
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!lease) return
    const expiry = setTimeout(() => {
      setLease(null)
      setNotice('Browser test ended. Its time limit was reached.')
    }, Math.max(0, lease.expires * 1000 - Date.now()))
    return () => clearTimeout(expiry)
  }, [lease])

  async function run(action?: View['action'] | 'close') {
    if (inFlight.current || (!lease && action) || (lease && !action)) return
    inFlight.current = true
    setBusy(true)
    setNotice('')
    try {
      if (!action) {
        const opened = await apiFetch<Lease>(path + '/open', { method: 'POST', redirect: 'error', body: '{}' })
        setLease(opened)
      } else if (lease) {
        const r = await apiFetch<{ view?: View; closed?: boolean }>(path + '/action', {
          method: 'POST', redirect: 'error', body: JSON.stringify({ lease: lease.lease, seq: lease.view.seq, action }),
        })
        if (action === 'close' && r.closed === true) {
          setLease(null)
          setNotice('Browser test closed.')
          start.current?.focus()
        } else if (r.view && lease.expires * 1000 > Date.now()) {
          setLease({ ...lease, view: r.view })
        }
      }
    } catch (error) {
      const status = error instanceof ApiError ? error.status : 0
      if ([401, 404, 503].includes(status)) setLease(null)
      setNotice(status === 409 ? 'A browser test is already open, or this action is out of date. Wait for the current test to end.'
        : 'The browser test could not be confirmed. Nothing was sent to GitHub.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  if (!available) return null
  return (
    <div className="mx-auto mb-2 max-w-4xl space-y-2">
      <button type="button" ref={start} aria-expanded={!!lease} aria-controls={lease ? panelId : undefined} disabled={busy || !!lease}
        onClick={() => { void run() }} className="min-h-9 rounded-lg border border-white/10 px-2.5 text-xs text-slate-200 disabled:opacity-60">
        Start private browser test
      </button>
      {lease && (
        <section id={panelId} aria-label="Private browser test" aria-busy={busy} className="rounded-lg border border-white/10 bg-hive-panel p-3 text-sm text-white">
          <p className="mb-2 text-xs text-slate-300">Simulation only. Nothing goes to GitHub, Browserbase, or the chat model. No credentials are needed.</p>
          <p role="status" className="mb-2">{lease.view.title}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => { void run(lease.view.action) }}
              className="min-h-9 rounded-md border border-white/15 px-2 text-xs">
              {lease.view.action === 'open_details' ? 'Open test details' : 'Back to test start'}
            </button>
            <button type="button" disabled={busy} onClick={() => { void run('close') }}
              className="min-h-9 rounded-md border border-white/15 px-2 text-xs">Close browser test</button>
          </div>
        </section>
      )}
      {notice && <p role="status" className="text-xs text-slate-300">{notice}</p>}
    </div>
  )
}
