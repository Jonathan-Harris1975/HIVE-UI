import { expect, test } from '@playwright/test'

test('signed redacted lane refuses entry until readiness and sends only acknowledged plain text', async ({ page }) => {
  test.skip(Boolean(process.env.HIVE_UI_E2E_BASE_URL), 'Synthetic browser test only')
  let signedIn = false
  let ready = false
  const requests: unknown[] = []
  const unexpected: string[] = []
  await page.route('**/api/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/api/auth/session') {
      return route.fulfill({ status: signedIn ? 200 : 401, json: { ok: signedIn, authenticated: signedIn } })
    }
    if (path === '/api/auth/login') {
      signedIn = true
      return route.fulfill({ json: { ok: true, authenticated: true } })
    }
    if (path === '/api/v1/system/redacted-analysis/readiness' && request.method() === 'GET') {
      return route.fulfill({ json: ready
        ? { schema: 'redacted-analysis/v1', enabled: true, mode: 'redacted_only', reason: 'ready' }
        : { schema: 'redacted-analysis/v1', enabled: false, mode: 'off', reason: 'disabled' } })
    }
    if (path === '/api/v1/system/redacted-analysis/analyse' && request.method() === 'POST') {
      requests.push(request.postDataJSON())
      return route.fulfill({ json: { schema: 'redacted-analysis/v1', ok: true, result: 'Three synthetic checks.' } })
    }
    if (request.method() !== 'GET' || /chat\/stream|chat\/with-file|upload/.test(path)) {
      unexpected.push(path)
      return route.abort()
    }
    return route.fulfill({ json: { ok: true, conversations: [], models: [], presets: [] } })
  })
  await page.goto('/redacted-analysis')
  await expect(page.getByRole('heading', { name: 'Enter HIVE', exact: true })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Redacted text', exact: true })).toHaveCount(0)
  await page.getByPlaceholder(/enter access key/i).fill('e2e-test-key')
  await page.getByRole('button', { name: /unlock console/i }).click()
  await expect(page.getByText(/Redacted analysis is off/)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Redact text on this device' })).toHaveAttribute('href', '/tools/device-redaction.html')
  await expect(page.locator('#hive-main-content input, #hive-main-content textarea')).toHaveCount(0)

  ready = true
  await page.getByRole('link', { name: 'Return to ordinary Chat' }).click()
  await expect(page.getByRole('textbox', { name: 'Message HIVE' })).toBeVisible()
  await page.getByRole('combobox', { name: 'Chat mode', exact: true }).selectOption('redacted_analysis')
  const input = page.getByRole('textbox', { name: 'Redacted text', exact: true })
  const acknowledge = page.getByRole('checkbox', { name: /removed personal information/ })
  const send = page.getByRole('button', { name: 'Analyse redacted text' })
  await input.fill('The redacted note shows three test checks.')
  await expect(send).toBeDisabled()
  await expect(page.locator('input[type=file]')).toHaveCount(0)
  await acknowledge.check()
  const blocked = await input.evaluate(target => {
    const files = new DataTransfer()
    files.items.add(new File(['not accepted'], 'synthetic.txt'))
    return [
      new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: files }),
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: files }),
    ].map(event => !target.dispatchEvent(event))
  })
  expect(blocked).toEqual([true, true])
  await input.fill('Bearer ' + 'a'.repeat(20))
  await expect(acknowledge).not.toBeChecked()
  await acknowledge.check()
  await send.click()
  await expect(page.getByText(/possible credential was blocked/i)).toBeVisible()
  expect(requests).toEqual([])

  await input.fill('The redacted note shows three test checks.')
  await expect(acknowledge).not.toBeChecked()
  await acknowledge.check()
  await send.click()
  await expect(page.getByText('Three synthetic checks.')).toBeVisible()
  await expect(input).toHaveValue('')
  await expect(acknowledge).not.toBeChecked()
  expect(requests).toEqual([{
    schema: 'redacted-analysis/v1', acknowledged: true, text: 'The redacted note shows three test checks.',
  }])
  expect(unexpected).toEqual([])
  const stored = await page.evaluate(() => [...Object.values(localStorage), ...Object.values(sessionStorage)].join('\n'))
  expect(stored).not.toContain('Three synthetic checks.')
  expect(stored).not.toContain('The redacted note shows')
  await page.getByRole('link', { name: 'Return to ordinary Chat' }).click()
  await page.getByRole('combobox', { name: 'Chat mode', exact: true }).selectOption('redacted_analysis')
  await expect(page.getByText('Three synthetic checks.')).toHaveCount(0)
})

