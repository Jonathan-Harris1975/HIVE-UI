import { AlertCircle, Boxes, LoaderCircle, Plug, RefreshCcw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { EmptyState } from '../components/EmptyState'
import { StatusBadge } from '../components/StatusBadge'
import { apiFetch } from '../lib/api'
import { isHiveManagedR2Source } from '../lib/storagePolicy'
import type { BucketSummary, BucketsResponse, ConnectorReport, ConnectorsResponse } from '../types/api'

function connectorLabel(name: string): string {
  if (name === 'cloudflare_ai_search') return 'Cloudflare AI Search'
  if (name === 'cloudflare_r2') return 'Cloudflare R2'
  if (name === 'openrouter') return 'OpenRouter'
  if (name === 'github') return 'GitHub'
  return name.replace(/_/g, ' ')
}

function connectorStatus(connector: ConnectorReport): string {
  if (connector.configured === false) return 'not_configured'
  if (connector.configured !== true) return 'unknown'
  if (connector.authenticated === false) return 'blocked'
  if (connector.authenticated !== true) return 'unknown'
  if (connector.healthy === false) return 'down'
  if (connector.healthy !== true) return 'unknown'
  return 'healthy'
}

function connectorNeedsAttention(connector: ConnectorReport): boolean {
  const status = connectorStatus(connector)
  if (status === 'blocked' || status === 'down' || status === 'unknown' || Boolean(connector.error)) return true
  if (connector.configured && typeof connector.diagnostics?.reason === 'string' && connector.diagnostics.reason.trim()) return true
  const diagnostics = connector.diagnostics
  if (connector.name !== 'cloudflare_ai_search') return false
  return ['paused_instance_count', 'indexing_error_count', 'stats_failure_count'].some(key => {
    const count = diagnostics?.[key]
    return typeof count === 'number' && count > 0
  })
}

export function IntegrationsPage() {
  const [connectors, setConnectors] = useState<ConnectorReport[]>([])
  const [connectorsLoading, setConnectorsLoading] = useState(true)
  const [connectorsError, setConnectorsError] = useState<string | null>(null)

  const [buckets, setBuckets] = useState<BucketSummary[]>([])
  const [bucketsLoading, setBucketsLoading] = useState(true)
  const [bucketsError, setBucketsError] = useState<string | null>(null)

  const loadConnectors = useCallback(async () => {
    setConnectorsLoading(true)
    setConnectorsError(null)
    try {
      const response = await apiFetch<ConnectorsResponse>('/v1/connectors')
      setConnectors(response.connectors ?? [])
    } catch (caught) {
      setConnectorsError(caught instanceof Error ? caught.message : 'Connector status could not be loaded.')
      setConnectors([])
    } finally {
      setConnectorsLoading(false)
    }
  }, [])

  const loadBuckets = useCallback(async () => {
    setBucketsLoading(true)
    setBucketsError(null)
    try {
      const response = await apiFetch<BucketsResponse>('/v1/buckets')
      if (response.ok === false) throw new Error('R2 bucket availability could not be verified.')
      const normalised = (response.buckets ?? [])
        .map((item) =>
          typeof item === 'string'
            ? { bucket: item, configured: true, access_mode: 'unknown' }
            : item,
        )
        .filter((item) => isHiveManagedR2Source(item.lane, item.bucket))
      setBuckets(normalised)
    } catch (caught) {
      setBucketsError(caught instanceof Error ? caught.message : 'Bucket list could not be loaded.')
      setBuckets([])
    } finally {
      setBucketsLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadConnectors()
    void loadBuckets()
  }, [loadConnectors, loadBuckets])

  const attention = connectors.filter(connectorNeedsAttention)
  const healthy = connectors.filter(c => connectorStatus(c) === 'healthy' && !connectorNeedsAttention(c))
  const unconfigured = connectors.filter(c => connectorStatus(c) === 'not_configured' && !connectorNeedsAttention(c))
  const bucketRank = (bucket: BucketSummary) => bucket.configured !== true
    || (bucket.readable !== true && bucket.writable !== true) ? 0 : 1
  const orderedBuckets = [...buckets].sort((a, b) => bucketRank(a) - bucketRank(b) || a.bucket.localeCompare(b.bucket))
  const renderConnector = (connector: ConnectorReport) => {
    const aiSearchDiagnostics = connector.name === 'cloudflare_ai_search' ? connector.diagnostics : null
    const aiSearchTotal = typeof aiSearchDiagnostics?.instance_count === 'number' ? aiSearchDiagnostics.instance_count : null
    const aiSearchActive = typeof aiSearchDiagnostics?.active_instance_count === 'number' ? aiSearchDiagnostics.active_instance_count : null
    const aiSearchPaused = typeof aiSearchDiagnostics?.paused_instance_count === 'number' ? aiSearchDiagnostics.paused_instance_count : 0
    const aiSearchErrors = typeof aiSearchDiagnostics?.indexing_error_count === 'number' ? aiSearchDiagnostics.indexing_error_count : 0
    const aiSearchStatsFailures = typeof aiSearchDiagnostics?.stats_failure_count === 'number' ? aiSearchDiagnostics.stats_failure_count : 0
    const aiSearchInstances = Array.isArray(aiSearchDiagnostics?.instances) ? aiSearchDiagnostics.instances : []
    const pausedNames = aiSearchInstances
      .filter((item) => item && typeof item === 'object' && 'paused' in item && item.paused === true)
      .map((item) => String('name' in item && item.name ? item.name : 'id' in item ? item.id : 'unknown'))
    const errorNames = aiSearchInstances
      .filter((item) => item && typeof item === 'object' && 'error' in item && typeof item.error === 'number' && item.error > 0)
      .map((item) => `${String('name' in item && item.name ? item.name : 'id' in item ? item.id : 'unknown')} (${String(item.error)})`)

    const status = connectorStatus(connector)
    const displayStatus = status === 'healthy' && connectorNeedsAttention(connector) ? 'warning' : status
    const labels: Record<string, string> = {
      healthy: 'Healthy', warning: 'Review', blocked: 'Blocked', down: 'Unavailable', unknown: 'Unknown', not_configured: 'Not configured',
    }
    return (
      <article key={connector.name} className="hive-console-panel">
        <div className="flex items-start justify-between gap-3">
          <h4 className="min-w-0 break-words text-sm font-semibold text-white">{connectorLabel(connector.name)}</h4>
          <span className="hive-status-text"><StatusBadge status={displayStatus} label={labels[displayStatus]} compact /></span>
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5 text-xs text-slate-400">
          <span className="rounded-full border border-white/10 px-2 py-0.5">
            {connector.configured === true ? 'Configured' : connector.configured === false ? 'Not configured' : 'Configuration unknown'}
          </span>
          <span className="rounded-full border border-white/10 px-2 py-0.5">
            {connector.authenticated === true ? 'Authenticated' : connector.authenticated === false ? 'Not authenticated' : 'Authentication unknown'}
          </span>
          {aiSearchTotal !== null && (
            <span className="rounded-full border border-cyan-300/15 bg-cyan-300/7 px-2 py-0.5 text-cyan-100">
              {aiSearchActive ?? aiSearchTotal}/{aiSearchTotal} AI Search indexes active
            </span>
          )}
        </div>
        {connector.capabilities.length > 0 && (
          <p className="mt-2 text-xs text-slate-500">{connector.capabilities.join(' · ')}</p>
        )}
        {aiSearchPaused > 0 && (
          <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-200">
            <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
            {aiSearchPaused} AI Search index{aiSearchPaused === 1 ? ' is' : 'es are'} paused{pausedNames.length ? `: ${pausedNames.join(', ')}` : '.'}
          </p>
        )}
        {aiSearchErrors > 0 && (
          <p className="mt-2 flex items-start gap-1.5 text-xs text-rose-300">
            <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
            {aiSearchErrors} AI Search indexing error{aiSearchErrors === 1 ? '' : 's'}{errorNames.length ? `: ${errorNames.join(', ')}` : '.'}
          </p>
        )}
        {aiSearchStatsFailures > 0 && (
          <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-200">
            <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
            Indexing statistics could not be verified for {aiSearchStatsFailures} AI Search index{aiSearchStatsFailures === 1 ? '' : 'es'}.
          </p>
        )}
        {(connector.error || (typeof connector.diagnostics?.reason === 'string' ? connector.diagnostics.reason : null)) && (
          <p className="mt-2 flex items-start gap-1.5 text-xs text-rose-300">
            <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" /> {connector.error || String(connector.diagnostics?.reason)}
          </p>
        )}
        {connector.rate_limit && (
          <details className="mt-2 text-xs text-slate-500">
            <summary className="cursor-pointer text-slate-400">Rate limit</summary>
            <pre className="mt-1 overflow-x-auto rounded-lg bg-hive-canvas p-2 font-mono text-xs">
              {JSON.stringify(connector.rate_limit, null, 2)}
            </pre>
          </details>
        )}
      </article>
    )
  }


  return (
    <div className="hive-console-page h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl">
        <section className="hive-page-intro">
          <div className="hive-page-toolbar">
            <div>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">
                Live status for every external connector HIVE talks to, plus the governed R2 buckets HIVE is allowed to access.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                void loadConnectors()
                void loadBuckets()
              }}
              className="hive-secondary-action"
            >
              <RefreshCcw className="h-4 w-4" /> Refresh
            </button>
          </div>
        </section>

        <section className="mt-6">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-slate-400">
              <Plug className="h-4 w-4" /> Connectors
            </h3>
            {!connectorsLoading && connectors.length > 0 && (
              <span className="rounded-full border border-white/10 px-2.5 py-1 text-xs text-slate-400">
                {attention.length} to review · {healthy.length} healthy
              </span>
            )}
          </div>

          {connectorsError && (
            <div className="mt-3 rounded-xl border border-rose-400/20 bg-rose-400/8 px-4 py-3 text-sm text-rose-200">{connectorsError}</div>
          )}

          {connectorsLoading ? (
            <div className="mt-4 flex items-center justify-center py-12 text-slate-400">
              <LoaderCircle className="mr-2 h-5 w-5 animate-spin" /> Loading connectors
            </div>
          ) : connectors.length === 0 ? (
            !connectorsError && (
              <div className="mt-3">
                <EmptyState icon={<Plug className="h-5 w-5" />} title="No connectors reported." />
              </div>
            )
          ) : (
            <>
              {attention.length > 0 ? (
                <div className="hive-console-grid mt-3" role="group" aria-label="Connectors needing review">
                  <h4 className="col-span-full text-sm font-semibold text-white">Needs review</h4>
                  {attention.map(renderConnector)}
                </div>
              ) : <p className="mt-2 text-xs text-hive-muted">No connector exceptions in the reported evidence.</p>}
              {healthy.length > 0 && (
                <details className="ui-disclosure mt-3">
                  <summary><span>Healthy connectors ({healthy.length})</span><StatusBadge status="healthy" compact /></summary>
                  <div className="ui-disclosure-body hive-console-grid">{healthy.map(renderConnector)}</div>
                </details>
              )}
              {unconfigured.length > 0 && (
                <details className="ui-disclosure mt-3">
                  <summary><span>Not configured ({unconfigured.length})</span><StatusBadge status="not_configured" compact /></summary>
                  <div className="ui-disclosure-body hive-console-grid">{unconfigured.map(renderConnector)}</div>
                </details>
              )}
            </>
          )}
        </section>

        <section className="mt-8">
          <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-slate-400">
            <Boxes className="h-4 w-4" /> Accessible R2 buckets
          </h3>
          {bucketsError && (
            <div className="mt-3 rounded-xl border border-rose-400/20 bg-rose-400/8 px-4 py-3 text-sm text-rose-200">{bucketsError}</div>
          )}
          {bucketsLoading ? (
            <div className="mt-4 flex items-center justify-center py-12 text-slate-400">
              <LoaderCircle className="mr-2 h-5 w-5 animate-spin" /> Loading buckets
            </div>
          ) : buckets.length === 0 ? (
            !bucketsError && (
              <div className="mt-3">
                <EmptyState icon={<Boxes className="h-5 w-5" />} title="No buckets accessible." body="This deployment has no configured R2 buckets, or hidden buckets are filtered out." />
              </div>
            )
          ) : (
            <div className="hive-console-grid mt-3">
              {orderedBuckets.map((bucket) => {
                const status = bucket.configured === false
                  ? 'not_configured'
                  : bucket.writable
                    ? 'healthy'
                    : bucket.readable
                      ? 'ready'
                      : bucket.readable === false && bucket.writable === false ? 'degraded' : 'unknown'
                return (
                  <article key={`${bucket.lane ?? 'bucket'}:${bucket.bucket}`} className="rounded-xl border border-white/8 bg-white/[0.025] px-3 py-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="break-words text-xs font-medium text-slate-100">{bucket.bucket}</p>
                        <p className="mt-0.5 text-xs text-slate-500">
                          {bucket.lane ? `${bucket.lane.replace(/_/g, ' ')} · ` : ''}{bucket.access_mode ?? 'unknown access'}
                        </p>
                      </div>
                      <StatusBadge status={status} variant="readiness" compact />
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
