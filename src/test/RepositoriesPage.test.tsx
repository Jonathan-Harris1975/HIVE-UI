import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import type { ReactNode } from 'react'
import { apiFetch } from '../lib/api'
import { RepositoriesPage } from '../pages/RepositoriesPage'

vi.mock('../lib/api', () => ({ apiFetch: vi.fn() }))
vi.mock('../components/RepositoryGitHubStatus', () => ({ RepositoryGitHubStatus: () => null }))
const observed = vi.hoisted(() => ({ revision: undefined as string | undefined }))
vi.mock('../components/EcosystemProductionPanel', () => ({
  EcosystemProductionPanel: ({ repositoryNeedsAttention, renderRepositoryDetails }: {
    repositoryNeedsAttention: (id: string) => boolean;
    renderRepositoryDetails: (id: string, revision?: string) => ReactNode;
  }) => <div><p>{repositoryNeedsAttention('HIVE') ? 'Snapshot attention' : 'Snapshot current'}</p>
    {renderRepositoryDetails('HIVE', observed.revision)}</div>,
}))
const request = vi.mocked(apiFetch)
afterEach(() => { vi.clearAllMocks(); observed.revision = undefined })

function summary(overrides: Record<string, unknown> = {}) {
  return {
    repository_id: 'HIVE', source_filename: 'HIVE-main.zip', fingerprint: 'exact-fingerprint',
    source_fingerprint: 'exact-fingerprint', source_commit_sha: 'a'.repeat(40), source_commit_verified: true, file_count: 20, total_bytes: 100,
    created_at: 1, updated_at: 2, indexed_version: 1, rehydrated: false,
    snapshot_status: 'current', memory_status: 'ready', memory_ready: true,
    intelligence_status: 'current', intelligence_ready: true, ai_search_status: 'ready',
    qa_status: 'current', council_status: 'current', repair_required: false, ...overrides,
  }
}
async function show(overrides?: Record<string, unknown>) {
  request.mockImplementation(async (path) => {
    if (path === '/v1/repositories') return { repositories: [summary(overrides)] }
    if (path === '/v1/repositories/refresh-config') return null
    if (path === '/v1/system/sage-repository-evidence') return { repository: 'SAGE', observer_only: true, native_protected_auto_merge: 'unverified',
      native_scope: ['sage-edge', 'hive-sage', 'rams-sage-staging'],
      ci_status: 'unverified', deployment_status: 'unverified', ci: null, deployment: null }
    throw new Error('Unexpected API path')
  })
  render(<MemoryRouter><RepositoriesPage /></MemoryRouter>)
  await screen.findAllByText('1/8')
}

test('accepts current exact backend D1 evidence rather than requiring absent legacy freshness fields', async () => {
  await show()
  expect(screen.getByText('Verified indexed snapshots').parentElement).toHaveTextContent('1/8')
  expect(screen.getByText('Snapshot current')).toBeInTheDocument()
  expect(screen.getByRole('region', { name: 'SAGE repository observer' })).toBeInTheDocument()
})

test.each([
  { ai_search_status: 'stale' }, { ai_search_status: 'failed' }, { ai_search_status: 'not_ready' },
  { ai_search_status: undefined }, { source_fingerprint: 'different' }, { rehydrated: true },
  { memory_status: 'stale' }, { intelligence_status: 'stale' }, { repair_required: true },
  { memory_status: 'partial', memory_freshness: 'current' },
  { intelligence_status: 'not_ready', intelligence_current: true },
  { snapshot_status: 'stale', snapshot_current: true },
  { qa_status: 'stale' }, { council_status: 'not_ready' },
  { memory_status: 'unavailable', memory_freshness: 'current' },
  { intelligence_status: 'unavailable', intelligence_freshness: 'current' },
  { intelligence_status: 'failed', intelligence_current: true },
  { memory_ready: false, memory_freshness: 'current' },
  { intelligence_ready: false, intelligence_freshness: 'current' },
])('does not green missing, stale, failed or contradictory snapshot/index evidence: %j', async overrides => {
  await show(overrides)
  expect(screen.getByText('Verified indexed snapshots').parentElement).toHaveTextContent('0/8')
  expect(screen.getByText('Snapshot attention')).toBeInTheDocument()
})


test('verified stored evidence is independent of latest observed revision matching', async () => {
  observed.revision = 'b'.repeat(40)
  await show()
  expect(screen.getByText('Verified indexed snapshots').parentElement).toHaveTextContent('1/8')
  expect(screen.getByText(/Indexed revision differs from latest observed revision/)).toBeInTheDocument()
  expect(screen.getByText('Snapshot current')).toBeInTheDocument()
})

test('missing or matching latest revision is identified without inferring release readiness', async () => {
  observed.revision = 'a'.repeat(40)
  await show()
  expect(screen.getByText('Indexed revision matches latest observed revision')).toBeInTheDocument()
})


test('explicit unavailable memory cannot render a Current detail lamp even with legacy current freshness', async () => {
  await show({ memory_status: 'unavailable', memory_freshness: 'current' })
  const field = screen.getByText('memory').parentElement!
  expect(field).toHaveTextContent('Unavailable')
  expect(field).not.toHaveTextContent('Current')
})

test('explicit failed intelligence cannot render a Current detail lamp even with legacy current freshness', async () => {
  await show({ intelligence_status: 'failed', intelligence_freshness: 'current' })
  const field = screen.getByText('intelligence').parentElement!
  expect(field).toHaveTextContent('Unavailable')
  expect(field).not.toHaveTextContent('Current')
})

test.each([
  { source_commit_verified: false },
  { source_commit_verified: undefined },
  { source_commit_verified: true, source_commit_sha: 'a'.repeat(7) },
  { source_commit_verified: true, source_commit_sha: 'not-a-sha' },
])('never compares unverified or abbreviated archive provenance: %j', async overrides => {
  observed.revision = 'a'.repeat(40)
  await show(overrides)
  expect(screen.getByText('Latest revision comparison unavailable')).toBeInTheDocument()
  expect(screen.queryByText(/Indexed revision matches/)).not.toBeInTheDocument()
  expect(screen.queryByText(/Indexed SHA/)).not.toBeInTheDocument()
  expect(screen.getByText('Snapshot current')).toBeInTheDocument()
})
