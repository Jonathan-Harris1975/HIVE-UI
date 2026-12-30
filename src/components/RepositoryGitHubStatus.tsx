import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch } from '../lib/api'
import { formatDate } from '../lib/format'
import { GOVERNED_REPOSITORIES, healthEvidenceFresh } from '../lib/repositories'

const PATH = '/v1/system/github-repository-status'
const REFRESH_MS = 60_000
const OWNER = 'Jonathan-Harris1975'
const SHA = /^[a-f0-9]{40}$/i

type Pull = {
  number: number
  title: string
  head_sha: string
  state: 'open' | 'draft' | 'closed' | 'merged'
  merge_sha: string | null
  updated_at: string | null
  merged_at: string | null
}
type Evidence = {
  repository_id: string
  repository: string
  observed_at: string | null
  status: 'observed' | 'unavailable'
  pull_requests: Pull[]
}
const LABEL = { open: 'Open', draft: 'Draft', closed: 'Closed without merge', merged: 'Merged' }
function repositorySlug(id: string) {
  return OWNER + '/' + (id === 'Website' ? 'jonathan-harris-website' : id)
}
function validPull(row: Pull) {
  return row && Number.isSafeInteger(row.number) && row.number > 0 && typeof row.title === 'string'
    && typeof row.head_sha === 'string' && SHA.test(row.head_sha) && Object.hasOwn(LABEL, row.state)
    && (row.state !== 'merged' || (typeof row.merge_sha === 'string' && SHA.test(row.merge_sha)
      && typeof row.merged_at === 'string' && Number.isFinite(Date.parse(row.merged_at))))
}

export function RepositoryGitHubStatus({ initialRepository = '' }: { initialRepository?: string }) {
  const [rows, setRows] = useState<Evidence[]>([])
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [now, setNow] = useState(Date.now)
  const active = useRef<AbortController | null>(null)
  const lastStarted = useRef(0)

  const refresh = useCallback(async () => {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    lastStarted.current = Date.now()
    setLoading(true)
    setFailed(false)
    try {
      const response = await apiFetch<{ ok: boolean; repositories: Evidence[] }>(PATH, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
      })
      if (controller.signal.aborted) return
      if (response.ok !== true || !Array.isArray(response.repositories)) throw new Error('Unverified GitHub evidence')
      setRows(response.repositories)
      setNow(Date.now())
    } catch {
      if (!controller.signal.aborted) {
        setRows([])
        setFailed(true)
      }
    } finally {
      if (active.current === controller) {
        active.current = null
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    void refresh()
    const refreshVisible = () => {
      const current = Date.now()
      setNow(current)
      if (document.visibilityState === 'visible' && current - lastStarted.current >= REFRESH_MS) void refresh()
    }
    const timer = window.setInterval(refreshVisible, 15_000)
    document.addEventListener('visibilitychange', refreshVisible)
    window.addEventListener('focus', refreshVisible)
    return () => {
      const controller = active.current
      active.current = null
      controller?.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refreshVisible)
      window.removeEventListener('focus', refreshVisible)
    }
  }, [refresh])

  const evidenceFor = (id: string) => {
    const matches = rows.filter((row) => row?.repository_id === id)
    const row = matches[0]
    if (matches.length !== 1 || row.repository !== repositorySlug(id) || row.status !== 'observed'
      || !healthEvidenceFresh(row.observed_at ?? undefined, now) || !Array.isArray(row.pull_requests)
      || row.pull_requests.length > 12 || !row.pull_requests.every(validPull)) return null
    return row
  }
  const coverage = GOVERNED_REPOSITORIES.filter((id) => evidenceFor(id)).length
  const selected = GOVERNED_REPOSITORIES.find((id) => id.toLowerCase() === initialRepository.toLowerCase())
  return (
    <section id="live-github-status" aria-labelledby="live-github-status-title" className="mt-4 rounded-2xl border border-white/8 bg-hive-panel/60 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id="live-github-status-title" className="text-sm font-semibold text-white">Live GitHub pull requests</h3>
          <p className="mt-1 max-w-3xl text-xs leading-5 text-slate-400">Recent PRs from GitHub for the eight governed repositories, including ordinary and dependency PRs.
            SAGE has no scoped PR receipt in this view. This is a sample, not an open-PR total or a release verdict.</p>
        </div>
        <button type="button" onClick={() => void refresh()} disabled={loading} className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-200 disabled:opacity-50">
          Refresh GitHub status
        </button>
      </div>
      <p role="status" className="mt-2 text-xs text-slate-400">
        {loading ? 'Checking GitHub…' : failed ? 'GitHub status unavailable.' : `${coverage}/${GOVERNED_REPOSITORIES.length} repositories currently observed.`}
      </p>
      <div className="mt-3 grid min-w-0 gap-2 md:grid-cols-2">
        {GOVERNED_REPOSITORIES.map((id) => {
          const row = evidenceFor(id)
          return (
            <details key={id} open={selected === id ? true : undefined} className="min-w-0 rounded-lg border border-white/8 p-3 text-xs text-slate-400">
              <summary className="cursor-pointer break-words font-semibold text-white">{id} · {row ? 'Observed' : 'Unknown'}</summary>
              {row ? <>
                <p className="mt-2">Checked {formatDate(row.observed_at)}</p>
                {row.pull_requests.length ? <ul className="mt-2 space-y-2">
                  {row.pull_requests.map((pr) => <li key={pr.number} className="min-w-0 border-t border-white/8 pt-2">
                    <a className="break-words text-cyan-200 underline" href={`https://github.com/${repositorySlug(id)}/pull/${pr.number}`}
                      target="_blank" rel="noreferrer">#{pr.number} {pr.title || 'Pull request'}</a>
                    <p>{LABEL[pr.state]} · Head <code>{pr.head_sha.slice(0, 8)}</code>
                      {pr.state === 'merged' && <> · Merge <code>{pr.merge_sha?.slice(0, 8)}</code> · {formatDate(pr.merged_at)}</>}
                    </p>
                  </li>)}
                </ul> : <p className="mt-2">No pull requests returned by GitHub.</p>}
              </> : <p className="mt-2">No current evidence. No PR status inferred.</p>}
              <a className="mt-2 inline-block text-cyan-200 underline" href={`https://github.com/${repositorySlug(id)}/pulls`}
                target="_blank" rel="noreferrer">View all {id} PRs on GitHub</a>
            </details>
          )
        })}
      </div>
    </section>
  )
}
