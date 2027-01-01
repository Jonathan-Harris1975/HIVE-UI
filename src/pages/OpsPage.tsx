import {
  Activity,
  BellRing,
  Database,
  HardDrive,
  LoaderCircle,
  Network,
  PlayCircle,
  RefreshCw,
  ShieldCheck,
  GitBranch,
  Trash2,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent } from 'react'
import { Link, useLocation } from 'react-router'
import { ScheduledWorkPanel } from '../components/EcosystemProductionPanel'
import { ConfirmDialog } from '../components/ConfirmDialog'
import {
  acknowledgeHIVENotification,
  AudioNotificationSettings,
  notifyNewHIVEEvents,
} from '../components/AudioNotificationSettings'
import { StatusBadge } from '../components/StatusBadge'
import { WorkflowGraph } from '../components/WorkflowGraph'
import { useAuth } from '../context/AuthContext'
import { useInspector } from '../context/InspectorContext'
import { ApiError, apiFetch, apiFetchWithMetadata } from '../lib/api'
import { formatDate } from '../lib/format'
import { weeklyEvidenceLabel, weeklyHistoryHtmlHref, weeklyReportHtmlHref, weeklyRepositoryReportHtmlHref } from '../lib/weekly-lifecycle-report'
import { isHistoricalLifecycleReport, isSnapshotFresh, verifiedReviewSnapshot } from '../lib/ops-action-policy'
import { GOVERNED_REPOSITORIES, healthEvidenceFresh } from '../lib/repositories'
import type {
  ExecutionPreviewResponse,
  OpsEventItem,
  OpsEventsResponse,
  HealthResponse,
  RepoHealthResponse,
  WorkflowGraphResponse,
  WorkflowNode,
  WorkflowTemplate,
  WorkflowTemplatesResponse,
  WeeklyLifecycleReportCurrentResponse,
} from '../types/api'

type OpsTab = 'overview' | 'workflow'

type DatabaseResetTarget = {
  id: string
  label: string
  kind: 'sql' | 'd1'
  enabled: boolean
}

type DatabaseResetPreview = {
  ok: boolean
  target?: string
  database_name?: string
  dialect?: string
  tables?: Array<{ name: string; rows: number }>
  total_rows?: number
  preserved_tables?: string[]
  preserves?: string[]
  message?: string
  unavailable?: unknown
}

type FlagStatus = 'ready' | 'not_ready' | 'disabled' | 'partial' | 'unknown'

interface FlagProps {
  label: string
  status: FlagStatus
  detail: string
  icon: typeof Activity
}

function flagTone(status: FlagStatus): string {
  if (status === 'ready') return 'border-emerald-300/15 bg-emerald-300/7 text-emerald-200'
  if (status === 'not_ready') return 'border-rose-300/15 bg-rose-300/7 text-rose-200'
  if (status === 'partial') return 'border-amber-300/15 bg-amber-300/7 text-amber-200'
  if (status === 'disabled') return 'border-violet-300/15 bg-violet-300/7 text-violet-200'
  return 'border-white/10 bg-white/[0.035] text-slate-300'
}

