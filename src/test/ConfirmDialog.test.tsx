import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, test, vi } from 'vitest'
import { ConfirmDialog } from '../components/ConfirmDialog'

function Harness() {
  const [value, setValue] = useState('')
  return <ConfirmDialog open title="Rename" summary="Rename item" confirmLabel="Save" onConfirm={vi.fn()} onCancel={vi.fn()} textInput={{ label: 'Name', value, onChange: setValue }} />
}

test('editing a confirmation field keeps focus and cursor position', async () => {
  const user = userEvent.setup()
  render(<Harness />)
  const input = screen.getByRole('textbox', { name: 'Name' })
  await user.click(input)
  await user.type(input, 'abcd')
  await user.keyboard('{ArrowLeft}{ArrowLeft}X')
  expect(input).toHaveValue('abXcd')
  expect(input).toHaveFocus()
})

test('Enter on focused review evidence is left to the disclosure without submitting approval', () => {
  const confirm = vi.fn()
  render(<ConfirmDialog open title="Approve exact commit" summary="Inspect the evidence" confirmLabel="Confirm approval"
    onConfirm={confirm} onCancel={vi.fn()}>
    <details><summary>Changed paths</summary><p>Exact revision evidence</p></details>
  </ConfirmDialog>)
  const summary = screen.getByText('Changed paths')
  summary.focus()
  expect(fireEvent.keyDown(summary, { key: 'Enter' })).toBe(true)
  expect(confirm).not.toHaveBeenCalled()
})

test.each(['link', 'nested_button', 'nested_summary', 'custom_control'])('Enter on %s retains the control action without approval', (kind) => {
  const confirm = vi.fn()
  render(<ConfirmDialog open title="Approve exact commit" summary="Inspect the evidence" confirmLabel="Confirm approval"
    onConfirm={confirm} onCancel={vi.fn()}>
    {kind === 'link' && <a href="https://github.com/owner/repo/pull/1"><span data-testid="target">Receipt link</span></a>}
    {kind === 'nested_button' && <button type="button"><span data-testid="target">Inspect checks</span></button>}
    {kind === 'nested_summary' && <details><summary><span data-testid="target">Changed paths</span></summary></details>}
    {kind === 'custom_control' && <span role="button" tabIndex={0}><span data-testid="target">Inspect review</span></span>}
  </ConfirmDialog>)
  expect(fireEvent.keyDown(screen.getByTestId('target'), { key: 'Enter' })).toBe(true)
  expect(confirm).not.toHaveBeenCalled()
})

test('focus remains on the visible disclosure when disabled buttons and collapsed contents cannot receive it', async () => {
  const user = userEvent.setup()
  render(<ConfirmDialog open busy title="Recording decision" summary="Evidence remains readable" confirmLabel="Submitting"
    onConfirm={vi.fn()} onCancel={vi.fn()}>
    <details><summary>Checks and statuses</summary>
      <a href="https://github.com/owner/repo/actions/runs/1">Collapsed check receipt</a>
      <details open><summary>Nested hidden evidence</summary><button>Hidden detail</button></details>
    </details>
    <div hidden><button>Hidden action</button></div>
    <div aria-hidden="true"><a href="https://github.com/owner/repo">Hidden receipt</a></div>
  </ConfirmDialog>)
  const summary = screen.getByText('Checks and statuses')
  summary.focus()
  await user.tab()
  expect(summary).toHaveFocus()
  await user.tab({ shift: true })
  expect(summary).toHaveFocus()
})

test('Enter on neutral dialog text still confirms only when enabled', () => {
  const confirm = vi.fn()
  const props = { open: true, title: 'Confirm action', summary: 'Review before confirming', confirmLabel: 'Confirm', onConfirm: confirm, onCancel: vi.fn() }
  const view = render(<ConfirmDialog {...props}><p>Neutral confirmation text</p></ConfirmDialog>)
  expect(fireEvent.keyDown(screen.getByText('Neutral confirmation text'), { key: 'Enter' })).toBe(false)
  expect(confirm).toHaveBeenCalledTimes(1)
  view.rerender(<ConfirmDialog {...props} confirmDisabled><p>Neutral confirmation text</p></ConfirmDialog>)
  fireEvent.keyDown(screen.getByText('Neutral confirmation text'), { key: 'Enter' })
  expect(confirm).toHaveBeenCalledTimes(1)
})
