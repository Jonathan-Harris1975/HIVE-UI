import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import { RepositoriesPage } from '../pages/RepositoriesPage'
import { EcosystemProductionPanel, ScheduledWorkPanel } from '../components/EcosystemProductionPanel'
import { apiFetch } from '../lib/api'
import { GOVERNED_REPOSITORIES, healthyServiceCount, healthEvidenceFresh } from '../lib/repositories'

vi.mock('../lib/api', () => ({ apiFetch: vi.fn() }))
const request = vi.mocked(apiFetch)
const report = () => ({
  ok: true, state: 'GREEN', release_decision: 'ALLOW', generated_at: new Date().toISOString(),
  repositories: GOVERNED_REPOSITORIES.map((id) => ({ repository_id: id, state: 'GREEN', runtime_state: 'GREEN',
    gate_evidence: { sha: 'a'.repeat(40), deployment: { status: 'success' }, additional_workflows_complete: true, required_workflows: { CI: { status: 'success' } } } })),
})
afterEach(() => { vi.clearAllMocks(); vi.useRealTimers() })

it('shows an explicit unknown loading state before evidence arrives', () => {
  request.mockReturnValue(new Promise(() => {}))
  render(<EcosystemProductionPanel />)
  expect(screen.getByText(/Checking live runtime and release evidence/)).toBeInTheDocument()
  expect(screen.getByText('Release decision: Not verified')).toBeInTheDocument()
  expect(screen.getByText('Runtime health: Not verified')).toBeInTheDocument()
})

it('filters repository cards to the attention items', async () => {
  const value = report()
  value.repositories[1].state = 'BLOCKED'
  request.mockResolvedValue(value)
  render(<EcosystemProductionPanel />)
  await screen.findByText('Release decision: Allowed')
  fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'attention' } })
  const section = screen.getByLabelText('Ecosystem production readiness')
  expect(within(section).getByRole('heading', { name: 'HIVE-UI' })).toBeInTheDocument()
  expect(within(section).queryByRole('heading', { name: 'HIVE' })).not.toBeInTheDocument()
  expect(within(section).getByText('Showing 1 of 9 repositories')).toBeInTheDocument()
})

it('shows production gates for all eight repositories independently of snapshots', async () => {
  request.mockResolvedValue(report())
  render(<EcosystemProductionPanel />)
  await screen.findByText('Release decision: Allowed')
  fireEvent.click(screen.getByText('8 repositories with current evidence'))
  expect(screen.getAllByRole('article')).toHaveLength(9)
  expect(request).toHaveBeenCalledWith('/v1/system/production-manager', expect.anything())
})

it('renders governed snapshot details in the corresponding production card', async () => {
  request.mockResolvedValue(report())
  render(<EcosystemProductionPanel renderRepositoryDetails={(id) => <span>Snapshot for {id}</span>} />)
  await screen.findByText('Release decision: Allowed')
  fireEvent.click(screen.getByText('8 repositories with current evidence'))
  for (const id of GOVERNED_REPOSITORIES) {
    const card = screen.getByRole('heading', { name: id }).closest('article')
    expect(card).not.toBeNull()
    expect(within(card!).getByText(`Snapshot for ${id}`)).toBeInTheDocument()
  }
})

it('shows Ok for green runtimes and dot-only indicators without hiding warnings', async () => {
  const value = report()
  value.repositories[1].runtime_state = 'BLOCKED'
  value.repositories[1].state = 'BLOCKED'
  request.mockResolvedValue(value)
  render(<EcosystemProductionPanel />)
  await screen.findByText('Release decision: Allowed')
  expect(screen.getAllByText('Runtime: Ok')).toHaveLength(7)
  expect(screen.getByText('Runtime: Blocked')).toBeInTheDocument()
  const section = screen.getByLabelText('Ecosystem production readiness')
  fireEvent.click(screen.getByText('7 repositories with current evidence'))
  const cards = within(section).getAllByRole('article')
  const readyLabels = cards.flatMap((card) => within(card).queryAllByText('Ready'))
  const blockedLabels = cards.flatMap((card) => within(card).queryAllByText('Blocked'))
  expect(readyLabels).toHaveLength(7)
  expect(blockedLabels).toHaveLength(1)
  expect([...readyLabels, ...blockedLabels].every((label) =>
    label.parentElement?.querySelector('[aria-hidden="true"]'),
  )).toBe(true)
})

it('does not certify an incomplete eight-repository report', async () => {
  const value = report()
  value.repositories.pop()
  request.mockResolvedValue(value)
  render(<EcosystemProductionPanel />)
  await screen.findByText(/Evidence is stale or incomplete/)
  expect(screen.queryByText('Release decision: Allowed')).not.toBeInTheDocument()
})

