import { Globe, Search, X } from 'lucide-react'
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  publicSearchProvider, publicSearchAvailable, publicSearchQuery, publicSearchResults, webSearchMaxQuery, webSearchPath,
  type PublicSearchResult,
} from '../../shared/public-web-search'
import { ApiError, apiFetch } from '../lib/api'
import { PrivateBrowserLink } from './PrivateBrowserLink'

function SearchPanel({ panelId, onClose }: { panelId: string; onClose: () => void }) {
  const [available, setAvailable] = useState<boolean | null>(null)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<PublicSearchResult[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const active = useRef<AbortController | null>(null)
  const queryNotice = useId()

  useEffect(() => {
    const controller = new AbortController()
    void apiFetch<unknown>(webSearchPath + '/status', { signal: controller.signal, redirect: 'error' })
      .then(body => { if (!controller.signal.aborted) setAvailable(publicSearchAvailable(body)) })
      .catch(() => { if (!controller.signal.aborted) setAvailable(false) })
    return () => {
      controller.abort()
      active.current?.abort()
    }
  }, [])

  async function search(event: FormEvent) {
    event.preventDefault()
    if (!available || active.current) return
    const publicQuery = publicSearchQuery(query.trim().normalize('NFKC'))
    if (!publicQuery) {
      setError('Use a short public search phrase with no URLs, email addresses or credential-like strings.')
      return
    }
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setError('')
    setResults(null)
    try {
      const payload = await apiFetch<unknown>(webSearchPath, {
        method: 'POST', redirect: 'error', signal: controller.signal, body: JSON.stringify({ query: publicQuery }),
      })
      if (controller.signal.aborted) return
      const found = publicSearchResults(payload)
      if (found === null) setError('The search response could not be verified. The request was not repeated.')
      else setResults(found)
    } catch (caught) {
      if (controller.signal.aborted) return
      const status = caught instanceof ApiError ? caught.status : 0
      setError(status === 400 ? 'Use a public search phrase without private information.'
        : status === 429 ? 'The search allowance has been reached. No further search was sent.'
          : status === 503 ? 'Public search is currently unavailable.'
            : 'Search did not return a confirmed result. The request was not repeated.')
    } finally {
      if (active.current === controller) active.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return (
    <section id={panelId} aria-label="Public web search" className="max-h-[38dvh] overflow-y-auto rounded-hive border border-hive-border bg-hive-raised p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold text-white">Search the public web</h2>
        <button type="button" aria-label="Close web search" onClick={onClose}
          className="grid min-h-9 min-w-9 place-items-center rounded-md text-slate-300 hover:text-white">
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      {available === null && <p role="status" className="text-slate-300">Checking search availability…</p>}
      {available === false && <p role="status" className="text-slate-300">Web search is off or unavailable.</p>}
      {available === true && (
        <form onSubmit={search} aria-busy={busy} className="mt-1 space-y-2">
          <p id={queryNotice} className="text-xs leading-5 text-slate-300">
            Only this query goes to {publicSearchProvider}. Use public terms only; the provider may retain searches.
            Chat, files and drafts are not sent or added to search.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input type="search" aria-label="Public search query" aria-describedby={queryNotice}
              value={query} maxLength={webSearchMaxQuery} autoComplete="off" placeholder="Enter a public search phrase"
              disabled={busy} onChange={event => { setQuery(event.target.value); setResults(null); setError('') }}
              className="min-h-11 min-w-[10rem] flex-1 rounded-lg border border-white/15 bg-hive-canvas px-3 text-sm text-white" />
            <button type="submit" disabled={busy || query.trim().length < 2}
              className="inline-flex min-h-11 items-center gap-2 rounded-hive bg-hive-accent px-3 font-semibold text-hive-accent-deep disabled:opacity-50">
              <Search className="h-4 w-4" aria-hidden="true" /> {busy ? 'Searching…' : 'Run public search'}
            </button>
          </div>
        </form>
      )}
      {error && <p className="mt-2 text-amber-200" role="alert">{error}</p>}
      {results && <div className="mt-3">
        <p className="text-xs text-slate-300" role="status">
          {results.length ? `${results.length} public sources from ${publicSearchProvider}` : 'No verified source links were returned.'}
        </p>
        <ol className="mt-2 space-y-3">
          {results.map(result => <li key={result.url} className="break-words border-t border-white/10 pt-2">
            <a href={result.url} target="_blank" rel="noopener noreferrer" className="font-medium text-cyan-200 underline underline-offset-2">
              {result.title}
            </a>
            <p className="text-xs text-slate-400">{new URL(result.url).hostname}</p>
            {result.snippet && <p className="mt-1 text-xs leading-5 text-slate-200">{result.snippet}</p>}
          </li>)}
        </ol>
      </div>}
    </section>
  )
}

export function PublicWebSearch({ enabled = true, toolbarStart, initialOpen = false }: { enabled?: boolean; toolbarStart?: ReactNode; initialOpen?: boolean }) {
  const [open, setOpen] = useState(initialOpen && enabled)
  const [previousEnabled, setPreviousEnabled] = useState(enabled)
  if (previousEnabled !== enabled) {
    setPreviousEnabled(enabled)
    if (!enabled) setOpen(false)
  }
  const trigger = useRef<HTMLButtonElement | null>(null)
  const panelId = useId()
  return (
    <div className="shrink-0 min-w-0">
      <div className="hive-chat-toolbar">
        <PrivateBrowserLink />
        <div className="hive-chat-actions">
          {toolbarStart}
          {enabled && <button ref={trigger} type="button" aria-label="Search the web" title="Search the web"
            aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => setOpen(value => !value)}
            className="hive-chat-action">
            <Globe className="h-4 w-4" aria-hidden="true" /><span>Search the web</span>
          </button>}
        </div>
      </div>
      {enabled && open && <div className="mx-auto max-w-4xl pb-2 sm:px-6"><SearchPanel panelId={panelId} onClose={() => { setOpen(false); trigger.current?.focus() }} /></div>}
    </div>
  )
}
