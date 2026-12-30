import { render, screen, waitFor, fireEvent, cleanup, act } from '@testing-library/react'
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

test('expired coalesced original attempt is held and cannot send another prepare', async () => {
  const original = 'a'.repeat(32)
  const fetcher = vi.fn(async (path: string, options: RequestInit) => {
    if (path === root + '/availability') return say({ ok: true, state: 'available' })
    if (path === root + '/authorize') {
      const id = JSON.parse(String(options.body)).requestId
      expect(id).not.toBe(original)
      return say({ ok: true, state: 'authorized', requestId: id })
    }
    expect(path).toBe(root + '/prepare')
    return say({ ok: false, state: 'blocked', requestId: original, observedAt: null, reason: 'vault-attempt-expired' }, 409)
  })
  vi.stubGlobal('fetch', fetcher)
  render(<MemoryRouter><VaultRuntimePage /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: /prepare private Vault/i }))
  const held = await screen.findByRole('button', { name: /review required/i })
  expect(held).toBeDisabled()
  expect(screen.getByRole('status')).toHaveTextContent(/original Vault preparation expired without verified readiness/i)
  expect(screen.getByText(original)).toBeInTheDocument()
  fireEvent.click(held)
  expect(fetcher).toHaveBeenCalledTimes(3)
})

test('in-window uncertain readiness polls the exact GET, then terminal blocked stops completely', async () => {
  let id = ''
  const fetcher = vi.fn(async (path: string, options: RequestInit) => {
    if (path === root + '/availability') return say({ ok: true, state: 'available' })
    if (path === root + '/authorize') {
      id = JSON.parse(String(options.body)).requestId
      return say({ ok: true, state: 'authorized', requestId: id })
    }
    if (path === root + '/prepare') return say({ ok: false, state: 'unknown', requestId: id, observedAt: null, reason: 'vault-provider-unverified' }, 503)
    expect(path).toBe(root + '/status/' + id)
    expect(options.method).toBe('GET')
    return say({ ok: false, state: 'blocked', requestId: id, observedAt: null, reason: 'vault-private-identity-changed' }, 409)
  })
  vi.stubGlobal('fetch', fetcher)
  render(<MemoryRouter><VaultRuntimePage /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: /prepare private Vault/i }))
  await screen.findByText(/Checking this same attempt only/i)
  const held = await screen.findByRole('button', { name: /review required/i }, { timeout: 3500 })
  expect(held).toBeDisabled()
  expect(screen.getByRole('status')).toHaveTextContent(/blocked without verified readiness/i)
  fireEvent.click(held)
  expect(fetcher.mock.calls.filter(([path]) => path === root + '/prepare')).toHaveLength(1)
  expect(fetcher.mock.calls.filter(([path]) => path === root + '/status/' + id)).toHaveLength(1)
  expect(fetcher).toHaveBeenCalledTimes(4)
})

test('owner verification network failure before wake permits a new explicit authorization', async () => {
  const fetcher = vi.fn(async (path: string) => {
    if (path === root + '/availability') return say({ ok: true, state: 'available' })
    expect(path).toBe(root + '/authorize')
    throw new Error('network')
  })
  vi.stubGlobal('fetch', fetcher)
  render(<MemoryRouter><VaultRuntimePage /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: /prepare private Vault/i }))
  await screen.findByText(/No wake was attempted/i)
  const retry = screen.getByRole('button', { name: /prepare private Vault/i })
  expect(retry).toBeEnabled()
  fireEvent.click(retry)
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3))
  expect(fetcher.mock.calls.filter(([path]) => path === root + '/prepare')).toHaveLength(0)
})

