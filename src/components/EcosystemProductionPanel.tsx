import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { LoaderCircle, RefreshCcw } from 'lucide-react'
import { apiFetch } from '../lib/api'
import { formatDate } from '../lib/format'
import { GOVERNED_REPOSITORIES, OBSERVATION_ONLY_REPOSITORIES, VISIBLE_REPOSITORIES } from '../lib/repositories'
import { SignalLamp, StatusBadge } from './StatusBadge'
import type { OpsEventItem, OpsEventsResponse, RepoHealthItem } from '../types/api'

type Gate = { state?: string; status?: string; run_id?: number | null }
type RepositoryEvidence = {
  repository_id: string
  state: string
  runtime_state: string
  health_status?: string
  readiness_status?: string
  readiness?: { status?: string; detail?: string; http_status?: number | null }
  detail?: string
  gate_evidence?: {
    sha?: string | null
    reason?: string
    verification_status?: string
    required_workflows?: Record<string, Gate>
    deployment?: Gate & { workflow?: string }
    additional_workflows_complete?: boolean
    additional_workflow_failures?: Array<{ workflow: string; status: string; run_id?: number }>
  }
}
type ProductionReport = {
  ok: boolean
  generated_at?: string
  state: string
  release_decision: string
  reason?: string
  repositories: RepositoryEvidence[]
}

const STALE_AFTER_MS = 120_000
const REFRESH_AFTER_MS = 90_000
const tone = (state?: string) => state === 'GREEN' ? 'ready' : state === 'BLOCKED' ? 'error' : state === 'DEGRADED' ? 'warning' : 'unknown'
const productionLabel = (state?: string) => state === 'GREEN' ? 'Ready' : state === 'BLOCKED' ? 'Blocked' : state === 'DEGRADED' ? 'Degraded' : 'Unknown'
const runtimeLabel = (state?: string) => state === 'GREEN' ? 'Ok' : productionLabel(state)

// Keep release decisions independent of presentation, including during a rolling backend upgrade.
function releasePresentation(item?: RepositoryEvidence): { status: string; label: string } {
  if (!item) return { status: 'unknown', label: 'Unknown' }
  if (item.runtime_state === 'BLOCKED') return { status: 'error', label: 'Blocked' }
  const evidence = item.gate_evidence
  const gates = [...Object.values(evidence?.required_workflows || {}), evidence?.deployment]
  const observed = gates.map((gate) => gate?.status)
  const failed = gates.some((gate) => gate?.state === 'BLOCKED')
    || observed.some((status) => ['failure', 'timed_out', 'startup_failure', 'action_required'].includes(status || ''))
  if (item.state === 'BLOCKED' || failed || evidence?.verification_status === 'FAILED') {
    return { status: 'error', label: failed || evidence?.verification_status === 'FAILED' ? 'Release verification failed' : 'Blocked' }
  }
  if (item.runtime_state !== 'GREEN') return { status: 'warning', label: 'Runtime not verified' }
  if (item.state === 'GREEN') return { status: 'ready', label: 'Ready' }
  if (evidence?.verification_status === 'UNAVAILABLE' || observed.includes('unavailable')) {
    return { status: 'unknown', label: 'Evidence unavailable' }
  }
  if (evidence?.verification_status === 'IN_PROGRESS' || observed.includes('pending')) {
    return { status: 'checking', label: 'Verification in progress' }
  }
  if (evidence?.verification_status === 'AWAITING_EVIDENCE' || observed.includes('missing')) {
    return { status: 'unknown', label: 'Awaiting verification' }
  }
  return { status: 'unknown', label: 'Release unverified' }
}

