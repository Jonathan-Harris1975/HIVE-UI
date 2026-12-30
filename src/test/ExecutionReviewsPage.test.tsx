import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../lib/api', () => ({ apiFetch }))
import { ExecutionReviewsPage } from '../pages/ExecutionReviewsPage'

afterEach(() => { cleanup(); apiFetch.mockReset() })

test('review evidence and audit remain accessible without dead decision controls or a decision request', async () => {
  apiFetch.mockResolvedValueOnce({
    ok: true, items: [{ plan_id: 'plan-1', task: 'Inspect evidence', status: 'pending_review', decision_count: 0 }],
    open_count: 1, ready_count: 0, closed_count: 0, total_count: 1,
  }).mockResolvedValueOnce({ ok: true, review: { task: 'Inspect evidence', status: 'pending_review', can_execute_now: false } })
    .mockResolvedValueOnce({ ok: true, entries: [] })
  render(<MemoryRouter><ExecutionReviewsPage /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: /Inspect evidence/ }))
  await screen.findByText('Decision evidence only')
  expect(screen.getByText('Adapter execution unverified')).toBeInTheDocument()
  expect(screen.queryByRole('textbox', { name: /review decision note/i })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /^(approved|rejected|needs changes|archived)$/i })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /audit trail/i }))
  expect(apiFetch).toHaveBeenLastCalledWith('/v1/execution-reviews/plan-1/audit-trail')
  expect(apiFetch.mock.calls.some(([path]) => path.endsWith('/decision'))).toBe(false)
})

test('unverified review storage never shows measured zero or claims D1 is disabled', async () => {
  apiFetch.mockResolvedValueOnce({ ok: false })
  render(<MemoryRouter><ExecutionReviewsPage /></MemoryRouter>)
  expect(await screen.findByRole('alert')).toHaveTextContent(/could not be verified/i)
  expect(screen.getByRole('button', { name: /open \(—\)/i })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /open \(0\)/i })).not.toBeInTheDocument()
})
