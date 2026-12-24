import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { IntegrationsPage } from '../pages/IntegrationsPage'
import { apiFetch } from '../lib/api'

vi.mock('../lib/api', () => ({ apiFetch: vi.fn() }))

it('shows connector exceptions without burying paused AI Search or disabled status', async () => {
  const healthy = { configured: true, authenticated: true, healthy: true, capabilities: [], rate_limit: null, diagnostics: null, error: null }
  vi.mocked(apiFetch).mockImplementation(async (path: string) => path === '/v1/connectors'
    ? { connectors: [
      { ...healthy, name: 'github' },
      { ...healthy, name: 'openrouter', healthy: false, error: 'Provider unavailable' },
      { ...healthy, name: 'cloudflare_ai_search', diagnostics: { paused_instance_count: 1 } },
      { ...healthy, name: 'cloudflare_r2', configured: false, authenticated: false, healthy: false },
    ] }
    : { ok: true, buckets: [] })
  render(<IntegrationsPage />)
  const active = await screen.findByRole('group', { name: 'Connectors needing review' })
  expect(within(active).getByText('Provider unavailable')).toBeVisible()
  expect(within(active).getByText(/1 AI Search index is paused/)).toBeVisible()
  expect(screen.getByText('GitHub')).not.toBeVisible()
  fireEvent.click(screen.getByText('Healthy connectors (1)'))
  expect(screen.getByRole('heading', { name: 'GitHub' })).toBeVisible()
  fireEvent.click(screen.getByText('Not configured (1)'))
  expect(screen.getByRole('heading', { name: 'Cloudflare R2' })).toBeVisible()
})
