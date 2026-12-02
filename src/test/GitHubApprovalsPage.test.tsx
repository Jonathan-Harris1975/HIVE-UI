import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../lib/api', () => ({ apiFetch }))

import { GitHubApprovalsPage } from '../pages/GitHubApprovalsPage'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  window.sessionStorage.clear()
  window.history.replaceState(window.history.state, '', '/')
})

describe('GitHub high-risk review page', () => {
  beforeEach(() => {
    apiFetch.mockReset()
  })

  it('keeps the review queue and OAuth connect action disabled before acceptance', async () => {
    apiFetch.mockResolvedValueOnce({ ok: true, enabled: false, connected: false })
    render(<GitHubApprovalsPage />)

    expect(await screen.findByText(/owner reviews are disabled until the non-production acceptance checks pass/i)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /connect github owner/i })).not.toBeInTheDocument()
    expect(screen.getByText(/live queue remains disabled pending owner acceptance/i)).toBeInTheDocument()
    expect(apiFetch).toHaveBeenCalledTimes(1)
  })

  it('offers owner OAuth only after the feature is enabled', async () => {
    apiFetch.mockResolvedValueOnce({ ok: true, enabled: true, connected: false })
    render(<GitHubApprovalsPage />)

    expect(await screen.findByRole('link', { name: /connect github owner/i })).toHaveAttribute('href', '/api/auth/github/start')
    expect(screen.getByText(/live queue is hidden until the configured owner identity is connected/i)).toBeInTheDocument()
  })

  it('finishes the OAuth return with an authenticated same-origin POST only after the owner acts', async () => {
    window.history.replaceState(window.history.state, '', '/github-approvals?github_auth=continue')
    apiFetch.mockResolvedValueOnce({ ok: true, enabled: true, connected: false })
      .mockResolvedValueOnce({ ok: true, connected: true })
      .mockResolvedValueOnce({ ok: true, enabled: true, connected: true, actor: 'owner' })
      .mockResolvedValueOnce({ ok: true, items: [] })
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)

    const finish = await screen.findByRole('button', { name: /finish github connection/i })
    expect(window.location.search).toBe('')
    expect(apiFetch).toHaveBeenCalledTimes(1)
    await user.click(finish)
    expect(await screen.findByText(/connected as/i)).toBeInTheDocument()
    expect(apiFetch).toHaveBeenNthCalledWith(2, '/auth/github/finish', { method: 'POST' })
  })

  it('renders exact-head review actions only for the connected owner and requires a note', async () => {
    apiFetch.mockResolvedValueOnce({ ok: true, enabled: true, connected: true, actor: 'owner' })
      .mockResolvedValueOnce({ ok: true, items: [{
        repository: 'owner/HIVE', number: 7, title: 'Risk-sensitive change',
        url: 'https://github.com/owner/HIVE/pull/7', head_sha: 'a'.repeat(40),
        head_branch: 'change', base_branch: 'main', author: 'contributor', labels: ['high-risk'], risk: 'high',
      }] })
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)

    expect(await screen.findByText('Risk-sensitive change')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /approve exact sha/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/add a review note/i)
    expect(apiFetch).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(screen.getByText(/connected as/i)).toBeInTheDocument())
  })

  it('clears a review note when the queue refresh shows a different head SHA', async () => {
    const original = {
      repository: 'owner/HIVE', number: 8, title: 'Refreshing change',
      url: 'https://github.com/owner/HIVE/pull/8', head_sha: 'a'.repeat(40),
      head_branch: 'change', base_branch: 'main', author: 'contributor', labels: ['high-risk'], risk: 'high' as const,
    }
    const updated = { ...original, head_sha: 'c'.repeat(40) }
    apiFetch.mockResolvedValueOnce({ ok: true, enabled: true, connected: true, actor: 'owner' })
      .mockResolvedValueOnce({ ok: true, items: [original] })
      .mockResolvedValueOnce({ ok: true, enabled: true, connected: true, actor: 'owner' })
      .mockResolvedValueOnce({ ok: true, items: [updated] })
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)

    expect(await screen.findByText('Refreshing change')).toBeInTheDocument()
    await user.type(screen.getByLabelText('Review note'), 'Reviewed the old exact head.')
    await user.click(screen.getByRole('button', { name: /refresh live state/i }))
    expect(await screen.findByText(/Head c{12}/i)).toBeInTheDocument()
    expect(screen.getByLabelText('Review note')).toHaveValue('')
  })

  it('does not turn a non-PR GitHub URL into an outbound PR link', async () => {
    apiFetch.mockResolvedValueOnce({ ok: true, enabled: true, connected: true, actor: 'owner' })
      .mockResolvedValueOnce({ ok: true, items: [{
        repository: 'owner/HIVE', number: 10, title: 'Untrusted link',
        url: 'https://github.com/login', head_sha: 'd'.repeat(40),
        head_branch: 'change', base_branch: 'main', author: 'contributor', labels: ['high-risk'], risk: 'high',
      }] })
    render(<GitHubApprovalsPage />)

    expect(await screen.findByText('Untrusted link')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /open pr/i })).not.toBeInTheDocument()
  })

  it('reuses the same idempotency key when retrying an uncertain review submission', async () => {
    const item = {
      repository: 'owner/HIVE', number: 9, title: 'Retry-safe change',
      url: 'https://github.com/owner/HIVE/pull/9', head_sha: 'b'.repeat(40),
      head_branch: 'change', base_branch: 'main', author: 'contributor', labels: ['high-risk'], risk: 'high' as const,
    }
    apiFetch.mockResolvedValueOnce({ ok: true, enabled: true, connected: true, actor: 'owner' })
      .mockResolvedValueOnce({ ok: true, items: [item] })
      .mockRejectedValueOnce(new Error('Gateway response timed out'))
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true, enabled: true, connected: true, actor: 'owner' })
      .mockResolvedValueOnce({ ok: true, items: [item] })
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)

    expect(await screen.findByText('Retry-safe change')).toBeInTheDocument()
    await user.type(screen.getByLabelText('Review note'), 'Reviewed current CI and security evidence.')
    await user.click(screen.getByRole('button', { name: /approve exact sha/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/timed out/i)
    await user.click(screen.getByRole('button', { name: /approve exact sha/i }))
    expect(await screen.findByText(/approved.*owner\/hive#9/i)).toBeInTheDocument()

    const decisionCalls = apiFetch.mock.calls.filter(([path]) => path === '/v1/github-approvals/decision')
    expect(decisionCalls).toHaveLength(2)
    expect(JSON.parse(decisionCalls[0][1].body).idempotency_key).toBe(JSON.parse(decisionCalls[1][1].body).idempotency_key)
  })
})
