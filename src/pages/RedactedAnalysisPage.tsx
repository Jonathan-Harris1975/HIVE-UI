import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { Button, Card, PageHeader } from '../components/ui'
import { ApiError, apiFetch } from '../lib/api'
import {
  paidRedactedAnalysePath, paidRedactedAvailability, paidRedactedAvailabilityPath, paidRedactedMode,
  redactedBytes, redactedFailure, redactedGatewayBase, redactedMaxJsonBytes, redactedMaxTextBytes, redactedResult,
  redactedSchema, redactedTextIssue, verifiedRedactedReadiness,
} from '../../shared/redacted-analysis'

function trimTextToBytes(value: string, maxBytes: number): string {
  let bytes = 0
  let end = 0
  for (const ch of value) {
    const n = redactedBytes(ch)
    if (bytes + n > maxBytes) break
    bytes += n
    end += ch.length
  }
  return value.slice(0, end)
}

export function RedactedAnalysisPage() {
  const [status, setStatus] = useState<'checking' | 'ready' | 'off'>('checking')
  const [paidAvailable, setPaidAvailable] = useState(false)
  const [paidSelected, setPaidSelected] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  const [text, setText] = useState('')
  const [result, setResult] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [stopped, setStopped] = useState(false)
  const [runningPaid, setRunningPaid] = useState(false)
  const [bytes, setBytes] = useState(0)
  const active = useRef<AbortController | null>(null)

  useEffect(() => {
    const readiness = new AbortController()
    void apiFetch<unknown>(redactedGatewayBase + '/readiness', { signal: readiness.signal, redirect: 'error' })
      .then(value => { if (!readiness.signal.aborted) setStatus(verifiedRedactedReadiness(value) ? 'ready' : 'off') })
      .catch(() => { if (!readiness.signal.aborted) setStatus('off') })

    void apiFetch<unknown>(paidRedactedAvailabilityPath, { signal: readiness.signal, redirect: 'error' })
      .then(value => { if (!readiness.signal.aborted) setPaidAvailable(paidRedactedAvailability(value)) })
      .catch(() => { if (!readiness.signal.aborted) setPaidAvailable(false) })

    const preventFileDrop = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files') || event.dataTransfer?.files.length) event.preventDefault()
    }
    const preventFilePaste = (event: ClipboardEvent) => {
      if (event.clipboardData?.types.includes('Files') || event.clipboardData?.files.length) event.preventDefault()
    }
    const discard = () => {
      readiness.abort()
      active.current?.abort()
      active.current = null
      setStatus('off')
      setPaidSelected(false)
      setPaidAvailable(false)
      setText('')
      setBytes(0)
      setResult(null)
      setNotice(null)
      setAcknowledged(false)
      setBusy(false)
      setStopped(false)
    }
    window.addEventListener('dragover', preventFileDrop, true)
    window.addEventListener('drop', preventFileDrop, true)
    window.addEventListener('paste', preventFilePaste, true)
    window.addEventListener('pagehide', discard)
    return () => {
      readiness.abort()
      active.current?.abort()
      active.current = null
      window.removeEventListener('dragover', preventFileDrop, true)
      window.removeEventListener('drop', preventFileDrop, true)
      window.removeEventListener('paste', preventFilePaste, true)
      window.removeEventListener('pagehide', discard)
    }
  }, [])

  const setSnippet = (next: string) => {
    const trimmed = trimTextToBytes(next, redactedMaxTextBytes)
    setText(trimmed)
    setBytes(redactedBytes(trimmed))
    setAcknowledged(false)
  }

  const canSubmit = paidSelected ? paidAvailable : status === 'ready'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canSubmit || !acknowledged || active.current) return
    const paid = paidSelected
    const issue = redactedTextIssue(text)
    setResult(null)
    setStopped(false)
    if (issue !== null) {
      setNotice(issue === 'secret_detected'
        ? 'A possible credential was blocked. Remove it before analysis.'
        : 'Enter short redacted plain text without links, files or hidden characters.')
      return
    }
    const body = JSON.stringify({ schema: redactedSchema, acknowledged: true, text, ...(paid ? { mode: paidRedactedMode } : {}) })
    if (redactedBytes(body) > redactedMaxJsonBytes) {
      setNotice('The encoded text is too large. Shorten it and try again.')
      return
    }
    const controller = new AbortController()
    active.current = controller
    setText('')
    setBytes(0)
    setPaidSelected(false)
    setAcknowledged(false)
    setNotice(null)
    setRunningPaid(paid)
    setBusy(true)
    try {
      const payload = await apiFetch<unknown>(paid ? paidRedactedAnalysePath : redactedGatewayBase + '/analyse', {
        method: 'POST', redirect: 'error', signal: controller.signal, body,
      })
      if (controller.signal.aborted) return
      const reply = redactedResult(payload)
      if (reply === null) {
        setNotice('The analysis could not be verified. Nothing was retried.')
      } else {
        setResult(reply)
      }
    } catch (error) {
      if (controller.signal.aborted) return
      const reason = error instanceof ApiError ? redactedFailure(error.payload) : null
      if (reason === 'disabled' || reason === 'unverified') {
        if (paid) setPaidAvailable(false)
        else setStatus('off')
        setNotice('The private processor is no longer available. Nothing was retried.')
      } else if (reason === 'quota_exhausted') {
        setNotice('The analysis quota has been reached. Nothing was retried.')
      } else if (reason === 'secret_detected' || reason === 'invalid') {
        setNotice('The private processor refused this content. Nothing was retried.')
      } else {
        setNotice('The analysis could not be completed. Nothing was retried.')
      }
    } finally {
      if (active.current === controller) {
        active.current = null
        setBusy(false)
      }
    }
  }

  function stopAnalysis() {
    if (!active.current) return
    active.current.abort()
    active.current = null
    setBusy(false)
    setStopped(true)
    setNotice(runningPaid
      ? 'Stopped by you. Nothing was resent. The provider may still count work done before the stop.'
      : 'Stopped by you. Nothing was resent.')
  }

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6 lg:p-8">
      <div className="mx-auto max-w-3xl space-y-4">
        <PageHeader title="Redacted text analysis" description="A separate, single-pass tool. Nothing is added to HIVE chat history." />
        <Card>
          <p className="text-sm leading-6 text-slate-300">
            Remove personal information, private details and credentials before pasting. This tool accepts plain redacted text only.
            It has no file entry, follow-up chat or fallback model.
          </p>
          <a href="/tools/device-redaction.html" target="_blank" rel="noopener noreferrer"
            className="mt-3 inline-block text-sm text-cyan-200 underline underline-offset-2">
            Redact text on this device
          </a>
          {paidAvailable && <label className="mt-4 flex items-start gap-2 text-sm text-slate-200">
            <input type="checkbox" checked={paidSelected} disabled={busy} onChange={event => {
              setPaidSelected(event.target.checked)
              setAcknowledged(false)
            }} />
            Use paid zero-data-retention analysis for this request only (US$1 monthly cap, existing credits).
          </label>}
          {!canSubmit && !busy && <p className="mt-3 text-sm text-amber-200" role="status">
            {status === 'checking'
              ? 'Checking the isolated processor. Text entry is unavailable.'
              : 'Redacted analysis is off. The isolated processor has not been verified.'}
          </p>}
          <p id="redacted-send-details" className="mt-3 text-sm text-slate-300">
            {busy ? (runningPaid ? 'Paid request in progress' : 'Free request in progress')
              : paidSelected ? 'Paid for this request only; uses existing credits'
                : status === 'ready' ? 'Free route; no paid fallback' : 'Free route unavailable'}
            {' · '}No HIVE chat history
          </p>
          {(canSubmit || busy) && <form onSubmit={submit} className="mt-4 space-y-4" aria-busy={busy}>
            <label className="block text-sm text-slate-200" htmlFor="redacted-snippet">Redacted text</label>
            <textarea id="redacted-snippet" value={text} onChange={event => setSnippet(event.target.value)}
              autoComplete="off" spellCheck={false} autoCorrect="off" disabled={busy} maxLength={redactedMaxTextBytes}
              aria-describedby="redacted-size redacted-send-details" rows={8}
              className="w-full rounded-lg border border-white/15 bg-hive-panel px-3 py-2 text-sm text-white" />
            <p id="redacted-size" className="text-sm text-slate-400">{bytes} of {redactedMaxTextBytes} UTF-8 bytes</p>
            <label className="flex items-start gap-2 text-sm text-slate-200">
              <input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} disabled={busy} />
              I’ve removed personal information, sensitive details and credentials.
            </label>
            <Button type="submit" variant="primary" disabled={!acknowledged || busy || !text.trim() || bytes > redactedMaxTextBytes}>
              {busy ? 'Analysing…' : paidSelected ? 'Run paid ZDR analysis' : 'Analyse redacted text'}
            </Button>
            {busy && <Button type="button" onClick={stopAnalysis}>Stop analysis</Button>}
          </form>}
          {notice && <p className="mt-4 text-sm text-amber-200" role={stopped ? 'status' : 'alert'}>{notice}</p>}
        </Card>
        {result !== null && <Card>
          <section aria-labelledby="redacted-result-title">
            <h3 id="redacted-result-title" className="mb-2 font-semibold text-white">Analysis result</h3>
            <pre className="whitespace-pre-wrap break-words text-sm text-slate-100">{result}</pre>
            <Button type="button" className="mt-4" onClick={() => setResult(null)}>Clear result</Button>
          </section>
        </Card>}
        <Link to="/chat" className="text-sm text-cyan-200 underline underline-offset-2">Return to ordinary Chat</Link>
      </div>
    </div>
  )
}
