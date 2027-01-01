import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { Button, Card } from '../components/ui'
import { ApiError, apiFetch } from '../lib/api'
import {
  redactedBytes, redactedFreeChatEnabled, redactedFreeChatPath, redactedFreeChatReply,
  redactedMaxJsonBytes, redactedMaxTextBytes, redactedTextIssue,
} from '../../shared/redacted-analysis'

export function RedactedFreeChatPage() {
  const [available, setAvailable] = useState(false)
  const [checking, setChecking] = useState(true)
  const [text, setText] = useState('')
  const [acknowledged, setAcknowledged] = useState(false)
  const [reply, setReply] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const current = useRef<AbortController | null>(null)

  useEffect(() => {
    const status = new AbortController()
    void apiFetch<unknown>(redactedFreeChatPath + '/status', { redirect: 'error', signal: status.signal })
      .then(value => { if (!status.signal.aborted) setAvailable(redactedFreeChatEnabled(value)) })
      .catch(() => { if (!status.signal.aborted) setAvailable(false) })
      .finally(() => { if (!status.signal.aborted) setChecking(false) })

    const blockDrop = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files') || event.dataTransfer?.files.length) event.preventDefault()
    }
    const blockPaste = (event: ClipboardEvent) => {
      if (event.clipboardData?.types.includes('Files') || event.clipboardData?.files.length) event.preventDefault()
    }
    const clear = () => {
      status.abort()
      current.current?.abort()
      current.current = null
      setAvailable(false)
      setChecking(false)
      setText('')
      setAcknowledged(false)
      setReply(null)
      setNotice(null)
      setBusy(false)
    }
    window.addEventListener('dragover', blockDrop, true)
    window.addEventListener('drop', blockDrop, true)
    window.addEventListener('paste', blockPaste, true)
    window.addEventListener('pagehide', clear)
    return () => {
      status.abort()
      current.current?.abort()
      current.current = null
      window.removeEventListener('dragover', blockDrop, true)
      window.removeEventListener('drop', blockDrop, true)
      window.removeEventListener('paste', blockPaste, true)
      window.removeEventListener('pagehide', clear)
    }
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!available || !acknowledged || current.current) return
    if (redactedTextIssue(text) !== null) {
      setNotice('Enter reviewed redacted plain text, without links, credentials, hidden characters or files.')
      return
    }
    const body = JSON.stringify({ text, acknowledged: true })
    if (redactedBytes(body) > redactedMaxJsonBytes) {
      setNotice('Shorten the text before sending.')
      return
    }
    const controller = new AbortController()
    current.current = controller
    setText('')
    setAcknowledged(false)
    setReply(null)
    setNotice(null)
    setBusy(true)
    try {
      const payload = await apiFetch<unknown>(redactedFreeChatPath, {
        method: 'POST', redirect: 'error', signal: controller.signal, body,
      })
      if (controller.signal.aborted) return
      const result = redactedFreeChatReply(payload)
      if (result === null) setNotice('No verified reply was received. Nothing was retried.')
      else setReply(result)
    } catch (error) {
      if (!controller.signal.aborted) setNotice(error instanceof ApiError && error.status === 429
        ? 'The free route is busy or its allowance is exhausted. Nothing was retried.'
        : 'The reviewed free route is unavailable. No alternative model was used.')
    } finally {
      if (current.current === controller) { current.current = null; setBusy(false) }
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-6">
      <Link to="/chat" className="text-sm text-cyan-200 hover:underline">Back to private Chat</Link>
      <Card>
        <h2 className="text-lg font-semibold text-white">Redacted Free Chat</h2>
        <p className="mt-2 text-sm text-slate-300">
          A fresh, reviewed text-only turn through the isolated Workers Free model.
          No conversation history, saved draft, files, restricted or confidential data, links or credentials. No paid fallback.
        </p>
        <p role="status" className="mt-2 text-sm text-slate-300">{checking ? 'Checking route…' : available ? 'Configured for reviewed text' : 'Route unavailable'}</p>
        <form onSubmit={submit} className="mt-4 space-y-3">
          <label htmlFor="redacted-free-message" className="block text-sm font-medium text-slate-200">Reviewed redacted message</label>
          <textarea id="redacted-free-message" rows={5} value={text} disabled={busy}
            onChange={event => { setText(event.target.value); setAcknowledged(false); setNotice(null) }}
            maxLength={redactedMaxTextBytes} autoComplete="off" spellCheck={false}
            className="w-full rounded-hive border border-hive-border bg-hive-canvas p-3 text-white"
          />
          <p className="text-xs text-slate-400">{redactedBytes(text)} / {redactedMaxTextBytes} UTF-8 bytes</p>
          <label className="flex gap-2 text-sm text-slate-200">
            <input type="checkbox" checked={acknowledged} disabled={busy || !text.trim()}
              onChange={event => setAcknowledged(event.target.checked)} />
            I reviewed this message and removed all private, confidential, restricted and credential material.
          </label>
          <Button type="submit" disabled={!available || busy || !acknowledged || redactedTextIssue(text) !== null}>
            {busy ? 'Waiting for reply…' : 'Send reviewed message'}
          </Button>
          {busy && <Button type="button" onClick={() => {
            current.current?.abort(); current.current = null; setBusy(false)
            setNotice('Stopped waiting. A request already received by the processor may finish; no retry was made.')
          }}>Stop waiting</Button>}
        </form>
        {notice && <p role="alert" className="mt-3 text-sm text-amber-200">{notice}</p>}
        {reply !== null && <div className="mt-4 space-y-2">
          <h3 className="text-sm font-semibold text-white">Reply (not saved)</h3>
          <p className="whitespace-pre-wrap break-words text-sm text-slate-200">{reply}</p>
          <Button type="button" onClick={() => setReply(null)}>Clear reply</Button>
        </div>}
      </Card>
    </div>
  )
}
