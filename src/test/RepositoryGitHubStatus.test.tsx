import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { RepositoryGitHubStatus } from '../components/RepositoryGitHubStatus'
import { apiFetch } from '../lib/api'
import { GOVERNED_REPOSITORIES } from '../lib/repositories'

vi.mock('../lib/api', () => ({ apiFetch: vi.fn() }))
const send = vi.mocked(apiFetch)
const observed = () => new Date().toISOString()
const sha = 'a'.repeat(40)
const mergedSha = 'b'.repeat(40)
const result = (merged = false) => ({ ok: true, repositories: GOVERNED_REPOSITORIES.map((id) => ({
  repository_id: id, repository: 'Jonathan-Harris1975/' + (id === 'Website' ? 'jonathan-harris-website' : id),
  observed_at: observed(), status: 'observed',
  pull_requests: id === 'RAMS' ? [{
    number: 573, title: 'Update dependency tqdm', head_sha: sha, state: merged ? 'merged' : 'open',
    merge_sha: merged ? mergedSha : null, merged_at: merged ? observed() : null, updated_at: observed(),
  }] : [],
})) })

afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers() })

it('presents all eight and refreshes an ordinary open PR to the exact merged commit', async () => {
  send.mockResolvedValueOnce(result()).mockResolvedValueOnce(result(true))
  render(<RepositoryGitHubStatus initialRepository="RAMS" />)
  await screen.findByText('8/8 repositories currently observed.')
  expect(screen.getByRole('link', { name: '#573 Update dependency tqdm' })).toHaveAttribute('href', 'https://github.com/Jonathan-Harris1975/RAMS/pull/573')
  expect(screen.getByText(/^Open · Head/)).toBeVisible()
  expect(screen.queryByText(/Merge bbbbbbbb/)).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Refresh GitHub status' }))
  await waitFor(() => expect(screen.getByText(/^Merged · Head/)).toBeVisible())
  expect(screen.getByText(mergedSha.slice(0, 8))).toBeVisible()
  expect(send.mock.calls.map(([route]) => route)).toEqual(Array(2).fill('/v1/system/github-repository-status'))
})

it('fails closed for invalid, duplicate, or stale evidence without hiding healthy neighbours', async () => {
  const source = result(true)
  source.repositories[0].observed_at = new Date(Date.now() - 500_000).toISOString()
  source.repositories[1].repository = 'unexpected/other'
  source.repositories[4].pull_requests[0].merge_sha = null
  source.repositories.push(source.repositories[2])
  send.mockResolvedValueOnce(source)
  render(<RepositoryGitHubStatus initialRepository="RAMS" />)
  await screen.findByText('4/8 repositories currently observed.')
  expect(screen.getByText('RAMS · Unknown')).toBeVisible()
  expect(screen.queryByText(/^Merged · Head/)).not.toBeInTheDocument()
  expect(screen.getByText('Website · Observed')).toBeVisible()
})

it('polls visible tabs without overlapping requests and removes stale observations on failure', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  let fail!: (e: Error) => void
  send.mockResolvedValueOnce(result(true)).mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
  render(<RepositoryGitHubStatus initialRepository="RAMS" />)
  await act(async () => { await Promise.resolve() })
  expect(screen.getByText(/^Merged · Head/)).toBeVisible()
  const original = document.visibilityState
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
  try {
    await act(async () => { vi.advanceTimersByTime(60_000) })
    expect(send).toHaveBeenCalledTimes(1)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    fireEvent(document, new Event('visibilitychange'))
    expect(send).toHaveBeenCalledTimes(2)
    await act(async () => { vi.advanceTimersByTime(90_000) })
    expect(send).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(/^Merged · Head/)).not.toBeInTheDocument()
    await act(async () => fail(new Error('transient')))
    expect(within(screen.getByRole('region')).getByRole('status')).toHaveTextContent('GitHub status unavailable.')
  } finally {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: original })
  }
})

it('excludes unexpected SAGE PR data without broadening the governed PR report', async () => {
  const source = result()
  source.repositories.push({
    ...source.repositories[4], repository_id: 'SAGE', repository: 'Jonathan-Harris1975/SAGE',
    pull_requests: [{ ...source.repositories[4].pull_requests[0], title: 'Unexpected private receipt' }],
  })
  send.mockResolvedValue(source)
  render(<RepositoryGitHubStatus initialRepository="SAGE" />)
  await screen.findByText('8/8 repositories currently observed.')
  expect(screen.queryByText(/Unexpected private receipt/)).not.toBeInTheDocument()
  expect(screen.queryByText('SAGE · Observed')).not.toBeInTheDocument()
  expect(send.mock.calls.map(([route]) => route)).toEqual(['/v1/system/github-repository-status'])
})
