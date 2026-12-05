import { GITHUB_APPROVAL_QUEUE_CHANGED } from '../lib/github-approval-events'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, ExternalLink, GitPullRequest, LoaderCircle, RefreshCw, ShieldCheck, X } from 'lucide-react'
import { apiFetch } from '../lib/api'
import { ConfirmDialog } from '../components/ConfirmDialog'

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
  review_in_hive?: boolean
}

interface GitHubQueueResponse {
  ok: boolean
  message?: string
  error_code?: string
  items?: GitHubReviewItem[]
  count?: number
  repositories_checked?: number
  checked_at?: string
  write_scope?: 'read_only' | 'pilot' | 'governed'
}

interface GitHubOwnerStatus {
  ok: boolean
  enabled?: boolean
  connected: boolean
  actor?: string | null
  expected_owner?: string
  disabled_reason?: 'oauth_not_configured' | 'approvals_disabled'
}

interface ReviewResult {
  ok: boolean
  decision?: string
  audit_id?: string
  review_id?: number | null
  review_url?: string | null
  replayed?: boolean
  error_code?: string
  message?: string
  detail?: string
}

type Decision = 'approve' | 'request_changes'

const DEFAULT_REVIEW_NOTE: Record<Decision, string> = {
  approve: 'Approved by the owner through HIVE for this exact commit.',
  request_changes: 'Changes requested by the owner through HIVE for this exact commit.',
}

