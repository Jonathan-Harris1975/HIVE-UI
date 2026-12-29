import { expect, test } from '@playwright/test'

test('mobile live repo status replaces an admitted-looking open PR only when GitHub confirms merge', async ({ page }) => {
  test.skip(Boolean(process.env.HIVE_UI_E2E_BASE_URL), 'Local fixture only')
  await page.setViewportSize({ width: 360, height: 800 })
  let merged = false
  await page.route('**/api/**', async (route) => {
    const request = new URL(route.request().url())
    if (request.pathname.endsWith('/auth/session')) return route.fulfill({ json: { ok: true, authenticated: true } })
    if (request.pathname.endsWith('/system/github-repository-status')) {
      return route.fulfill({ json: { ok: true, repositories: ['SAGE', 'HIVE', 'HIVE-UI', 'AIMS', 'AIMS-UI', 'RAMS', 'MAST', 'IRS', 'Website'].map((id) => ({
        repository_id: id,
        repository: 'Jonathan-Harris1975/' + (id === 'Website' ? 'jonathan-harris-website' : id),
        status: 'observed',
        observed_at: new Date().toISOString(),
        pull_requests: id !== 'RAMS' ? [] : [{
          number: 573, title: 'Update dependency tqdm', head_sha: 'a'.repeat(40), state: merged ? 'merged' : 'open',
          merge_sha: merged ? 'b'.repeat(40) : null, merged_at: merged ? new Date().toISOString() : null,
          updated_at: new Date().toISOString(),
        }],
      })) } })
    }
    return route.fulfill({ json: { ok: true, repositories: [], repos: [] } })
  })
  await page.goto('/repositories?repo=RAMS')
  await expect(page.getByRole('region', { name: 'Ecosystem production readiness' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Operational activity' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: /Weekly maintenance reports/ })).toHaveCount(0)
  const section = page.getByRole('region', { name: 'Live GitHub pull requests' })
  await expect(section.getByText('9/9 repositories currently observed.')).toBeVisible()
  await expect(section.getByText(/^Open · Head/)).toBeVisible()
  await expect(section.getByText(/^Merged · Head/)).toHaveCount(0)
  merged = true
  await section.getByRole('button', { name: 'Refresh GitHub status' }).click()
  await expect(section.getByText(/^Merged · Head/)).toBeVisible()
  await expect(section.getByText('bbbbbbbb')).toBeVisible()
  expect(await section.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(360)
})