function gateSummary(item?: RepositoryEvidence): string {
  const evidence = item?.gate_evidence
  if (!evidence) return 'No current gate summary.'
  if (evidence.verification_status) return evidence.reason || 'No current gate summary.'
  // Older backends combine missing evidence and failure; display individual receipts instead.
  const entries = Object.entries(evidence.required_workflows || {})
  if (evidence.deployment) entries.push([evidence.deployment.workflow || 'Deployment verification', evidence.deployment])
  const outstanding = entries.filter(([, gate]) => gate.status !== 'success')
  if (outstanding.length) return outstanding.map(([name, gate]) => name + ': ' + (gate.status || 'unverified')).join('; ')
  return item?.state === 'GREEN' ? 'Required release evidence verified.' : 'Release evidence not fully verified.'
}
function gateTone(gates: Gate[]): string {
  if (!gates.length) return 'unknown'
  if (gates.some((gate) => gate.state === 'BLOCKED' || ['failure', 'timed_out', 'startup_failure', 'action_required'].includes(gate.status || ''))) return 'failed'
  if (gates.every((gate) => gate.status === 'success')) return 'ready'
  if (gates.some((gate) => ['pending', 'queued', 'in_progress', 'requested'].includes(gate.status || ''))) return 'checking'
  return 'unknown'
}
const decisionLabel = (decision?: string) => decision === 'ALLOW' ? 'Allowed' : decision === 'BLOCK' ? 'Blocked' : decision || 'Unknown'

