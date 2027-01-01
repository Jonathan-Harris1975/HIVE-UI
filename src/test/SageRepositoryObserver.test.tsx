import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SageRepositoryObserver } from '../components/SageRepositoryObserver'
import { apiFetch } from '../lib/api'

vi.mock('../lib/api', () => ({ apiFetch: vi.fn() }))

describe('independent SAGE observer', () => {
  it('shows no green for missing or forged response', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({ repository: 'SAGE', observer_only: false })
    render(<SageRepositoryObserver />)
    await waitFor(() => expect(screen.getAllByText('Unverified')).toHaveLength(2))
    expect(screen.queryByText('Verified as observed')).not.toBeInTheDocument()
  })

  it('projects exact matching fresh receipts only as observed', async () => {
    const ci = { revision: 'a'.repeat(40), observed_at: new Date(Date.now() - 1000).toISOString() }
    vi.mocked(apiFetch).mockResolvedValueOnce({ repository: 'SAGE', observer_only: true, native_protected_auto_merge: 'unverified',
      native_scope: ['sage-edge', 'hive-sage', 'rams-sage-staging'],
      ci_status: 'verified_as_of', deployment_status: 'verified_as_of', ci, deployment: ci })
    render(<SageRepositoryObserver />)
    await waitFor(() => expect(screen.getAllByText('Verified as observed')).toHaveLength(2))
    expect(screen.getByText(/not proof of the latest main/)).toBeInTheDocument()
  })

  it('holds stale or mismatched proof', async () => {
    const ci = { revision: 'a'.repeat(40), observed_at: new Date(Date.now() - 1000).toISOString() }
    const deployment = { ...ci, revision: 'b'.repeat(40) }
    vi.mocked(apiFetch).mockResolvedValueOnce({ repository: 'SAGE', observer_only: true, native_protected_auto_merge: 'unverified',
      native_scope: ['sage-edge', 'hive-sage', 'rams-sage-staging'],
      ci_status: 'verified_as_of', deployment_status: 'verified_as_of', ci, deployment })
    render(<SageRepositoryObserver />)
    await waitFor(() => expect(screen.getByText('Different observed revision')).toBeInTheDocument())
    expect(screen.getAllByText('Verified as observed')).toHaveLength(1)
  })
})
