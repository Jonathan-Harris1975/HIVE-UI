import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { apiFetch } from '../lib/api'
import { RedactedFreeChatPage } from '../pages/RedactedFreeChatPage'
import { redactedFreeChatModel, redactedFreeChatPath } from '../../shared/redacted-analysis'

vi.mock('../lib/api', () => ({ apiFetch: vi.fn(), ApiError: class extends Error { status = 429 } }))
const request = vi.mocked(apiFetch)
afterEach(() => { vi.clearAllMocks() })

test('fresh single turn requires new acknowledgement, never builds history or retains input', async () => {
  request.mockResolvedValueOnce({ enabled: true })
  request.mockResolvedValueOnce({ ok: true, reply: 'Synthetic reply.', model: redactedFreeChatModel })
  const user = userEvent.setup()
  render(<MemoryRouter><RedactedFreeChatPage /></MemoryRouter>)
  await screen.findByText('Configured for reviewed text')
  const input = screen.getByLabelText('Reviewed redacted message')
  const acknowledge = screen.getByRole('checkbox')
  const send = screen.getByRole('button', { name: 'Send reviewed message' })
  expect(send).toBeDisabled()
  await user.type(input, 'Fictional question.')
  expect(send).toBeDisabled()
  await user.click(acknowledge)
  expect(send).toBeEnabled()
  await user.type(input, ' More.')
  expect(acknowledge).not.toBeChecked()
  expect(send).toBeDisabled()
  await user.click(acknowledge)
  await user.click(send)
  await screen.findByText('Synthetic reply.')
  expect(input).toHaveValue('')
  expect(acknowledge).not.toBeChecked()
  expect(request).toHaveBeenCalledTimes(2)
  expect(request.mock.calls[0]![0]).toBe(redactedFreeChatPath + '/status')
  expect(request.mock.calls[1]![0]).toBe(redactedFreeChatPath)
  expect(JSON.parse(String(request.mock.calls[1]![1]?.body))).toEqual({
    text: 'Fictional question. More.', acknowledged: true,
  })
  await user.click(screen.getByRole('button', { name: 'Clear reply' }))
  expect(screen.queryByText('Synthetic reply.')).not.toBeInTheDocument()
})

test('unavailable or credential-looking input is not sent', async () => {
  request.mockResolvedValueOnce({ enabled: false })
  const user = userEvent.setup()
  const view = render(<MemoryRouter><RedactedFreeChatPage /></MemoryRouter>)
  await screen.findByText('Route unavailable')
  await user.type(screen.getByLabelText('Reviewed redacted message'), 'Fictional.')
  await user.click(screen.getByRole('checkbox'))
  expect(screen.getByRole('button', { name: 'Send reviewed message' })).toBeDisabled()
  view.unmount()
  request.mockResolvedValueOnce({ enabled: true })
  render(<MemoryRouter><RedactedFreeChatPage /></MemoryRouter>)
  await screen.findByText('Configured for reviewed text')
  await user.type(screen.getByLabelText('Reviewed redacted message'), 'password=syntheticfixture')
  await user.click(screen.getByRole('checkbox'))
  expect(screen.getByRole('button', { name: 'Send reviewed message' })).toBeDisabled()
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2))
})
