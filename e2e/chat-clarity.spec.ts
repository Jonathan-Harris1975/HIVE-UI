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
