import { GITHUB_APPROVAL_QUEUE_CHANGED } from '../lib/github-approval-events'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, ExternalLink, GitPullRequest, LoaderCircle, RefreshCw, ShieldCheck, X } from 'lucide-react'
import { apiFetch } from '../lib/api'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { GitHubOutcome, GitHubReviewEvidence, evidenceTime, type GitHubAuditItem, type GitHubDecisionOutcome, type GitHubReviewDetail } from '../components/GitHubReviewEvidence'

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
  outcome?: GitHubDecisionOutcome
}

const QUEUE_REFRESH_MS = 60_000
const QUEUE_TIMEOUT_MS = 15_000

type Decision = 'approve' | 'request_changes'

const DEFAULT_REVIEW_NOTE: Record<Decision, string> = {
  approve: 'Approved by the owner through HIVE for this exact commit.',
  request_changes: 'Changes requested by the owner through HIVE for this exact commit.',
}

interface PendingReview {
  item: GitHubReviewItem
  decision: Decision
}

interface DecisionIntent {
  repository: string
  number: number
  expected_head_sha: string
  expected_base_sha: string
  expected_policy_version: string
  review_snapshot_id: string
  decision: Decision
  note: string
  idempotency_key: string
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

function intentStorageKey(item: GitHubReviewItem, detail: GitHubReviewDetail, decision: Decision): string {
  const intent = `${item.repository}#${item.number}:${item.head_sha}:${detail.base_sha}:${detail.risk.policy_version}:${decision}`
  return `hive.github-review.pending:${intent}`
}

function readDecisionIntent(key: string, fallback: Record<string, DecisionIntent>): DecisionIntent | undefined {
  let raw: string | null
  try {
    raw = window.sessionStorage.getItem(key)
  } catch {
    return fallback[key]
  }
  if (!raw) return fallback[key]
  let value: DecisionIntent
  try { value = JSON.parse(raw) as DecisionIntent } catch { throw new Error('The saved review intent is incomplete. Reconcile the existing audit receipt before submitting another decision.') }
  if (!value || typeof value !== 'object' || !/^[A-Za-z0-9_-]{16,80}$/.test(value.idempotency_key)
    || typeof value.note !== 'string' || !value.note.trim() || value.note.length > 1000
    || typeof value.review_snapshot_id !== 'string' || !value.review_snapshot_id
    || !['approve', 'request_changes'].includes(value.decision)
    || key !== `hive.github-review.pending:${value.repository}#${value.number}:${value.expected_head_sha}:${value.expected_base_sha}:${value.expected_policy_version}:${value.decision}`) {
    throw new Error('The saved review intent does not match this revision. Reconcile the existing audit receipt before submitting another decision.')
  }
  return value
}

function saveDecisionIntent(key: string, intent: DecisionIntent, fallback: Record<string, DecisionIntent>) {
  fallback[key] = intent
  try { window.sessionStorage.setItem(key, JSON.stringify(intent)) } catch { /* Retain the original intent for this mounted session. */ }
}

function retireDecisionIntent(key: string, fallback: Record<string, DecisionIntent>) {
  delete fallback[key]
  try { window.sessionStorage.removeItem(key) } catch { /* An unavailable store cannot replace the in-memory receipt. */ }
}

function resolvedDecision(outcome?: GitHubDecisionOutcome): boolean {
  return ['approved', 'rejected', 'expired', 'superseded'].includes(outcome?.decision?.state || '')
}

function resolvedIntentReceipt(history: GitHubAuditItem[], intent: DecisionIntent): boolean {
  return history.some(row => row.id === `github-pr-review:${intent.idempotency_key}`
    && row.metadata?.state === 'submitted' && row.metadata.github_review_verified === true
    && row.metadata.repository === intent.repository && row.metadata.pull_request === intent.number
    && row.metadata.head_sha === intent.expected_head_sha && row.metadata.base_sha === intent.expected_base_sha
    && row.metadata.policy_version === intent.expected_policy_version && row.metadata.decision === intent.decision
    && row.metadata.note === intent.note && resolvedDecision(row.outcome))
}

function staleReview(message: string, code?: string): boolean {
  return /stale|head_changed|no_longer|base_changed|policy_changed|snapshot_expired/i.test(code ?? '')
    || /head changed|no longer (open|labelled)|targeting main|do not retry|reconcile.*before retrying|policy.*changed|snapshot.*expired|refresh review details/i.test(message)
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
  const [pendingIntent, setPendingIntent] = useState<DecisionIntent | null>(null)
  const [intentReady, setIntentReady] = useState(false)
  const [details, setDetails] = useState<Record<string, GitHubReviewDetail>>({})
  const [expanded, setExpanded] = useState<string | null>(null)
  const [detailBusy, setDetailBusy] = useState<string | null>(null)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [history, setHistory] = useState<GitHubAuditItem[]>([])
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [historyReady, setHistoryReady] = useState(false)
  const [checkedAt, setCheckedAt] = useState<string | null>(null)
  const [writeScope, setWriteScope] = useState<GitHubQueueResponse['write_scope']>()
  const reviewInFlight = useRef(false)
  const refreshSequence = useRef(0)
  const queuePoll = useRef<AbortController | null>(null)
  const currentItems = useRef<GitHubReviewItem[]>([])
  const fallbackIntents = useRef<Record<string, DecisionIntent>>({})
  const restoredIntentKey = useRef<string | null>(null)
  const detailController = useRef<AbortController | null>(null)
  const historySequence = useRef(0)
  const outcomePolls = useRef(0)

  const refreshHistory = useCallback(async () => {
    const sequence = ++historySequence.current
    try {
      const result = await apiFetch<{ ok: boolean; items?: GitHubAuditItem[]; message?: string; history_complete?: boolean }>('/v1/github-approvals/audit?limit=50')
      if (sequence !== historySequence.current) return
      if (!result.ok || !Array.isArray(result.items)) throw new Error(result.message || 'Recorded outcomes are unavailable.')
      setHistory(result.items)
      setHistoryReady(true)
      setHistoryError(result.history_complete === false ? 'Showing the bounded recent history. Older outcomes remain in the audit records.' : null)
    } catch (caught) {
      if (sequence !== historySequence.current) return
      setHistoryReady(false)
      setHistoryError(caught instanceof Error ? caught.message : 'Recorded outcomes could not be refreshed.')
    }
  }, [])

  const refresh = useCallback(async () => {
    const sequence = ++refreshSequence.current
    queuePoll.current?.abort()
    queuePoll.current = null
    setLoading(true)
    setCheckedAt(null)
    setWriteScope(undefined)
    setQueueReady(false)
    setError(null)
    setDetails({})
    setDetailError(null)
    detailController.current?.abort()
    setDetailBusy(null)
    outcomePolls.current = 0
    let checkedOwner = false
    try {
      const status = await apiFetch<GitHubOwnerStatus>('/auth/github/status')
      if (sequence !== refreshSequence.current) return
      checkedOwner = true
      setOwner(status)
      if (status.enabled === false) {
        setItems([])
        setHistory([])
        setHistoryReady(false)
        return
      }
      const queue = await apiFetch<GitHubQueueResponse>('/v1/github-approvals?include_read_only=true')
      if (sequence !== refreshSequence.current) return
      if (!queue.ok || !Array.isArray(queue.items)) {
        setError(queue.message || 'The live GitHub review queue is unavailable.')
        setItems([])
      } else {
        currentItems.current = queue.items
        setItems(queue.items)
        setWriteScope(queue.write_scope)
        setQueueReady(true)
        setCheckedAt(queue.checked_at && Number.isFinite(Date.parse(queue.checked_at)) ? queue.checked_at : null)
      }
      await refreshHistory()
    } catch (caught) {
      if (sequence !== refreshSequence.current) return
      if (!checkedOwner) setOwner(null)
      setError(caught instanceof Error ? caught.message : 'GitHub review state could not be refreshed.')
      setItems([])
    } finally {
      if (sequence === refreshSequence.current) setLoading(false)
    }
  }, [refreshHistory])

  useEffect(() => {
    void refresh()
    return () => {
      refreshSequence.current += 1
      queuePoll.current?.abort()
      historySequence.current += 1
      detailController.current?.abort()
    }
  }, [refresh])

  // Refresh the queue without tearing down current revision-bound review evidence.
  // A changed head must never inherit the old confirmation or its saved intent.
  useEffect(() => {
    if (!owner || owner.enabled === false || loading || busy !== null) return
    let active = true
    let timeout = 0
    async function recheck() {
      if (!active || document.visibilityState !== 'visible' || queuePoll.current || reviewInFlight.current) return
      const controller = new AbortController()
      queuePoll.current = controller
      const sequence = refreshSequence.current
      timeout = window.setTimeout(() => controller.abort(), QUEUE_TIMEOUT_MS)
      try {
        const queue = await apiFetch<GitHubQueueResponse>('/v1/github-approvals?include_read_only=true', { signal: controller.signal })
        if (!active || sequence !== refreshSequence.current) return
        if (controller.signal.aborted) throw new Error('The live GitHub review queue refresh timed out.')
        if (!queue.ok || !Array.isArray(queue.items)) throw new Error(queue.message || 'The live GitHub review queue is unavailable.')
        const oldKeys = new Set(currentItems.current.map(exactReviewKey))
        const newKeys = new Set(queue.items.map(exactReviewKey))
        const changed = oldKeys.size !== newKeys.size || [...oldKeys].some(key => !newKeys.has(key))
        currentItems.current = queue.items
        setItems(queue.items)
        setWriteScope(queue.write_scope)
        setCheckedAt(queue.checked_at && Number.isFinite(Date.parse(queue.checked_at)) ? queue.checked_at : null)
        setQueueReady(true)
        setError(null)
        if (changed) {
          setExpanded(null)
          setHistoryReady(false)
          void refreshHistory()
        }
        if (pending && !newKeys.has(exactReviewKey(pending.item))) {
          setReviewStale(true)
          setReviewError('The pull request head changed or is no longer in the live review queue. Close this confirmation and review the current revision.')
        }
      } catch (caught) {
        if (!active || sequence !== refreshSequence.current) return
        setQueueReady(false)
        setCheckedAt(null)
        setError(caught instanceof Error ? caught.message : 'The live GitHub review queue could not be refreshed.')
      } finally {
        window.clearTimeout(timeout)
        if (queuePoll.current === controller) queuePoll.current = null
      }
    }
    const trigger = () => { void recheck() }
    const timer = window.setInterval(trigger, QUEUE_REFRESH_MS)
    document.addEventListener('visibilitychange', trigger)
    window.addEventListener('focus', trigger)
    window.addEventListener(GITHUB_APPROVAL_QUEUE_CHANGED, trigger)
    return () => {
      active = false
      queuePoll.current?.abort()
      queuePoll.current = null
      window.clearTimeout(timeout)
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', trigger)
      window.removeEventListener('focus', trigger)
      window.removeEventListener(GITHUB_APPROVAL_QUEUE_CHANGED, trigger)
    }
  }, [owner, loading, busy, pending, refreshHistory])

  useEffect(() => {
    const awaitingOutcome = history.some(item => item.outcome?.merge?.state === 'queued'
      || (item.outcome?.merge?.state === 'merged' && ['awaiting_evidence', 'running'].includes(item.outcome?.deployment?.state || '')))
    if (!awaitingOutcome || !historyReady || pending || loading || outcomePolls.current >= 6) return
    const timer = window.setTimeout(() => {
      outcomePolls.current += 1
      void refreshHistory()
    }, 15_000)
    return () => window.clearTimeout(timer)
  }, [history, historyReady, pending, loading, refreshHistory])

  const pendingDetail = pending ? details[exactReviewKey(pending.item)] : undefined
  useEffect(() => {
    if (!pending || !pendingDetail || detailBusy || !pendingDetail.risk?.policy_version) return
    const key = intentStorageKey(pending.item, pendingDetail, pending.decision)
    if (restoredIntentKey.current === key) return
    try {
      let intent = readDecisionIntent(key, fallbackIntents.current)
      // A new explicit review may renew a resolved expired/superseded receipt.
      // Unknown or partially persisted submissions must keep their original key
      // and full body, including the note and original snapshot.
      if (intent && historyReady && resolvedIntentReceipt(history, intent)) {
        retireDecisionIntent(key, fallbackIntents.current)
        intent = undefined
      }
      setPendingIntent(intent || null)
      if (intent) setReason(intent.note)
      setIntentReady(true)
    } catch (caught) {
      setIntentReady(false)
      setReviewStale(true)
      setReviewError(caught instanceof Error ? caught.message : 'The original review intent cannot be recovered.')
    }
    restoredIntentKey.current = key
  }, [pending, pendingDetail, detailBusy, history, historyReady])

  useEffect(() => {
    if (!pendingDetail) return
    const delay = Date.parse(pendingDetail.snapshot_expires_at) - Date.now()
    const expire = () => {
      setReviewStale(true)
      setReviewError('This review snapshot has expired. Refresh review details before confirming.')
    }
    if (!Number.isFinite(delay) || delay <= 0) {
      expire()
      return
    }
    const timer = window.setTimeout(expire, delay)
    return () => window.clearTimeout(timer)
  }, [pendingDetail])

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

  async function loadDetail(item: GitHubReviewItem) {
    detailController.current?.abort()
    const controller = new AbortController()
    detailController.current = controller
    const key = exactReviewKey(item)
    setDetails(current => { const copy = { ...current }; delete copy[key]; return copy })
    setDetailBusy(key)
    setDetailError(null)
    try {
      const query = new URLSearchParams({ repository: item.repository, number: String(item.number) })
      const result = await apiFetch<{ ok: boolean; detail?: GitHubReviewDetail; message?: string }>(`/v1/github-approvals/detail?${query}`, { signal: controller.signal })
      if (controller.signal.aborted) return
      const detail = result.detail
      if (detail && detail.head_sha !== item.head_sha) {
        window.dispatchEvent(new Event(GITHUB_APPROVAL_QUEUE_CHANGED))
      }
      if (!result.ok || !detail || detail.schema_version !== 1
        || detail.repository !== item.repository || detail.number !== item.number
        || detail.head_sha !== item.head_sha || !/^[0-9a-f]{40}$/i.test(detail.base_sha)
        || !detail.snapshot_id || !Number.isFinite(Date.parse(detail.snapshot_expires_at))) {
        throw new Error(result.message || 'Current review evidence does not match this PR head. Refresh the queue.')
      }
      setDetails(current => ({ ...current, [key]: detail }))
    } catch (caught) {
      if (controller.signal.aborted) return
      setDetails(current => { const copy = { ...current }; delete copy[key]; return copy })
      setDetailError(caught instanceof Error ? caught.message : 'Review evidence is unavailable.')
    } finally {
      if (!controller.signal.aborted) setDetailBusy(null)
    }
  }

  function openReview(item: GitHubReviewItem, decision: Decision) {
    if (!owner?.connected || item.review_in_hive !== true) return
    if (isOwnPullRequest(item, owner) && (decision !== 'approve' || writeScope !== 'governed')) return
    setPending({ item, decision })
    setReason('')
    setReviewError(null)
    setReviewStale(false)
    setPendingIntent(null)
    setIntentReady(false)
    restoredIntentKey.current = null
    void loadDetail(item)
  }

  const pendingStillCurrent = queueReady && owner?.connected === true && pending !== null && items.some(
    (item) => exactReviewKey(item) === exactReviewKey(pending.item)
      && item.review_in_hive === true
      && (!isOwnPullRequest(item, owner) || (pending.decision === 'approve' && writeScope === 'governed')),
  )
  const canConfirm = pendingStillCurrent && !reviewStale && !loading && owner?.connected === true && owner.enabled !== false
    && pendingDetail?.eligible_for_decision === true && pendingDetail.risk?.status === 'current'
    && Boolean(pendingDetail.risk.policy_version) && detailBusy === null && intentReady

  async function decide() {
    if (!pending || !pendingDetail || !canConfirm || reviewInFlight.current) return
    if (Date.parse(pendingDetail.snapshot_expires_at) <= Date.now()) {
      setReviewStale(true)
      setReviewError('This review snapshot has expired. Refresh review details before confirming.')
      return
    }
    const { item, decision } = pending
    const key = `${item.repository}#${item.number}`
    const note = reason.trim() || DEFAULT_REVIEW_NOTE[decision]
    reviewInFlight.current = true
    setBusy(`${key}:${decision}`)
    setReviewError(null)
    setNotice(null)
    try {
      const storageKey = intentStorageKey(item, pendingDetail, decision)
      const intent = pendingIntent || readDecisionIntent(storageKey, fallbackIntents.current) || {
        repository: item.repository, number: item.number, expected_head_sha: item.head_sha,
        expected_base_sha: pendingDetail.base_sha, expected_policy_version: pendingDetail.risk.policy_version!,
        review_snapshot_id: pendingDetail.snapshot_id, decision, note, idempotency_key: crypto.randomUUID(),
      }
      saveDecisionIntent(storageKey, intent, fallbackIntents.current)
      setPendingIntent(intent)
      setReason(intent.note)
      const result = await apiFetch<ReviewResult>('/v1/github-approvals/decision', {
        method: 'POST',
        body: JSON.stringify(intent),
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
      if (result.audit_id === `github-pr-review:${intent.idempotency_key}` && resolvedDecision(result.outcome)) {
        retireDecisionIntent(storageKey, fallbackIntents.current)
      }
      setNotice(result.replayed && result.outcome?.decision?.currently_valid !== true
        ? `Historical decision found for ${key}. Its current validity, merge and deployment are shown in recorded outcomes.`
        : decision === 'approve'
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
    <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="max-w-3xl text-sm leading-6 text-slate-300">
            Review open PRs carrying `autonomy:risk-approval-required`, `high-risk`, `risk:high`, `risk/high` or `risk-high`.
            The queue refreshes automatically every minute while visible and when you return to this page.
            HIVE rechecks the exact head SHA and CI before submitting an owner review.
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
          <p className="mt-1 text-sm text-slate-400">This queue only shows high-risk reviews.{' '}
            <a className="text-cyan-200 underline" href="/repositories#live-github-status">See recent PRs across all repositories</a>.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {items.map((item) => {
            const key = `${item.repository}#${item.number}`
            const receipt = historyReady ? history.find(row => row.metadata?.repository === item.repository
              && row.metadata.pull_request === item.number && row.metadata.head_sha === item.head_sha) : undefined
            const recordedDecision = receipt?.outcome?.decision?.currently_valid === true ? 'approve'
              : receipt?.outcome?.decision?.state === 'rejected' ? 'request_changes' : undefined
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
                <button type="button" className="mt-3 text-sm text-cyan-200 underline underline-offset-4 hover:text-white"
                  aria-expanded={expanded === key} onClick={() => {
                    setExpanded(expanded === key ? null : key)
                    if (expanded !== key) void loadDetail(item)
                  }}>Review evidence</button>
                {expanded === key && <section aria-label={`Review evidence for ${key}`} className="mt-3 rounded-xl border border-white/10 p-4">
                  {detailBusy === exactReviewKey(item) ? <p role="status">Loading revision-bound review evidence…</p>
                    : details[exactReviewKey(item)] ? <GitHubReviewEvidence detail={details[exactReviewKey(item)]} />
                      : <p role="alert">{detailError || 'Review evidence is unavailable.'}</p>}
                </section>}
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

      {owner?.enabled !== false && <section aria-labelledby="github-outcomes-heading" className="space-y-4 rounded-2xl border border-white/10 bg-white/[0.025] p-4 sm:p-5">
        <h2 id="github-outcomes-heading" className="text-lg font-medium text-white">Recorded decisions and outcomes</h2>
        <p className="text-sm text-slate-300">Decisions remain here after a PR leaves the queue. Approval, protected merge and verified deployment have separate receipts.</p>
        {historyError && <p role="alert" className="text-sm text-amber-100">{historyError} Previously loaded receipts may be stale.</p>}
        {!history.length && <p className="text-sm text-slate-400">{historyReady ? 'No recorded owner decisions were found.' : 'Recorded outcomes have not been verified.'}</p>}
        {history.map(row => <article key={row.id} className="space-y-3 rounded-xl border border-white/10 p-4">
          <h3 className="break-words text-sm font-medium text-white">
            {row.metadata?.repository ? `${row.metadata.repository}#${row.metadata.pull_request ?? '?'}` : row.title || 'Recorded owner decision'}
          </h3>
          <p className="break-all font-mono text-xs text-slate-400">Reviewed head: {row.metadata?.head_sha || 'unavailable'}</p>
          <GitHubOutcome outcome={row.outcome} stale={!historyReady} />
          <p className="text-xs text-slate-400">Decision by {row.metadata?.authenticated_actor || 'unverified actor'} · Recorded {evidenceTime(row.updated_at)}</p>
        </article>)}
      </section>}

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
            readOnly: pendingIntent !== null,
          } : undefined}
        >
          <p><span className="font-semibold text-slate-100">Exact commit:</span> <code className="break-all">{pending.item.head_sha}</code></p>
          {pendingIntent && <p role="status">
            Reconcile the earlier submission using its original note and request identity.
            Its saved intent remains unchanged until a verified receipt resolves it.
          </p>}
          {detailBusy ? <p role="status">Loading revision-bound review evidence…</p>
            : pendingDetail ? <GitHubReviewEvidence detail={pendingDetail} />
              : <p role="alert">{detailError || 'Review evidence is required before confirmation.'}</p>}
          <p>
            <span className="font-semibold text-slate-100">{isOwnPullRequest(pending.item, owner) ? 'HIVE audit note:' : 'GitHub review note:'}</span>{' '}
            {pendingIntent?.note || reason.trim() || DEFAULT_REVIEW_NOTE[pending.decision]}
          </p>
          {(!pendingStillCurrent || reviewStale || detailError || pendingDetail?.eligible_for_decision === false) && (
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
    </div>
  )
}
