import { useEffect, useState } from 'react'
import { LoaderCircle, Shield, ShieldAlert, ShieldCheck } from 'lucide-react'
import { Link } from 'react-router'
import { apiFetch } from '../lib/api'
import { GITHUB_APPROVAL_QUEUE_CHANGED } from '../lib/github-approval-events'

const REFRESH_MS = 120_000

function highRiskCount(payload: unknown): number | null {
  if (typeof payload !== 'object' || payload === null) return null
  const { ok, items } = payload as { ok?: unknown; items?: unknown }
  if (ok !== true || !Array.isArray(items)) return null
  // Review location does not change whether a high-risk PR needs attention.
  // The queue links to GitHub when HIVE cannot submit the review.
  const keys = new Set<string>()
  for (const raw of items as unknown[]) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    if (item.risk !== 'high' || typeof item.repository !== 'string' || !item.repository.trim()
      || typeof item.number !== 'number' || !Number.isSafeInteger(item.number) || item.number <= 0
      || typeof item.head_sha !== 'string' || !/^[a-f0-9]{40}$/i.test(item.head_sha)) continue
    keys.add(`${item.repository.toLowerCase()}#${item.number}@${item.head_sha.toLowerCase()}`)
  }
  return keys.size
}

export function GitHubApprovalIndicator({ online, current }: { online: boolean; current: boolean }) {
  const [count, setCount] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!online) {
      setLoading(false)
      return
    }
    let active = true
    let request: AbortController | undefined
    let refreshQueued = false
    let timer = 0

    async function refresh() {
      if (!active || document.visibilityState !== 'visible') return
      if (request) { refreshQueued = true; return }
      const controller = new AbortController()
      request = controller
      timer = window.setTimeout(() => controller.abort(), 15_000)
      try {
        const queue = await apiFetch<unknown>('/v1/github-approvals?include_read_only=true', { signal: controller.signal })
        if (active) {
          setCount(highRiskCount(queue))
          setLoading(false)
        }
      } catch {
        if (active) {
          setCount(null)
          setLoading(false)
        }
      } finally {
        window.clearTimeout(timer)
        request = undefined
        if (active && refreshQueued) {
          refreshQueued = false
          void refresh()
        }
      }
    }

    const recheck = () => { void refresh() }
    recheck()
    const interval = window.setInterval(recheck, REFRESH_MS)
    document.addEventListener('visibilitychange', recheck)
    window.addEventListener(GITHUB_APPROVAL_QUEUE_CHANGED, recheck)
    return () => {
      active = false
      request?.abort()
      window.clearTimeout(timer)
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', recheck)
      window.removeEventListener(GITHUB_APPROVAL_QUEUE_CHANGED, recheck)
    }
  }, [online])

  const visibleCount = online ? count : null
  const pending = visibleCount !== null && visibleCount > 0
  const label = loading
    ? 'Loading approval count…'
    : pending
      ? `${visibleCount} high-risk ${visibleCount === 1 ? 'PR needs' : 'PRs need'} approval`
      : visibleCount === 0 ? 'No high-risk approvals in the current queue' : 'Approval count unavailable'
  return (
    <>
      <span className="sr-only" role="status" aria-live="polite">{label}</span>
      <Link
        to="/github-approvals"
        aria-current={current ? 'page' : undefined}
        aria-label={`GitHub risk reviews. ${pending ? 'Approval required. ' : ''}${label}.`}
        title={label}
        className={`inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-hive border px-1.5 text-xs font-semibold
          focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300 sm:px-2 ${pending
          ? 'border-amber-300/30 bg-amber-300/10 text-amber-100 hover:bg-amber-300/20'
          : 'border-transparent text-hive-muted hover:bg-white/5 hover:text-hive-text'}`}
      >
        {loading ? (
          <LoaderCircle className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
        ) : pending ? (
          <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
        ) : visibleCount === null ? (
          <Shield className="h-4 w-4 shrink-0" aria-hidden="true" />
        ) : (
          <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
        )}
        {pending && <span aria-hidden="true" className="tabular-nums">{visibleCount > 99 ? '99+' : visibleCount}</span>}
        <span aria-hidden="true" className="hidden xl:inline">{pending ? 'Approval required' : 'GitHub risk'}</span>
      </Link>
    </>
  )
}
