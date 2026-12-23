import { useEffect, useState } from 'react'
import { redactedTextIssue } from '../../shared/redacted-analysis'

export function PrivateBrowserExcerpt({ insert }: { insert: (text: string) => void }) {
  const [ticket] = useState(() => {
    const value = new URLSearchParams(window.location.hash.slice(1)).get('browser-excerpt') || ''
    return /^[a-f0-9-]{36}$/.test(value) ? value : ''
  })
  const [excerpt, setExcerpt] = useState('')
  const [notice, setNotice] = useState(ticket ? 'Waiting for the reviewed excerpt from the private browser…' : '')

  useEffect(() => {
    if (!ticket || !('BroadcastChannel' in window)) return
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
    const channel = new BroadcastChannel('hive-browser-excerpt:' + ticket)
    const timeout = window.setTimeout(() => {
      channel.close()
      setNotice('No excerpt arrived. Open a new draft from the private browser.')
    }, 15000)
    channel.onmessage = event => {
      const text: unknown = event.data?.text
      if (typeof text !== 'string' || new TextEncoder().encode(text).length > 1800 || redactedTextIssue(text)) {
        setNotice('That excerpt could not be imported. Return to the private browser and remove sensitive details or links.')
      } else {
        setExcerpt(text)
        setNotice('')
        channel.postMessage('received')
      }
      window.clearTimeout(timeout)
      channel.close()
    }
    channel.postMessage('request')
    return () => {
      window.clearTimeout(timeout)
      channel.close()
    }
  }, [ticket])

  if (!excerpt && !notice) return null
  if (!excerpt) return <p role="status" className="mx-auto mb-2 max-w-4xl text-sm text-hive-muted">{notice}</p>

  return (
    <section aria-label="Private browser excerpt" className="mx-auto mb-2 max-w-4xl rounded-hive border border-hive-border bg-hive-raised p-3">
      <h2 className="text-sm font-semibold">Reviewed private browser excerpt</h2>
      <p className="mt-1 text-xs text-hive-muted">Nothing has been sent. Add this to your draft, then decide what to ask HIVE.</p>
      <p className="my-2 max-h-28 overflow-auto whitespace-pre-wrap break-words text-sm">{excerpt}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="min-h-11 rounded-hive bg-hive-accent px-3 text-sm font-semibold text-hive-accent-deep disabled:opacity-50"
          onClick={() => { insert(excerpt); setExcerpt('') }}>Add to draft</button>
        <button type="button" className="min-h-11 rounded-hive border border-hive-border px-3 text-sm hover:bg-hive-surface"
          onClick={() => setExcerpt('')}>Discard excerpt</button>
      </div>
    </section>
  )
}
