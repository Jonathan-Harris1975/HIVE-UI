import {
  Activity,
  Bot,
  GitBranch,
  LoaderCircle,
  RefreshCcw,
  ShieldCheck,
} from 'lucide-react'
import { SageRepositoryObserver } from '../components/SageRepositoryObserver'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { EcosystemProductionPanel } from '../components/EcosystemProductionPanel'
import { RepositoryGitHubStatus } from '../components/RepositoryGitHubStatus'
import { StatusBadge } from '../components/StatusBadge'
import { apiFetch } from '../lib/api'
import { formatBytes, formatDate } from '../lib/format'
import { GOVERNED_REPOSITORIES } from '../lib/repositories'
import type {
  RepositoryListResponse,
  RepositoryRefreshConfiguration,
  RepositorySummary,
} from '../types/api'

type OverviewState = {
  repositories: RepositorySummary[]
  refreshConfig: RepositoryRefreshConfiguration | null
}

function freshnessStatus(
  repo: RepositorySummary,
  domain: 'snapshot' | 'memory' | 'intelligence' | 'index',
): string {
  if (repo.rehydrated) return 'stale'
  // The current API derives status from exact D1/manifest fingerprint joins.
  // A conflicting identity must never be presented as current.
  const exactSource = Boolean(repo.source_fingerprint && repo.source_fingerprint === repo.fingerprint)
  if (repo.source_fingerprint && !exactSource) return 'warning'

  if (domain === 'index') {
    if (repo.ai_search_status === 'failed') return 'error'
    if (repo.ai_search_status === 'stale') return 'warning'
    return repo.ai_search_status === 'ready' && exactSource ? 'ready' : 'readonly'
  }

  if (domain === 'snapshot') {
    const state = repo.freshness?.snapshot ?? repo.snapshot_status
    if (repo.snapshot_current === false || state === 'stale' || ['stale', 'not_loaded'].includes(repo.snapshot_status || '')) return 'warning'
    if (repo.snapshot_current === true || state === 'current') return 'ready'
    return 'readonly'
  }

  if (domain === 'memory') {
    const state = repo.freshness?.memory ?? repo.memory_freshness
    const fingerprint = repo.freshness?.memory_fingerprint ?? repo.memory_fingerprint
    if (repo.memory_status === 'unavailable') return 'error'
    if (state === 'stale' || ['stale', 'partial', 'empty'].includes(repo.memory_status || '') || repo.memory_ready === false) return 'warning'
    if (state === 'current') return 'ready'
    if (repo.memory_status === 'ready' && repo.memory_ready === true && exactSource) return 'ready'
    if (repo.memory_ready && fingerprint && fingerprint === repo.fingerprint) return 'ready'
    return repo.memory_ready ? 'readonly' : 'warning'
  }

  const state = repo.freshness?.intelligence ?? repo.intelligence_freshness
  const fingerprint = repo.freshness?.intelligence_fingerprint ?? repo.intelligence_fingerprint
  if (['failed', 'unavailable'].includes(repo.intelligence_status || '')) return 'error'
  if (state === 'stale' || ['stale', 'not_ready'].includes(repo.intelligence_status || '')
    || repo.intelligence_current === false || repo.intelligence_ready === false) return 'warning'
  if (repo.intelligence_status === 'current' && repo.intelligence_ready === true && exactSource) return 'ready'
  if (state === 'current' || repo.intelligence_current === true) return 'ready'
  if (repo.intelligence_ready && fingerprint && fingerprint === repo.fingerprint) return 'ready'
  return repo.intelligence_ready ? 'readonly' : 'warning'
}

function freshnessLabel(
  repo: RepositorySummary,
  domain: 'snapshot' | 'memory' | 'intelligence' | 'index',
): string {
  const status = freshnessStatus(repo, domain)
  if (status === 'ready') return 'Current'
  if (status === 'error') return 'Unavailable'
  if (status === 'warning') return repo.rehydrated ? 'Refresh required' : 'Attention'
  return domain === 'index' ? 'Unverified' : 'Registered'
}

function repositoryReadiness(repo: RepositorySummary): string {
  if (repo.rehydrated) return 'warning'
  if (repo.memory_status === 'unavailable') return 'error'
  if (repo.pipeline_status === 'setup_incomplete' || repo.repair_required
    || (repo.qa_status && repo.qa_status !== 'current') || (repo.council_status && repo.council_status !== 'current')) return 'warning'
  if (freshnessStatus(repo, 'index') === 'error') return 'error'
  if (
    freshnessStatus(repo, 'snapshot') === 'ready'
    && freshnessStatus(repo, 'memory') === 'ready'
    && freshnessStatus(repo, 'intelligence') === 'ready'
    && freshnessStatus(repo, 'index') === 'ready'
  ) {
    return 'ready'
  }
  return 'readonly'
}