it('expires an old green decision instead of leaving it green indefinitely', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  request.mockResolvedValue(report())
  render(<EcosystemProductionPanel />)
  await act(async () => { await Promise.resolve() })
  expect(screen.getByText('Release decision: Allowed')).toBeInTheDocument()
  await act(async () => { vi.advanceTimersByTime(135_000) })
  expect(screen.getByText('Release decision: Not verified')).toBeInTheDocument()
})

it('rechecks production automatically and replaces a previously green decision', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  request.mockResolvedValueOnce(report()).mockImplementationOnce(async () => ({
    ...report(), state: 'BLOCKED', release_decision: 'BLOCK',
  }))
  render(<EcosystemProductionPanel />)
  await act(async () => { await Promise.resolve() })
  expect(screen.getByText('Release decision: Allowed')).toBeInTheDocument()
  await act(async () => { vi.advanceTimersByTime(90_000) })
  expect(screen.getByText('Release decision: Blocked')).toBeInTheDocument()
  expect(request).toHaveBeenCalledTimes(2)
})

it('reports a failed fetch as unknown without certifying any repository', async () => {
  request.mockRejectedValue(new Error('Evidence unavailable'))
  render(<EcosystemProductionPanel />)
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Evidence unavailable'))
  expect(screen.queryByText('Release decision: Allowed')).not.toBeInTheDocument()
})

it('shows failed business work even when the scheduler heartbeat is healthy', () => {
  render(<ScheduledWorkPanel scheduler={{ repo: 'MAST', status: 'healthy', operational: { status: 'healthy', payload: {
    last_tick_at: '2026-11-12T14:00:00Z', recent_jobs: [
      { job: 'operation-thursday-am', group: 'operations', ok: false, finished_at: '2026-11-12T10:56:00Z' },
      { job: 'kdp-weekly-research', group: 'kdp', ok: true, finished_at: '2026-11-12T12:00:00Z' },
    ],
  } } }} />)
  expect(screen.getByText('Failed')).toBeInTheDocument()
  expect(screen.getByText('Succeeded')).toBeInTheDocument()
  expect(screen.getByText('operation-thursday-am')).toBeInTheDocument()
})


it('keeps one job heading while retaining all related and unrelated alert evidence', () => {
  const receipt = { job: 'test-job', group: 'test', ok: true, finished_at: '2026-11-12T14:00:00Z' }
  const related = { source: 'mast_runtime', service: 'MAST', event_type: 'scheduled_job_failure', severity: 'warning',
    event_id: 'related', title: 'MAST job test-job failed', details: { job: 'test-job', runKey: 'earlier' } }
  const foreign = { ...related, event_id: 'foreign', source: 'github', title: 'Unrelated repository alert' }
  const clear = vi.fn()
  const { rerender } = render(<ScheduledWorkPanel
    scheduler={{ repo: 'MAST', status: 'healthy', operational: { status: 'healthy', payload: { recent_jobs: [receipt] } } }}
    alertEvidence={{ ok: true, count: 9, items: [related, { ...related, event_id: 'related-2' }, foreign] }}
    renderAlert={(item, grouped) => <button type="button">{grouped ? item.event_id : item.title}</button>}
    onClearAlerts={clear}
  />)
  expect(screen.getAllByRole('heading', { name: 'test-job' })).toHaveLength(1)
  expect(screen.getByText('Succeeded')).toBeInTheDocument()
  expect(screen.getByText('Stored failure alerts (2)')).toBeInTheDocument()
  expect(screen.getByText('3 of 9 reported alerts shown')).toBeInTheDocument()
  expect(screen.getByText('related')).toBeInTheDocument()
  expect(screen.getByText('related-2')).toBeInTheDocument()
  expect(screen.getByText('Unrelated repository alert')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Delete all operational alerts' }))
  expect(clear).toHaveBeenCalledTimes(1)
  rerender(<ScheduledWorkPanel
    scheduler={{ repo: 'MAST', status: 'healthy', operational: { status: 'healthy', payload: { recent_jobs: [{ ...receipt, ok: false }] } } }}
    alertEvidence={{ ok: true, items: [] }}
  />)
  expect(screen.queryByText('Stored failure alerts (2)')).not.toBeInTheDocument()
  expect(screen.getByText('Failed')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'test-job' })).toBeInTheDocument()
})

it('retains unmatched MAST alerts and marks unavailable scheduler evidence as unknown', () => {
  render(<ScheduledWorkPanel alertEvidence={{ ok: true, items: [{
    source: 'mast_runtime', service: 'MAST', event_type: 'scheduled_job_failure', event_id: 'orphan',
    title: 'MAST job old-job failed', details: { job: 'old-job' },
  }] }} renderAlert={(item) => <span>{item.title}</span>} />)
  expect(screen.getByText('Scheduled receipts unavailable')).toBeInTheDocument()
  expect(screen.getByText('MAST job old-job failed')).toBeInTheDocument()
})

