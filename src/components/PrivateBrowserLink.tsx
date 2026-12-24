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
  return (
    <nav aria-label="Chat views" className="hive-chat-views">
      <Link to="/chat" aria-current="page" className="hive-chat-tab">
        Chat
      </Link>
      {available && <a href="/tools/private-browser" className="hive-chat-tab">
        Private browser
      </a>}
    </nav>
  )
}