test('paid ZDR requires a fresh explicit choice, with no free or ordinary chat fallback', async ({ page }) => {
  test.skip(Boolean(process.env.HIVE_UI_E2E_BASE_URL), 'Synthetic browser test only')
  let signedIn = false
  const paidRequests: unknown[] = []
  const otherPosts: string[] = []
  let releasePaid!: () => void
  const pending = new Promise<void>(resolve => { releasePaid = resolve })
  await page.route('**/api/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/api/auth/session') {
      return route.fulfill({ status: signedIn ? 200 : 401, json: { ok: signedIn, authenticated: signedIn } })
    }
    if (path === '/api/auth/login') {
      signedIn = true
      return route.fulfill({ json: { ok: true, authenticated: true } })
    }
    if (path === '/api/v1/system/redacted-analysis/readiness') {
      return route.fulfill({ json: { schema: 'redacted-analysis/v1', enabled: false, mode: 'off', reason: 'disabled' } })
    }
    if (path === '/api/v1/system/redacted-analysis/paid/availability') {
      return route.fulfill({ json: { schema: 'redacted-analysis/v1', available: true, mode: 'paid_zdr' } })
    }
    if (path === '/api/v1/system/redacted-analysis/paid/analyse' && request.method() === 'POST') {
      paidRequests.push(request.postDataJSON())
      if (paidRequests.length === 2) { await pending; return }
      return route.fulfill({ json: { schema: 'redacted-analysis/v1', ok: true, result: 'A synthetic summary only.' } })
    }
    if (request.method() !== 'GET') {
      otherPosts.push(path)
      return route.abort()
    }
    return route.fulfill({ json: { ok: true } })
  })
  await page.goto('/redacted-analysis')
  await page.getByPlaceholder(/enter access key/i).fill('e2e-test-key')
  await page.getByRole('button', { name: /unlock console/i }).click()
  const choice = page.getByRole('checkbox', { name: /use paid zero-data-retention/i })
  const input = page.getByRole('textbox', { name: 'Redacted text', exact: true })
  const acknowledge = page.getByRole('checkbox', { name: /removed personal information/ })
  const send = page.getByRole('button', { name: 'Run paid ZDR analysis' })
  await expect(choice).not.toBeChecked()
  await expect(input).toHaveCount(0)
  await choice.check()
  await input.fill('A fictional café opens on Tuesday.')
  await expect(send).toBeDisabled()
  await acknowledge.check()
  await send.click()
  await expect(page.getByText('A synthetic summary only.')).toBeVisible()
  await expect(choice).not.toBeChecked()
  await expect(input).toHaveCount(0)
  expect(paidRequests).toEqual([{
    schema: 'redacted-analysis/v1', acknowledged: true, text: 'A fictional café opens on Tuesday.', mode: 'paid_zdr',
  }])
  expect(otherPosts).toEqual([])
  await choice.check()
  await expect(input).toHaveValue('')
  await expect(acknowledge).not.toBeChecked()
  try {
    await input.fill('A second synthetic redacted note.')
    await acknowledge.check()
    await send.click()
    await expect.poll(() => paidRequests.length).toBe(2)
    await expect(page.locator('#redacted-send-details')).toContainText('Paid request in progress')
    await page.getByRole('button', { name: 'Stop analysis' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Stopped by you.' })).toBeVisible()
    await expect(choice).not.toBeChecked()
    expect(paidRequests).toHaveLength(2)
    expect(otherPosts).toEqual([])
  } finally { releasePaid() }
})

test('compact Chat keeps navigation visible and switches to redacted analysis without forwarding a draft', async ({ page }) => {
  test.skip(Boolean(process.env.HIVE_UI_E2E_BASE_URL), 'Synthetic browser test only')
  await page.setViewportSize({ width: 320, height: 700 })
  const writes: string[] = []
  await page.route('**/api/**', route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (request.method() !== 'GET' && path !== '/api/auth/activity') writes.push(path)
    return route.fulfill({
      json: path.endsWith('/readiness')
        ? { schema: 'redacted-analysis/v1', enabled: false, mode: 'off', reason: 'disabled' }
        : { ok: true, authenticated: true, conversations: [], models: [], presets: [] },
    })
  })
  await page.goto('/chat')
  const navigation = page.getByRole('navigation', { name: 'Quick navigation' })
  await expect(navigation).toBeInViewport({ ratio: 1 })
  await expect(navigation.getByRole('link', { name: 'Chat' })).toHaveAttribute('aria-current', 'page')
  for (const category of ['Operations', 'Debugging', 'Workflows']) {
    await expect(page.locator('#hive-main-content').getByRole('button', { name: new RegExp('^' + category) })).toHaveCount(0)
  }
  const status = page.getByRole('link', { name: 'Restricted workspace status: Off' })
  await expect(status).toBeVisible()
  await expect(status.locator('.signal-lamp')).toHaveAttribute('data-tone', 'bg-slate-500')
  await expect(status.locator('[data-active="true"]')).toHaveCSS('background-color', 'rgb(169, 193, 209)')
  const mode = page.getByRole('combobox', { name: 'Chat mode', exact: true })
  const draft = page.getByRole('textbox', { name: 'Message HIVE' })
  const attachment = page.getByRole('link', { name: 'Choose files for chat' })
  await expect(attachment).toBeInViewport()
  const modeBounds = await mode.boundingBox()
  const attachmentBounds = await attachment.boundingBox()
  expect(modeBounds && attachmentBounds && Math.abs(modeBounds.y - attachmentBounds.y)).toBeLessThan(5)
  await expect(draft).toBeInViewport()
  await draft.fill('Ordinary unsent draft')
  await expect(mode.locator('option[value="redacted_analysis"]')).toHaveJSProperty('disabled', false)
  await expect(draft).toHaveValue('Ordinary unsent draft')
  await mode.selectOption('redacted_analysis')
  await expect(page).toHaveURL(/\/redacted-analysis$/)
  await expect(navigation.getByRole('link', { name: 'Chat' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText(/Redacted analysis is off/)).toBeVisible()
  await page.getByRole('link', { name: 'Return to ordinary Chat' }).click()
  await expect(draft).toHaveValue('Ordinary unsent draft')
  await navigation.getByRole('link', { name: 'Overview' }).click()
  await navigation.getByRole('link', { name: 'Chat' }).click()
  await expect(draft).toHaveValue('Ordinary unsent draft')
  expect(await page.evaluate(() => [...Object.values(localStorage), ...Object.values(sessionStorage)].join(' '))).not.toContain('Ordinary unsent draft')
  await status.click()
  await expect(page.getByRole('heading', { name: 'Restricted file analysis is off' })).toBeVisible()
  await navigation.getByRole('link', { name: 'Chat' }).click()
  await page.reload()
  await expect(draft).toHaveValue('')
  expect(writes).toEqual([])
})
