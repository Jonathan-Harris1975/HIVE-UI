import { useEffect, useState } from 'react'
import { restrictedCapabilityPath, restrictedOffReason } from '../../shared/restricted-workspace'
import { apiFetch } from '../lib/api'
import { LockKeyhole } from 'lucide-react'
import { Link } from 'react-router'

export function RestrictedWorkspacePage() {
  const [reason, setReason] = useState<ReturnType<typeof restrictedOffReason> | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    void apiFetch<unknown>(restrictedCapabilityPath, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setReason(restrictedOffReason(value)) })
      .catch(() => { if (!controller.signal.aborted) setReason('policy_unavailable') })
    return () => controller.abort()
  }, [])
  useEffect(() => {
    // While on this status-only route, prevent the browser from opening
    // an accidentally dropped file. Never read names, contents, or clipboard text.
    const preventFileDrop = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files') || event.dataTransfer?.files.length) {
        event.preventDefault()
      }
    }
    const preventFilePaste = (event: ClipboardEvent) => {
      if (event.clipboardData?.types.includes('Files') || event.clipboardData?.files.length) {
        event.preventDefault()
      }
    }
    window.addEventListener('dragover', preventFileDrop, true)
    window.addEventListener('drop', preventFileDrop, true)
    window.addEventListener('paste', preventFilePaste, true)
    return () => {
      window.removeEventListener('dragover', preventFileDrop, true)
      window.removeEventListener('drop', preventFileDrop, true)
      window.removeEventListener('paste', preventFilePaste, true)
    }
  }, [])

  // Do not turn query parameters, local settings, or a shared UI session
  // into proof of owner identity or approval of a restricted processor.
  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6 lg:p-8">
      <section aria-labelledby="restricted-status-title" className="mx-auto max-w-3xl rounded-hive-lg border border-hive-border bg-hive-surface p-5 sm:p-7">
        <div className="flex flex-wrap items-center gap-2">
          <LockKeyhole aria-hidden="true" className="h-5 w-5 text-hive-muted" />
          <h2 id="restricted-status-title" className="text-xl font-semibold text-white">Restricted file analysis is off</h2>
        </div>
        <p className="mt-3 text-sm leading-6 text-slate-300">
          This workspace does not accept files, prompts or credentials. A verified private processor and named operator access are required before it can open.
        </p>
        <p className="mt-2 text-sm leading-6 text-slate-400" role="status">
          {reason === 'processor_unverified'
            ? 'AIMS confirms the private processor is not verified.'
            : reason === 'policy_unavailable'
              ? 'AIMS readiness could not be verified. Restricted file analysis stays off.'
              : 'Checking AIMS readiness. Restricted file analysis stays off.'}
        </p>
        <p className="mt-2 text-sm leading-6 text-slate-400">
          No unredacted file is sent to ordinary HIVE Chat or another model as a fallback. Production services continue to use their own routes.
        </p>
        <Link to="/chat" className="mt-4 inline-flex rounded-lg border border-white/12 px-3 py-2 text-sm text-cyan-200 hover:bg-white/5">
          Return to ordinary Chat
        </Link>
      </section>
    </div>
  )
}