function Flag({ label, status, detail, icon: Icon }: FlagProps) {
  return (
    <article className="min-w-0 rounded-xl border border-white/8 bg-hive-panel/70 p-3">
      <div className="flex items-center gap-2.5">
        <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${flagTone(status)}`}>
          <Icon className="h-3.5 w-3.5" />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-xs font-semibold text-white">{label}</h3>
          <p className="mt-0.5 truncate text-xs text-slate-400" title={detail}>{detail}</p>
        </div>
        <StatusBadge status={status} variant="readiness" compact />
      </div>
    </article>
  )
}

function recordFrom(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key)
}

function configuredStatus(configured: unknown, enabled?: unknown): FlagStatus {
  if (enabled === false) return 'disabled'
  if (configured === true) return 'ready'
  if (configured === false) return enabled === undefined ? 'not_ready' : 'not_ready'
  return 'unknown'
}

function configuredText(status: FlagStatus, readyText: string, notReadyText: string, disabledText = 'Disabled by backend configuration'): string {
  if (status === 'ready') return readyText
  if (status === 'disabled') return disabledText
  if (status === 'not_ready') return notReadyText
  if (status === 'partial') return 'Partially configured; inspect backend health for the exact gap.'
  return 'Backend health contract did not include this helper flag.'
}

function OpsEventCard({ item, onInspect, onDelete, grouped = false }: {
  item: OpsEventItem; onInspect: () => void; onDelete: () => void; grouped?: boolean
}) {
  const severity = item.severity || 'warning'
  const border = severity === 'critical' ? 'border-rose-300/20' : severity === 'warning' ? 'border-amber-300/20' : 'border-cyan-300/15'
  return (
    <article className={`min-w-0 rounded-lg border ${border} bg-hive-surface px-3 py-2.5`}>
      <div className="flex items-start gap-2">
        <button
          type="button"
          onClick={onInspect}
          aria-label={`Inspect alert: ${item.title || item.event_type || 'Operational event'}`}
          className="min-w-0 flex-1 text-left transition hover:bg-hive-panel-deep"
        >
          <div className="flex min-w-0 items-start gap-2">
            <BellRing className={`mt-0.5 h-4 w-4 shrink-0 ${severity === 'critical' ? 'text-rose-300' : severity === 'warning' ? 'text-amber-300' : 'text-cyan-300'}`} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="min-w-0 break-words text-xs font-semibold text-white [overflow-wrap:anywhere]">{grouped ? 'Failure alert' : item.title || item.event_type || 'Operational event'}</h4>
                <StatusBadge status={severity} compact dotOnly={['critical', 'warning', 'info'].includes(severity)} />
              </div>
              <p className="mt-1 break-words text-xs leading-5 [overflow-wrap:anywhere] text-slate-400">{item.summary || 'No event summary returned.'}</p>
              <p className="mt-2 text-xs uppercase tracking-[0.12em] text-slate-400">{item.service || 'unknown service'} · {formatDate(item.occurred_at || item.received_at)}</p>
            </div>
          </div>
        </button>
        <button
          type="button"
          onClick={onDelete}
          aria-label={`Delete alert: ${item.title || item.event_type || 'Operational event'}`}
          title="Delete alert"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-rose-300/15 text-rose-200 hover:bg-rose-300/10"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>
    </article>
  )
}

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function stringFrom(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

export function OpsPage() {
  const { hash } = useLocation()
  const alertsRequested = hash === '#operational-alerts'
  const revealAlerts = useCallback((node: HTMLElement | null) => {
    if (node && alertsRequested) node.focus()
  }, [alertsRequested])
  const { refreshHealth } = useAuth()
  const { setPayload, setOpen } = useInspector()
  const [tab, setTab] = useState<OpsTab>('overview')
  const [health, setHealth] = useState<HealthResponse | null>(null)
  const [scheduledEvidence, setScheduledEvidence] = useState<RepoHealthResponse | null>(null)
  const [opsEvents, setOpsEvents] = useState<OpsEventsResponse | null>(null)
  const opsInboxRevision = useRef(0)
  const [lifecycleReport, setLifecycleReport] = useState<WeeklyLifecycleReportCurrentResponse | null>(null)
  const [weeklyReportOpenError, setWeeklyReportOpenError] = useState<string | null>(null)
  const [repositoryReportState, setRepositoryReportState] = useState<{ href: string; error?: string } | null>(null)
  const [reportHistory, setReportHistory] = useState<Array<Record<string, unknown>>>([])
  const [lifecycleReviews, setLifecycleReviews] = useState<Array<Record<string, unknown>>>([])
  const [unverifiedReviews, setUnverifiedReviews] = useState<Array<Record<string, unknown>>>([])
  const [reviewSourceObservedAt, setReviewSourceObservedAt] = useState<string | null>(null)
  const snapshotRefresh = useRef(false)
  const snapshotController = useRef<AbortController | null>(null)
  const [actionableDataError, setActionableDataError] = useState<string | null>(null)
  const [snapshotUpdatedAt, setSnapshotUpdatedAt] = useState<number | null>(null)
  const [freshnessNow, setFreshnessNow] = useState<number | null>(null)
  const [opsEventDeleteTarget, setOpsEventDeleteTarget] = useState<{ eventId?: string; title?: string; clearAll?: boolean } | null>(null)
  const [opsEventDeleteBusy, setOpsEventDeleteBusy] = useState(false)
  const [opsEventDeleteError, setOpsEventDeleteError] = useState<string | null>(null)
  const [opsEventActionMessage, setOpsEventActionMessage] = useState('')
  const observedEventIds = useRef<Set<string> | null>(null)
  const observedReviewIds = useRef<Set<string> | null>(null)
  useEffect(() => {
    if (opsEvents?.ok !== true || !Array.isArray(opsEvents.items)) return
    const items = opsEvents.items
    if (!observedEventIds.current) {
      observedEventIds.current = new Set(items.map((item) => item.event_id))
      return
    }
    const fresh = items.filter((item) => !observedEventIds.current?.has(item.event_id))
    items.forEach((item) => observedEventIds.current?.add(item.event_id))
    if (fresh.length) notifyNewHIVEEvents(fresh)
  }, [opsEvents])
  useEffect(() => {
    const items = lifecycleReviews
    if (!observedReviewIds.current) {
      observedReviewIds.current = new Set(items.map((item) => String(item.review_id)))
      return
    }
    const fresh = items.filter((item) => !observedReviewIds.current?.has(String(item.review_id)))
    items.forEach((item) => observedReviewIds.current?.add(String(item.review_id)))
    if (fresh.length) {
      notifyNewHIVEEvents(fresh.map((item) => ({
        event_id: String(item.review_id),
        event_type: 'review_required',
        severity: String(item.severity || 'warning'),
        details: { requires_action: true },
        title: String(item.title || 'Review required'),
        summary: String(item.summary || 'A decision is required.'),
      })))
    }
  }, [lifecycleReviews])
  const [templates, setTemplates] = useState<Record<string, WorkflowTemplate>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [databasePreviewError, setDatabasePreviewError] = useState<string | null>(null)
  const [resetTargets, setResetTargets] = useState<DatabaseResetTarget[]>([])
  const resetTargetsRead = useRef(false)
  const [selectedResetTarget, setSelectedResetTarget] = useState('')
  const [purgePreview, setPurgePreview] = useState<DatabaseResetPreview | null>(null)

  const [task, setTask] = useState('Prepare a safe, review-gated operational workflow plan.')
  const [repo, setRepo] = useState('HIVE')
  const [template, setTemplate] = useState('repo_debug')
  const [workflowPreset, setWorkflowPreset] = useState('')
  const [approvalState, setApprovalState] = useState('pending_review')
  const [graph, setGraph] = useState<WorkflowGraphResponse | null>(null)
  const [preview, setPreview] = useState<ExecutionPreviewResponse | null>(null)
  const [buildingGraph, setBuildingGraph] = useState(false)
  const [buildingPreview, setBuildingPreview] = useState(false)

  const loadOps = useCallback(async (background = false) => {
    if (snapshotRefresh.current) return
    snapshotRefresh.current = true
    const controller = new AbortController()
    snapshotController.current = controller
    if (!background) setLoading(true)
    setError(null)
    // SAGE's private HIVE relay has six concurrent connection slots and
    // rejects excess arrivals. Reserve capacity for session/other work:
    // verify mandatory evidence first, then read optional lanes in pairs.
    const deadline = AbortSignal.any([controller.signal, AbortSignal.timeout(28_000)])
    const read = async <T,>(path: string): Promise<T> => {
      deadline.throwIfAborted()
      const signal = AbortSignal.any([deadline, AbortSignal.timeout(20_000)])
      return apiFetch<T>(path, { signal })
    }
    try {
      // Health is a mandatory network read, shared with AuthContext's concurrent
      // session bootstrap. Do not issue a second sequential health request after
      // the snapshot has already received its evidence.
      const requiredRead = <T,>(label: string, read: Promise<T>): Promise<T> => read.catch((caught) => {
        throw new Error(`${label}: ${caught instanceof ApiError ? `HTTP ${caught.status || 'unavailable'}` : caught instanceof Error ? caught.message : 'Unavailable'}`)
      })
      const healthResult = await requiredRead('Runtime health', refreshHealth())
      if (typeof healthResult?.ok !== 'boolean') throw new Error('Runtime health response is unverified.')
      const templateResult = await requiredRead('Workflow templates', read<WorkflowTemplatesResponse>('/v1/workflow-graphs/templates'))
      if (templateResult?.ok !== true || !templateResult.templates || typeof templateResult.templates !== 'object' || Array.isArray(templateResult.templates)) {
        throw new Error('Workflow templates response is unverified.')
      }
      // Prioritise actionable evidence, not the historical ledger. A failed
      // optional read is explicitly unavailable and never certifies a zero.
      // A successful explicit inbox deletion supersedes any earlier
      // inbox read, even if other snapshot lanes are still completing.
      const inboxReadRevision = opsInboxRevision.current
      const [opsEventsResult, lifecycleReviewsResult] = await Promise.all([
        read<OpsEventsResponse>('/v1/system/ops-events?limit=30').catch(
          (caught): OpsEventsResponse => ({
            ok: false,
            error: caught instanceof Error ? caught.message : 'Ops events could not be loaded.',
          }),
        ),
        read<{ items?: Array<Record<string, unknown>> }>('/v1/system/lifecycle-reviews').catch(() => null),
      ])
      const [lifecycleResult, schedulerResult] = await Promise.all([
        read<WeeklyLifecycleReportCurrentResponse>('/v1/system/lifecycle-reports/current').catch(() => null),
        read<RepoHealthResponse>('/v1/system/repo-health?force_refresh=false').catch(() => null),
      ])
      const reportHistoryResult = await read<{ items?: Array<Record<string, unknown>> }>(
        '/v1/system/lifecycle-reports/history?limit=12',
      ).catch(() => ({ items: [] }))
      if (controller.signal.aborted) return
      const receivedAt = Date.now()
      setHealth(healthResult)
      setScheduledEvidence(schedulerResult)
      const inboxReadCurrent = inboxReadRevision === opsInboxRevision.current
      const inboxReadVerified = opsEventsResult.ok === true && Array.isArray(opsEventsResult.items)
      if (inboxReadCurrent) {
        setOpsEvents(inboxReadVerified
          ? opsEventsResult : { ok: false, error: 'Stored operational alerts could not be verified.' })
      }
      const reviewSnapshot = verifiedReviewSnapshot(lifecycleReviewsResult, Date.now())
      const historyVerified = lifecycleResult?.available !== true || isHistoricalLifecycleReport(lifecycleResult, Date.now())
      setLifecycleReport(historyVerified ? lifecycleResult : null)
      setLifecycleReviews(reviewSnapshot.items)
      setUnverifiedReviews(reviewSnapshot.unverified)
      setReviewSourceObservedAt(reviewSnapshot.observedAt)
      const actionableFailures = [
        !inboxReadCurrent || inboxReadVerified ? null : 'operational alerts',
        reviewSnapshot.status === 'verified' ? null : 'current human-review verification',
        historyVerified ? null : 'weekly historical report provenance',
      ].filter((value): value is string => value !== null)
      setActionableDataError(actionableFailures.length
        ? `${actionableFailures.join(' and ')} could not be loaded. Current status is unknown.`
        : null)
      setReportHistory(reportHistoryResult.items ?? [])
      setTemplates(templateResult.templates ?? {})
      setFreshnessNow(receivedAt)
      setSnapshotUpdatedAt(receivedAt)
    } catch (caught) {
      if (controller.signal.aborted) return
      // Clear the previous snapshot so a failed refresh cannot leave stale green status on screen.
      setHealth(null)
      setScheduledEvidence(null)
      setOpsEvents(null)
      setLifecycleReport(null)
      setLifecycleReviews([])
      setUnverifiedReviews([])
      setReviewSourceObservedAt(null)
      setReportHistory([])
      setTemplates({})
      setActionableDataError('Operations could not be refreshed. Alerts and review status are unknown until recovery.')
      setSnapshotUpdatedAt(null)
      setError(caught instanceof Error ? caught.message : 'Operations data could not be loaded.')
    } finally {
      if (snapshotController.current === controller) {
        snapshotController.current = null
        snapshotRefresh.current = false
        if (!controller.signal.aborted) setLoading(false)
      }
    }
  }, [refreshHealth])

  useEffect(() => {
    setFreshnessNow(Date.now())
    const timer = window.setInterval(() => setFreshnessNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])

  const operationalSnapshotFresh = freshnessNow === null || isSnapshotFresh(snapshotUpdatedAt, freshnessNow)

  useEffect(() => {
    if (!snapshotUpdatedAt || operationalSnapshotFresh) return
    setHealth(null)
    setScheduledEvidence(null)
    setOpsEvents(null)
    setLifecycleReport(null)
    setLifecycleReviews([])
    setUnverifiedReviews([])
    setReviewSourceObservedAt(null)
    setReportHistory([])
    setTemplates({})
    setSnapshotUpdatedAt(null)
    setActionableDataError('Operational data is stale. Current status is unknown; refresh before acting.')
    setError('Operational data is stale. Refresh to load a current HIVE snapshot.')
  }, [operationalSnapshotFresh, snapshotUpdatedAt])

  const deleteOpsEvents = useCallback(async () => {
    if (!opsEventDeleteTarget) return
    setOpsEventDeleteBusy(true)
    setOpsEventDeleteError(null)
    try {
      const query = opsEventDeleteTarget.clearAll
        ? '?clear_all=true'
        : `?event_id=${encodeURIComponent(opsEventDeleteTarget.eventId || '')}`
      const result = await apiFetch<{ ok: boolean }>(`/v1/system/ops-events${query}`, { method: 'DELETE' })
      if (result.ok !== true) throw new Error('Operational alerts were not deleted. Refresh and retry.')
      opsInboxRevision.current += 1
      const deletedId = opsEventDeleteTarget.eventId
      setOpsEvents((current) => {
        if (!current) return current
        const currentItems = current.items ?? []
        return {
          ...current,
          items: opsEventDeleteTarget.clearAll
            ? []
            : currentItems.filter((item) => item.event_id !== deletedId),
          count: opsEventDeleteTarget.clearAll
            ? 0
            : Math.max(0, (current.count ?? currentItems.length) - 1),
        }
      })
      setOpsEventActionMessage(opsEventDeleteTarget.clearAll ? 'All operational alerts deleted.' : 'Operational alert deleted.')
      setOpsEventDeleteTarget(null)
    } catch (caught) {
      setOpsEventDeleteError(caught instanceof Error ? caught.message : 'Operational alert could not be deleted.')
    } finally {
      setOpsEventDeleteBusy(false)
    }
  }, [opsEventDeleteTarget])

  const previewDatabaseReset = useCallback(async () => {
    if (!selectedResetTarget) return
    setDatabasePreviewError(null)
    setPurgePreview(null)
    try {
      const result = await apiFetch<DatabaseResetPreview>('/v1/db/purge-reset/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: selectedResetTarget }),
      })
      setPurgePreview(result)
      if (!result.ok) setDatabasePreviewError('A complete read-only row-count preview is unavailable. No data was changed.')
    } catch (caught) {
      setDatabasePreviewError(caught instanceof Error ? caught.message : 'The read-only preview could not be loaded.')
    }
  }, [selectedResetTarget])

  // The database preview is a collapsed, independent read-only tool.
  // Loading its targets only when requested avoids a cold-start relay burst.
  const loadResetTargets = useCallback(async () => {
    if (resetTargetsRead.current) return
    resetTargetsRead.current = true
    setDatabasePreviewError(null)
    try {
      const result = await apiFetch<{ ok: boolean; targets: DatabaseResetTarget[] }>('/v1/db/purge-reset/targets', {
        signal: AbortSignal.timeout(20_000),
      })
      if (result.ok !== true || !Array.isArray(result.targets)) throw new Error('Database preview targets could not be verified.')
      setResetTargets(result.targets)
      setSelectedResetTarget(current => result.targets.some(target => target.id === current && target.enabled)
        ? current : result.targets.find(target => target.enabled)?.id ?? '')
    } catch (caught) {
      setResetTargets([])
      setSelectedResetTarget('')
      setPurgePreview(null)
      setDatabasePreviewError(caught instanceof Error ? caught.message : 'Database preview targets could not be loaded.')
    } finally {
      resetTargetsRead.current = false
    }
  }, [])

  useEffect(() => {
    void loadOps()
    const refreshVisible = () => {
      if (document.visibilityState === 'visible') void loadOps(true)
    }
    // Continue the existing bounded refresh when the tab is hidden. Browsers may throttle it.
    const timer = window.setInterval(() => void loadOps(true), 60_000)
    document.addEventListener('visibilitychange', refreshVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refreshVisible)
      snapshotController.current?.abort()
      snapshotController.current = null
      snapshotRefresh.current = false
    }
  }, [loadOps])

  const templateEntries = useMemo(() => Object.entries(templates), [templates])
  const activeResetTarget = resetTargets.find((target) => target.id === selectedResetTarget)
  const adapterPolicy = useMemo(() => recordValue(health?.execution_adapter_policy), [health])
  const executionAdaptersEnabled = Boolean(health?.execution_adapters_enabled ?? adapterPolicy.enabled)
  const executionAdapterDetail = stringFrom(adapterPolicy.note) ?? (executionAdaptersEnabled
    ? 'Execution adapters are available for approved, allow-listed production handoffs'
    : 'Execution adapters are disabled by backend configuration')


  const storageFlags = recordFrom(health?.storage_flags)
  const r2Flags = recordFrom(storageFlags.r2)
  const sqlFlags = recordFrom(storageFlags.sql)
  const vectorizeFlags = recordFrom(storageFlags.vectorize)
  const embeddingsFlags = recordFrom(storageFlags.embeddings)
  const d1Flags = recordFrom(storageFlags.d1)

  const openrouterStatus: FlagStatus = health && hasOwn(health, 'openrouter_configured')
    ? configuredStatus(health.openrouter_configured)
    : 'unknown'
  const sqlStatus: FlagStatus = health && hasOwn(health, 'database_configured')
    ? configuredStatus(health.database_configured, sqlFlags.enabled)
    : 'unknown'
  const r2Status: FlagStatus = health && hasOwn(health, 'r2_configured')
    ? configuredStatus(health.r2_configured, r2Flags.enabled)
    : 'unknown'
  const vectorizeStatus: FlagStatus = health && hasOwn(health, 'vectorize_configured')
    ? configuredStatus(health.vectorize_configured, health.vectorize_enabled ?? vectorizeFlags.enabled)
    : 'unknown'
  const embeddingsStatus: FlagStatus = health && hasOwn(health, 'embeddings_configured')
    ? configuredStatus(health.embeddings_configured, health.embeddings_enabled ?? embeddingsFlags.enabled)
    : 'unknown'
  const d1Status: FlagStatus = health && hasOwn(health, 'd1_configured')
    ? configuredStatus(health.d1_configured, health.d1_enabled ?? d1Flags.enabled)
    : 'unknown'
  const executionStatus: FlagStatus = health ? (executionAdaptersEnabled ? 'ready' : 'disabled') : 'unknown'
  const laneCount = typeof r2Flags.ecosystem_lane_count === 'number' ? r2Flags.ecosystem_lane_count : null

  const flags: FlagProps[] = [
    {
      label: 'OpenRouter',
      status: openrouterStatus,
      detail: configuredText(openrouterStatus, 'Model gateway and routing policy', 'OpenRouter token is missing or not visible to HIVE'),
      icon: Network,
    },
    {
      label: 'SQL persistence',
      status: sqlStatus,
      detail: configuredText(sqlStatus, health?.database_dialect ? `${health.database_dialect} conversation store` : 'Conversation store configured', 'Conversation database is not configured'),
      icon: Database,
    },
    {
      label: 'R2 storage',
      status: r2Status,
      detail: configuredText(r2Status, laneCount ? `${laneCount} R2 ecosystem lanes registered` : 'Uploads and ecosystem artefacts', 'Primary R2 upload storage is not configured'),
      icon: HardDrive,
    },
    {
      label: 'Vector retrieval',
      status: vectorizeStatus,
      detail: configuredText(vectorizeStatus, 'Semantic file and chunk retrieval', 'Vectorize is enabled but missing account, token, or index', 'Vectorize is disabled'),
      icon: GitBranch,
    },
    {
      label: 'Embeddings',
      status: embeddingsStatus,
      detail: configuredText(embeddingsStatus, 'Vector generation provider', 'Embeddings are enabled but missing account, token, or model', 'Embeddings are disabled'),
      icon: Activity,
    },
    {
      label: 'D1 metadata',
      status: d1Status,
      detail: configuredText(d1Status, 'Previews and execution-review indexes', 'D1 is enabled but missing account, token, or database ID', 'D1 metadata is disabled'),
      icon: ShieldCheck,
    },
    { label: 'Execution adapters', status: executionStatus, detail: executionAdapterDetail, icon: PlayCircle },
  ]
  const integrationAttentionCount = flags.filter((flag) => flag.status === 'not_ready' || flag.status === 'partial').length
  const integrationUnknownCount = flags.filter((flag) => flag.status === 'unknown').length
  const integrationDisabledCount = flags.filter((flag) => flag.status === 'disabled').length

  function inspect(title: string, value: unknown, description = 'Read-only operational data from the HIVE backend.') {
    setPayload({ eyebrow: 'Operations', title, description, json: value })
    setOpen(true)
  }

  function inspectNode(node: WorkflowNode) {
    setPayload({
      eyebrow: 'Workflow node',
      title: node.label || node.id,
      description: node.summary,
      rows: [
        { label: 'Node ID', value: node.id },
        { label: 'Type', value: String(node.type || 'unknown') },
        { label: 'Status', value: String(node.status || 'unknown') },
      ],
      json: node,
    })
    setOpen(true)
  }

  async function buildGraph(event?: FormEvent) {
    event?.preventDefault()
    if (!task.trim()) return
    setBuildingGraph(true)
    setError(null)
    try {
      const response = await apiFetch<WorkflowGraphResponse>('/v1/workflow-graphs/build', {
        method: 'POST',
        body: JSON.stringify({
          task: task.trim(),
          repo: repo || null,
          workflow_preset: workflowPreset || null,
          template: template || null,
          limit: 8,
        }),
      })
      if (!response.ok) throw new Error(response.message || response.error_code || 'Workflow graph could not be built.')
      setGraph(response)
      setPreview(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Workflow graph could not be built.')
    } finally {
      setBuildingGraph(false)
    }
  }

  async function buildPreview() {
    if (!task.trim()) return
    setBuildingPreview(true)
    setError(null)
    try {
      const response = await apiFetch<ExecutionPreviewResponse>('/v1/execution-preview', {
        method: 'POST',
        body: JSON.stringify({
          task: task.trim(),
          repo: repo || null,
          workflow_preset: workflowPreset || null,
          template: template || null,
          approval_state: approvalState,
          limit: 8,
        }),
      })
      if (!response.ok) throw new Error(response.message || response.error_code || 'Execution preview could not be created.')
      setPreview(response)
      if (response.workflow_graph) setGraph(response.workflow_graph)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Execution preview could not be created.')
    } finally {
      setBuildingPreview(false)
    }
  }

  const tabs: Array<{ id: OpsTab; label: string }> = [
    { id: 'overview', label: 'Overview' },
    { id: 'workflow', label: 'Workflow lab' },
  ]
  const currentReportHtmlHref = weeklyReportHtmlHref(lifecycleReport?.report)
  const weeklyReportStatus = String((lifecycleReport?.report as Record<string, unknown> | undefined)?.overall_status || 'unknown')
  const openWeeklyReport = useCallback(async (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault()
    setWeeklyReportOpenError(null)
    if (!currentReportHtmlHref) return

    const reportWindow = window.open('about:blank', '_blank')
    if (!reportWindow) {
      setWeeklyReportOpenError('Allow pop-ups to open the weekly report.')
      return
    }
    reportWindow.opener = null
    reportWindow.document.title = 'Loading weekly report'
    reportWindow.document.body.textContent = 'Loading weekly report…'

    try {
      const response = await apiFetchWithMetadata<string>(currentReportHtmlHref)
      const mediaType = response.contentType?.split(';', 1)[0].trim().toLowerCase()
      if (mediaType !== 'text/html' || typeof response.data !== 'string' || !response.data.trimStart().startsWith('<!doctype html>')) {
        throw new Error('HIVE returned an invalid weekly report document.')
      }
      reportWindow.location.replace(`/api${currentReportHtmlHref}`)
    } catch {
      reportWindow.close()
      setWeeklyReportOpenError('The weekly HTML report could not be loaded. Refresh Operations and try again.')
    }
  }, [currentReportHtmlHref])

  async function openReportInPlace(event: MouseEvent<HTMLAnchorElement>, href: string, repository = false) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    if (repositoryReportState && !repositoryReportState.error) return
    setRepositoryReportState({ href })
    try {
      const response = await apiFetchWithMetadata<string>(href)
      const mediaType = response.contentType?.split(';', 1)[0].trim().toLowerCase()
      if (mediaType !== 'text/html' || typeof response.data !== 'string' || !/^<!doctype html>/i.test(response.data.trimStart())) {
        throw new Error('HIVE did not return a valid repository report document.')
      }
      setRepositoryReportState(null)
      window.location.assign(`/api${href}`)
    } catch (caught) {
      const message = caught instanceof ApiError && caught.status === 404
        ? repository ? 'This repository’s weekly HTML report is unavailable.' : 'This weekly HTML report is unavailable.'
        : caught instanceof ApiError && caught.status === 401
          ? 'Your HIVE session expired. Sign in and try again.'
          : 'The weekly HTML report could not be loaded. Try again.'
      setRepositoryReportState({ href, error: message })
    }
  }

  return (
    <div className="relative h-full min-w-0 overflow-y-auto p-4 [overflow-wrap:anywhere] sm:p-6 lg:p-8">
      <div className="mx-auto max-w-7xl">
        <section className="flex items-start justify-between gap-3 rounded-2xl border border-[#31536b] bg-hive-surface px-4 py-5 sm:px-6">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <p className="text-lg font-semibold text-white">HIVE runtime status</p>
              <StatusBadge status={health?.ok ? 'healthy' : health ? 'down' : loading ? 'checking' : 'unknown'} variant="operational" compact />
            </div>
            <p className="mt-0.5 text-xs text-slate-400 break-words">{health?.build ?? (loading ? 'checking…' : 'unavailable')} · {health?.env ?? 'environment unavailable'}</p>
            {snapshotUpdatedAt !== null && (
              <p className="mt-1 text-[11px] text-slate-400">
                Snapshot fetched <time data-testid="ops-snapshot-time" dateTime={new Date(snapshotUpdatedAt).toISOString()}>
                  {formatDate(new Date(snapshotUpdatedAt).toISOString())}
                </time> · refreshes automatically
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => void loadOps()}
            aria-label="Refresh operational status"
            title="Refresh status"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/8 bg-white/[0.04] text-slate-300 hover:bg-white/[0.07]"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </section>

        <div className="mt-4 grid grid-cols-2 gap-2 rounded-xl border border-[#25415b] bg-hive-surface p-2">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={[
                'min-h-11 rounded-lg px-3 py-2 text-sm font-medium transition',
                tab === item.id ? 'bg-cyan-300/10 text-cyan-100' : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-300',
              ].join(' ')}
            >
              {item.label}
            </button>
          ))}
        </div>

        {tab === 'overview' && (
          <details className="ui-disclosure mt-3">
            <summary>Notification preferences</summary>
            <div className="ui-disclosure-body">
              <AudioNotificationSettings />
            </div>
          </details>
        )}

        {error && (
          <div role="alert" className="mt-4 rounded-xl border border-rose-400/20 bg-rose-400/8 px-4 py-3 text-sm text-rose-200">
            {error} Operational status is unknown until a successful refresh.
          </div>
        )}

        {loading && !health ? (
          <div className="flex items-center justify-center py-20 text-slate-400"><LoaderCircle className="mr-2 h-5 w-5 animate-spin" /> Loading operational state</div>
        ) : tab === 'overview' ? (
          <>
            {actionableDataError && <p role="alert" className="mt-3 rounded-lg border border-amber-300/20 bg-amber-300/5 px-3 py-2 text-xs text-amber-100">{actionableDataError}</p>}
            <ScheduledWorkPanel
              sectionRef={revealAlerts}
              scheduler={
                scheduledEvidence?.ok === true && healthEvidenceFresh(scheduledEvidence.generated_at, freshnessNow ?? 0)
                  ? scheduledEvidence.repos?.find((item) => item.repo === 'MAST')
                  : undefined
              }
              alertEvidence={opsEvents}
              actionMessage={opsEventActionMessage}
              onClearAlerts={() => {
                setOpsEventDeleteError(null)
                setOpsEventDeleteTarget({ clearAll: true })
              }}
              renderAlert={(item, grouped) => (
                <OpsEventCard
                  item={item}
                  grouped={grouped}
                  onInspect={() => {
                    acknowledgeHIVENotification(item.event_id)
                    inspect(item.title || 'Operational event', item, item.summary)
                  }}
                  onDelete={() => {
                    setOpsEventDeleteError(null)
                    setOpsEventDeleteTarget({ eventId: item.event_id, title: item.title || item.event_type || 'Operational event' })
                  }}
                />
              )}
            />

            <section className="mt-3 rounded-2xl border border-white/8 bg-hive-panel/60 p-4" aria-labelledby="lifecycle-review-title">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 id="lifecycle-review-title" className="text-sm font-semibold text-white">
                    Needs My Review{actionableDataError ? '' : ` (${lifecycleReviews.length})`}
                  </h2>
                  <p className="mt-1 text-xs text-slate-400">
                    Only terminal states requiring a human decision appear here.
                  </p>
                </div>
                <StatusBadge
                  status={actionableDataError ? 'unknown' : lifecycleReviews.length ? 'warning' : 'ready'}
                  label={actionableDataError ? 'Unknown' : `${lifecycleReviews.length} verified open`}
                  compact
                />
              </div>
              {reviewSourceObservedAt && (
                <p className="mt-2 text-xs text-slate-400">
                  Persisted review evidence checked {formatDate(reviewSourceObservedAt)} against current GitHub heads.
                  An empty stored queue does not certify all CI workflows.
                </p>
              )}
              {unverifiedReviews.length > 0 && (
                <div className="mt-3 rounded-xl border border-amber-300/25 p-3 text-xs text-amber-100" role="alert">
                  <p className="font-medium">{unverifiedReviews.length} stored review(s) need source reconciliation.</p>
                  <p className="mt-1">These are not presented as current failures or silently discarded.</p>
                  <ul className="mt-2 list-disc space-y-1 pl-4">
                    {unverifiedReviews.map((item) => (
                      <li key={String(item.review_id)}>
                        {String(item.source || 'Unknown repository')} · {String(item.title || 'Review')}
                        {' '}({String(item.reason || 'source verification unavailable')})
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {lifecycleReviews.length ? (
                <div className="mt-3 grid gap-2">
                  {lifecycleReviews.map((review) => {
                    const evidence = recordFrom(review.evidence)
                    const proposal = recordFrom(review.proposal)
                    const reviewId = String(review.review_id)
                    return (
                      <article
                        key={reviewId}
                        className="rounded-xl border border-amber-300/15 bg-hive-surface p-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <h3 className="text-xs font-semibold text-white">
                              {String(review.title || 'Review required')}
                            </h3>
                            <p className="mt-1 text-xs text-slate-400">
                              {String(review.source)} · PR #{String(review.pr_number || 'unknown')} ·{' '}
                              {String(review.head_sha || '')}
                            </p>
                            <p className="mt-1 text-xs text-slate-300">
                              {String(review.summary || '')}
                            </p>
                          </div>
                          {typeof review.action_url === 'string' && (
                            <a
                              href={review.action_url}
                              target="_blank"
                              rel="noreferrer"
                              className="text-xs text-cyan-200 underline"
                            >
                              Open PR
                            </a>
                          )}
                        </div>
                        <details className="mt-3 rounded-lg border border-white/8 px-3 py-2">
                          <summary
                            onClick={() => acknowledgeHIVENotification(reviewId)}
                            className="cursor-pointer text-xs text-cyan-200"
                          >
                            Review details
                          </summary>
                          <div className="mt-2 grid gap-2 text-xs text-slate-300">
                            <p>Failed check: {String(evidence.failed_check || 'Not identified')}</p>
                            <p>
                              Repair attempts: {String(evidence.repair_attempts ?? 0)} · Human hold:{' '}
                              {String(evidence.human_hold ?? 'unknown')}
                            </p>
                            <p>
                              Proposed solution:{' '}
                              {String(proposal.proposed_solution || 'No safe solution recorded; Accept Fix is disabled.')}
                            </p>
                            <p>
                              Repair prompt: {String(proposal.repair_prompt || 'No repair prompt recorded.')}
                            </p>
                            <p>Risk / impact: {String(proposal.risk_impact || 'Not recorded')}</p>
                          </div>
                        </details>
                        <div className="mt-3">
                          <span className="text-xs text-slate-400">
                            Read-only review. Repair dispatch is owned by AIMS.
                          </span>
                        </div>
                      </article>
                    )
                  })}
                </div>
              ) : (
                <p className="mt-3 text-xs text-slate-400">
                  {actionableDataError ? 'Current review state is unknown.' : 'No unresolved human decision is recorded in the verified persisted queue.'}
                </p>
              )}
            </section>

            <section className="mt-3 rounded-2xl border border-white/8 bg-hive-panel/60 p-4" aria-labelledby="weekly-lifecycle-report-title">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 id="weekly-lifecycle-report-title" className="text-sm font-semibold text-white">
                    Weekly maintenance reports · historical
                  </h2>
                  <p className="mt-1 text-xs text-slate-400">
                    Historical CI and deployment evidence. For current status, <Link to="/repositories" className="text-cyan-200 underline">open Repositories</Link>. Council findings are separate.
                  </p>
                </div>
                {lifecycleReport?.available === true ? (
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-slate-300">Lifecycle evidence</span>
                    <StatusBadge status={weeklyReportStatus} compact />
                    {currentReportHtmlHref && (
                      <a
                        href={currentReportHtmlHref ? `/api${currentReportHtmlHref}` : undefined}
                        onClick={openWeeklyReport}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-lg border border-cyan-300/20 px-3 py-2 text-xs font-medium text-cyan-200 hover:bg-cyan-300/10"
                      >
                        View HTML report
                      </a>
                    )}
                    {weeklyReportOpenError && (
                      <p role="alert" className="text-xs text-rose-200">{weeklyReportOpenError}</p>
                    )}
                  </div>
                ) : (
                  <StatusBadge status="unknown" label="Not available" compact />
                )}
              </div>
              {lifecycleReport?.available === true ? (
                <p className="mt-2 text-xs text-slate-300">
                  Report {String((lifecycleReport.report as Record<string, unknown>)?.report_id || '')} ·
                  {' '}As at {formatDate(String(lifecycleReport.observed_at || ''))} · R2 key {String(lifecycleReport.r2_key || '')}
                </p>
              ) : (
                <div role={lifecycleReport?.available === false ? 'alert' : 'status'} aria-live="polite" className="mt-3 rounded-xl border border-amber-300/20 bg-amber-300/[0.05] px-3 py-2">
                  <p className="text-xs font-semibold text-amber-100">
                    {lifecycleReport?.available === false ? 'This week’s report is unavailable' : 'The report could not be loaded'}
                  </p>
                  <p className="mt-1 text-xs leading-5 text-amber-100/80">
                    {lifecycleReport?.available === false
                      ? 'No persisted report is available for this ISO week yet. The weekly report job needs checking; missing evidence remains unknown.'
                      : 'The weekly report could not be loaded. It will be checked again automatically.'}
                  </p>
                  {reportHistory.length > 0 && <p className="mt-1 text-xs text-slate-300">The previous persisted reports are expanded below for comparison.</p>}
                </div>
              )}
              {lifecycleReport?.available === true &&
                Array.isArray((lifecycleReport.report as Record<string, unknown>)?.repositories) && (
                  <details className="mt-3 rounded-lg border border-white/8 px-3 py-2" open={hash === '#weekly-lifecycle-report-title' ? true : undefined}>
                    <summary className="cursor-pointer text-xs text-cyan-200">Per-repository report evidence</summary>
                    <ul className="mt-3 grid gap-1 sm:grid-cols-2">
                    {(
                      (lifecycleReport.report as Record<string, unknown>)
                        .repositories as Array<Record<string, unknown>>
                    ).map((item) => {
                      const reportHref = weeklyRepositoryReportHtmlHref(lifecycleReport.report, item)
                      const reportState = reportHref && repositoryReportState?.href === reportHref ? repositoryReportState : null
                      const checking = reportState && !reportState.error
                      const repository = String(item.repository)
                      const lifecycleStatus = String(item.status).toUpperCase()
                      return (
                        <li key={repository} className="rounded-lg border border-white/6 px-3 py-2 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-x-3">
                            <span className="text-slate-300">{repository}</span>
                            <span className="flex flex-wrap items-center gap-x-2 text-slate-400">
                              <span>{String(item.evidence_count ?? 0)} evidence records</span>
                              {reportHref ? (
                                <a
                                  href={`/api${reportHref}`}
                                  onClick={(event) => void openReportInPlace(event, reportHref, true)}
                                  aria-label={`Open report for ${repository}`}
                                  className="inline-flex min-h-8 items-center text-cyan-200 underline underline-offset-2"
                                >
                                  Open report
                                </a>
                              ) : (
                                <span>Report unavailable</span>
                              )}
                            </span>
                          </div>
                          <dl className="mt-1 grid gap-1 text-slate-300">
                            <div><dt className="inline text-slate-400">Deployment: </dt><dd className="inline">{weeklyEvidenceLabel(item, 'deployment')}</dd></div>
                            <div><dt className="inline text-slate-400">Required CI/security: </dt><dd className="inline">{weeklyEvidenceLabel(item, 'required_checks')}</dd></div>
                            <div><dt className="inline text-slate-400">Coverage: </dt><dd className="inline">{weeklyEvidenceLabel(item, 'coverage')}</dd></div>
                          </dl>
                          {['SERVICE_BLOCKED', 'REVIEW_REQUIRED', 'RECOVERING'].includes(lifecycleStatus) && (
                            <p className="mt-1 text-slate-400">Lifecycle: <StatusBadge compact status={lifecycleStatus} /></p>
                          )}
                          {checking && <p role="status" className="mt-1 text-slate-300">Opening report…</p>}
                          {reportState?.error && <p role="alert" className="mt-1 text-rose-200">{reportState.error}</p>}
                        </li>
                      )
                    })}
                    </ul>
                  </details>
                )}
              {reportHistory.length > 0 && (
                <details open={lifecycleReport?.available === false} className="mt-3 rounded-lg border border-white/8 px-3 py-2">
                  <summary className="cursor-pointer text-xs text-cyan-200">
                    Report history ({reportHistory.length})
                  </summary>
                  <ul className="mt-2 grid gap-2">
                    {reportHistory.map((item) => {
                      const href = weeklyHistoryHtmlHref(item)
                      const reportState = href && repositoryReportState?.href === href ? repositoryReportState : null
                      const reportId = String(item.report_id)
                      const coverageUnverified = String(item.overall_status).toUpperCase() === 'COVERAGE_UNVERIFIED'
                      return (
                        <li key={reportId} className="text-xs text-slate-300">
                          <div className="flex flex-wrap items-center justify-between gap-x-3">
                            <span>
                              {reportId} · {coverageUnverified ? 'Coverage not verified' : String(item.overall_status)} ·{' '}
                              {item.evidence_complete === true ? 'complete' : 'incomplete'}
                            </span>
                            <span className="text-slate-500">{String(item.r2_key || '')}</span>
                            {href && (
                              <a
                                href={`/api${href}`}
                                onClick={(event) => void openReportInPlace(event, href)}
                                aria-label={`Open overview for ${reportId}`}
                                className="inline-flex min-h-8 items-center text-cyan-200 underline underline-offset-2"
                              >
                                Open overview
                              </a>
                            )}
                          </div>
                          {reportState && (
                            <p role={reportState.error ? 'alert' : 'status'} className="mt-1">
                              {reportState.error || 'Opening report…'}
                            </p>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                </details>
              )}
            </section>

            <details open={integrationAttentionCount > 0 || integrationUnknownCount > 0} className="group mt-3 rounded-2xl border border-white/8 bg-hive-panel/60">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3">
                <span className="text-sm font-semibold text-white">HIVE capability readiness</span>
                <span className="flex flex-wrap items-center justify-end gap-2 text-xs text-slate-400">
                  <span>{flags.filter((flag) => flag.status === 'ready').length}/{flags.length} ready</span>
                  {integrationAttentionCount > 0 && (
                    <span className="inline-flex items-center gap-1"><StatusBadge status="warning" label="Attention" compact />{integrationAttentionCount}</span>
                  )}
                  {integrationUnknownCount > 0 && (
                    <span className="inline-flex items-center gap-1"><StatusBadge status="unknown" compact />{integrationUnknownCount}</span>
                  )}
                  {integrationDisabledCount > 0 && <span>{integrationDisabledCount} disabled</span>}
                </span>
              </summary>
              <div className="grid grid-cols-1 gap-2 border-t border-white/6 p-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {flags.map((flag) => <Flag key={flag.label} {...flag} />)}
              </div>
            </details>

            <details className="group mt-3 rounded-2xl border border-rose-300/15 bg-rose-300/[0.025]"
              onToggle={event => { if (event.currentTarget.open) void loadResetTargets() }}>
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3">
                <span className="flex items-center gap-2 text-sm font-semibold text-slate-100"><Database className="h-4 w-4 text-slate-300" /> Database preview</span>
                <span className="text-[11px] text-slate-500">Read-only</span>
              </summary>
              <div className="border-t border-rose-300/10 p-4">
                <p className="text-xs leading-5 text-slate-400">
                  Preview row counts only. HIVE-UI cannot delete database data because this browser session does not establish an individual trusted operator identity.
                </p>
                <p className="mt-3 rounded-xl border border-amber-300/20 bg-amber-300/5 p-3 text-xs leading-5 text-amber-100" role="note">
                  This preview is read-only. Approved database resets must use the trusted operator channel.
                </p>
                <label className="mt-3 block text-xs font-medium text-slate-300" htmlFor="reset-target">Database to preview</label>
                <select
                  id="reset-target"
                  value={selectedResetTarget}
                  onChange={(event) => {
                    setSelectedResetTarget(event.target.value)
                    setPurgePreview(null)
                    setDatabasePreviewError(null)
                  }}
                  disabled={!resetTargets.length}
                  className="mt-1 h-10 w-full rounded-xl border border-white/10 bg-hive-surface px-3 text-sm text-white"
                >
                  {resetTargets.length === 0 && <option value="">No reset targets available</option>}
                  {resetTargets.map((target) => (
                    <option key={target.id} value={target.id} disabled={!target.enabled}>
                      {target.label}{target.enabled ? '' : ' (not configured)'}
                    </option>
                  ))}
                </select>
                {databasePreviewError && <p className="mt-2 text-xs text-rose-200" role="alert">{databasePreviewError}</p>}
                {purgePreview?.ok && purgePreview.target === selectedResetTarget && (
                  <div className="mt-3 rounded-xl border border-white/8 bg-hive-surface p-3">
                    <p className="text-xs font-semibold text-white">
                      Preview: {purgePreview.total_rows ?? 0} rows across {purgePreview.tables?.length ?? 0} tables
                    </p>
                    <ul className="mt-2 max-h-32 space-y-1 overflow-y-auto text-xs text-slate-400">
                      {purgePreview.tables?.map((table) => (
                        <li key={table.name} className="flex justify-between gap-3"><span className="truncate">{table.name}</span><span>{table.rows.toLocaleString()}</span></li>
                      ))}
                    </ul>
                    {purgePreview.preserved_tables?.length ? (
                      <p className="mt-2 text-[11px] text-slate-500">Preserved tables: {purgePreview.preserved_tables.join(', ')}</p>
                    ) : null}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => void previewDatabaseReset()}
                  disabled={!activeResetTarget?.enabled}
                  className="mt-3 flex h-9 w-full items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/5 px-4 text-xs font-semibold text-white disabled:opacity-50"
                >
                  Preview row counts
                </button>
                {purgePreview?.ok && purgePreview.target === selectedResetTarget && purgePreview.total_rows === 0 && (
                  <p className="mt-2 text-xs text-slate-400">No application rows were reported in this preview.</p>
                )}
              </div>
            </details>
          </>
        ) : (
          <section className="mt-5 grid gap-5 xl:grid-cols-[380px_minmax(0,1fr)]">
            <form onSubmit={buildGraph} className="h-fit rounded-2xl border border-white/8 bg-hive-panel/70 p-4 sm:p-5">
              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-cyan-300/70">Plan only</p>
              <h3 className="mt-2 text-lg font-semibold text-white">Workflow builder</h3>
              <label className="mt-5 block text-xs font-medium text-slate-400">Task</label>
              <textarea
                value={task}
                aria-label="Workflow task"
                onChange={(event) => setTask(event.target.value)}
                rows={3}
                className="mt-2 w-full resize-none rounded-xl border border-white/8 bg-hive-surface px-3 py-3 text-sm leading-6 text-white outline-none focus:border-cyan-300/30"
              />
              <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
                <label className="text-xs font-medium text-slate-400">Repository
                  <select
                    value={repo}
                    onChange={(event) => setRepo(event.target.value)}
                    className="mt-2 h-10 w-full rounded-xl border border-white/8 bg-hive-surface px-3 text-sm text-slate-300 outline-none"
                  >
                    {GOVERNED_REPOSITORIES.map((value) => <option key={value}>{value}</option>)}
                  </select>
                </label>
                <label className="text-xs font-medium text-slate-400">Template
                  <select
                    value={template}
                    onChange={(event) => setTemplate(event.target.value)}
                    className="mt-2 h-10 w-full rounded-xl border border-white/8 bg-hive-surface px-3 text-sm text-slate-300 outline-none"
                  >
                    {templateEntries.map(([id, item]) => <option key={id} value={id}>{item.label || id}</option>)}
                  </select>
                </label>
                <label className="text-xs font-medium text-slate-400">Workflow preset
                  <input
                    value={workflowPreset}
                    onChange={(event) => setWorkflowPreset(event.target.value)}
                    placeholder="Optional preset"
                    className="mt-2 h-10 w-full rounded-xl border border-white/8 bg-hive-surface px-3 text-sm text-slate-300 outline-none placeholder:text-slate-400"
                  />
                </label>
                <label className="text-xs font-medium text-slate-400">Approval state
                  <select
                    value={approvalState}
                    onChange={(event) => setApprovalState(event.target.value)}
                    className="mt-2 h-10 w-full rounded-xl border border-white/8 bg-hive-surface px-3 text-sm text-slate-300 outline-none"
                  >
                    {['pending_review', 'approved', 'needs_changes', 'rejected', 'archived'].map((value) => <option key={value} value={value}>{value.replace(/_/g, ' ')}</option>)}
                  </select>
                </label>
              </div>
              <div className="mt-5 grid gap-2 sm:grid-cols-2 xl:grid-cols-1">
                <button
                  type="submit"
                  disabled={!task.trim() || buildingGraph}
                  className="flex h-10 items-center justify-center gap-2 rounded-xl bg-hive-accent px-4 text-xs font-semibold text-hive-accent-deep disabled:opacity-50"
                >
                  {buildingGraph ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Network className="h-4 w-4" />} Build graph
                </button>
                <button
                  type="button"
                  onClick={() => void buildPreview()}
                  disabled={!task.trim() || buildingPreview}
                  className="flex h-10 items-center justify-center gap-2 rounded-xl border border-violet-300/20 bg-violet-300/8 px-4 text-xs font-medium text-violet-100 disabled:opacity-50"
                >
                  {buildingPreview ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <PlayCircle className="h-4 w-4" />} Preview statuses
                </button>
              </div>
              <p
                className="mt-4 text-xs leading-5 text-slate-400"
              >This screen builds plans and quick status previews. To save a plan as a review-gated record or manage saved previews, open <Link
                to="/execution-reviews"
                className="text-cyan-300 hover:underline"
              >Execution Reviews</Link> or <Link
                to="/execution"
                className="text-cyan-300 hover:underline"
              >Execution Plan</Link>.</p>
            </form>

            <div className="space-y-5">
              <section className="rounded-2xl border border-white/8 bg-hive-panel/70 p-4 sm:p-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-[0.2em] text-hive-muted">Workflow graph</p>
                    <h3 className="mt-2 text-lg font-semibold text-white">{graph?.template ? templates[graph.template]?.label || graph.template : 'No graph built yet'}</h3>
                    {graph?.risk_summary && <p className="mt-1 text-xs text-slate-400">Highest candidate risk: {String(graph.risk_summary.highest_risk || 'unknown')}</p>}
                  </div>
                  {graph && <StatusBadge status={graph.requires_approval ? 'review_required' : 'planned'} />}
                </div>
                <div className="mt-5"><WorkflowGraph nodes={graph?.nodes ?? []} edges={graph?.edges ?? []} onInspect={inspectNode} /></div>
              </section>

              {preview && (
                <section className="rounded-2xl border border-white/8 bg-hive-panel/70 p-4 sm:p-5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-[0.2em] text-violet-300/70">Execution preview</p>
                      <h3 className="mt-2 text-lg font-semibold text-white">Step statuses</h3>
                      <p className="mt-1 text-xs text-slate-400">Blocked steps: {preview.blocked_count ?? 0}</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <StatusBadge status={preview.approval_state} />
                      <StatusBadge
                        status={preview.can_execute_now ? 'ready_for_execution' : (preview.blocked_count ?? 0) > 0 ? 'blocked' : 'pending_review'}
                        label={preview.can_execute_now ? 'Ready for handoff' : `${preview.blocked_count ?? 0} blocked`}
                      />
                      <StatusBadge status={preview.adapter_execution_enabled ? 'active' : 'disabled'} label={preview.adapter_execution_enabled ? 'Adapters enabled' : 'Adapters disabled'} />
                    </div>
                  </div>
                  <div className="mt-5 space-y-2">
                    {(preview.step_statuses ?? []).map((step) => (
                      <button
                        key={step.node_id}
                        type="button"
                        onClick={() => inspect(step.label || step.node_id, step, step.summary)}
                        className="grid w-full gap-3 rounded-2xl border border-white/8 bg-hive-surface p-4 text-left sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
                      >
                        <span>
                          <span className="block text-sm font-medium text-white">{step.label || step.node_id}</span>
                          <span className="mt-1 block text-xs leading-5 text-slate-400">{step.summary || step.blocker || 'No additional detail.'}</span>
                        </span>
                        <StatusBadge status={step.status} compact />
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </div>
          </section>
        )}
      </div>
      <ConfirmDialog
        open={Boolean(opsEventDeleteTarget)}
        title={opsEventDeleteTarget?.clearAll ? 'Delete all operational alerts?' : 'Delete this operational alert?'}
        summary={opsEventDeleteTarget?.clearAll
          ? 'This permanently removes every operational alert from the HIVE inbox and cannot be undone.'
          : 'This permanently removes the selected alert from the HIVE inbox and cannot be undone.'}
        objectName={opsEventDeleteTarget?.clearAll ? 'All stored operational alerts' : opsEventDeleteTarget?.title}
        systems={['HIVE event inbox']}
        confirmLabel={opsEventDeleteBusy ? 'Deleting…' : opsEventDeleteTarget?.clearAll ? 'Delete all alerts' : 'Delete alert'}
        tone="destructive"
        busy={opsEventDeleteBusy}
        error={opsEventDeleteError}
        onConfirm={() => void deleteOpsEvents()}
        onCancel={() => setOpsEventDeleteTarget(null)}
      />

    </div>
  )
}