function formatUnixDate(value?: number | null): string {
  if (!value) return 'Not reported'
  return formatDate(new Date(value * 1000).toISOString())
}

export function RepositoriesPage() {
  const [searchParams] = useSearchParams()
  const selectedRepository = searchParams.get('repo') || ''
  const [state, setState] = useState<OverviewState>({
    repositories: [],
    refreshConfig: null,
  })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const loadOverview = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [repositoriesResult, refreshResult] = await Promise.all([
        apiFetch<RepositoryListResponse>('/v1/repositories'),
        apiFetch<RepositoryRefreshConfiguration>('/v1/repositories/refresh-config').catch(() => null),
      ])
      setState({
        repositories: repositoriesResult.repositories ?? [],
        refreshConfig: refreshResult,
      })
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Repository overview could not be loaded.')
      setState((current) => ({ ...current, repositories: [] }))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadOverview()
  }, [loadOverview])
  const summariesById = useMemo(
    () => new Map(state.repositories.map((repo) => [repo.repository_id, repo])),
    [state.repositories],
  )
  const registeredCount = state.repositories.length
  const verifiedIndexedCount = useMemo(
    () => state.repositories.filter((repo) => repositoryReadiness(repo) === 'ready').length,
    [state.repositories],
  )
  const totalFiles = useMemo(
    () => state.repositories.reduce((sum, repo) => sum + repo.file_count, 0),
    [state.repositories],
  )
  const totalBytes = useMemo(
    () => state.repositories.reduce((sum, repo) => sum + repo.total_bytes, 0),
    [state.repositories],
  )

  return (
    <div className="hive-console-page h-full overflow-y-auto">
      <div className="mx-auto max-w-7xl">
        <section aria-busy={loading} className="hive-page-intro">
          <div className="hive-page-toolbar">
            <div>
              <h2 className="hive-page-title">Repository overview</h2>
              <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-400">
                Current release evidence is separate from verified indexed snapshots, Repository Memory and Intelligence.
                Refresh, QA, Council, repair and deployment work is owned by backend automation and repository CI.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadOverview()}
              disabled={loading}
              className="hive-secondary-action"
            >
              {loading ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <RefreshCcw className="h-4 w-4" />}
              Refresh snapshots
            </button>
          </div>

          <div className="hive-console-metrics mt-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-hive-muted">Registered</p>
              <p className="mt-1 break-words text-lg font-semibold tabular-nums text-white">{loading ? 'Loading…' : error ? 'Unavailable' : `${registeredCount}/${GOVERNED_REPOSITORIES.length}`}</p>
            </div>
            <div className="min-w-0">
              <p className="text-xs font-medium text-hive-muted">Verified indexed snapshots</p>
              <p className="mt-1 break-words text-lg font-semibold tabular-nums text-white">
                {loading ? 'Loading…' : error ? 'Unavailable' : `${verifiedIndexedCount}/${GOVERNED_REPOSITORIES.length}`}
              </p>
            </div>
            <div className="min-w-0">
              <p className="text-xs font-medium text-hive-muted">Indexed files</p>
              <p className="mt-1 break-words text-lg font-semibold tabular-nums text-white">{loading ? 'Loading…' : error ? 'Unavailable' : totalFiles.toLocaleString()}</p>
            </div>
            <div className="min-w-0">
              <p className="text-xs font-medium text-hive-muted">Snapshot size</p>
              <p className="mt-1 break-words text-lg font-semibold tabular-nums text-white">{loading ? 'Loading…' : error ? 'Unavailable' : formatBytes(totalBytes)}</p>
            </div>
          </div>
          <p className="mt-3 text-xs text-slate-400">
            For alerts, scheduled executions and maintenance history, <Link to="/ops" className="text-cyan-200 underline">open Operations</Link>.
          </p>
        </section>

        {error && (
          <div role="alert" className="mt-4 rounded-xl border border-rose-400/20 bg-rose-400/8 px-4 py-3 text-sm text-rose-200">
            {error}
          </div>
        )}

        <EcosystemProductionPanel repositoryNeedsAttention={(repositoryId) => {
          const repo = summariesById.get(repositoryId)
          return loading || Boolean(error) || !repo || repositoryReadiness(repo) !== 'ready'
        }} renderRepositoryDetails={(repositoryId, latestObservedRevision) => {
          const repo = summariesById.get(repositoryId)
          const readiness = repo ? repositoryReadiness(repo) : 'unknown'
          const indexedRevision = repo?.source_commit_verified === true && /^[a-f0-9]{40}$/.test(repo.source_commit_sha || '')
            ? repo.source_commit_sha : undefined
          const revisionComparison = indexedRevision && latestObservedRevision
            ? (indexedRevision === latestObservedRevision ? 'Indexed revision matches latest observed revision'
              : 'Indexed revision differs from latest observed revision; snapshots follow their scheduled cadence')
            : 'Latest revision comparison unavailable'
          return (
            <div className="mt-3 space-y-2 border-t border-white/8 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>Stored snapshot evidence</span>
                <StatusBadge status={loading || error ? 'unknown' : readiness === 'readonly' ? 'warning' : readiness}
                  label={loading || error ? 'Unknown' : repo ? (readiness === 'ready' ? 'Verified' : 'Attention') : 'Missing'} compact />
              </div>
              {!loading && !error && !repo && <p className="leading-5 text-amber-200">No governed snapshot registered for this repository.</p>}
              {!loading && !error && repo && (
                <div>
                  <p className="text-xs text-slate-400">{revisionComparison}</p>
                  <details>
                  <summary className="cursor-pointer text-slate-300">Indexed snapshot, memory, intelligence and index</summary>
                  <p className="mt-2 break-words">{repo.source_filename ?? 'Source filename unavailable'}</p>
                  <div className="hive-console-grid mt-2">
                    {(['snapshot', 'memory', 'intelligence', 'index'] as const).map((domain) => (
                      <div key={domain} className="min-w-0 rounded-lg border border-white/8 p-2">
                        <p className="break-words capitalize">{domain === 'index' ? 'AI Search index' : domain}</p>
                        <StatusBadge status={freshnessStatus(repo, domain)} label={freshnessLabel(repo, domain)} compact />
                      </div>
                    ))}
                  </div>
                  <p className="mt-2">{repo.file_count.toLocaleString()} files · {formatBytes(repo.total_bytes)} · index v{repo.indexed_version}</p>
                  <p>Indexed {formatUnixDate(repo.updated_at)}</p>
                  {indexedRevision && <p className="break-all font-mono">Indexed SHA {indexedRevision}</p>}
                  {latestObservedRevision && <p className="break-all font-mono">Latest observed SHA {latestObservedRevision}</p>}
                  </details>
                </div>
              )}
            </div>
          )
        }} key={selectedRepository} initialQuery={selectedRepository} />
        <SageRepositoryObserver />
        <details className="ui-disclosure mt-4" open={selectedRepository ? true : undefined}>
          <summary>Pull request evidence</summary>
          <div className="ui-disclosure-body">
            <RepositoryGitHubStatus initialRepository={selectedRepository} />
          </div>
        </details>

        <details className="ui-disclosure mt-4">
          <summary>Snapshot automation configuration</summary>
          <div className="ui-disclosure-body">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="flex items-center gap-2 text-sm font-semibold text-white">
                <Bot className="h-4 w-4 text-cyan-300" /> Automation readiness
              </p>
              <p className="mt-1 text-xs leading-5 text-slate-500">
                The scheduled repository cycle replaces governed snapshots and runs the automated evidence pipeline.
                Manual upload and remediation controls are intentionally not exposed in HIVE-UI.
              </p>
            </div>
            <StatusBadge
              status={state.refreshConfig?.configured ? 'ready' : state.refreshConfig ? 'warning' : 'unknown'}
              label={state.refreshConfig?.configured ? 'Automation configured' : undefined}
              compact
            />
          </div>
          {state.refreshConfig && (
            <div className="mt-3 grid gap-2 text-xs text-slate-400 sm:grid-cols-3">
              <div className="rounded-xl border border-white/8 bg-hive-surface p-3">
                <span className="flex items-center gap-2 text-slate-500"><GitBranch className="h-3.5 w-3.5" /> Branch</span>
                <p className="mt-1 font-medium text-slate-200">{state.refreshConfig.branch}</p>
              </div>
              <div className="rounded-xl border border-white/8 bg-hive-surface p-3">
                <span className="flex items-center gap-2 text-slate-500"><Activity className="h-3.5 w-3.5" /> Trigger</span>
                <p className="mt-1 font-medium text-slate-200">{state.refreshConfig.trigger}</p>
              </div>
              <div className="rounded-xl border border-white/8 bg-hive-surface p-3">
                <span className="flex items-center gap-2 text-slate-500"><ShieldCheck className="h-3.5 w-3.5" /> Catalogue</span>
                <p className="mt-1 font-medium text-slate-200">
                  {state.refreshConfig.repository_count}/{state.refreshConfig.expected_repository_count} configured
                </p>
              </div>
            </div>
          )}
          </div>
        </details>

      </div>
    </div>
  )
}
