import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../lib/api', () => ({ apiFetch }))

import { GitHubApprovalsPage } from '../pages/GitHubApprovalsPage'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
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
})
