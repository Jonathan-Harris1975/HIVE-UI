import { expect, test } from '@playwright/test'

test('Chat explains the request and separates stopping from a provider failure without resending', async ({ page }) => {
  test.skip(Boolean(process.env.HIVE_UI_E2E_BASE_URL), 'Synthetic browser test only')
  const requests: string[] = []
  let releaseFirst!: () => void
  const pending = new Promise<void>(resolve => { releaseFirst = resolve })
  await page.route('**/api/**', async route => {
    const endpoint = new URL(route.request().url()).pathname
    if (endpoint !== '/api/v1/chat/stream') {
      return route.fulfill({ json: { ok: true, authenticated: true, conversations: [], models: [], presets: [] } })
    }
    const payload = route.request().postDataJSON()
    requests.push(payload.message)
    if (requests.length === 1) await pending
    else return route.fulfill({ status: 502, json: { detail: 'Synthetic provider failure' } })
  })
  try {
    await page.goto('/chat')
    await expect(page.locator('#chat-send-details')).toContainText('Saved to history when available')
    await page.getByRole('combobox', { name: 'Chat mode', exact: true }).selectOption('code')
    await expect(page.locator('#chat-send-details')).toContainText('Code')
    await expect(page.locator('#chat-send-details')).toContainText('May use model credits')
    const input = page.getByRole('textbox', { name: 'Message HIVE' })
    await input.fill('First test request')
    await page.getByRole('button', { name: 'Send message' }).click()
    await expect.poll(() => requests.length).toBe(1)
    await expect(page.locator('.chat-conversation-stage')).toHaveAttribute('data-empty', 'false')
    await expect(input).toBeInViewport()
    await page.getByRole('button', { name: 'Stop generation' }).click()
    await expect(page.getByText('Stopped by you.', { exact: true })).toBeVisible()
    await expect(page.getByText('Request failed.', { exact: true })).toHaveCount(0)
    await input.fill('Second test request')
    await page.getByRole('button', { name: 'Send message' }).click()
    await expect(page.getByText('Request failed.', { exact: true })).toBeVisible()
    expect(requests).toEqual(['First test request', 'Second test request'])
  } finally {
    releaseFirst()
  }
})

test('compact chat keeps the restricted status visible once with descriptive indicators enabled', async ({ page }) => {
  test.skip(Boolean(process.env.HIVE_UI_E2E_BASE_URL), 'Synthetic browser test only')
  await page.setViewportSize({ width: 360, height: 640 })
  await page.addInitScript(() => localStorage.setItem('hive-describe-lamps', 'true'))
  await page.route('**/api/**', route => route.fulfill({
    json: { ok: true, authenticated: true, conversations: [], models: [], presets: [] },
  }))
  await page.goto('/chat')
  const status = page.getByRole('link', { name: 'Restricted workspace status: Off' })
  await expect(status).toBeVisible()
  await expect(status.locator('.hive-signal-description')).toBeHidden()
  await expect(status.getByText('Off', { exact: true }).last()).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Message HIVE' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Send message' })).toBeVisible()
})

test('workspace search opens existing conversations and shares pins across navigation', async ({ page }) => {
  test.skip(Boolean(process.env.HIVE_UI_E2E_BASE_URL), 'Synthetic browser test only')
  await page.setViewportSize({ width: 1280, height: 800 })
  const conversations = [
    { id: 'fixture-chat', title: 'Synthetic saved conversation', updated_at: '2026-12-20T10:00:00Z' },
    { id: 'fixture-fail', title: 'Synthetic unavailable conversation', updated_at: '2026-12-19T10:00:00Z' },
  ]
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/v1/db/conversations/fixture-fail') return route.fulfill({ status: 503, json: { error: 'Unavailable' } })
    if (path === '/api/v1/db/conversations/fixture-chat') {
      return route.fulfill({ json: { ok: true, messages: [{ id: 'saved', role: 'user', content: 'Synthetic saved message' }] } })
    }
    return route.fulfill({ json: { ok: true, authenticated: true, conversations, models: [], presets: [] } })
  })
  await page.goto('/overview')
  await page.getByRole('button', { name: 'Open command palette' }).click()
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await palette.getByRole('combobox', { name: 'Search workspace' }).fill('Synthetic saved')
  await palette.getByRole('option', { name: /Synthetic saved conversation/ }).click()
  await expect(page).toHaveURL(/\/chat$/)
  await expect(page.getByText('Synthetic saved message')).toBeVisible()
  const saved = page.getByRole('button', { name: /Synthetic saved conversation/ })
  await saved.locator('..').getByRole('button', { name: 'Pin conversation' }).click()
  await expect(page.getByRole('region', { name: 'Pinned' }).getByRole('button', { name: /Synthetic saved conversation/ })).toBeVisible()
  await page.getByRole('button', { name: 'Open command palette' }).click()
  await palette.getByRole('combobox', { name: 'Search workspace' }).fill('Synthetic unavailable')
  await palette.getByRole('option', { name: /Synthetic unavailable conversation/ }).click()
  await expect(palette.getByRole('alert')).toContainText('Could not open that item')
  await palette.getByRole('button', { name: 'Close command palette' }).click()
  await expect(page.getByText('Synthetic saved message')).toBeVisible()
  await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', { name: 'Overview' }).click()
  await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', { name: 'Chat' }).click()
  await expect(page.getByRole('region', { name: 'Pinned' })).toBeVisible()
})