it('does not present a partial additional-workflow scan as complete', async () => {
  const value = report()
  for (const item of value.repositories) item.gate_evidence!.additional_workflows_complete = false
  request.mockResolvedValue(value)
  render(<EcosystemProductionPanel />)
  await screen.findByText(/Additional workflow discovery is incomplete for 8 repositories/)
})


it.each([
  ['pending', 'DEGRADED', 'Verification in progress'],
  ['missing', 'DEGRADED', 'Awaiting verification'],
  ['failure', 'BLOCKED', 'Release verification failed'],
  ['cancelled', 'DEGRADED', 'Release unverified'],
  ['skipped', 'DEGRADED', 'Release unverified'],
  ['unavailable', 'DEGRADED', 'Evidence unavailable'],
])('distinguishes %s release evidence from healthy runtime across all repositories', async (status, state, label) => {
  const value = report()
  value.state = state
  value.release_decision = state === 'BLOCKED' ? 'BLOCK' : 'HOLD'
  for (const item of value.repositories) {
    item.state = state
    item.gate_evidence.required_workflows.CI.status = status
  }
  request.mockResolvedValue(value)
  render(<EcosystemProductionPanel />)
  await screen.findByText('Runtime health: 8/8 healthy')
  for (const id of GOVERNED_REPOSITORIES) {
    const card = screen.getByRole('heading', { name: id }).closest('article')!
    expect(within(card).getByText(label)).toBeVisible()
    expect(within(card).getByText('Runtime: Ok')).toBeVisible()
    expect(within(card).getByText('Deployment: success')).toBeVisible()
    expect(within(card).getByText('CI/deployment: CI: ' + status)).toBeVisible()
  }
  expect(screen.queryByText('Release decision: Allowed')).not.toBeInTheDocument()
})

it('counts only genuinely healthy services and expires old or missing health evidence', () => {
  expect(healthyServiceCount([{ status: 'healthy' }, { status: 'busy' }, { status: 'standby' }])).toBe(1)
  const now = Date.now()
  expect(healthEvidenceFresh(new Date(now - 121_000).toISOString(), now)).toBe(false)
  expect(healthEvidenceFresh(undefined, now)).toBe(false)
  expect(healthEvidenceFresh(new Date(now).toISOString(), now)).toBe(true)
})

it('keeps snapshot gaps and workflow warnings outside the collapsed verified group', async () => {
  const value = report()
  value.repositories[1].gate_evidence.additional_workflows_complete = false
  request.mockResolvedValue(value)
  render(<EcosystemProductionPanel repositoryNeedsAttention={id => id === 'RAMS'} />)
  await screen.findByText('6 repositories with current evidence')
  const attention = screen.getByRole('group', { name: 'Repositories needing attention' })
  expect(within(attention).getByRole('heading', { name: 'HIVE-UI' })).toBeVisible()
  expect(within(attention).getByRole('heading', { name: 'RAMS' })).toBeVisible()
  expect(within(attention).getByText('Additional workflow discovery is incomplete.')).toBeVisible()
  expect(within(attention).getByText('Snapshot or index evidence needs review.')).toBeVisible()
  expect(screen.getByText('AIMS', { selector: 'h4' })).not.toBeVisible()
  fireEvent.change(screen.getByLabelText('Find repository'), { target: { value: 'AIMS' } })
  expect(screen.getByRole('heading', { name: /^AIMS$/ })).toBeVisible()
})

it('finds unverified per-repository gates even when the aggregate is current', async () => {
  const value = report()
  value.repositories[2].state = 'DEGRADED'
  value.repositories[2].gate_evidence.required_workflows.CI.status = 'missing'
  request.mockResolvedValue(value)
  render(<EcosystemProductionPanel />)
  await screen.findByText('Release decision: Allowed')
  fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'unknown' } })
  expect(screen.getByRole('heading', { name: /^AIMS$/ })).toBeVisible()
  expect(screen.getByText('Showing 2 of 9 repositories')).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'HIVE' })).not.toBeInTheDocument()
})


it('shows ninth SAGE observation without changing governed eight health, release or snapshot scope', async () => {
  const renderDetails = vi.fn((id: string) => <span>Snapshot {id}</span>)
  request.mockResolvedValue(report())
  render(<EcosystemProductionPanel renderRepositoryDetails={renderDetails} />)
  await screen.findByText('Release decision: Allowed')
  expect(screen.getByText('Runtime health: 8/8 healthy')).toBeInTheDocument()
  expect(screen.getByText('Showing 9 of 9 repositories')).toBeInTheDocument()
  const sage = screen.getByRole('article', { name: 'SAGE observation-only repository' })
  expect(sage).toBeVisible()
  expect(within(sage).getByText('Observation unavailable')).toBeVisible()
  expect(within(sage).getByText(/No scoped CI receipt/)).toBeVisible()
  expect(within(sage).queryByText('Ready')).not.toBeInTheDocument()
  expect(within(sage).queryByRole('button')).not.toBeInTheDocument()
  expect(renderDetails).not.toHaveBeenCalledWith('SAGE')
  expect(request).toHaveBeenCalledTimes(1)
  expect(request).toHaveBeenCalledWith('/v1/system/production-manager', expect.anything())
})

