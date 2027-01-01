import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OpsPage } from '../pages/OpsPage'
import { apiFetch } from '../lib/api'

const { refreshHealth } = vi.hoisted(() => ({ refreshHealth: vi.fn() }))
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ refreshHealth }) }))
vi.mock('../context/InspectorContext', () => ({ useInspector: () => ({ setPayload: vi.fn(), setOpen: vi.fn() }) }))
vi.mock('../components/AudioNotificationSettings', () => ({
  AudioNotificationSettings: () => null,
  notifyNewHIVEEvents: vi.fn(), acknowledgeHIVENotification: vi.fn(),
}))
vi.mock('../lib/api', async (original) => ({ ...await original<typeof import('../lib/api')>(), apiFetch: vi.fn() }))

const fetchApi = vi.mocked(apiFetch)
let failing = false
let visibility = 'visible'

function response(path: string): unknown {
  if (failing) throw new Error('Upstream unavailable')
  if (path === '/health') return { ok: true, openrouter_configured: true }
  if (path.includes('/templates')) return { ok: true, templates: {} }
  if (path.includes('/ops-events')) return { ok: true, items: [], count: 0 }
  if (path.includes('/purge-reset/targets')) return { ok: true, targets: [] }
  if (path.includes('/lifecycle-reports/current')) {
    const observed_at = new Date(Date.now() - 60_000).toISOString()
    return {
      ok: true, available: true, scope: 'historical_weekly_snapshot',
      live_status_verified: false, observed_at,
      report: { report_id: 'weekly-2026-W44', generated_at: observed_at, overall_status: 'UNKNOWN', repositories: [] },
    }
  }
  if (path.includes('/lifecycle-reviews')) return {
    ok: true, scope: 'persisted_human_review_records', observed_at: new Date().toISOString(),
    verification_status: 'verified', count: 0, items: [],
    unverified_count: 0, unverified_items: [],
  }
  return { ok: true, items: [] }
}

async function mount() {
  render(<MemoryRouter><OpsPage /></MemoryRouter>)
  await act(async () => {})
}

beforeEach(() => {
  vi.useFakeTimers()
  failing = false
  visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  fetchApi.mockReset().mockImplementation(async (path) => response(path))
  refreshHealth.mockReset().mockImplementation(() => fetchApi('/health'))
})
afterEach(() => vi.useRealTimers())

