import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { GrowthIntelligencePage } from '../pages/GrowthIntelligencePage'
import { apiFetch } from '../lib/api'

vi.mock('../lib/api', () => ({ apiFetch: vi.fn() }))
const read = vi.mocked(apiFetch)
afterEach(() => { cleanup(); read.mockReset() })

test('report view starts no automatic requests and displays verified zero and a missing commercial report independently', async () => {
  read.mockImplementation(async (path: string) => {
    if (path.includes('/commercial?')) throw new Error('Ignore private upstream details')
    return { ok: true, kind: 'brand', report: {
      month: '2026-11', status: 'partial', brands: [], sources: [],
      collection: { status: 'partial', observedAt: '2026-12-01T09:00:00.000Z' },
      handoff: { status: 'partial', observedAt: '2026-12-01T09:00:00.000Z', pendingReview: 0, alreadyQueued: 2, held: null },
      opportunities: { status: 'complete', qualifiedForReview: 0, corroborated: 0, outcomes: { replied: 0, accepted: 0, published: 0, earnedBacklinks: 0 } },
      facebookGroups: { status: 'partial', posted: 0, engaged: null, moderationActions: 1 },
    } }
  })
  render(<GrowthIntelligencePage />)
  expect(read).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Reporting month'), { target: { value: '2026-11' } })
  fireEvent.click(screen.getByRole('button', { name: 'View report' }))
  expect(await screen.findByText('Reporting only. This console does not publish or moderate group posts.')).toBeVisible()
  expect(read).toHaveBeenCalledTimes(2)
  expect(read.mock.calls.map(([url]) => url)).toEqual([
    '/v1/system/growth-intelligence/brand?month=2026-11',
    '/v1/system/growth-intelligence/commercial?month=2026-11',
  ])
  const manual = screen.getByRole('heading', { name: 'Facebook groups · manual activity' }).parentElement!
  expect(within(manual).getByText('0')).toBeVisible()
  expect(within(manual).getByText('Unavailable')).toBeVisible()
  const review = screen.getByRole('heading', { name: 'Outreach review queue' }).parentElement!
  expect(within(review).getByText('0')).toBeVisible()
  expect(within(review).getByText('2')).toBeVisible()
  expect(within(review).getByText('Unavailable')).toBeVisible()
  expect(within(review).getByText(/No messages are sent by this handoff/)).toBeVisible()
  expect(within(review).queryByRole('button')).not.toBeInTheDocument()
  expect(screen.getByText('Retained evidence is unavailable for this report. No zero values have been inferred.')).toBeVisible()
  expect(screen.queryByText('Ignore private upstream details')).not.toBeInTheDocument()
})

test('switching months aborts obsolete reads and rejects mismatched response months', async () => {
  let releaseLate!: (value: unknown) => void
  read.mockImplementation((path: string, init?: RequestInit) => {
    expect(init?.signal).toBeDefined()
    if (path.includes('/brand?month=2026-11')) return new Promise(resolve => { releaseLate = resolve })
    if (path.includes('/brand?month=2026-10')) return Promise.resolve({
      ok: true, kind: 'brand', report: { month: '2026-11', status: 'complete' },
    })
    return Promise.reject(new Error('unavailable'))
  })
  render(<GrowthIntelligencePage />)
  const input = screen.getByLabelText('Reporting month')
  fireEvent.change(input, { target: { value: '2026-11' } })
  fireEvent.click(screen.getByRole('button', { name: 'View report' }))
  fireEvent.change(input, { target: { value: '2026-10' } })
  fireEvent.click(screen.getByRole('button', { name: 'View report' }))
  await waitFor(() => expect(read).toHaveBeenCalledTimes(4))
  expect(read.mock.calls[0][1]?.signal?.aborted).toBe(true)
  await act(async () => releaseLate({ ok: true, kind: 'brand', report: { month: '2026-11', status: 'complete' } }))
  expect(screen.getByText('Showing 2026-10 (UTC)')).toBeVisible()
  expect(screen.getAllByText('Retained evidence is unavailable for this report. No zero values have been inferred.')).toHaveLength(2)
})
