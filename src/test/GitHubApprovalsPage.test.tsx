import { cleanup, render, screen, within } from '@testing-library/react'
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

  it('shows read-only items and offers owner OAuth without allowing a HIVE decision', async () => {
    apiFetch.mockResolvedValueOnce({ ok: true, enabled: true, connected: false })
      .mockResolvedValueOnce({ ok: true, items: [{ ...item, review_in_hive: false }] })
    render(<GitHubApprovalsPage />)

    expect(await screen.findByRole('link', { name: /connect github owner/i })).toHaveAttribute('href', '/api/auth/github/start')
    expect(await screen.findByRole('link', { name: /review on github/i })).toHaveAttribute('href', item.url)
    expect(screen.queryByRole('button', { name: /^approve$/i })).not.toBeInTheDocument()
    expect(apiFetch).toHaveBeenNthCalledWith(2, '/v1/github-approvals?include_read_only=true')
  })

  it('finishes the OAuth return with an authenticated same-origin POST only after the owner acts', async () => {
    window.history.replaceState(window.history.state, '', '/github-approvals?github_auth=continue')
    apiFetch.mockResolvedValueOnce({ ok: true, enabled: true, connected: false })
      .mockResolvedValueOnce({ ok: true, items: [] })
      .mockResolvedValueOnce({ ok: true, connected: true })
      .mockResolvedValueOnce({ ok: true, enabled: true, connected: true, actor: 'owner' })
      .mockResolvedValueOnce({ ok: true, items: [] })
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)

    const finish = await screen.findByRole('button', { name: /finish github connection/i })
    expect(window.location.search).toBe('')
    expect(apiFetch).toHaveBeenCalledTimes(2)
    expect(apiFetch.mock.calls.some(([path]) => path === '/auth/github/finish')).toBe(false)
    await user.click(finish)
    expect(await screen.findByText(/connected as/i)).toBeInTheDocument()
    expect(apiFetch).toHaveBeenNthCalledWith(3, '/auth/github/finish', { method: 'POST' })
  })

  const item = {
    repository: 'owner/HIVE', number: 7, title: 'Risk-sensitive change',
    url: 'https://github.com/owner/HIVE/pull/7', head_sha: 'a'.repeat(40),
    head_branch: 'change', base_branch: 'main', author: 'contributor', labels: ['high-risk'], risk: 'high' as const,
    review_in_hive: true,
  }

  const connected = { ok: true, enabled: true, connected: true, actor: 'owner' }
  const queue = { ok: true, items: [item] }
  const envelope = (decision: string) => ({ ok: true, decision, audit_id: 'github-pr-review:fixture', review_id: 4 })

  it('confirms one exact-head approval and says repository automation handles the merge', async () => {
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
      .mockResolvedValueOnce(envelope('approve'))
      .mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)

    expect(await screen.findByText(/1 high-risk PR in the review queue/i)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^approve$/i }))
    const dialog = screen.getByRole('dialog', { name: /approve this exact commit/i })
    expect(within(dialog).getByText(item.head_sha)).toBeInTheDocument()
    expect(within(dialog).queryByRole('textbox')).not.toBeInTheDocument()
    expect(apiFetch).toHaveBeenCalledTimes(2)
    await user.click(within(dialog).getByRole('button', { name: /confirm approval/i }))
    expect(await screen.findByText(/approved.*owner\/hive#7.*automation handles the merge/i)).toBeInTheDocument()
    const options = apiFetch.mock.calls.find(([path]) => path === '/v1/github-approvals/decision')?.[1]
    expect(JSON.parse(options.body)).toMatchObject({
      expected_head_sha: item.head_sha, decision: 'approve',
      note: 'Approved by the owner through HIVE for this exact commit.',
    })
    expect(screen.getByRole('button', { name: /^approve$/i })).toBeDisabled()
    expect(apiFetch.mock.calls.filter(([path]) => path === '/v1/github-approvals/decision')).toHaveLength(1)
  })

  it('does not offer an action when the backend has not explicitly allowed this review', async () => {
    apiFetch.mockResolvedValueOnce(connected)
      .mockResolvedValueOnce({ ok: true, items: [{ ...item, review_in_hive: undefined }] })
    render(<GitHubApprovalsPage />)

    expect(await screen.findByRole('link', { name: /review on github/i })).toHaveAttribute('href', item.url)
    expect(screen.queryByRole('button', { name: /^approve$/i })).not.toBeInTheDocument()
  })

  it('keeps a self-authored PR GitHub-only within the pilot', async () => {
    apiFetch.mockResolvedValueOnce(connected)
      .mockResolvedValueOnce({ ok: true, items: [{ ...item, author: 'OWNER' }], write_scope: 'pilot' })
    render(<GitHubApprovalsPage />)

    expect(await screen.findByText(/GitHub does not accept a review from the PR author/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /review on github/i })).toHaveAttribute('href', item.url)
    expect(screen.queryByRole('button', { name: /^approve$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /request changes/i })).not.toBeInTheDocument()
    expect(apiFetch).toHaveBeenCalledTimes(2)
  })

  it('allows one exact owner approval, but not a self-review, for your governed PR', async () => {
    const ownQueue = { ok: true, items: [{ ...item, author: 'OWNER' }], write_scope: 'governed' }
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce(ownQueue)
      .mockResolvedValueOnce(envelope('approve'))
      .mockResolvedValueOnce(connected).mockResolvedValueOnce(ownQueue)
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)
    expect(await screen.findByText(/record your approval as an exact-commit command/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /request changes/i })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^approve$/i }))
    const dialog = screen.getByRole('dialog', { name: /approve this exact commit/i })
    expect(within(dialog).getByText(/hive audit note/i)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: /confirm approval/i }))
    expect(await screen.findByText(/GitHub approval recorded/i)).toBeInTheDocument()
    expect(apiFetch.mock.calls.filter(([path]) => path === '/v1/github-approvals/decision')).toHaveLength(1)
  })

  it('allows keyboard cancellation without posting any GitHub review', async () => {
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)
    const approve = await screen.findByRole('button', { name: /^approve$/i })
    await user.click(approve)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(approve).toHaveFocus()
    expect(apiFetch).toHaveBeenCalledTimes(2)
  })

  it.each(['', 'Please explain the rollback'])('posts a confirmed rejection with optional reason %j', async (reason) => {
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
      .mockResolvedValueOnce(envelope('request_changes'))
      .mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)
    await user.click(await screen.findByRole('button', { name: /^request changes$/i }))
    const dialog = screen.getByRole('dialog')
    const textbox = within(dialog).getByRole('textbox', { name: /reason.*optional/i })
    if (reason) await user.type(textbox, reason)
    await user.click(within(dialog).getByRole('button', { name: /confirm request changes/i }))
    expect(await screen.findByText(/requested changes.*owner\/hive#7/i)).toBeInTheDocument()
    const options = apiFetch.mock.calls.find(([path]) => path === '/v1/github-approvals/decision')?.[1]
    expect(JSON.parse(options.body)).toMatchObject({
      expected_head_sha: item.head_sha, decision: 'request_changes',
      note: reason || 'Changes requested by the owner through HIVE for this exact commit.',
    })
  })

  it('requires a new confirmation when the server rejects a stale head', async () => {
    const updated = { ...item, head_sha: 'c'.repeat(40) }
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
      .mockRejectedValueOnce(new Error('The pull request head changed. Refresh the queue and review the new SHA.'))
      .mockResolvedValueOnce(connected).mockResolvedValueOnce({ ok: true, items: [updated] })
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)
    await user.click(await screen.findByRole('button', { name: /^approve$/i }))
    let dialog = screen.getByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: /confirm approval/i }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/head changed/i)
    expect(within(dialog).getByRole('button', { name: /confirm approval/i })).toBeDisabled()
    await user.click(within(dialog).getByRole('button', { name: /refresh queue/i }))
    await user.click(await screen.findByRole('button', { name: /^approve$/i }))
    dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(updated.head_sha)).toBeInTheDocument()
    expect(apiFetch.mock.calls.filter(([path]) => path === '/v1/github-approvals/decision')).toHaveLength(1)
  })

  it('does not show success without GitHub review and durable audit evidence', async () => {
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
      .mockResolvedValueOnce({ ok: true, decision: 'approve' })
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)
    await user.click(await screen.findByRole('button', { name: /^approve$/i }))
    await user.click(screen.getByRole('button', { name: /confirm approval/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not verify/i)
    expect(screen.queryByText(/GitHub review recorded/i)).not.toBeInTheDocument()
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
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
      .mockRejectedValueOnce(new Error('Gateway response timed out'))
      .mockResolvedValueOnce(envelope('approve'))
      .mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)

    await user.click(await screen.findByRole('button', { name: /^approve$/i }))
    await user.click(screen.getByRole('button', { name: /confirm approval/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/timed out/i)
    await user.click(screen.getByRole('button', { name: /confirm approval/i }))
    expect(await screen.findByText(/approved.*owner\/hive#7/i)).toBeInTheDocument()

    const calls = apiFetch.mock.calls.filter(([path]) => path === '/v1/github-approvals/decision')
    expect(calls).toHaveLength(2)
    expect(JSON.parse(calls[0][1].body)).toEqual(JSON.parse(calls[1][1].body))
  })
})