describe('Operations snapshot refresh', () => {
  it('reserves private six-slot relay capacity and completes mandatory evidence before optional lanes', async () => {
    let active = 0
    let maximum = 0
    const starts: string[] = []
    fetchApi.mockImplementation(async (path) => {
      starts.push(path)
      active += 1
      maximum = Math.max(maximum, active)
      try {
        // Four slots are reserved for other shell/session/service traffic.
        if (active + 4 > 6) throw new Error('private relay slot unavailable')
        await new Promise(resolve => setTimeout(resolve, 50))
        return response(path)
      } finally { active -= 1 }
    })
    await mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(screen.getByTestId('ops-snapshot-time')).toBeInTheDocument()
    expect(starts.slice(0, 2)).toEqual(['/health', '/v1/workflow-graphs/templates'])
    expect(maximum).toBe(2)
    expect(starts).toHaveLength(7)
    expect(starts).not.toContain('/v1/db/purge-reset/targets')
    expect(screen.getByText(/weekly-2026-W44/)).toBeInTheDocument()
  })

  it('does not start queued snapshot reads after leaving Operations during health restoration', async () => {
    let completeHealth!: (value: unknown) => void
    refreshHealth.mockReturnValue(new Promise(resolve => { completeHealth = resolve }))
    const view = render(<MemoryRouter><OpsPage /></MemoryRouter>)
    expect(refreshHealth).toHaveBeenCalledTimes(1)
    view.unmount()
    await act(async () => { completeHealth({ ok: true }) })
    expect(fetchApi).not.toHaveBeenCalled()
  })

  it('does not start optional reads or certify a timestamp if mandatory evidence fails', async () => {
    fetchApi.mockImplementation(async path => {
      if (path === '/health') throw new Error('relay slot unavailable')
      return response(path)
    })
    await mount()
    expect(fetchApi.mock.calls.map(([path]) => path)).toEqual(['/health'])
    expect(screen.queryByTestId('ops-snapshot-time')).not.toBeInTheDocument()
    expect(screen.getByText(/Runtime health: relay slot unavailable/)).toBeInTheDocument()
  })

  it('keeps a verified snapshot truthful when an optional read is unavailable', async () => {
    fetchApi.mockImplementation(async path => {
      if (path.includes('/lifecycle-reviews')) throw new Error('relay slot unavailable')
      return response(path)
    })
    await mount()
    expect(screen.getByTestId('ops-snapshot-time')).toBeInTheDocument()
    expect(screen.getAllByText(/current human-review verification could not be loaded/i).length).toBeGreaterThan(0)
    expect(screen.getByText(/weekly-2026-W44/)).toBeInTheDocument()
  })

  it('bounds optional read waves to the overall deadline without launching a late history request', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException('fixture timeout', 'TimeoutError')), ms)
      return controller.signal
    })
    try {
      fetchApi.mockImplementation(async (path, init) => {
        if (path === '/health' || path.includes('/templates')) return response(path)
        return new Promise((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('fixture timeout')), { once: true })
        })
      })
      await mount()
      await act(async () => { await vi.advanceTimersByTimeAsync(28_100) })
      expect(screen.getByTestId('ops-snapshot-time')).toBeInTheDocument()
      expect(fetchApi.mock.calls.some(([path]) => path.includes('/lifecycle-reports/history'))).toBe(false)
      expect(fetchApi.mock.calls).toHaveLength(6)
      expect(screen.getAllByText(/operational alerts and current human-review verification could not be loaded/i).length).toBeGreaterThan(0)
    } finally { timeout.mockRestore() }
  })

  it('only loads database targets on an explicit preview disclosure', async () => {
    fetchApi.mockImplementation(async path => path.includes('/purge-reset/targets')
      ? { ok: true, targets: [{ id: 'fixture-db', enabled: true, label: 'Fixture database' }] }
      : response(path))
    await mount()
    expect(fetchApi.mock.calls.some(([path]) => path.includes('/purge-reset/targets'))).toBe(false)
    const details = screen.getByText('Database preview', { exact: true }).closest('details')!
    details.open = true
    await act(async () => { fireEvent(details, new Event('toggle')) })
    expect(fetchApi.mock.calls.some(([path]) => path.includes('/purge-reset/targets'))).toBe(true)
    expect(screen.getByRole('combobox', { name: 'Database to preview' })).toHaveValue('fixture-db')
  })

  it('does not expire a response received after the previous freshness clock tick', async () => {
    fetchApi.mockImplementation(async (path) => {
      await new Promise(resolve => setTimeout(resolve, 750))
      return response(path)
    })
    await mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(4_500) })
    expect(screen.getByText(/weekly-2026-W44/)).toBeInTheDocument()
    expect(screen.queryByText(/Operational data is stale/)).not.toBeInTheDocument()
  })

  it('commits each verified snapshot after exactly one mandatory runtime health read', async () => {
    let healthReads = 0
    fetchApi.mockImplementation(async (path) => {
      if (path === '/health' && ++healthReads > 1) throw new Error('unexpected duplicate health read')
      return response(path)
    })
    await mount()
    expect(healthReads).toBe(1)
    expect(refreshHealth).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('ops-snapshot-time')).toBeInTheDocument()
    expect(screen.queryByText(/unexpected duplicate health read/)).not.toBeInTheDocument()
  })

  it('does not accept malformed mandatory evidence, and recovers on the next cycle', async () => {
    fetchApi.mockImplementation(async (path) => path.includes('/templates') ? { ok: true, templates: [] } : response(path))
    await mount()
    expect(screen.queryByTestId('ops-snapshot-time')).not.toBeInTheDocument()
    expect(screen.getByText(/Workflow templates response is unverified/)).toBeInTheDocument()
    fetchApi.mockImplementation(async (path) => response(path))
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(screen.getByTestId('ops-snapshot-time')).toBeInTheDocument()
  })

  it('keeps the entire snapshot current beyond the two-minute expiry', async () => {
    await mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(180_000) })
    expect(fetchApi.mock.calls.filter(([p]) => p === '/v1/system/lifecycle-reports/current')).toHaveLength(4)
    expect(screen.getByText(/weekly-2026-W44/)).toBeInTheDocument()
    expect(screen.queryByText(/Operational data is stale/)).not.toBeInTheDocument()
  })

  it('continues bounded refreshes when the hidden tab is allowed to run', async () => {
    await mount()
    visibility = 'hidden'
    await act(async () => { await vi.advanceTimersByTimeAsync(180_000) })
    expect(fetchApi.mock.calls.filter(([p]) => p === '/v1/system/lifecycle-reports/current')).toHaveLength(4)
    expect(screen.queryByText(/Operational data is stale/)).not.toBeInTheDocument()
  })

  it('refreshes the full snapshot immediately after returning to a suspended tab', async () => {
    await mount()
    visibility = 'hidden'
    // A suspended browser advances wall time without running interval callbacks.
    vi.setSystemTime(Date.now() + 180_000)
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(screen.getAllByText(/Operational data is stale/).length).toBeGreaterThan(0)
    visibility = 'visible'
    await act(async () => { fireEvent(document, new Event('visibilitychange')) })
    expect(screen.getByText(/weekly-2026-W44/)).toBeInTheDocument()
    expect(screen.queryByText(/Operational data is stale/)).not.toBeInTheDocument()
  })

  it('clears failed data and recovers on the next automatic refresh', async () => {
    await mount()
    failing = true
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(screen.queryByText(/weekly-2026-W44/)).not.toBeInTheDocument()
    expect(screen.getByText(/Upstream unavailable/)).toBeInTheDocument()
    failing = false
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(screen.getByText(/weekly-2026-W44/)).toBeInTheDocument()
    expect(screen.queryByText(/Upstream unavailable/)).not.toBeInTheDocument()
  })
})

