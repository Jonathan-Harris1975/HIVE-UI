import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, ExternalLink, GitPullRequest, LoaderCircle, RefreshCw, ShieldCheck, X } from 'lucide-react'
import { apiFetch } from '../lib/api'

interface GitHubReviewItem {
  repository: string
  number: number
  title: string
  url: string
  head_sha: string
  head_branch: string
  base_branch: string
  author: string
  updated_at: string | null
  labels: string[]
  risk: 'high'
}

interface GitHubQueueResponse {
  ok: boolean
  message?: string
  error_code?: string
  items?: GitHubReviewItem[]
  count?: number
  repositories_checked?: number
  checked_at?: string
}

interface GitHubOwnerStatus {
  ok: boolean
  enabled?: boolean
  connected: boolean
  actor?: string | null
  expected_owner?: string
}

interface ReviewResult {
  ok: boolean
  decision?: string
  review_url?: string | null
  message?: string
  detail?: string
}

function shortSha(value: string): string {
  return value.slice(0, 12)
}

function safeGitHubUrl(value: string): string | null {
  try {
    const url = new URL(value)
    const segments = url.pathname.split('/').filter(Boolean)
    const isPullRequestPath = segments.length === 4
      && Boolean(segments[0])
      && Boolean(segments[1])
      && segments[2] === 'pull'
      && /^\d+$/.test(segments[3])
    return url.protocol === 'https:' && url.hostname === 'github.com' && isPullRequestPath ? url.toString() : null
  } catch {
    return null
  }
}

function reviewNoteKey(item: GitHubReviewItem): string {
  return `${item.repository}#${item.number}@${item.head_sha}`
}

function pendingIdempotencyKey(item: GitHubReviewItem, decision: 'approve' | 'request_changes', fallback: Record<string, string>): string {
  const intent = `${item.repository}#${item.number}:${item.head_sha}:${decision}`
  const storageKey = `hive.github-review.pending:${intent}`
  try {
    const existing = window.sessionStorage.getItem(storageKey)
    if (existing) return existing
    const created = crypto.randomUUID()
    window.sessionStorage.setItem(storageKey, created)
    return created
  } catch {
    return fallback[intent] || (fallback[intent] = crypto.randomUUID())
  }
}

function clearPendingIdempotencyKey(item: GitHubReviewItem, decision: 'approve' | 'request_changes', fallback: Record<string, string>): void {
  const intent = `${item.repository}#${item.number}:${item.head_sha}:${decision}`
  delete fallback[intent]
  try {
    window.sessionStorage.removeItem(`hive.github-review.pending:${intent}`)
  } catch {
    // The in-memory fallback is already cleared; storage may be unavailable in restricted browsers.
  }
}

