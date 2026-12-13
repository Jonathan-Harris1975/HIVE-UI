import { StatusBadge } from './StatusBadge'

interface EvidenceAvailability {
  status?: string
  reason?: string
  summary?: string
  url?: string | null
}

export interface GitHubReviewDetail {
  schema_version: number
  repository: string
  number: number
  head_sha: string
  base_sha: string
  snapshot_id: string
  snapshot_expires_at: string
  observed_at?: string
  title?: string
  change_summary?: string
  risk: EvidenceAvailability & { policy_version?: string | null; risk?: string; eligibility?: string; reasons?: string[] }
  changed_paths?: { path: string; status?: string; additions?: number; deletions?: number; url?: string | null }[]
  checks?: { name: string; head_sha?: string; status?: string; conclusion?: string | null; app?: string; url?: string | null; required?: boolean }[]
  statuses?: { name: string; state?: string; actor?: string; url?: string | null }[]
  reviews?: { actor: string; state: string; head_sha?: string; findings?: string; url?: string | null }[]
  independent_review_requirements?: EvidenceAvailability
  deployment_impact?: EvidenceAvailability
  rollback?: EvidenceAvailability
  eligible_for_decision: boolean
  blocked_reasons?: string[]
  evidence_state?: string
}

export interface GitHubDecisionOutcome {
  observed_at?: string
  decision?: { state?: string; currently_valid?: boolean; head_sha?: string; expires_at?: string | null; receipt_url?: string | null; verified_at_merge?: boolean }
  merge?: { state?: string; sha?: string | null; merged_at?: string | null; actor?: string | null }
  deployment?: { state?: string; revision?: string | null; reason?: string; evidence_url?: string | null }
  evidence?: { state?: string; reason?: string }
}

export interface GitHubAuditItem {
  id: string
  title?: string
  url?: string
  updated_at?: string
  metadata?: {
    repository?: string; pull_request?: number; head_sha?: string; base_sha?: string; policy_version?: string
    decision?: string; state?: string; note?: string; github_review_verified?: boolean
    authenticated_actor?: string; review_url?: string | null
  }
  outcome?: GitHubDecisionOutcome
}

export function evidenceUrl(value?: string | null): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : null
  } catch {
    return null
  }
}

function EvidenceLink({ url, children }: { url?: string | null; children: React.ReactNode }) {
  const href = evidenceUrl(url)
  return href ? <a href={href} target="_blank" rel="noreferrer"
    className="break-words text-cyan-200 underline decoration-cyan-200/40 underline-offset-4 hover:text-white">{children}</a> : <span>{children}</span>
}

export function evidenceTime(value?: string | null): string {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Unavailable'
  return new Date(value).toLocaleString('en-GB', { timeZone: 'Europe/London' }) + ' UK'
}

function Availability({ label, evidence }: { label: string; evidence?: EvidenceAvailability }) {
  return <div>
    <h4 className="font-medium text-slate-100">{label}</h4>
    <p className="mt-1 break-words text-slate-300">{evidence?.summary || evidence?.reason || 'Evidence unavailable.'}</p>
    {evidence?.url && <EvidenceLink url={evidence.url}>View evidence</EvidenceLink>}
  </div>
}