describe('Operational inbox deletion ordering', () => {
  it.each(['all', 'single'] as const)('does not restore an old alert after successful %s deletion', async (mode) => {
    const alert = (event_id: string, title: string) => ({
      event_id, title, severity: 'warning', service: 'HIVE', source: 'synthetic',
      event_type: 'synthetic', summary: 'Synthetic alert',
    })
    const old = alert('old', 'Old alert fixture')
    const keep = alert('keep', 'Other alert fixture')
    const fresh = alert('new', 'New alert fixture')
    let inbox = [old, keep]
    let holdHistory = false
    let releaseHistory: (() => void) | undefined
    let deletes = 0
    fetchApi.mockImplementation(async (path, init) => {
      if (path.includes('/ops-events') && init?.method === 'DELETE') {
        deletes += 1
        expect(path).toBe(mode === 'all'
          ? '/v1/system/ops-events?clear_all=true'
          : '/v1/system/ops-events?event_id=old')
        inbox = mode === 'all' ? [] : [keep]
        return { ok: true }
      }
      if (path.includes('/ops-events')) return { ok: true, items: inbox, count: inbox.length }
      if (path.includes('/lifecycle-reports/history') && holdHistory) {
        return new Promise(resolve => { releaseHistory = () => resolve({ items: [] }) })
      }
      return response(path)
    })
    await mount()
    expect(screen.getByText('Old alert fixture')).toBeInTheDocument()
    holdHistory = true
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(releaseHistory).toBeTypeOf('function')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', {
        name: mode === 'all' ? 'Delete all operational alerts' : 'Delete alert: Old alert fixture',
      }))
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: mode === 'all' ? /^Delete all alerts$/ : /^Delete alert$/ }))
    })
    expect(deletes).toBe(1)
    expect(screen.queryByText('Old alert fixture')).not.toBeInTheDocument()
    expect(screen.getByText(mode === 'all' ? 'All operational alerts deleted.' : 'Operational alert deleted.')).toBeInTheDocument()
    holdHistory = false
    await act(async () => { releaseHistory?.() })
    expect(screen.queryByText('Old alert fixture')).not.toBeInTheDocument()
    if (mode === 'single') expect(screen.getByText('Other alert fixture')).toBeInTheDocument()
    else expect(screen.queryByText('Other alert fixture')).not.toBeInTheDocument()
    expect(screen.getByTestId('ops-snapshot-time')).toBeInTheDocument()
    expect(screen.getByText(/weekly-2026-W44/)).toBeInTheDocument()
    inbox = [...inbox, fresh]
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(screen.getByText('New alert fixture')).toBeInTheDocument()
    expect(screen.queryByText('Old alert fixture')).not.toBeInTheDocument()
    expect(deletes).toBe(1)
  })
})
