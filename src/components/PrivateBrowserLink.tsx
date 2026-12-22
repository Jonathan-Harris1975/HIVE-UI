import { Link } from 'react-router'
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
  return (
    <nav aria-label="Chat views" className="flex shrink-0 items-center gap-1 border-b border-hive-border bg-hive-surface px-3 sm:px-6">
      <Link to="/chat" aria-current="page" className="inline-flex min-h-11 items-center border-b-2 border-hive-accent px-3 text-sm font-semibold text-white">
        Chat
      </Link>
      <a href="/tools/private-browser" className="inline-flex min-h-11 items-center border-b-2 border-transparent px-3 text-sm font-medium text-slate-300 hover:text-cyan-100">
        Private browser
      </a>
    </nav>
  )
}