export function GitHubApprovalsPage() {
  const [owner, setOwner] = useState<GitHubOwnerStatus | null>(null)
  const [items, setItems] = useState<GitHubReviewItem[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [finishPending, setFinishPending] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [notes, setNotes] = useState<Record<string, string>>({})
  const fallbackIdempotencyKeys = useRef<Record<string, string>>({})

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const status = await apiFetch<GitHubOwnerStatus>('/auth/github/status')
      setOwner(status)
      if (!status.connected) {
        setItems([])
        return
      }
      const queue = await apiFetch<GitHubQueueResponse>('/v1/github-approvals')
      if (!queue.ok) {
        setError(queue.message || 'The live GitHub review queue is unavailable.')
        setItems([])
      } else {
        setItems(queue.items || [])
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'GitHub review state could not be refreshed.')
      setItems([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const outcome = params.get('github_auth')
    if (!outcome) return
    if (outcome === 'continue') {
      setFinishPending(true)
    } else if (outcome === 'denied') {
      setError('GitHub owner authorisation was declined. No review was submitted.')
    } else {
      setError('HIVE could not verify the GitHub owner session. Check the OAuth configuration and permission, then reconnect.')
    }
    params.delete('github_auth')
    const query = params.toString()
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`)
  }, [])

  async function finishConnection() {
    setBusy('connect')
    setError(null)
    try {
      await apiFetch('/auth/github/finish', { method: 'POST' })
      setNotice('GitHub owner authorisation connected.')
      await refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'HIVE could not complete GitHub owner authorisation.')
    } finally {
      setFinishPending(false)
      setBusy(null)
    }
  }

  async function disconnect() {
    setBusy('disconnect')
    try {
      await apiFetch('/auth/github/disconnect', { method: 'POST' })
      setNotice('GitHub owner authorisation disconnected from this HIVE session.')
      await refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'GitHub could not be disconnected.')
    } finally {
      setBusy(null)
    }
  }

  async function decide(item: GitHubReviewItem, decision: 'approve' | 'request_changes') {
    const key = `${item.repository}#${item.number}`
    const noteKey = reviewNoteKey(item)
    const note = notes[noteKey]?.trim() || ''
    if (!note) {
      setError(`Add a review note for ${key} before submitting the GitHub review.`)
      return
    }
    setBusy(`${key}:${decision}`)
    setError(null)
    setNotice(null)
    const idempotencyKey = pendingIdempotencyKey(item, decision, fallbackIdempotencyKeys.current)
    try {
      const result = await apiFetch<ReviewResult>('/v1/github-approvals/decision', {
        method: 'POST',
        body: JSON.stringify({
          repository: item.repository,
          number: item.number,
          expected_head_sha: item.head_sha,
          decision,
          note,
          idempotency_key: idempotencyKey,
        }),
      })
      if (!result.ok) {
        setError(result.message || result.detail || 'GitHub did not accept the owner review.')
        return
      }
      clearPendingIdempotencyKey(item, decision, fallbackIdempotencyKeys.current)
      setNotice(`${decision === 'approve' ? 'Approved' : 'Requested changes'} on ${key} at ${shortSha(item.head_sha)}.`)
      setNotes((current) => ({ ...current, [noteKey]: '' }))
      await refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The owner review could not be submitted.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <main className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-cyan-300">Governed repository actions</p>
          <h1 className="mt-2 text-2xl font-semibold text-white">GitHub risk reviews</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-300">
            Review open PRs carrying `autonomy:risk-approval-required`, `high-risk`, `risk:high`, `risk/high` or `risk-high`.
            HIVE refreshes the PR, confirms the exact head SHA and checks CI immediately
            before it submits an owner review.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          className="inline-flex items-center justify-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-slate-200 hover:bg-white/10 disabled:opacity-50"
        >
          {loading ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Refresh live state
        </button>
      </header>

      <section className="rounded-2xl border border-cyan-300/15 bg-cyan-300/[0.04] p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-cyan-300" />
          <div className="min-w-0 flex-1">
            <h2 className="font-medium text-white">Owner identity and scope</h2>
            {owner?.enabled === false ? (
              <p className="mt-2 text-sm leading-6 text-slate-300">
                Owner reviews are disabled until the non-production acceptance checks pass
                and both HIVE and Worker feature flags are enabled.
              </p>
            ) : finishPending && owner?.enabled ? (
              <div className="mt-2 text-sm leading-6 text-slate-300">
                <p>GitHub returned to HIVE. Complete the connection in this HIVE session.</p>
                <button
                  type="button"
                  onClick={() => void finishConnection()}
                  disabled={busy === 'connect'}
                  className="mt-3 inline-flex items-center gap-2 rounded-lg bg-cyan-300 px-3 py-2 font-medium text-slate-950 hover:bg-cyan-200"
                >
                  <GitPullRequest className="h-4 w-4" /> Finish GitHub connection
                </button>
              </div>
            ) : owner?.connected ? (
              <div className="mt-2 flex flex-wrap items-center gap-3 text-sm text-slate-300">
                <span>Connected as <strong className="text-white">{owner.actor}</strong></span>
                <button
                  type="button"
                  onClick={() => void disconnect()}
                  disabled={busy === 'disconnect'}
                  className="text-cyan-200 underline decoration-cyan-200/40 underline-offset-4 hover:text-white"
                >
                  Disconnect this session
                </button>
              </div>
            ) : (
              <div className="mt-2 text-sm leading-6 text-slate-300">
                <p>
                  Connect the configured repository owner through GitHub before the queue can
                  submit reviews. HIVE requests public-repository review permission; the access
                  token stays encrypted in a session-bound, HTTP-only cookie.
                </p>
                <a
                  href="/api/auth/github/start"
                  className="mt-3 inline-flex items-center gap-2 rounded-lg bg-cyan-300 px-3 py-2 font-medium text-slate-950 hover:bg-cyan-200"
                >
                  <GitPullRequest className="h-4 w-4" /> Connect GitHub owner
                </a>
              </div>
            )}
          </div>
        </div>
      </section>

      {error && <div role="alert" className="rounded-xl border border-rose-300/20 bg-rose-300/[0.07] p-4 text-sm text-rose-100">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-emerald-300/20 bg-emerald-300/[0.07] p-4 text-sm text-emerald-100">{notice}</div>}

      {loading ? (
        <div role="status" className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-6 text-sm text-slate-300">
          <LoaderCircle className="h-4 w-4 animate-spin" /> Loading current GitHub state…
        </div>
      ) : owner?.enabled === false ? (
        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-6 text-sm text-slate-400">The live queue remains disabled pending owner acceptance.</div>
      ) : !owner?.connected ? (
        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-6 text-sm text-slate-400">
          The live queue is hidden until the configured owner identity is connected.
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-6">
          <p className="font-medium text-white">No open high-risk PRs found</p>
          <p className="mt-1 text-sm text-slate-400">The queue reads the governed repositories directly from GitHub. Ordinary PRs do not appear here.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {items.map((item) => {
            const key = `${item.repository}#${item.number}`
            const noteKey = reviewNoteKey(item)
            const href = safeGitHubUrl(item.url)
            return (
              <article key={key} className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-5">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="rounded-full border border-rose-300/20 bg-rose-300/10 px-2 py-1 font-semibold uppercase tracking-wide text-rose-200">High risk</span>
                      <span className="text-slate-400">{key}</span>
                      {href && (
                        <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-cyan-200 hover:text-white">
                          Open PR <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                    <h2 className="mt-3 break-words text-lg font-medium text-white">{item.title}</h2>
                    <p className="mt-2 break-all font-mono text-xs text-slate-300">Head {shortSha(item.head_sha)} · {item.head_branch} → {item.base_branch}</p>
                    <p className="mt-1 text-xs text-slate-500">Author: {item.author || 'unknown'} · Current head is rechecked before submission.</p>
                  </div>
                </div>
                <label className="mt-5 block text-sm font-medium text-slate-200" htmlFor={`note-${noteKey}`}>Review note</label>
                <textarea
                  id={`note-${noteKey}`}
                  value={notes[noteKey] || ''}
                  onChange={(event) => setNotes((current) => ({ ...current, [noteKey]: event.target.value }))}
                  maxLength={1000}
                  rows={3}
                  className="mt-2 w-full rounded-xl border border-white/10 bg-slate-950/70 px-3 py-2 text-sm text-white outline-none ring-cyan-300/30 placeholder:text-slate-600 focus:ring-2"
                  placeholder="Record why this exact high-risk change is approved or what must change."
                />
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void decide(item, 'approve')}
                    disabled={busy !== null}
                    className="inline-flex items-center gap-2 rounded-lg bg-emerald-300 px-3 py-2 text-sm font-medium text-slate-950 hover:bg-emerald-200 disabled:opacity-50"
                  >
                    <Check className="h-4 w-4" /> Approve exact SHA
                  </button>
                  <button
                    type="button"
                    onClick={() => void decide(item, 'request_changes')}
                    disabled={busy !== null}
                    className="inline-flex items-center gap-2 rounded-lg border border-rose-300/20 bg-rose-300/[0.06] px-3 py-2 text-sm text-rose-100 hover:bg-rose-300/10 disabled:opacity-50"
                  >
                    <X className="h-4 w-4" /> Request changes
                  </button>
                  {busy?.startsWith(`${key}:`) && (
                    <span role="status" className="inline-flex items-center gap-2 px-2 text-sm text-slate-400">
                      <LoaderCircle className="h-4 w-4 animate-spin" /> Revalidating GitHub state
                    </span>
                  )}
                </div>
              </article>
            )
          })}
        </div>
      )}

      <p className="flex items-start gap-2 text-xs leading-5 text-slate-500">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        An approval becomes a GitHub review under the connected owner identity. HIVE records a
        durable audit entry before submission and rechecks the PR head and reported checks;
        stale or incomplete evidence fails closed.
      </p>
    </main>
  )
}