interface PendingReview {
  item: GitHubReviewItem
  decision: Decision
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

function isOwnPullRequest(item: GitHubReviewItem, owner: GitHubOwnerStatus | null): boolean {
  const actor = owner?.actor?.trim().toLowerCase()
  return Boolean(actor && actor === item.author.trim().toLowerCase())
}

function exactReviewKey(item: GitHubReviewItem): string {
  return `${item.repository}#${item.number}@${item.head_sha}`
}

function pendingIdempotencyKey(item: GitHubReviewItem, decision: Decision, fallback: Record<string, string>): string {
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

function staleReview(message: string, code?: string): boolean {
  return /stale|head_changed|no_longer|base_changed/i.test(code ?? '')
    || /head changed|no longer (open|labelled)|targeting main|do not retry|reconcile.*before retrying/i.test(message)
}

export function GitHubApprovalsPage() {
  const [owner, setOwner] = useState<GitHubOwnerStatus | null>(null)
  const [queueReady, setQueueReady] = useState(false)
  const [items, setItems] = useState<GitHubReviewItem[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [finishPending, setFinishPending] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [pending, setPending] = useState<PendingReview | null>(null)
  const [reason, setReason] = useState('')
  const [reviewError, setReviewError] = useState<string | null>(null)
  const [reviewStale, setReviewStale] = useState(false)
  const [submitted, setSubmitted] = useState<Record<string, Decision | undefined>>({})
  const [checkedAt, setCheckedAt] = useState<string | null>(null)
  const [writeScope, setWriteScope] = useState<GitHubQueueResponse['write_scope']>()
  const reviewInFlight = useRef(false)
  const refreshSequence = useRef(0)
  const fallbackIdempotencyKeys = useRef<Record<string, string>>({})

  const refresh = useCallback(async () => {
    const sequence = ++refreshSequence.current
    setLoading(true)
    setCheckedAt(null)
    setWriteScope(undefined)
    setQueueReady(false)
    setError(null)
    let checkedOwner = false
    try {
      const status = await apiFetch<GitHubOwnerStatus>('/auth/github/status')
      if (sequence !== refreshSequence.current) return
      checkedOwner = true
      setOwner(status)
      if (status.enabled === false) {
        setItems([])
        return
      }
      const queue = await apiFetch<GitHubQueueResponse>('/v1/github-approvals?include_read_only=true')
      if (sequence !== refreshSequence.current) return
      if (!queue.ok || !Array.isArray(queue.items)) {
        setError(queue.message || 'The live GitHub review queue is unavailable.')
        setItems([])
      } else {
        setItems(queue.items)
        setWriteScope(queue.write_scope)
        setQueueReady(true)
        setCheckedAt(queue.checked_at && Number.isFinite(Date.parse(queue.checked_at)) ? queue.checked_at : null)
      }
    } catch (caught) {
      if (sequence !== refreshSequence.current) return
      if (!checkedOwner) setOwner(null)
      setError(caught instanceof Error ? caught.message : 'GitHub review state could not be refreshed.')
      setItems([])
    } finally {
      if (sequence === refreshSequence.current) setLoading(false)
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
      setNotice('GitHub owner authorisation disconnected from this browser.')
      await refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'GitHub could not be disconnected.')
    } finally {
      setBusy(null)
    }
  }

  function openReview(item: GitHubReviewItem, decision: Decision) {
    if (!owner?.connected || item.review_in_hive !== true) return
    if (isOwnPullRequest(item, owner) && (decision !== 'approve' || writeScope !== 'governed')) return
    setPending({ item, decision })
    setReason('')
    setReviewError(null)
    setReviewStale(false)
  }

  const pendingStillCurrent = owner?.connected === true && pending !== null && items.some(
    (item) => exactReviewKey(item) === exactReviewKey(pending.item)
      && item.review_in_hive === true
      && (!isOwnPullRequest(item, owner) || (pending.decision === 'approve' && writeScope === 'governed')),
  )
  const canConfirm = pendingStillCurrent && !reviewStale && !loading && owner?.connected === true && owner.enabled !== false

  async function decide() {
    if (!pending || !canConfirm || reviewInFlight.current) return
    const { item, decision } = pending
    const key = `${item.repository}#${item.number}`
    const note = reason.trim() || DEFAULT_REVIEW_NOTE[decision]
    reviewInFlight.current = true
    setBusy(`${key}:${decision}`)
    setReviewError(null)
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
        const message = result.message || result.detail || 'GitHub did not accept the owner review.'
        setReviewError(message)
        setReviewStale(staleReview(message, result.error_code))
        return
      }
      const hasReviewEvidence = (typeof result.review_id === 'number' && result.review_id > 0)
        || (typeof result.review_url === 'string' && safeGitHubUrl(result.review_url) !== null)
      if (result.decision !== decision || !result.audit_id || !hasReviewEvidence) {
        setReviewError('HIVE could not verify a recorded GitHub review. Check GitHub and the audit history before submitting again.')
        setReviewStale(true)
        return
      }
      setSubmitted((current) => ({ ...current, [exactReviewKey(item)]: decision }))
      setNotice(decision === 'approve'
        ? `Approved ${key} at ${shortSha(item.head_sha)}. GitHub approval recorded. Repository automation handles the merge when all gates pass.`
        : `Requested changes on ${key} at ${shortSha(item.head_sha)}. GitHub review recorded.`)
      setPending(null)
      window.dispatchEvent(new Event(GITHUB_APPROVAL_QUEUE_CHANGED))
      await refresh()
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'The owner review could not be submitted.'
      const code = caught && typeof caught === 'object' && 'code' in caught && typeof caught.code === 'string' ? caught.code : undefined
      setReviewError(message)
      setReviewStale(staleReview(message, code))
    } finally {
      reviewInFlight.current = false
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
          {owner?.connected && !loading && !error && (
            <p className="mt-3 text-sm text-slate-400" role="status">
              {items.length} high-risk {items.length === 1 ? 'PR' : 'PRs'} in the review queue
              {checkedAt && <> · Checked <time dateTime={checkedAt}>{new Date(checkedAt).toLocaleString()}</time></>}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading || busy !== null}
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
                {owner.disabled_reason === 'oauth_not_configured'
                  ? 'GitHub owner sign-in is not configured on this Worker. Use GitHub for reviews until the OAuth app is connected.'
                  : 'Owner reviews are disabled until the non-production acceptance checks pass and both HIVE and Worker feature flags are enabled.'}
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
            ) : !owner ? (
              <p className="mt-2 text-sm leading-6 text-slate-300">
                {loading ? 'Checking the GitHub connection…' : 'GitHub connection status could not be verified. Refresh live state to retry.'}
              </p>
            ) : owner.connected ? (
              <div className="mt-2 flex flex-wrap items-center gap-3 text-sm text-slate-300">
                <span>Connected as <strong className="text-white">{owner.actor}</strong></span>
                <p className="basis-full">This browser remembers the connection for up to 30 days across HIVE sign-outs. Reviews still require a current HIVE sign-in.</p>
                <button
                  type="button"
                  onClick={() => void disconnect()}
                  disabled={busy !== null}
                  className="text-cyan-200 underline decoration-cyan-200/40 underline-offset-4 hover:text-white"
                >
                  Disconnect this browser
                </button>
              </div>
            ) : (
              <div className="mt-2 text-sm leading-6 text-slate-300">
                <p>
                  Connect the configured repository owner through GitHub before the queue can
                  submit reviews. HIVE requests public-repository review permission; the access
                  token stays encrypted in an HTTP-only cookie and is usable only while signed in to HIVE.
                </p>
                <a
                  href="/api/auth/github/start"
                  className="mt-3 inline-flex items-center gap-2 rounded-lg bg-cyan-300 px-3 py-2 font-medium text-slate-950 hover:bg-cyan-200"
                >
                  <GitPullRequest className="h-4 w-4" /> Connect GitHub owner
                </a>
                <p className="mt-2 text-sm text-slate-400">
                  Connect the owner account to submit eligible reviews inside HIVE.
                </p>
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
      ) : !owner || !queueReady ? null : items.length === 0 ? (
        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-6">
          <p className="font-medium text-white">No open high-risk PRs found</p>
          <p className="mt-1 text-sm text-slate-400">The queue reads the governed repositories directly from GitHub. Ordinary PRs do not appear here.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {items.map((item) => {
            const key = `${item.repository}#${item.number}`
            const recordedDecision = submitted[exactReviewKey(item)]
            const hasExactHead = /^[0-9a-f]{40}$/i.test(item.head_sha)
            const selfAuthored = isOwnPullRequest(item, owner)
            const gitHubOnly = item.review_in_hive !== true || (selfAuthored && writeScope !== 'governed')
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
                          {gitHubOnly ? 'Review on GitHub' : 'Open PR'} <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                    <h2 className="mt-3 break-words text-lg font-medium text-white">{item.title}</h2>
                    <p className="mt-2 break-all font-mono text-xs text-slate-300">Head {item.head_sha} · {item.head_branch} → {item.base_branch}</p>
                    <p className="mt-1 text-xs text-slate-500">Author: {item.author || 'unknown'} · Current head is rechecked before submission.</p>
                  </div>
                </div>
                {item.labels.length > 0 && <p className="mt-2 break-words text-xs text-slate-400">GitHub labels: {item.labels.join(', ')}</p>}
                {recordedDecision && (
                  <p className="mt-3 text-sm text-slate-300">
                    {recordedDecision === 'approve'
                      ? 'Approval recorded for this head. Merge is handled by repository automation.'
                      : 'Changes requested for this head.'}
                  </p>
                )}
                {!hasExactHead && <p className="mt-3 text-sm text-slate-400">The full commit SHA is unavailable. Refresh before reviewing.</p>}
                {selfAuthored && (
                  <p className="mt-3 text-sm text-slate-300">
                    GitHub does not accept a review from the PR author. {gitHubOnly
                      ? 'Open the PR on GitHub to follow the repository’s owner approval instructions.'
                      : 'HIVE can record your approval as an exact-commit command instead.'}
                  </p>
                )}
                {gitHubOnly && <p className="mt-3 text-sm text-slate-300">
                  {writeScope === 'pilot' ? 'This PR is outside the HIVE review pilot.' : 'This PR cannot be reviewed in HIVE right now.'} Review it on GitHub.
                </p>}
                {owner.connected && owner.enabled !== false && !gitHubOnly && <div className="mt-4 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => openReview(item, 'approve')}
                    disabled={!hasExactHead || busy !== null || recordedDecision === 'approve'}
                    className="inline-flex items-center gap-2 rounded-lg bg-emerald-300 px-3 py-2 text-sm font-medium text-slate-950 hover:bg-emerald-200 disabled:opacity-50"
                  >
                    <Check className="h-4 w-4" /> Approve
                  </button>
                  {!selfAuthored && <button
                    type="button"
                    onClick={() => openReview(item, 'request_changes')}
                    disabled={!hasExactHead || busy !== null || recordedDecision === 'request_changes'}
                    className="inline-flex items-center gap-2 rounded-lg border border-rose-300/20 bg-rose-300/[0.06] px-3 py-2 text-sm text-rose-100 hover:bg-rose-300/10 disabled:opacity-50"
                  >
                    <X className="h-4 w-4" /> Request changes
                  </button>}
                  {busy?.startsWith(`${key}:`) && (
                    <span role="status" className="inline-flex items-center gap-2 px-2 text-sm text-slate-400">
                      <LoaderCircle className="h-4 w-4 animate-spin" /> Revalidating GitHub state
                    </span>
                  )}
                </div>}
              </article>
            )
          })}
        </div>
      )}

      {pending && (
        <ConfirmDialog
          open
          title={pending.decision === 'approve' ? 'Approve this exact commit?' : 'Request changes on this commit?'}
          summary={pending.decision === 'approve'
            ? 'Post one owner approval to GitHub for this commit only. Repository automation evaluates the protected merge separately; no second approval is required for the same commit.'
            : 'Post a changes-requested review as the connected GitHub owner for this commit only.'}
          objectName={`${pending.item.repository}#${pending.item.number} · ${pending.item.title}`}
          systems={['GitHub', 'HIVE audit history']}
          confirmLabel={busy ? 'Submitting…' : pending.decision === 'approve' ? 'Confirm approval' : 'Confirm request changes'}
          tone={pending.decision === 'request_changes' ? 'destructive' : 'default'}
          busy={busy !== null}
          confirmDisabled={!canConfirm}
          error={reviewError}
          onCancel={() => setPending(null)}
          onConfirm={() => void decide()}
          textInput={pending.decision === 'request_changes' ? {
            label: 'Reason (optional)',
            value: reason,
            onChange: (value) => setReason(value.slice(0, 1000)),
            placeholder: 'Tell the author what needs to change.',
            multiline: true,
          } : undefined}
        >
          <p><span className="font-semibold text-slate-100">Exact commit:</span> <code className="break-all">{pending.item.head_sha}</code></p>
          <p>
            <span className="font-semibold text-slate-100">{isOwnPullRequest(pending.item, owner) ? 'HIVE audit note:' : 'GitHub review note:'}</span>{' '}
            {reason.trim() || DEFAULT_REVIEW_NOTE[pending.decision]}
          </p>
          {(!pendingStillCurrent || reviewStale) && (
            <button
              type="button"
              className="text-cyan-200 underline underline-offset-4 hover:text-white"
              onClick={() => { setPending(null); void refresh() }}
            >
              Refresh queue before reviewing again
            </button>
          )}
        </ConfirmDialog>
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
