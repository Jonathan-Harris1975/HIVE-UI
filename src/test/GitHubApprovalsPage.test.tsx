import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { apiFetch, evidenceFetch } = vi.hoisted(() => ({ apiFetch: vi.fn(), evidenceFetch: vi.fn() }))
vi.mock('../lib/api', () => ({ apiFetch: (...args: [string, RequestInit?]) =>
  /\/github-approvals\/(detail|audit)/.test(args[0]) ? evidenceFetch(...args) : apiFetch(...args) }))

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
    evidenceFetch.mockReset()
    evidenceFetch.mockImplementation(async (path: string) => {
      if (path.includes('/detail?')) {
        const index = apiFetch.mock.calls.findLastIndex(([request]) => request === '/v1/github-approvals?include_read_only=true')
        const current = index >= 0 ? (await apiFetch.mock.results[index].value).items[0] : item
        return { ok: true, detail: detailFor(current) }
      }
      const index = apiFetch.mock.calls.findLastIndex(([request]) => request === '/v1/github-approvals/decision')
      if (index < 0) return { ok: true, items: [] }
      const result = await Promise.resolve(apiFetch.mock.results[index].value).catch(() => null)
      if (!result?.ok || !result.audit_id || !result.review_id) return { ok: true, items: [] }
      const request = JSON.parse(apiFetch.mock.calls[index][1].body)
      return { ok: true, items: [{ id: result.audit_id, metadata: {
        repository: request.repository, pull_request: request.number, head_sha: request.expected_head_sha,
        authenticated_actor: 'owner', decision: request.decision,
      }, outcome: result.outcome || { decision: { state: request.decision === 'approve' ? 'approved' : 'rejected', currently_valid: request.decision === 'approve' },
        merge: { state: 'blocked' }, deployment: { state: 'awaiting_evidence' }, evidence: { state: 'current' } } }] }
    })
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
  const detailFor = (current = item) => ({
    schema_version: 1, repository: current.repository, number: current.number, head_sha: current.head_sha,
    base_sha: 'b'.repeat(40), snapshot_id: 'review-fixture', snapshot_expires_at: new Date(Date.now() + 600_000).toISOString(),
    observed_at: new Date().toISOString(), risk: { status: 'current', risk: 'high', policy_version: 'policy-v1', reason: 'Sensitive deployment path' },
    changed_paths: [{ path: 'backend/app/example.py', status: 'modified', additions: 2, deletions: 1 }],
    checks: [{ name: 'ci-gate', conclusion: 'success', head_sha: current.head_sha, app: 'github-actions' }],
    eligible_for_decision: true, evidence_state: 'current', blocked_reasons: [],
  })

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
      expected_base_sha: 'b'.repeat(40), expected_policy_version: 'policy-v1', review_snapshot_id: 'review-fixture',
      note: 'Approved by the owner through HIVE for this exact commit.',
    })
    await waitFor(() => expect(screen.getByRole('button', { name: /^approve$/i })).toBeDisabled())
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

  it('refreshes the current head on focus without transferring an open approval', async () => {
    const updated = { ...item, head_sha: 'c'.repeat(40) }
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
      .mockResolvedValueOnce({ ok: true, items: [updated] })
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)
    await user.click(await screen.findByRole('button', { name: /^approve$/i }))
    const dialog = screen.getByRole('dialog')
    await waitFor(() => expect(within(dialog).getByRole('button', { name: /confirm approval/i })).toBeEnabled())
    window.dispatchEvent(new Event('focus'))
    expect(await within(dialog).findByText(/head changed or is no longer in the live review queue/i)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: /confirm approval/i })).toBeDisabled()
    await user.keyboard('{Escape}')
    await user.click(await screen.findByRole('button', { name: /^approve$/i }))
    expect(within(screen.getByRole('dialog')).getByText(updated.head_sha)).toBeInTheDocument()
    expect(apiFetch.mock.calls.filter(([path]) => path === '/v1/github-approvals/decision')).toHaveLength(0)
  })

  it('keeps an unchanged in-progress confirmation intact on a live refresh', async () => {
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce(queue).mockResolvedValueOnce(queue)
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)
    await user.click(await screen.findByRole('button', { name: /^approve$/i }))
    const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: /confirm approval/i })
    await waitFor(() => expect(confirm).toBeEnabled())
    window.dispatchEvent(new Event('focus'))
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(3))
    expect(confirm).toBeEnabled()
    expect(evidenceFetch.mock.calls.filter(([path]) => path.includes('/detail?'))).toHaveLength(1)
  })

  it('disables confirmation when the live queue refresh fails', async () => {
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
      .mockResolvedValueOnce({ ok: false, message: 'GitHub queue unavailable' })
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)
    await user.click(await screen.findByRole('button', { name: /^approve$/i }))
    const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: /confirm approval/i })
    await waitFor(() => expect(confirm).toBeEnabled())
    window.dispatchEvent(new Event('focus'))
    await waitFor(() => expect(confirm).toBeDisabled())
    expect(apiFetch.mock.calls.filter(([path]) => path === '/v1/github-approvals/decision')).toHaveLength(0)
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

  it('keeps confirmation disabled until matching revision-bound evidence arrives', async () => {
    let resolveDetail!: (value: unknown) => void
    evidenceFetch.mockImplementation((path: string) => path.includes('/detail?')
      ? new Promise(resolve => { resolveDetail = resolve }) : Promise.resolve({ ok: true, items: [] }))
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)
    await user.click(await screen.findByRole('button', { name: /^approve$/i }))
    expect(screen.getByRole('button', { name: /confirm approval/i })).toBeDisabled()
    resolveDetail({ ok: true, detail: detailFor() })
    await waitFor(() => expect(screen.getByRole('button', { name: /confirm approval/i })).toBeEnabled())
    expect(apiFetch.mock.calls.filter(([path]) => path === '/v1/github-approvals/decision')).toHaveLength(0)
  })

  it.each(['wrong_head', 'missing_policy', 'expired', 'blocked'])('does not approve %s evidence', async (kind) => {
    const detail = detailFor()
    if (kind === 'wrong_head') detail.head_sha = 'c'.repeat(40)
    if (kind === 'missing_policy') detail.risk.policy_version = ''
    if (kind === 'expired') detail.snapshot_expires_at = new Date(Date.now() - 1000).toISOString()
    if (kind === 'blocked') detail.eligible_for_decision = false
    evidenceFetch.mockImplementation(async (path: string) => path.includes('/detail?') ? { ok: true, detail } : { ok: true, items: [] })
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)
    await user.click(await screen.findByRole('button', { name: /^approve$/i }))
    expect(screen.getByRole('button', { name: /confirm approval/i })).toBeDisabled()
    expect(apiFetch.mock.calls.filter(([path]) => path === '/v1/github-approvals/decision')).toHaveLength(0)
  })

  it('loads durable history after reload and keeps merged separate from failed deployment', async () => {
    const history = { ok: true, items: [{ id: 'old-receipt', metadata: {
      repository: 'owner/HIVE', pull_request: 6, head_sha: 'd'.repeat(40), authenticated_actor: 'owner',
    }, outcome: { decision: { state: 'expired', currently_valid: false }, merge: { state: 'merged', sha: 'e'.repeat(40) },
      deployment: { state: 'failed', revision: 'e'.repeat(40), reason: 'Exact release smoke failed' }, evidence: { state: 'current' } } }] }
    evidenceFetch.mockResolvedValue(history)
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce({ ok: true, items: [] })
    const first = render(<GitHubApprovalsPage />)
    expect(await screen.findByText('Exact release smoke failed')).toBeInTheDocument()
    expect(screen.getByText('merged')).toBeInTheDocument()
    expect(screen.getByText('expired')).toBeInTheDocument()
    first.unmount()
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce({ ok: true, items: [] })
    render(<GitHubApprovalsPage />)
    expect(await screen.findByText('Exact release smoke failed')).toBeInTheDocument()
    expect(screen.getByText('No open high-risk PRs found')).toBeInTheDocument()
  })

  it('does not label an idempotent historical replay as a currently valid approval', async () => {
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
      .mockResolvedValueOnce({ ...envelope('approve'), replayed: true, outcome: { decision: { state: 'superseded', currently_valid: false } } })
      .mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)
    await user.click(await screen.findByRole('button', { name: /^approve$/i }))
    await user.click(screen.getByRole('button', { name: /confirm approval/i }))
    expect(await screen.findByText(/historical decision found/i)).toBeInTheDocument()
    expect(screen.queryByText(/GitHub approval recorded/i)).not.toBeInTheDocument()
  })

  it('protects a decision against repeated clicks while the response is unresolved', async () => {
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce(queue).mockImplementationOnce(() => new Promise(() => {}))
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)
    await user.click(await screen.findByRole('button', { name: /^approve$/i }))
    await user.dblClick(screen.getByRole('button', { name: /confirm approval/i }))
    expect(apiFetch.mock.calls.filter(([path]) => path === '/v1/github-approvals/decision')).toHaveLength(1)
  })

  it('restores the exact custom-note intent after an uncertain response and reload', async () => {
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
      .mockRejectedValueOnce(new Error('Response lost after GitHub accepted the review'))
      .mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
      .mockResolvedValueOnce(envelope('request_changes'))
      .mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
    let detailNumber = 0
    evidenceFetch.mockImplementation(async (path: string) => path.includes('/detail?')
      ? { ok: true, detail: { ...detailFor(), snapshot_id: `snapshot-${++detailNumber}` } }
      : { ok: true, items: [] })
    const user = userEvent.setup()
    const first = render(<GitHubApprovalsPage />)
    await user.click(await screen.findByRole('button', { name: /^request changes$/i }))
    await user.type(screen.getByRole('textbox', { name: /reason/i }), 'Retain the original scanner before merging.')
    await user.click(screen.getByRole('button', { name: /confirm request changes/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/response lost/i)
    const original = JSON.parse(apiFetch.mock.calls.find(([path]) => path === '/v1/github-approvals/decision')![1].body)
    first.unmount()

    render(<GitHubApprovalsPage />)
    await user.click(await screen.findByRole('button', { name: /^request changes$/i }))
    const reason = screen.getByRole('textbox', { name: /reason/i })
    await waitFor(() => expect(reason).toHaveValue(original.note))
    expect(reason).toHaveAttribute('readonly')
    await user.type(reason, 'Changed note must not create a new intent.')
    await user.click(screen.getByRole('button', { name: /confirm request changes/i }))
    await screen.findByText(/requested changes on owner\/hive#7/i)
    const calls = apiFetch.mock.calls.filter(([path]) => path === '/v1/github-approvals/decision')
    expect(calls).toHaveLength(2)
    expect(JSON.parse(calls[1][1].body)).toEqual(original)
    expect(detailNumber).toBe(2)
  })

  it.each(['expired', 'superseded'])('allows an explicit fresh approval after the original intent is authoritatively %s', async (state) => {
    const original = {
      repository: item.repository, number: item.number, expected_head_sha: item.head_sha,
      expected_base_sha: 'b'.repeat(40), expected_policy_version: 'policy-v1', review_snapshot_id: 'older-snapshot',
      decision: 'approve', note: 'Original approval note', idempotency_key: 'original-intent-key-123',
    }
    const storageKey = `hive.github-review.pending:${item.repository}#${item.number}:${item.head_sha}:${original.expected_base_sha}:policy-v1:approve`
    window.sessionStorage.setItem(storageKey, JSON.stringify(original))
    evidenceFetch.mockImplementation(async (path: string) => path.includes('/detail?') ? { ok: true, detail: detailFor() } : {
      ok: true, items: [{ id: `github-pr-review:${original.idempotency_key}`, metadata: {
        repository: item.repository, pull_request: item.number, head_sha: item.head_sha,
        base_sha: original.expected_base_sha, policy_version: original.expected_policy_version,
        note: original.note, decision: 'approve', state: 'submitted', github_review_verified: true,
      }, outcome: { decision: { state, currently_valid: false }, evidence: { state: 'current' } } }],
    })
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
      .mockImplementationOnce(async (_path: string, init: RequestInit) => {
        const intent = JSON.parse(String(init.body))
        return { ...envelope('approve'), audit_id: `github-pr-review:${intent.idempotency_key}`,
          outcome: { decision: { state: 'approved', currently_valid: true } } }
      })
      .mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)
    await screen.findByText(state)
    expect(apiFetch.mock.calls.filter(([path]) => path === '/v1/github-approvals/decision')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: /^approve$/i }))
    await user.click(screen.getByRole('button', { name: /confirm approval/i }))
    await screen.findByText(/approved owner\/hive#7/i)
    const request = JSON.parse(apiFetch.mock.calls.find(([path]) => path === '/v1/github-approvals/decision')![1].body)
    expect(request.idempotency_key).not.toBe(original.idempotency_key)
    expect(request.review_snapshot_id).toBe('review-fixture')
    expect(request.note).toBe('Approved by the owner through HIVE for this exact commit.')
    expect(window.sessionStorage.getItem(storageKey)).toBeNull()
  })

  it('does not retire an unresolved original intent because another receipt for the same head expired', async () => {
    const original = {
      repository: item.repository, number: item.number, expected_head_sha: item.head_sha,
      expected_base_sha: 'b'.repeat(40), expected_policy_version: 'policy-v1', review_snapshot_id: 'original-snapshot',
      decision: 'approve', note: 'Original unresolved intent', idempotency_key: 'u'.repeat(24),
    }
    window.sessionStorage.setItem(`hive.github-review.pending:${item.repository}#${item.number}:${item.head_sha}:${original.expected_base_sha}:policy-v1:approve`, JSON.stringify(original))
    evidenceFetch.mockImplementation(async (path: string) => path.includes('/detail?') ? { ok: true, detail: detailFor() } : {
      ok: true, items: [{ id: 'github-pr-review:different-intent', metadata: {
        repository: item.repository, pull_request: item.number, head_sha: item.head_sha,
        base_sha: original.expected_base_sha, policy_version: 'policy-v1', decision: 'approve',
        note: original.note, state: 'submitted', github_review_verified: true,
      }, outcome: { decision: { state: 'expired', currently_valid: false } } }],
    })
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce(queue).mockImplementationOnce(() => new Promise(() => {}))
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)
    await user.click(await screen.findByRole('button', { name: /^approve$/i }))
    await user.click(screen.getByRole('button', { name: /confirm approval/i }))
    const request = JSON.parse(apiFetch.mock.calls.find(([path]) => path === '/v1/github-approvals/decision')![1].body)
    expect(request).toEqual(original)
  })

  it('replaces expired cached evidence before opening a fresh confirmation', async () => {
    let detailNumber = 0
    let resolveFresh!: (value: unknown) => void
    evidenceFetch.mockImplementation((path: string) => {
      if (!path.includes('/detail?')) return Promise.resolve({ ok: true, items: [] })
      if (++detailNumber === 1) return Promise.resolve({ ok: true, detail: { ...detailFor(), snapshot_expires_at: new Date(Date.now() - 1000).toISOString() } })
      return new Promise(resolve => { resolveFresh = resolve })
    })
    apiFetch.mockResolvedValueOnce(connected).mockResolvedValueOnce(queue)
    const user = userEvent.setup()
    render(<GitHubApprovalsPage />)
    await user.click(await screen.findByRole('button', { name: /^review evidence$/i }))
    await screen.findByText(/review snapshot expires/i)
    await user.click(screen.getByRole('button', { name: /^approve$/i }))
    expect(screen.getByRole('button', { name: /confirm approval/i })).toBeDisabled()
    resolveFresh({ ok: true, detail: detailFor() })
    await waitFor(() => expect(screen.getByRole('button', { name: /confirm approval/i })).toBeEnabled())
    expect(screen.queryByText(/this review snapshot has expired/i)).not.toBeInTheDocument()
    expect(apiFetch.mock.calls.filter(([path]) => path === '/v1/github-approvals/decision')).toHaveLength(0)
  })
})
