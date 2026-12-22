import { useEffect, useRef, useState } from 'react'
import { redactedTextIssue } from '../../shared/redacted-analysis'

type BrowserAction = 'navigate' | 'fill'

export function PrivateBrowserActions({ suggestion }: { suggestion: string }) {
  const [id] = useState(() => {
    const value = new URLSearchParams(window.location.hash.slice(1)).get('browser-actions') || ''
    return /^[a-f0-9-]{36}$/.test(value) ? value : ''
  })
  const channelRef = useRef<BroadcastChannel | null>(null)
  const [connected, setConnected] = useState(false)
  const [notice, setNotice] = useState('Waiting for the private browser…')
  const [kind, setKind] = useState<BrowserAction>('navigate')
  const [value, setValue] = useState('')

  useEffect(() => {
    if (!id || !('BroadcastChannel' in window)) return
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
    const channel = new BroadcastChannel('hive-browser-actions:' + id)
    channelRef.current = channel
    const timer = window.setTimeout(() => setNotice('Open Link Chat from your private browser to reconnect.'), 15000)
    channel.onmessage = event => {
      if (event.data?.type === 'connected') {
        window.clearTimeout(timer)
        setConnected(true)
        setNotice('Connected. Each proposed action needs your approval in the browser tab.')
      } else if (event.data?.type === 'closed') {
        window.clearTimeout(timer)
        setConnected(false)
        setNotice('The browser tab closed or its link ended.')
      } else if (event.data?.type === 'message' && typeof event.data.text === 'string') {
        setNotice(event.data.text.slice(0, 180))
      }
    }
    channel.postMessage({ type:'request' })
    return () => {
      window.clearTimeout(timer)
      channel.close()
      if (channelRef.current === channel) channelRef.current = null
    }
  }, [id])

  if (!id) return null
  function propose() {
    const text = value.trim()
    if (!connected || !text) return
    if (kind === 'fill' && (new TextEncoder().encode(text).length > 600 || redactedTextIssue(text))) {
      setNotice('Use up to 600 bytes of public or redacted draft text, without links or credentials.')
      return
    }
    channelRef.current?.postMessage({ type:'proposal', kind, value:text })
    setNotice('Return to the private browser tab to review this proposal.')
  }

  return (
    <section aria-label="Linked private browser" className="mx-auto mb-2 max-w-4xl rounded-hive border border-hive-border bg-hive-raised p-3">
      <h2 className="text-sm font-semibold">Linked private browser</h2>
      <p role="status" className="mt-1 text-xs text-hive-muted">{notice}</p>
      {connected && (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap gap-2">
            <button type="button" aria-pressed={kind === 'navigate'} className="min-h-10 rounded-lg border border-hive-border px-3 text-sm"
              onClick={() => { setKind('navigate'); setValue('') }}>Open a page</button>
            <button type="button" aria-pressed={kind === 'fill'} className="min-h-10 rounded-lg border border-hive-border px-3 text-sm"
              onClick={() => { setKind('fill'); setValue('') }}>Fill a text field</button>
          </div>
          <label className="block text-sm">
            {kind === 'navigate' ? 'Public HTTPS address' : 'Public or redacted draft text'}
            <textarea value={value} maxLength={600} rows={2} onChange={event => setValue(event.target.value)}
              className="mt-1 block w-full rounded-lg border border-hive-border bg-hive-canvas p-2" />
          </label>
          <div className="flex flex-wrap gap-2">
            {kind === 'fill' && suggestion && (
              <button type="button" className="min-h-10 rounded-lg border border-hive-border px-3 text-sm"
                onClick={() => setValue(suggestion.slice(0,600))}>Use latest Chat reply</button>
            )}
            <button type="button" className="min-h-10 rounded-lg bg-cyan-900 px-3 text-sm" disabled={!value.trim()}
              onClick={propose}>Propose in browser</button>
          </div>
        </div>
      )}
    </section>
  )
}