export function EcosystemProductionPanel({ renderRepositoryDetails, repositoryNeedsAttention, initialQuery = '' }: {
  renderRepositoryDetails?: (id: string) => ReactNode; repositoryNeedsAttention?: (id: string) => boolean; initialQuery?: string
}) {
  const [report, setReport] = useState<ProductionReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now)
  const [query, setQuery] = useState(initialQuery)
  const [filter, setFilter] = useState<'all' | 'attention' | 'ready' | 'unknown'>('all')
  const [sortBy, setSortBy] = useState<'attention' | 'name'>('attention')
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const request = useRef<AbortController | null>(null)
  const lastStarted = useRef(0)
  const load = useCallback(async () => {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    lastStarted.current = Date.now()
    setLoading(true)
    setError(null)
    try {
      const result = await apiFetch<ProductionReport>('/v1/system/production-manager', {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(65_000)]),
      })
      if (controller.signal.aborted) return
      if (result.ok !== true || !Array.isArray(result.repositories)) throw new Error('Production evidence is unavailable.')
      setReport(result)
      setNow(Date.now())
    } catch (caught) {
      if (!controller.signal.aborted) {
        setReport(null)
        setError(caught instanceof Error ? caught.message : 'Production evidence could not be loaded.')
      }
    } finally {
      if (request.current === controller) {
        request.current = null
        setLoading(false)
      }
    }
  }, [])
  useEffect(() => {
    void load()
    const refreshVisible = () => {
      const currentTime = Date.now()
      setNow(currentTime)
      if (document.visibilityState === 'visible' && currentTime - lastStarted.current >= REFRESH_AFTER_MS) void load()
    }
    const timer = window.setInterval(refreshVisible, 15_000)
    document.addEventListener('visibilitychange', refreshVisible)
    window.addEventListener('focus', refreshVisible)
    return () => {
      const controller = request.current
      request.current = null
      controller?.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refreshVisible)
      window.removeEventListener('focus', refreshVisible)
    }
  }, [load])
  const observed = Date.parse(report?.generated_at || '')
  const stale = !Number.isFinite(observed) || now - observed > STALE_AFTER_MS || observed > now + 60_000
  const byId = useMemo(
    () => new Map((report?.repositories || []).map((item) => [item.repository_id, item])),
    [report],
  )
  const complete = report?.repositories.length === GOVERNED_REPOSITORIES.length
    && GOVERNED_REPOSITORIES.every((id) => byId.has(id))
  const current = Boolean(report && complete && !stale)
  const governedEvidence = report?.repositories.filter((item) => GOVERNED_REPOSITORIES.includes(item.repository_id)) || []
  const incomplete = governedEvidence.filter((item) => item.gate_evidence?.additional_workflows_complete !== true).length
  const warnings = governedEvidence.reduce((total, item) => total + (item.gate_evidence?.additional_workflow_failures?.length || 0), 0)
  const runtimeHealthy = current ? report!.repositories.filter((item) => item.runtime_state === 'GREEN').length : null
  const attentionRank = (id: string) => {
    const item = byId.get(id)
    if (!current || !item) return 1
    const presentation = releasePresentation(item)
    if (presentation.status === 'error' || item.runtime_state === 'BLOCKED') return 0
    if (item.state !== 'GREEN' || item.runtime_state !== 'GREEN' || item.gate_evidence?.additional_workflows_complete !== true
      || item.gate_evidence?.additional_workflow_failures?.length
      || gateTone(Object.values(item.gate_evidence?.required_workflows || {})) !== 'ready'
      || !item.gate_evidence?.deployment || gateTone([item.gate_evidence.deployment]) !== 'ready' || repositoryNeedsAttention?.(id)) return 1
    return 2
  }
  const hasUnknownEvidence = (id: string) => {
    const item = byId.get(id)
    if (!current || !item) return true
    return releasePresentation(item).status === 'unknown' || tone(item.runtime_state) === 'unknown'
      || gateTone(Object.values(item.gate_evidence?.required_workflows || {})) === 'unknown'
      || !item.gate_evidence?.deployment || gateTone([item.gate_evidence.deployment]) === 'unknown'
  }
  const isObservationOnly = (id: string) => OBSERVATION_ONLY_REPOSITORIES.includes(id)
  const repositoryIds = VISIBLE_REPOSITORIES.filter((id) => {
    const textMatches = id.toLowerCase().includes(query.trim().toLowerCase())
    if (isObservationOnly(id)) return textMatches && (filter === 'all' || filter === 'unknown')
    const rank = attentionRank(id)
    const statusMatches = filter === 'all' || (filter === 'unknown' && hasUnknownEvidence(id))
      || (filter === 'attention' && current && rank < 2) || (filter === 'ready' && current && rank === 2)
    return textMatches && statusMatches
  }).sort((left, right) => sortBy === 'name' ? left.localeCompare(right) : (isObservationOnly(left) ? 1 : attentionRank(left))
    - (isObservationOnly(right) ? 1 : attentionRank(right)) || left.localeCompare(right))
  // Explicit search/filter/sort shows every matching result. Only the default
  // attention-first overview condenses currently verified healthy repositories.
  const groupReady = current && filter === 'all' && sortBy === 'attention' && !query.trim()
  const readyIds = groupReady ? repositoryIds.filter(id => !isObservationOnly(id) && attentionRank(id) === 2) : []
  const observationIds = groupReady ? repositoryIds.filter(isObservationOnly) : []
  const visibleIds = groupReady ? repositoryIds.filter(id => !isObservationOnly(id) && attentionRank(id) < 2) : repositoryIds
  function renderCard(id: string) {
    // No approved private SAGE CI receipt or deployment-provenance route is
    // available to this UI. Never look up SAGE in the governed report.
    if (isObservationOnly(id)) return (
      <article key={id} aria-label={id + ' observation-only repository'} className="hive-repository-card min-w-0 border bg-hive-surface p-3 text-xs text-slate-400">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-semibold text-white">{id}</h4>
          <StatusBadge status="unavailable" label="Observation unavailable" compact />
        </div>
        <div className="hive-gate-grid" aria-label={id + ' evidence summary'}>
          {['Runtime', 'CI', 'Deploy'].map(label => (
            <div key={label}><span>{label}</span><StatusBadge status="unavailable" label={label + ' evidence: unavailable'} /></div>
          ))}
        </div>
        <p className="mt-2 font-medium text-slate-300">Observation only</p>
        <p className="mt-1 leading-5">No scoped CI receipt or verified deployment provenance is available to this console.
          Runtime and release status are not inferred.</p>
        <p className="mt-2 leading-5">Excluded from the eight governed release, repair and snapshot/index scopes.</p>
      </article>
    )
    const item = byId.get(id)
    const gates = item?.gate_evidence
    const presentation = releasePresentation(item)
    const ci = current ? gateTone(Object.values(gates?.required_workflows || {})) : 'unknown'
    const deployment = current && gates?.deployment ? gateTone([gates.deployment]) : 'unknown'
    const runtime = current ? tone(item?.runtime_state) : 'unknown'
    return (
      <article key={id} className="hive-repository-card min-w-0 border bg-hive-surface p-3 text-xs text-slate-400">
        <div className="flex items-center justify-between gap-2">
          <h4 className="font-semibold text-white">{id}</h4>
          <StatusBadge status={current ? presentation.status : 'unknown'} label={current ? presentation.label : 'Unknown'} compact />
        </div>
        <div className="hive-gate-grid" aria-label={id + ' evidence summary'}>
          {([['Runtime', runtime], ['CI', ci], ['Deploy', deployment]] as const).map(([label, status]) => (
            <div key={label}><span>{label}</span><StatusBadge status={status} label={label + ' evidence: ' + status} /></div>
          ))}
        </div>
        {current && repositoryNeedsAttention?.(id) && <p className="mt-2 text-amber-200">Snapshot or index evidence needs review.</p>}
        {current && gates?.additional_workflows_complete !== true && (
          <p className="mt-2 text-amber-200">Additional workflow discovery is incomplete.</p>
        )}
        {current && (gates?.additional_workflow_failures || []).map((failure) => (
          <p key={failure.workflow} className="mt-2 break-words text-amber-200">{failure.workflow}: {failure.status}</p>
        ))}
        <details className="mt-2" open={expanded[id] ?? (id === initialQuery || (current && attentionRank(id) < 2))}
          onToggle={(event) => {
            const open = event.currentTarget.open
            setExpanded((prior) => prior[id] === open ? prior : { ...prior, [id]: open })
          }}>
          <summary className="cursor-pointer py-2 text-slate-300">Detailed evidence</summary>
        <p className="mt-2">Runtime: {current ? runtimeLabel(item?.runtime_state) : 'Not verified'}</p>
        <p className="mt-1">Deployment: {current ? gates?.deployment?.status || 'Unknown' : 'Not verified'}</p>
        {renderRepositoryDetails?.(id)}
        {current && item?.runtime_state !== 'GREEN' && (
          <div className="mt-2 text-amber-200">
            <p>Health: {item?.health_status || 'Unknown'} · Readiness: {item?.readiness_status || 'Unknown'}</p>
            <p className="mt-1 leading-5">{item?.readiness?.detail || item?.detail || 'Runtime evidence is not healthy or not verified.'}</p>
            {item?.readiness?.http_status && <p>Readiness HTTP {item.readiness.http_status}</p>}
          </div>
        )}
        {current && item?.state !== 'GREEN' && <p className="mt-2 leading-5">CI/deployment: {gateSummary(item)}</p>}
        <details className="mt-2">
          <summary className="cursor-pointer text-slate-300">Evidence and workflow receipts</summary>
          {gates?.sha && <p className="mt-1 font-mono">Commit {gates.sha.slice(0, 12)}</p>}
          {current && item?.state === 'GREEN' && <p className="mt-1 leading-5">CI/deployment: {gateSummary(item)}</p>}
          {Object.entries(gates?.required_workflows || {}).map(([name, gate]) => (
            <p key={name} className="mt-1">{name}: {gate.status || 'Unknown'}</p>
          ))}

          {!current && (gates?.additional_workflow_failures || []).map((failure) => (
            <p key={failure.workflow} className="mt-2 break-words">Historical: {failure.workflow}: {failure.status}</p>
          ))}
          {!gates && <p className="mt-1">No current evidence received.</p>}
        </details>
        </details>
      </article>
    )
  }

  return (
    <section id="ecosystem-production-readiness" aria-label="Ecosystem production readiness" className="hive-console-panel mt-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-white">Production readiness and governed repositories</h3>
          <p className="mt-1 max-w-3xl text-xs leading-5 text-slate-400">
            Eight governed repositories and one observation-only repository (SAGE).
            Runtime, release and snapshot readiness below apply to the governed eight only.
            A current snapshot describes indexed code; it does not certify production delivery.
          </p>
        </div>
        <button type="button" onClick={() => void load()} disabled={loading}
          className="hive-secondary-action">
          {loading ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <RefreshCcw className="h-4 w-4" />}
          Refresh production evidence
        </button>
      </div>
      <div role="status" aria-live="polite" className="mt-3 flex flex-wrap items-center gap-3 text-xs text-slate-400">
        <StatusBadge
          status={current ? (report?.state === 'DEGRADED' ? 'unknown' : tone(report?.state)) : 'unknown'}
          label={loading && !current ? 'Checking' : current
            ? (report?.state === 'DEGRADED' ? 'Verification or runtime evidence incomplete' : productionLabel(report?.state))
            : 'Unknown'}
        />
        <span>Release decision: {current ? decisionLabel(report?.release_decision) : 'Not verified'}</span>
        <span>Runtime health: {current ? `${runtimeHealthy}/${GOVERNED_REPOSITORIES.length} healthy` : 'Not verified'}</span>
        {report?.generated_at && <span>Observed {formatDate(report.generated_at)}</span>}
      </div>
      <p className="mt-2 max-w-4xl text-xs leading-5 text-slate-500">
        Runtime health means the service responded. Release gates and snapshot freshness are independent evidence.
      </p>
      {loading && !current && (
        <p role="status" aria-live="polite" className="mt-3 text-xs text-slate-300">
          Checking live runtime and release evidence. No status is inferred until the complete report is current.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 rounded-xl border border-rose-300/20 bg-rose-300/8 px-3 py-2 text-xs text-rose-100">
          Production evidence unavailable: {error} No release decision or runtime health is inferred.
        </p>
      )}
      {report && !current && (
        <p role="status" className="mt-3 rounded-xl border border-amber-300/20 bg-amber-300/7 px-3 py-2 text-xs text-amber-100">
          Evidence is stale or incomplete. Runtime health and release readiness are unknown until a complete, current report is available.
        </p>
      )}
      {incomplete > 0 && <p className="mt-3 text-xs text-amber-200">Additional workflow discovery is incomplete for {incomplete} repositories; further failures may be unobserved.</p>}
      {warnings > 0 && (
        <p className="mt-3 rounded-xl border border-amber-300/15 bg-amber-300/5 px-3 py-2 text-xs text-amber-100">
          {warnings} additional workflow failure(s) need attention, separate from the required release gates.
        </p>
      )}
      <div className="hive-filter-grid mt-3">
        <label className="text-xs text-slate-400">Find repository
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by repository name"
            className="hive-console-field mt-1.5"
          />
        </label>
        <label className="text-xs text-slate-400">Show
          <select
            value={filter}
            onChange={(event) => setFilter(event.target.value as typeof filter)}
            className="hive-console-field mt-1.5"
          >
            <option value="all">All repositories</option><option value="attention">Needs attention</option><option value="ready">Ready</option><option value="unknown">Unknown</option>
          </select>
        </label>
        <label className="text-xs text-slate-400">Sort
          <select
            value={sortBy}
            onChange={(event) => setSortBy(event.target.value as typeof sortBy)}
            className="hive-console-field mt-1.5"
          >
            <option value="attention">Attention first</option><option value="name">Name</option>
          </select>
        </label>
        <p role="status" aria-live="polite" className="text-xs text-slate-500 col-span-full">Showing {repositoryIds.length} of {VISIBLE_REPOSITORIES.length} repositories</p>
      </div>
      {visibleIds.length > 0 && (
        <div className="hive-console-grid mt-3" role="group" aria-label={groupReady ? 'Repositories needing attention' : 'Matching repositories'}>
          {groupReady && <h4 className="col-span-full text-sm font-semibold text-white">Needs attention</h4>}
          {visibleIds.map(renderCard)}
        </div>
      )}
      {observationIds.length > 0 && (
        <div role="group" aria-label="Observation-only repositories" className="hive-console-grid mt-3">
          <h4 className="col-span-full text-sm font-semibold text-white">Observation only</h4>
          {observationIds.map(renderCard)}
        </div>
      )}
      {groupReady && readyIds.length > 0 && (
        <details className="ui-disclosure mt-3">
          <summary>
            <span>{readyIds.length} repositories with current evidence</span>
            <StatusBadge status="ready" label="Current" compact />
          </summary>
          <div className="ui-disclosure-body hive-console-grid">{readyIds.map(renderCard)}</div>
        </details>
      )}
      {groupReady && !visibleIds.length && readyIds.length > 0 && (
        <p className="mt-2 text-xs text-hive-muted">No exceptions in the reported current evidence for the eight governed repositories.</p>
      )}
      {!repositoryIds.length && (
        <p className="mt-3 rounded-hive border border-white/8 bg-hive-surface p-3 text-sm text-slate-400">
          No repositories match these filters. Change the search or status filter.
        </p>
      )}
    </section>
  )
}