it('finds observation-only SAGE in All and Unknown but never Ready or governed attention', async () => {
  request.mockResolvedValue(report())
  render(<EcosystemProductionPanel initialQuery="sage" />)
  await screen.findByText('Release decision: Allowed')
  const sage = () => screen.queryByRole('article', { name: 'SAGE observation-only repository' })
  expect(sage()).toBeVisible()
  expect(screen.getByText('Showing 1 of 9 repositories')).toBeVisible()
  for (const status of ['ready', 'attention']) {
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: status } })
    expect(sage()).not.toBeInTheDocument()
    expect(screen.getByText('Showing 0 of 9 repositories')).toBeVisible()
  }
  fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'unknown' } })
  expect(sage()).toBeVisible()
  expect(screen.getByText('Showing 1 of 9 repositories')).toBeVisible()
})

it('never promotes SAGE from an unexpected green row in the governed response', async () => {
  const value = report()
  value.repositories.push({ ...value.repositories[0], repository_id: 'SAGE' })
  request.mockResolvedValue(value)
  render(<EcosystemProductionPanel />)
  await screen.findByText(/Evidence is stale or incomplete/)
  const sage = screen.getByRole('article', { name: 'SAGE observation-only repository' })
  expect(within(sage).getByText('Observation unavailable')).toBeVisible()
  expect(within(sage).queryByText('Ready')).not.toBeInTheDocument()
  expect(screen.getByText('Release decision: Not verified')).toBeInTheDocument()
  expect(screen.queryByText('Runtime health: 9/9 healthy')).not.toBeInTheDocument()
})

it('keeps SAGE visible and neutral when the governed response is unavailable', async () => {
  request.mockRejectedValue(new Error('Evidence unavailable'))
  render(<EcosystemProductionPanel />)
  await screen.findByRole('alert')
  expect(screen.getByRole('article', { name: 'SAGE observation-only repository' })).toBeVisible()
  expect(screen.getByText('Observation unavailable')).toBeVisible()
  expect(screen.getByText('Release decision: Not verified')).toBeInTheDocument()
})

it('keeps SAGE outside governed write and memory inventories', async () => {
  const { MEMORY_REPOSITORIES, VISIBLE_REPOSITORIES, OBSERVATION_ONLY_REPOSITORIES } = await import('../lib/repositories')
  expect(GOVERNED_REPOSITORIES).toHaveLength(8)
  expect(GOVERNED_REPOSITORIES).not.toContain('SAGE')
  expect(MEMORY_REPOSITORIES).not.toContain('SAGE')
  expect(OBSERVATION_ONLY_REPOSITORIES).toEqual(['SAGE'])
  expect(VISIBLE_REPOSITORIES).toEqual([...GOVERNED_REPOSITORIES, 'SAGE'])
})


it('keeps unexpectedly supplied SAGE snapshots out of governed metrics on the actual repository page', async () => {
  const repositories = [...GOVERNED_REPOSITORIES, 'SAGE'].map(repository_id => ({
    repository_id, file_count: repository_id === 'SAGE' ? 999 : 1,
    total_bytes: repository_id === 'SAGE' ? 999_999 : 1,
    snapshot_current: true, freshness: { snapshot: 'current', memory: 'current', intelligence: 'current' },
  }))
  request.mockImplementation(async (path) => {
    if (path === '/v1/repositories') return { repositories }
    if (path === '/v1/system/production-manager') return report()
    if (path === '/v1/repositories/refresh-config') return null
    return { ok: true, repositories: [] }
  })
  render(<MemoryRouter><RepositoriesPage /></MemoryRouter>)
  await screen.findByText('Release decision: Allowed')
  await waitFor(() => expect(within(screen.getByText('Governed snapshots').parentElement!).getByText('8/8')).toBeVisible())
  expect(within(screen.getByText('Governed current').parentElement!).getByText('8/8')).toBeVisible()
  expect(within(screen.getByText('Indexed files').parentElement!).getByText('8')).toBeVisible()
  expect(screen.getByRole('article', { name: 'SAGE observation-only repository' })).toBeVisible()
  expect(request.mock.calls.every(([path, init]) => !/sage/i.test(path) && (!init?.method || init.method === 'GET'))).toBe(true)
})