export function GitHubReviewEvidence({ detail }: { detail: GitHubReviewDetail }) {
  return <div className="min-w-0 space-y-4 text-xs leading-5">
    <div className="flex flex-wrap items-center gap-2">
      <StatusBadge status={detail.evidence_state || 'unknown'} />
      <span>Evidence: {(detail.evidence_state || 'unknown').replaceAll('_', ' ')}</span>
      <span className="text-slate-400">Observed {evidenceTime(detail.observed_at)}</span>
    </div>
    <p className="text-slate-200">{detail.change_summary || 'Change summary unavailable.'}</p>
    <p className="break-all font-mono text-slate-300">Base {detail.base_sha}</p>
    <div className="rounded-lg border border-white/10 p-3">
      <p className="font-medium text-slate-100">Repository risk decision: {detail.risk?.risk || detail.risk?.eligibility || 'unknown'}</p>
      <p className="mt-1 break-words">{detail.risk?.reason || detail.risk?.reasons?.join('; ') || 'Risk reasons unavailable.'}</p>
      <p className="mt-1 break-all text-slate-400">Policy: {detail.risk?.policy_version || 'unavailable'}</p>
    </div>
    {Boolean(detail.blocked_reasons?.length) && <div className="rounded-lg border border-amber-300/20 bg-amber-300/[0.06] p-3">
      <h4 className="font-medium text-amber-100">Decision blocked</h4>
      <ul className="mt-1 list-disc space-y-1 pl-4 text-amber-100">{detail.blocked_reasons?.map(reason => <li key={reason}>{reason}</li>)}</ul>
    </div>}
    <details className="rounded-lg border border-white/10 p-3">
      <summary className="cursor-pointer font-medium text-slate-100">Changed paths ({detail.changed_paths?.length ?? 0})</summary>
      <ul className="mt-2 space-y-2">{detail.changed_paths?.map(path => <li key={path.path} className="break-all">
        <EvidenceLink url={path.url}>{path.path}</EvidenceLink> <span className="text-slate-400">{path.status} · +{path.additions ?? '?'} / −{path.deletions ?? '?'}</span>
      </li>)}</ul>
    </details>
    <details className="rounded-lg border border-white/10 p-3">
      <summary className="cursor-pointer font-medium text-slate-100">Checks and commit statuses</summary>
      <ul className="mt-2 space-y-2">{detail.checks?.map((check, index) => <li key={`${check.name}:${index}`} className="break-words">
        <EvidenceLink url={check.url}>{check.name}</EvidenceLink>: {check.conclusion || check.status || 'unknown'}
        {check.required === true && ' · required'}
        <span className="block break-all text-slate-400">{check.app || 'Unknown source'} · {check.head_sha || 'Revision unavailable'}</span>
      </li>)}{detail.statuses?.map((status, index) => <li key={`${status.name}:${index}`}>
        <EvidenceLink url={status.url}>{status.name}</EvidenceLink>: {status.state || 'unknown'} · {status.actor || 'Unknown actor'}
      </li>)}</ul>
      {!detail.checks?.length && !detail.statuses?.length && <p className="mt-2">No check evidence available.</p>}
    </details>
    <details className="rounded-lg border border-white/10 p-3">
      <summary className="cursor-pointer font-medium text-slate-100">Independent reviews and requirements</summary>
      <p className="mt-2">{detail.independent_review_requirements?.reason || detail.independent_review_requirements?.summary || 'Review requirements unavailable.'}</p>
      {detail.reviews?.map((review, index) => <div key={`${review.actor}:${index}`} className="mt-3 border-t border-white/10 pt-2">
        <EvidenceLink url={review.url}>{review.actor}: {review.state.replaceAll('_', ' ')}</EvidenceLink>
        <p className="break-all text-slate-400">Reviewed {review.head_sha || 'unknown revision'}</p>
        <p className="whitespace-pre-wrap break-words">{review.findings || 'No review findings supplied.'}</p>
      </div>)}
      {!detail.reviews?.length && <p className="mt-2">No independent review receipt available.</p>}
    </details>
    <Availability label="Deployment impact" evidence={detail.deployment_impact} />
    <Availability label="Rollback or forward repair" evidence={detail.rollback} />
    <p className="text-slate-400">Review snapshot expires {evidenceTime(detail.snapshot_expires_at)}. The head, base and policy are checked again when you confirm.</p>
  </div>
}

export function GitHubOutcome({ outcome, stale = false }: { outcome?: GitHubDecisionOutcome; stale?: boolean }) {
  const dimensions = [
    { label: 'Decision', state: outcome?.decision?.state || 'unknown' },
    { label: 'Merge', state: outcome?.merge?.state || 'unknown' },
    { label: 'Deployment', state: outcome?.deployment?.state || 'unknown' },
    { label: 'Evidence', state: stale ? 'stale' : outcome?.evidence?.state || 'unknown' },
  ]
  return <div className="space-y-3 text-xs leading-5">
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">{dimensions.map(dimension => <div key={dimension.label} className="rounded-lg border border-white/10 bg-white/[0.025] p-3">
      <dt className="text-slate-400">{dimension.label}</dt>
      <dd className="mt-1 flex items-center gap-2 text-slate-100"><StatusBadge status={dimension.state} /><span>{dimension.state.replaceAll('_', ' ')}</span></dd>
    </div>)}</dl>
    {outcome?.decision?.expires_at && <p>Decision expiry: {evidenceTime(outcome.decision.expires_at)}{outcome.decision.currently_valid === false ? ' · Not currently valid' : ''}</p>}
    {outcome?.decision?.verified_at_merge === true && <p>Approval was verified at the time of merge.</p>}
    {outcome?.decision?.receipt_url && <EvidenceLink url={outcome.decision.receipt_url}>Owner decision receipt</EvidenceLink>}
    {outcome?.merge?.sha && <p className="break-all font-mono">Merge revision: {outcome.merge.sha}</p>}
    {outcome?.deployment?.revision && <p className="break-all font-mono">Deployment revision: {outcome.deployment.revision}</p>}
    {outcome?.deployment?.reason && <p>{outcome.deployment.reason}</p>}
    {outcome?.deployment?.evidence_url && <EvidenceLink url={outcome.deployment.evidence_url}>Deployment evidence</EvidenceLink>}
    {outcome?.evidence?.reason && <p>{outcome.evidence.reason}</p>}
    <p className="text-slate-400">Outcome observed {evidenceTime(outcome?.observed_at)}</p>
  </div>
}