type JobReceipt = { job: string; group?: string; ok: boolean; finished_at?: string; operation_status?: string | null }
function isJobReceipt(value: unknown): value is JobReceipt {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<JobReceipt>
  return typeof item.job === 'string' && typeof item.ok === 'boolean'
}

// MAST alerts include job + runKey, while the health summary retains only the
// latest receipt per job, without a run key. Group by the verified source/job,
// never claim that a historical alert describes the same execution.
function scheduledAlertJob(item: OpsEventItem): string | null {
  if (item.source !== 'mast_runtime' || item.service !== 'MAST' || item.event_type !== 'scheduled_job_failure') return null
  const job = item.details?.job
  return typeof job === 'string' && job.length > 0 && job.length <= 160 ? job : null
}

type ActivityRow =
  | { kind: 'receipt'; receipt: JobReceipt; alerts: OpsEventItem[] }
  | { kind: 'alert'; alert: OpsEventItem }

function alertPriority(item: OpsEventItem): number {
  return item.severity === 'critical' ? 0 : item.severity === 'info' ? 2 : 1
}

function rowPriority(row: ActivityRow): number {
  if (row.kind === 'alert') return alertPriority(row.alert)
  return Math.min(row.receipt.ok ? 2 : 1, ...row.alerts.map(alertPriority))
}

