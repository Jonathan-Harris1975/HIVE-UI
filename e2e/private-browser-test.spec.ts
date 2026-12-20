import { expect, test } from '@playwright/test'

test('the private browser test is visible only when enabled and does not accept credentials', async ({ page }) => {
  test.skip(Boolean(process.env.HIVE_UI_E2E_BASE_URL), 'This browser test uses only synthetic endpoints')
  await page.setViewportSize({ width: 360, height: 760 })
  let enabled = false
  const commands: unknown[] = []
  const external: string[] = []
  await page.route('**/*', async route => {
    const u = new URL(route.request().url())
    if (!['localhost', '127.0.0.1'].includes(u.hostname)) {
      external.push(u.hostname)
      return route.abort()
    }
    if (!u.pathname.startsWith('/api/')) return route.continue()
    if (u.pathname === '/api/private-browser-fixture/status') return route.fulfill({ json: { available: enabled } })
    if (u.pathname === '/api/private-browser-fixture/open') {
      commands.push(route.request().postDataJSON())
      return route.fulfill({ json: {
        lease: '4'.repeat(32), expires: Math.floor(Date.now() / 1000) + 60,
        view: { title: 'Browser control fixture', page: 'start', action: 'open_details', seq: 0 },
      } })
    }
    if (u.pathname === '/api/private-browser-fixture/action') {
      const request = route.request().postDataJSON()
      commands.push(request)
      return route.fulfill({ json: request.action === 'close' ? { closed: true } : {
        view: { title: 'Fixture details', page: 'details', action: 'go_back', seq: 1 },
      } })
    }
    return route.fulfill({ json: { ok: true, authenticated: true, conversations: [], models: [], presets: [] } })
  })
  const start = page.getByRole('button', { name: 'Start private browser test', exact: true })
  const off = page.waitForResponse(response => new URL(response.url()).pathname === '/api/private-browser-fixture/status')
  await page.goto('/chat')
  await off
  await expect(start).toHaveCount(0)
  enabled = true
  await page.reload()
  await start.click()
  const panel = page.getByRole('region', { name: 'Private browser test' })
  await expect(panel.getByText('Simulation only.', { exact: false })).toBeVisible()
  await expect(panel.getByRole('textbox')).toHaveCount(0)
  await panel.getByRole('button', { name: 'Open test details' }).click()
  await expect(panel.getByRole('status')).toHaveText('Fixture details')
  await panel.getByRole('button', { name: 'Close browser test' }).click()
  await expect(panel).toHaveCount(0)
  await expect(page.getByText('Browser test closed.', { exact: true })).toBeVisible()
  expect(commands).toEqual([{}, { lease: '4'.repeat(32), seq: 0, action: 'open_details' }, { lease: '4'.repeat(32), seq: 1, action: 'close' }])
  expect(external).toEqual([])
})