test('verified ready allows a fresh explicit attempt only after the original window can have expired', async () => {
  vi.useFakeTimers()
  let prior = ''
  const fetcher = vi.fn(async (path: string, options: RequestInit) => {
    if (path === root + '/availability') return say({ ok: true, state: 'available' })
    if (path === root + '/authorize') {
      const id = JSON.parse(String(options.body)).requestId
      expect(id).not.toBe(prior)
      prior = id
      return say({ ok: true, state: 'authorized', requestId: id })
    }
    expect(path).toBe(root + '/prepare')
    return say({ ok: true, state: 'ready', requestId: prior, observedAt: new Date().toISOString(), reason: 'vault-pair-ready' })
  })
  vi.stubGlobal('fetch', fetcher)
  render(<MemoryRouter><VaultRuntimePage /></MemoryRouter>)
  await act(async () => {})
  fireEvent.click(screen.getByRole('button', { name: /prepare private Vault/i }))
  await act(async () => {})
  expect(screen.getByRole('status')).toHaveTextContent(/Vault is ready/)
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  const waiting = screen.getByRole('button', { name: /Waiting for preparation window/i })
  expect(waiting).toBeDisabled()
  fireEvent.click(waiting)
  await act(async () => { await vi.advanceTimersByTimeAsync(239_999) })
  expect(waiting).toBeDisabled()
  expect(fetcher).toHaveBeenCalledTimes(3)
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  const next = screen.getByRole('button', { name: /prepare private Vault/i })
  expect(next).toBeEnabled()
  fireEvent.click(next)
  await act(async () => {})
  expect(fetcher.mock.calls.filter(([path]) => path === root + '/prepare')).toHaveLength(2)
})

test('unproved five-minute observation expires into review without replay', async () => {
  vi.useFakeTimers()
  let id = ''
  const fetcher = vi.fn(async (path: string, options: RequestInit) => {
    if (path === root + '/availability') return say({ ok: true, state: 'available' })
    if (path === root + '/authorize') {
      id = JSON.parse(String(options.body)).requestId
      return say({ ok: true, state: 'authorized', requestId: id })
    }
    if (path === root + '/prepare') return say({ ok: false, state: 'unknown', requestId: id, observedAt: null, reason: 'vault-resume-unverified' }, 503)
    expect(path).toBe(root + '/status/' + id)
    expect(options.method).toBe('GET')
    return say({ ok: false, state: 'unknown', requestId: id, observedAt: null, reason: 'vault-resume-unverified' }, 503)
  })
  vi.stubGlobal('fetch', fetcher)
  render(<MemoryRouter><VaultRuntimePage /></MemoryRouter>)
  await act(async () => {})
  fireEvent.click(screen.getByRole('button', { name: /prepare private Vault/i }))
  await act(async () => {})
  await act(async () => { await vi.advanceTimersByTimeAsync(300_000) })
  const held = screen.getByRole('button', { name: /review required/i })
  expect(held).toBeDisabled()
  expect(screen.getByRole('status')).toHaveTextContent(/Readiness was not proved in the allotted time/i)
  const count = fetcher.mock.calls.length
  fireEvent.click(held)
  await act(async () => { await vi.advanceTimersByTimeAsync(300_000) })
  expect(fetcher).toHaveBeenCalledTimes(count)
  expect(fetcher.mock.calls.filter(([path]) => path === root + '/prepare')).toHaveLength(1)
})

test.each([
  { body: { ok: true, state: 'off' }, status: 503 },
  { body: { ok: false, state: 'off' }, status: 200 },
  { body: { state: 'off' }, status: 200 },
  { body: { ok: true, state: 'unexpected' }, status: 200 },
  { body: { ok: true, state: 'available' }, status: 503 },
])('unverified availability is not off or available; retry is GET only (%j)', async ({ body, status }) => {
  const fetcher = vi.fn().mockResolvedValueOnce(say(body, status)).mockResolvedValueOnce(say({ ok: true, state: 'off' }))
  vi.stubGlobal('fetch', fetcher)
  render(<MemoryRouter><VaultRuntimePage /></MemoryRouter>)
  const retry = await screen.findByRole('button', { name: /retry availability check/i })
  expect(screen.getByRole('status')).toHaveTextContent(/could not be verified/i)
  expect(screen.queryByRole('button', { name: /prepare private Vault/i })).not.toBeInTheDocument()
  fireEvent.click(retry)
  await screen.findByText(/Vault wake is not enabled/i)
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(fetcher.mock.calls.every(([path, options]) => path === root + '/availability' && options.method === 'GET')).toBe(true)
})

test('network error reports unavailable, retry restores verified availability', async () => {
  const fetcher = vi.fn().mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(say({ ok: true, state: 'available' }))
  vi.stubGlobal('fetch', fetcher)
  render(<MemoryRouter><VaultRuntimePage /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: /retry availability check/i }))
  await screen.findByRole('button', { name: /prepare private Vault/i })
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(fetcher.mock.calls.every(([path, options]) => path === root + '/availability' && options.method === 'GET')).toBe(true)
})
