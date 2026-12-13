import { useState, type FormEvent } from 'react'
import { ArrowRight, Database, KeyRound, LoaderCircle, Radio, ShieldCheck } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { HiveLogo } from './HiveLogo'

export function LoginScreen() {
  const { login, error } = useAuth()
  const [accessKey, setAccessKey] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSubmitting(true)
    setLocalError(null)
    try {
      await login(accessKey)
    } catch (caught) {
      setLocalError(caught instanceof Error ? caught.message : 'Access could not be verified.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <main className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-hive-canvas px-5 py-10 text-slate-100">
      <div
        className={
          "pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_20%,rgba(36,200,240,0" +
          ".12),transparent_34%),radial-gradient(circle_at_80%_80%,rgba(69,230,176,0.08),transparent_28" +
          "%)]"
        }
      />
      <section className="relative w-full max-w-md rounded-hive-lg bg-hive-surface p-7 shadow-hive sm:p-9">
        {submitting && (
          <div
            role="status"
            aria-live="polite"
            aria-busy="true"
            className="flex min-h-[25rem] flex-col items-center justify-center text-center"
          >
            <div className="relative mb-8 flex h-28 w-28 items-center justify-center" aria-hidden="true">
              <div className="absolute inset-0 rounded-full border border-cyan-300/15" />
              <div className="absolute inset-2 animate-spin rounded-full border border-transparent border-t-cyan-300/80 [animation-duration:3s]" />
              <div className="absolute inset-5 animate-spin rounded-full border border-transparent border-b-emerald-300/70 [animation-direction:reverse] [animation-duration:4s]" />
              <div className="absolute h-3 w-3 animate-pulse rounded-full bg-cyan-300 shadow-[0_0_20px_rgba(36,200,240,0.8)]" />
              <Radio className="absolute -right-1 -top-1 h-5 w-5 text-cyan-200" />
            </div>

            <p className="mb-2 font-mono text-xs font-semibold uppercase tracking-[0.18em] text-emerald-300">
              HIVE is waking
            </p>
            <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">
              Bringing your ecosystem online
            </h1>
            <p className="mt-3 max-w-sm text-sm leading-6 text-hive-muted">
              HIVE is waking from sleep while HIVE-UI prepares your live ecosystem view. The console will open automatically when the connection is ready.
            </p>

            <div className="mt-8 grid w-full gap-2 text-left sm:grid-cols-2">
              <div className="flex items-center gap-3 rounded-hive border border-white/8 bg-hive-raised px-3 py-3">
                <span className="flex h-9 w-9 items-center justify-center rounded-hive bg-cyan-300/10 text-cyan-200">
                  <Radio className="h-4 w-4" aria-hidden="true" />
                </span>
                <span>
                  <span className="block text-sm font-medium text-white">Live connection</span>
                  <span className="mt-0.5 block text-xs text-hive-muted">Waking HIVE service</span>
                </span>
                <LoaderCircle className="ml-auto h-4 w-4 shrink-0 animate-spin text-cyan-300" aria-hidden="true" />
              </div>
              <div className="flex items-center gap-3 rounded-hive border border-white/8 bg-hive-raised px-3 py-3">
                <span className="flex h-9 w-9 items-center justify-center rounded-hive bg-emerald-300/10 text-emerald-300">
                  <Database className="h-4 w-4" aria-hidden="true" />
                </span>
                <span>
                  <span className="block text-sm font-medium text-white">Ecosystem view</span>
                  <span className="mt-0.5 block text-xs text-hive-muted">Preparing live data</span>
                </span>
                <span className="ml-auto flex shrink-0 gap-1" aria-hidden="true">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-300 [animation-delay:0ms]" />
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-300 [animation-delay:180ms]" />
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-300 [animation-delay:360ms]" />
                </span>
              </div>
            </div>

            <p className="mt-6 font-mono text-[11px] uppercase tracking-[0.12em] text-slate-500">
              Secure sign-in · Live status check · Console loading
            </p>
          </div>
        )}

        <div hidden={submitting}>
        <div className="mb-8 flex justify-center">
          <HiveLogo size="lg" showWordmark={false} />
        </div>
        <div className="text-center">
          <h1 className="text-3xl font-semibold tracking-tight text-white">Enter HIVE</h1>
          <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-hive-muted">Private operator console</p>
        </div>

        <form onSubmit={handleSubmit} aria-busy={submitting} className="mt-8 space-y-4">
          <label className="block">
            <span className="mb-2 flex items-center gap-2 text-sm font-medium text-hive-muted">
              <KeyRound className="h-4 w-4" /> UI access key
            </span>
            <input
              type="password"
              name="hive-access-key"
              autoComplete="current-password"
              autoFocus
              spellCheck={false}
              aria-invalid={Boolean(localError || error)}
              aria-describedby={localError || error ? 'hive-login-error' : undefined}
              value={accessKey}
              onChange={(event) => {
                setAccessKey(event.target.value)
                setLocalError(null)
              }}
              placeholder="Enter access key"
              className={
                "h-12 w-full rounded-hive bg-hive-raised px-4 text-sm text-white " +
                "outline-none transition placeholder:text-slate-400 focus:border-cyan-300/60 focus:ring-4 " +
                "focus:ring-cyan-300/10"
              }
            />
          </label>

          {(localError || error) && (
            <div id="hive-login-error" role="alert" className="rounded-xl border border-rose-400/20 bg-rose-400/10 px-4 py-3 text-sm text-rose-200">
              {localError || error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || !accessKey.trim()}
            className={
              "group flex h-12 w-full items-center justify-center gap-2 rounded-hive bg-hive-accent " +
              "px-4 font-semibold text-slate-950 transition " +
              "hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            }
          >
            {submitting ? <LoaderCircle className="h-5 w-5 animate-spin" aria-hidden="true" /> : <ShieldCheck className="h-5 w-5" aria-hidden="true" />}
            Unlock console
            {!submitting && <ArrowRight className="h-4 w-4 transition group-hover:translate-x-0.5" />}
          </button>
        </form>
        </div>

      </section>
    </main>
  )
}
