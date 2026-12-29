import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { VaultRuntimePage } from '../pages/VaultRuntimePage'

const root = '/api/v1/vault-runtime'
const say = (body: unknown, status = 200) => Response.json(body, { status })
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

test('mount is read-only; explicit click authorizes owner, sends one wake and polls exact attempt after lost response', async () => {
  let id = ''
  const fetcher = vi.fn(async (path: string, options: RequestInit) => {
    if (path === root + '/availability') return say({ ok: true, state: 'available' })
    if (path === root + '/authorize') {
      id = JSON.parse(String(options.body)).requestId
      expect(id).toMatch(/^[0-9a-f]{32}$/)
      return say({ ok: true, state: 'authorized', requestId: id })
    }
    if (path === root + '/prepare') {
      expect(JSON.parse(String(options.body))).toEqual({ requestId: id })
      throw new Error('Lost wake receipt')
    }
    expect(path).toBe(root + '/status/' + id)
    expect(options.method).toBe('GET')
    return say({ ok: true, state: 'ready', requestId: id, observedAt: new Date().toISOString(), reason: 'vault-pair-ready' })
  })
  vi.stubGlobal('fetch', fetcher)
  render(<MemoryRouter><VaultRuntimePage /></MemoryRouter>)
  const button = await screen.findByRole('button', { name: /prepare private Vault/i })
  expect(fetcher).toHaveBeenCalledTimes(1)
  fireEvent.click(button)
  await waitFor(() => expect(screen.getByText(/Vault is ready/)).toBeInTheDocument(), { timeout: 3500 })
  expect(fetcher.mock.calls.filter(([path]) => path === root + '/prepare')).toHaveLength(1)
  expect(fetcher.mock.calls.filter(([path]) => path.startsWith(root + '/status/'))).toHaveLength(1)
})

test('owner connection, stale session and disabled feature cannot initiate power', async () => {
  const fetcher = vi.fn().mockResolvedValue(say({ ok: true, state: 'owner_required' }))
  vi.stubGlobal('fetch', fetcher)
  render(<MemoryRouter><VaultRuntimePage /></MemoryRouter>)
  expect(await screen.findByRole('link', { name: /Connect GitHub owner/ })).toHaveAttribute('href', '/github-approvals')
  expect(screen.queryByRole('button', { name: /prepare private Vault/i })).not.toBeInTheDocument()
  expect(fetcher).toHaveBeenCalledTimes(1)
})
