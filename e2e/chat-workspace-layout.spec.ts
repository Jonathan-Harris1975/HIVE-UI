import { expect, test } from '@playwright/test'

for (const width of [320, 360, 768, 1280]) {
  test(`Chat and private browser share navigation and usable controls at ${width}px`, async ({ page }) => {
    test.skip(Boolean(process.env.HIVE_UI_E2E_BASE_URL), 'Synthetic browser acceptance only')
    await page.setViewportSize({ width, height: 780 })
    const writes: string[] = []
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname
      if (route.request().method() === 'POST') writes.push(path)
      if (path === '/api/v1/browser-workspace/status') return route.fulfill({
        json: { available: true, public_https: true, public_task_agent: true, dynamic_viewport: true },
      })
      return route.fulfill({ json: { ok: true, authenticated: true, conversations: [], models: [], presets: [] } })
    })
    await page.route('**/tools/private-browser', route => route.fulfill({ path: 'dist/tools/private-browser.html', contentType: 'text/html' }))
    await page.goto('/chat')
    const tabs = page.getByRole('navigation', { name: 'Chat views' })
    await expect(tabs.getByRole('link', { name: 'Chat', exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('textbox', { name: 'Message HIVE' })).toBeInViewport()
    await expect(page.getByRole('button', { name: 'Send message' })).toBeInViewport()
    await expect(page.getByRole('button', { name: 'Search the web' })).toBeInViewport()
    await expect(page.getByRole('link', { name: 'Choose files for chat' })).toBeInViewport()
    await expect(page.getByRole('button', { name: 'New chat', exact: true })).toBeInViewport()
    const row = await page.locator('.hive-chat-toolbar').boundingBox()
    for (const control of [
      tabs.getByRole('link', { name: 'Private browser' }),
      page.getByRole('button', { name: 'New chat', exact: true }),
      page.getByRole('button', { name: 'Search the web', exact: true }),
    ]) {
      const box = await control.boundingBox()
      expect(box && row && box.y >= row.y && box.y + box.height <= row.y + row.height + 1).toBe(true)
    }

    await expect(page.getByRole('link', { name: 'Restricted workspace status: Off' })).toBeInViewport()
    const welcome = await page.getByRole('heading', { name: 'Start a conversation' }).boundingBox()
    const composer = await page.locator('.chat-composer').boundingBox()
    expect(welcome && composer && composer.y - welcome.y - welcome.height).toBeLessThan(125)
    const draft = page.getByRole('textbox', { name: 'Message HIVE' })
    await draft.fill('A synthetic unsent draft')
    await page.getByRole('button', { name: 'Choose HIVE model' }).click()
    await expect(page.getByRole('searchbox', { name: 'Search models' }).or(page.getByRole('textbox', { name: 'Search models' }))).toBeInViewport()
    await page.keyboard.press('Escape')
    await expect(draft).toHaveValue('A synthetic unsent draft')
    await page.getByRole('button', { name: 'New chat', exact: true }).click()
    expect(writes.filter(path => path.includes('/chat/stream'))).toEqual([])
    if (width === 320 || width === 768) return

    await tabs.getByRole('link', { name: 'Private browser', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Chat', exact: true })).toBeVisible()
    await expect(tabs.getByRole('link', { name: 'Private browser', exact: true })).toHaveAttribute('aria-current', 'page')
    const quickNav = page.getByRole('navigation', { name: 'Quick navigation' })
    await expect(quickNav.getByRole('link', { name: 'Chat', exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(quickNav.getByRole('link', { name: 'Operations' })).toBeInViewport()
    await expect(page.getByRole('link', { name: 'New chat', exact: true })).toBeInViewport()
    await expect(page.getByRole('link', { name: 'Search the web', exact: true })).toBeInViewport()

    await page.getByRole('textbox', { name: 'Website address' }).fill('https://example.org')
    await expect(page.getByRole('button', { name: 'Go in private browser' })).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Start an autonomous browser task' })).toBeInViewport()
    await page.getByText('Saved sites', { exact: true }).click()
    await page.getByRole('button', { name: 'Save URL' }).click()
    await expect(page.getByRole('button', { name: 'https://example.org/', exact: true })).toBeVisible()
    await page.getByLabel('Open navigation menu').click()
    await expect(page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', { name: 'Files' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await quickNav.getByRole('link', { name: 'Chat', exact: true }).click()
    await expect(page.getByRole('textbox', { name: 'Message HIVE' })).toBeInViewport()
    expect(writes.filter(path => path.includes('browser-workspace') || path.includes('/chat/stream'))).toEqual([])
  })
}
