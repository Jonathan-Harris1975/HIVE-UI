import { useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'

export function PrivateBrowserLink() {
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    const guard = new AbortController()
    void apiFetch<{ available?: boolean }>('/v1/browser-workspace/status', { signal: guard.signal, redirect: 'error' })
      .then(response => { if (!guard.signal.aborted) setAvailable(response.available === true) })
      .catch(() => undefined)
    return () => guard.abort()
  }, [])
  if (!available) return null
  return <div className="mx-auto mb-2 max-w-4xl">
    <a href="/tools/private-browser.html" className="inline-flex min-h-9 items-center rounded-lg border border-white/10 px-2.5 text-xs text-slate-200">
      Open private browser
    </a>
  </div>
}
