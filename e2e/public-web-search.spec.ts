import { expect, test } from '@playwright/test'

test('ordinary Chat has explicit public search, independent of drafts and the redacted tool', async ({ page }) => {
  test.skip(Boolean(process.env.HIVE_UI_E2E_BASE_URL), 'Synthetic browser test only')
  await page.setViewportSize({ width: 360, height: 760 })
  const calls: unknown[] = []
  const otherWrites: string[] = []
  let statusReads = 0
  await page.route('**/api/**', route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/api/v1/chat/web-search/status') {
      statusReads += 1
      return route.fulfill({ json: { available: true } })
    }
    if (path === '/api/v1/chat/web-search') {
      calls.push(request.postDataJSON())
      return route.fulfill({ json: { provider: 'Tavily', results: [
        { title: 'Public sources', url: 'https://www.gov.uk/public', snippet: 'A fixture.' },
        { title: 'Do not show', url: 'https://127.0.0.1/unsafe', snippet: 'No' },
      ] } })
    }
    if (!['GET', 'HEAD'].includes(request.method())) otherWrites.push(path)
    return route.fulfill({ json: path.endsWith('/readiness')
      ? { schema: 'redacted-analysis/v1', enabled: false, mode: 'off', reason: 'disabled' }
      : { ok: true, authenticated: true, conversations: [], models: [], presets: [] } })
  })
  await page.goto('/chat')
  const draft = page.getByRole('textbox', { name: 'Message HIVE' })
  await draft.fill('Keep this unsent ordinary draft')
  const toggle = page.getByRole('button', { name: 'Search the web', exact: true })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(statusReads).toBe(0)
  await toggle.click()
  const query = page.getByRole('searchbox', { name: 'Public search query' })
  await expect(query).toHaveValue('')
  const regionId = await page.getByRole('region', { name: 'Public web search' }).getAttribute('id')
  expect(regionId).toBeTruthy()
  await expect(toggle).toHaveAttribute('aria-controls', regionId!)
  expect(calls).toEqual([])
  await query.fill('private@example.com')
  await page.getByRole('button', { name: 'Run public search' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'short public search phrase' })).toBeVisible()
  expect(calls).toEqual([])
  await query.fill('Public council information')
  await page.getByRole('button', { name: 'Run public search' }).click()
  await expect(page.getByRole('link', { name: 'Public sources' })).toHaveAttribute('href', 'https://www.gov.uk/public')
  await expect(page.getByRole('link', { name: 'Do not show' })).toHaveCount(0)
  expect(calls).toEqual([{ query: 'Public council information' }])
  await query.fill('A different public query')
  await expect(page.getByRole('link', { name: 'Public sources' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Close web search' }).click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(draft).toHaveValue('Keep this unsent ordinary draft')
  await page.getByRole('combobox', { name: 'Chat mode', exact: true }).selectOption('redacted_analysis')
  await expect(page).toHaveURL(/\/redacted-analysis$/)
  await expect(toggle).toHaveCount(0)
  expect(statusReads).toBe(1)
  expect(otherWrites).toEqual([])
})

test('returning from the private browser opens only public search, without sending a query', async ({page}) => {
  test.skip(Boolean(process.env.HIVE_UI_E2E_BASE_URL), 'Synthetic browser test only')
  const writes: string[] = []
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    if (route.request().method() === 'POST') writes.push(path)
    return route.fulfill({json: {ok:true,authenticated:true,available:true,conversations:[],models:[],presets:[]}})
  })
  await page.goto('/chat?search=1')
  await expect(page.getByRole('searchbox',{name:'Public search query'})).toHaveValue('')
  expect(writes.filter(path => path.includes('/chat/'))).toEqual([])
  await expect(page.getByRole('button',{name:'Search the web',exact:true})).toHaveAttribute('aria-expanded','true')
  await page.getByRole('button',{name:'Close web search'}).click()
  await expect(page.getByRole('button',{name:'Search the web',exact:true})).toHaveAttribute('aria-expanded','false')
})
