import { expect, test } from '@playwright/test'

test('redacts a local file without a request, validates the copy and clears the tab', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 710 })
  const baseRequests: string[] = []
  page.on('request', request => baseRequests.push(request.url()))
  const response = await page.goto('/tools/device-redaction.html')
  expect(response?.ok()).toBeTruthy()
  if (process.env.HIVE_UI_E2E_BASE_URL) {
    expect(response?.headers()['content-security-policy']).toContain("connect-src 'none'")
  }
  const field = page.getByRole('textbox', { name: 'Text on this device' })
  await expect(field).toBeEnabled()
  const canary = 'test-john@example.invalid'
  const hidden = 'Private client name'
  const fileInput = page.getByLabel('Open a text file without uploading')
  await fileInput.setInputFiles({ name: 'synthetic.txt', mimeType: 'text/plain', buffer: Buffer.from(canary + '\n' + hidden) })
  await expect(field).toHaveValue(canary + '\n' + hidden)
  const copy = page.getByRole('button', { name: 'Copy reviewed text' })
  await expect(copy).toBeDisabled()
  await page.getByRole('button', { name: 'Mask common patterns' }).click()
  await expect(field).toHaveValue('[REDACTED]\n' + hidden)
  await field.evaluate(target => {
    const box = target as HTMLTextAreaElement
    box.setSelectionRange(box.value.indexOf('Private'), box.value.length)
  })
  await page.getByRole('button', { name: 'Replace selected text' }).click()
  await expect(field).toHaveValue('[REDACTED]\n[REDACTED]')
  await page.getByRole('checkbox').check()
  await expect(copy).toBeEnabled()
  await field.fill('Synthetic revised excerpt.')
  await expect(copy).toBeDisabled()
  await field.fill('é'.repeat(2100))
  await expect(page.getByRole('checkbox')).toBeDisabled()
  const blocked = await page.evaluate(async () => {
    try { await fetch('/proof-this-should-never-reach-the-network'); return false } catch { return true }
  })
  expect(blocked).toBe(true)
  await page.getByRole('button', { name: 'Clear this tab' }).click()
  await expect(field).toHaveValue('')
  expect(baseRequests.map(url => new URL(url).pathname).sort())
    .toEqual(['/tools/device-redaction.css', '/tools/device-redaction.html', '/tools/device-redaction.js'])
})

test('rejects binary files, clears source on reload, and never adds chat history', async ({ page }) => {
  await page.goto('/tools/device-redaction.html')
  const field = page.getByRole('textbox', { name: 'Text on this device' })
  await page.getByLabel('Open a text file without uploading')
    .setInputFiles({ name: 'test.txt', mimeType: 'text/plain', buffer: Buffer.from([0, 255, 1]) })
  await expect(page.getByRole('status')).toContainText('not valid UTF-8')
  await field.fill('Dummy content to disappear')
  const stored = await page.evaluate(() => [...Object.values(localStorage), ...Object.values(sessionStorage)].join('\n'))
  expect(stored).not.toContain('Dummy content')
  await page.reload()
  await expect(field).toHaveValue('')
})
