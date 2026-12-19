import { expect, test } from '@playwright/test'

test('ordinary Chat links to an inactive workspace that never accepts file data', async ({ page }) => {
  test.skip(Boolean(process.env.HIVE_UI_E2E_BASE_URL), 'Synthetic local-preview tests only')
  const restrictedCalls: string[] = []
  let signedIn = false
  let preLoginCapabilityReads = 0
  let unsafeStatus = true
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/api/auth/session') {
      return route.fulfill({ status: signedIn ? 200 : 401, json: { ok: signedIn, authenticated: signedIn } })
    }
    if (path === '/api/auth/login') {
      signedIn = true
      return route.fulfill({ json: { ok: true, authenticated: true } })
    }
    if (request.method() === 'GET' && path === '/api/v1/system/restricted-workspace/capability') {
      if (!signedIn) preLoginCapabilityReads += 1
      return route.fulfill({ json: {
        schema: 'restricted-workspace/v1', enabled: unsafeStatus, mode: unsafeStatus ? 'online' : 'off',
        reason: 'processor_unverified', sensitiveExtra: 'do not render this fixture',
      } })
    }
    if (request.method() !== 'GET' || /restricted|upload|chat\/stream|chat\/with-file/.test(path)) {
      restrictedCalls.push(path)
      return route.abort()
    }
    return route.fulfill({ json: { ok: true, conversations: [], models: [], presets: [] } })
  })

  await page.goto('/restricted-workspace?enabled=true&mode=online#allow')
  const restrictedHeading = page.getByRole('heading', { name: 'Restricted file analysis is off', exact: true })
  const status = page.getByRole('region', { name: 'Restricted file analysis is off' })
  await expect(page.getByRole('heading', { name: 'Enter HIVE', exact: true })).toBeVisible()
  await expect(restrictedHeading).toHaveCount(0)
  await expect(status).toHaveCount(0)
  expect(preLoginCapabilityReads).toBe(0)
  await page.getByPlaceholder(/enter access key/i).fill('e2e-test-key')
  await page.getByRole('button', { name: /unlock console/i }).click()
  await expect(status).toBeVisible()
  await expect(restrictedHeading).toHaveCount(1)
  await expect(restrictedHeading).toBeVisible()
  await expect(page.getByText(/AIMS readiness could not be verified/)).toBeVisible()
  await expect(page.getByText('do not render this fixture')).toHaveCount(0)
  const main = page.locator('#hive-main-content')
  await expect(main.locator('input, textarea, [contenteditable], form')).toHaveCount(0)

  const blocked = await status.evaluate((target) => {
    const files = new DataTransfer()
    files.items.add(new File(['synthetic data not for ordinary chat'], 'synthetic-only.txt', { type: 'text/plain' }))
    return [
      new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: files }),
      new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: files }),
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: files }),
    ].map(event => !target.dispatchEvent(event))
  })
  expect(blocked).toEqual([true, true, true])
  expect(restrictedCalls).toEqual([])
  await expect(page.getByText('synthetic-only.txt')).toHaveCount(0)

  await status.getByRole('link', { name: 'Return to ordinary Chat' }).click()
  await expect(page.getByRole('textbox', { name: 'Message HIVE' })).toBeVisible()
  unsafeStatus = false
  await main.getByRole('link', { name: 'Restricted workspace status' }).click()
  await expect(status).toBeVisible()
  await expect(page.getByText('AIMS confirms the private processor is not verified.')).toBeVisible()
  await expect(main.locator('input, textarea, [contenteditable], form')).toHaveCount(0)
  expect(preLoginCapabilityReads).toBe(0)
  expect(restrictedCalls).toEqual([])
})