function rowTime(row: ActivityRow): number {
  return (Date.parse(row.kind === 'alert'
    ? row.alert.occurred_at || row.alert.received_at || ''
    : row.receipt.finished_at || '') || 0)
}

// Counts and row outcomes are content, not optional lamp legends.
function ActivityBadge({ status, label }: { status: 'failed' | 'critical' | 'completed' | 'warning' | 'unknown' | 'info'; label: string }) {
  const tone = status === 'failed' || status === 'critical' ? 'bg-rose-300' : status === 'completed' ? 'bg-emerald-300'
    : status === 'warning' ? 'bg-amber-300' : status === 'info' ? 'bg-cyan-300' : 'bg-slate-500'
  const activeLens = tone === 'bg-rose-300' ? 'red' : tone === 'bg-emerald-300' ? 'green' : 'amber'
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-xs text-slate-300">
      <SignalLamp tone={tone} activeLens={activeLens} />
      <span className="min-w-0 break-words [overflow-wrap:anywhere]">{label}</span>
    </span>
  )
}

export function ScheduledWorkPanel({
  scheduler, alertEvidence, renderAlert, onClearAlerts, actionMessage, sectionRef,
}: {
  scheduler?: RepoHealthItem
  alertEvidence?: OpsEventsResponse | null
  renderAlert?: (item: OpsEventItem, grouped: boolean) => ReactNode
  onClearAlerts?: () => void
  actionMessage?: string
  sectionRef?: Ref<HTMLElement>
}) {
  const payload = scheduler?.operational?.payload
  const receipts = Array.isArray(payload?.recent_jobs) ? payload.recent_jobs.filter(isJobReceipt) : []
  const alertsKnown = alertEvidence?.ok === true && Array.isArray(alertEvidence.items)
  const alerts = alertsKnown ? alertEvidence.items ?? [] : []
  const reportedAlerts = alertsKnown && typeof alertEvidence.count === 'number' && alertEvidence.count > alerts.length
    ? alertEvidence.count : alerts.length
  const alertCountLabel = reportedAlerts > alerts.length ? `${alerts.length} of ${reportedAlerts} reported alerts shown`
    : alerts.length ? `${alerts.length} recent alerts` : 'No alerts recorded'
  const receiptJobs = new Set(receipts.map((receipt) => receipt.job))
  const alertsByJob = new Map<string, OpsEventItem[]>()
  const standalone: ActivityRow[] = []
  for (const alert of alerts) {
    const job = scheduledAlertJob(alert)
    if (job && receiptJobs.has(job)) {
      alertsByJob.set(job, [...(alertsByJob.get(job) ?? []), alert])
    } else {
      standalone.push({ kind: 'alert', alert })
    }
  }
  const rows: ActivityRow[] = receipts.map((receipt) => ({ kind: 'receipt', receipt, alerts: alertsByJob.get(receipt.job) ?? [] }))
  const exceptions = [...standalone, ...rows.filter((row) => row.kind === 'receipt' && (!row.receipt.ok || row.alerts.length))]
    .sort((left, right) => rowPriority(left) - rowPriority(right) || rowTime(right) - rowTime(left))
  const successful = rows.filter((row) => row.kind === 'receipt' && row.receipt.ok && !row.alerts.length)
    .sort((left, right) => rowTime(right) - rowTime(left))
  const failedCount = receipts.filter((item) => !item.ok).length
  const renderRow = (row: ActivityRow) => {
    if (row.kind === 'alert') return <li key={`alert-${row.alert.event_id}`} className="min-w-0">{renderAlert?.(row.alert, false)}</li>
    const item = row.receipt
    return (
      <li key={`receipt-${item.job}`} className="min-w-0 rounded-lg border border-white/8 bg-hive-surface px-3 py-2.5 text-xs">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-2 gap-y-1">
          <h4 className="min-w-0 flex-1 basis-36 break-words font-semibold text-slate-200 [overflow-wrap:anywhere]">{item.job}</h4>
          <ActivityBadge status={item.ok ? 'completed' : 'failed'} label={item.ok ? 'Succeeded' : 'Failed'} />
        </div>
        <p className="mt-1 text-slate-400">{item.group || 'Unassigned group'} · {formatDate(item.finished_at)}</p>
        {item.operation_status && <p className="mt-1 break-words leading-5 text-slate-300 [overflow-wrap:anywhere]">{item.operation_status}</p>}
        {row.alerts.length > 0 && (
          <details className="mt-2 border-t border-white/8 pt-1">
            <summary className="flex min-h-10 cursor-pointer items-center justify-between gap-2 text-cyan-100">
              <span>Stored failure alerts ({row.alerts.length})</span>
              <ActivityBadge status={row.alerts.some((alert) => alert.severity === 'critical') ? 'critical' : 'warning'}
                label={row.alerts.some((alert) => alert.severity === 'critical') ? 'Critical' : 'Attention'} />
            </summary>
            <p className="mb-2 text-slate-400">Earlier or current failure events for this job; not confirmed as the same execution.</p>
            <div className="grid gap-2">{row.alerts.map((alert) => (
              <div className="min-w-0" key={alert.event_id}>{renderAlert?.(alert, true)}</div>
            ))}</div>
          </details>
        )}
      </li>
    )
  }
  return (
    <section
      ref={sectionRef} id="operational-alerts" tabIndex={-1} aria-label="Operational activity"
      className="mt-3 min-w-0 rounded-xl border border-white/8 bg-hive-panel/60 p-3 sm:p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-white">Operational activity</h2>
          <p className="mt-1 text-xs leading-5 text-slate-400">Latest job receipts and stored alerts, together. Historical evidence, not live readiness or proof of delivery.</p>
        </div>
        <span className="text-xs text-slate-400">Last scheduler tick: {formatDate(typeof payload?.last_tick_at === 'string' ? payload.last_tick_at : null)}</span>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 border-y border-white/8 py-2 text-xs">
        {receipts.length ? (
          <ActivityBadge status={failedCount ? 'failed' : 'completed'}
            label={failedCount ? `Failed execution${failedCount === 1 ? '' : 's'}: ${failedCount} of ${receipts.length}` : `${receipts.length} successful receipts`} />
        ) : <ActivityBadge status="unknown" label="Scheduled receipts unavailable" />}
        {alertEvidence !== undefined && (
          <ActivityBadge status={!alertsKnown ? 'unknown' : alerts.some((item) => item.severity === 'critical') ? 'critical' : alerts.length ? 'warning' : 'info'}
            label={!alertsKnown ? 'Alerts unavailable' : alertCountLabel} />
        )}
      </div>
      {actionMessage && <p role="status" className="mt-2 text-xs text-emerald-200">{actionMessage}</p>}
      {exceptions.length > 0 ? (
        <>
          <h3 className="mt-3 text-xs font-semibold text-slate-300">Exceptions and notices ({exceptions.length})</h3>
          <ul className="mt-2 grid min-w-0 gap-2 md:grid-cols-2">{exceptions.slice(0, 6).map(renderRow)}</ul>
          {exceptions.length > 6 && (
            <details className="mt-2 rounded-lg border border-white/8 px-3 py-2">
              <summary className="min-h-8 cursor-pointer text-xs text-cyan-100">More exceptions and notices ({exceptions.length - 6})</summary>
              <ul className="mt-2 grid min-w-0 gap-2 md:grid-cols-2">{exceptions.slice(6).map(renderRow)}</ul>
            </details>
          )}
        </>
      ) : (
        <p className="mt-3 text-xs text-slate-400" role="status">
          {receipts.length && alertsKnown ? 'No exceptions or notices in the recorded evidence.' : 'No exceptions are displayed from the available evidence.'}
        </p>
      )}
      {successful.length > 0 && (
        <details className="mt-3 rounded-lg border border-white/8 px-3 py-2">
          <summary className="min-h-8 cursor-pointer text-xs text-cyan-100">Successful work ({successful.length})</summary>
          <ul className="mt-2 grid min-w-0 gap-2 md:grid-cols-2">{successful.map(renderRow)}</ul>
        </details>
      )}
      {alerts.length > 0 && onClearAlerts && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/8 pt-3">
          <p className="min-w-0 max-w-sm text-xs leading-5 text-slate-400">Clearing stored alerts does not repair jobs or remove receipts.</p>
          <button type="button" aria-label="Delete all operational alerts" onClick={onClearAlerts}
            className="min-h-10 rounded-lg border border-rose-300/15 px-3 py-2 text-xs font-medium text-rose-200 hover:bg-rose-300/10">Delete all alerts</button>
        </div>
      )}
    </section>
  )
}
