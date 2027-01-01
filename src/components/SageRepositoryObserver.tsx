import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import { StatusBadge } from './StatusBadge'

type Observation = { revision: string; observed_at: string }
type Receipt = {
  repository: 'SAGE'
  observer_only: true
  ci_status: 'unverified' | 'verified_as_of'
  deployment_status: 'unverified' | 'verified_as_of' | 'revision_mismatch'
  native_scope: string[]
  native_protected_auto_merge: 'unverified'
  ci: Observation | null
  deployment: Observation | null
}

function observation(value: unknown, maxHours: number): value is Observation {
  if (typeof value !== 'object' || value === null || !('revision' in value) || !('observed_at' in value)) return false
  if (typeof value.revision !== 'string' || !/^[a-f0-9]{40}$/.test(value.revision) || typeof value.observed_at !== 'string') return false
  const age = Date.now() - Date.parse(value.observed_at)
  return Number.isFinite(age) && age >= 0 && age <= maxHours * 3600000
}

export function SageRepositoryObserver() {
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const [loading, setLoading] = useState(true)
  const load = useCallback(async () => {
    setLoading(true)
    setReceipt(null)
    try {
      const data = await apiFetch<Receipt>('/v1/system/sage-repository-evidence')
      if (data.repository === 'SAGE' && data.observer_only === true && data.native_protected_auto_merge === 'unverified') {
        setReceipt(data)
      }
    } catch { /* Unknown is intentional; an unavailable observer cannot give release authority. */ }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void load() }, [load])

  const ci = receipt?.ci_status === 'verified_as_of' && observation(receipt.ci, 30) ? receipt.ci : null
  const exactNativeScope = Array.isArray(receipt?.native_scope) && [...receipt.native_scope].sort().join(',') === 'hive-sage,rams-sage-staging,sage-edge'
  const deployment = exactNativeScope && (receipt?.deployment_status === 'verified_as_of' || receipt?.deployment_status === 'revision_mismatch') &&
    observation(receipt.deployment, 24) ? receipt.deployment : null
  const mismatch = !!ci && !!deployment && ci.revision !== deployment.revision
  return (
    <section aria-label="SAGE repository observer" aria-busy={loading} className="hive-page-intro mt-4">
      <div className="hive-page-toolbar">
        <div>
          <h3 className="text-base font-semibold text-white">SAGE · ninth repository (read-only observer)</h3>
          <p className="mt-1 text-xs text-slate-400">
            Separate from eight governed snapshot repositories. No repair, release or protected auto-merge authority.
            Evidence is as observed, not proof of the latest main.
            Scope: SAGE edge, HIVE and RAMS; MAST and Vault retain independently approved releases, not covered by this receipt.
          </p>
        </div>
        <button type="button" disabled={loading} className="hive-secondary-action" onClick={() => void load()}>Refresh observer</button>
      </div>
      <div className="hive-console-grid mt-3">
        <div className="min-w-0 rounded-lg border border-white/8 p-3">
          <p>Protected exact-revision CI</p>
          <StatusBadge status={ci ? 'ready' : 'unknown'} label={ci ? 'Verified as observed' : 'Unverified'} compact />
          {ci && <p className="mt-2 text-xs break-all">SHA {ci.revision} · observed {ci.observed_at}</p>}
        </div>
        <div className="min-w-0 rounded-lg border border-white/8 p-3">
          <p>Native deployment · three Workers in scope</p>
          <StatusBadge status={mismatch ? 'warning' : deployment && !ci ? 'unknown' : deployment ? 'ready' : 'unknown'}
            label={mismatch ? 'Different observed revision' : deployment && !ci ? 'Native receipt only' : deployment ? 'Verified as observed' : 'Unverified'} compact />
          {deployment && <p className="mt-2 text-xs break-all">SHA {deployment.revision} · observed {deployment.observed_at}</p>}
        </div>
      </div>
    </section>
  )
}
