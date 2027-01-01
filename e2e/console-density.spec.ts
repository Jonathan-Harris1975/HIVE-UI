import { expect, test } from '@playwright/test'

test('repository and connector exceptions remain visible while current evidence stays compact across devices', async ({ page }) => {
  test.skip(Boolean(process.env.HIVE_UI_E2E_BASE_URL), 'Local fixture only')
  const ids = ['HIVE', 'HIVE-UI', 'AIMS', 'AIMS-UI', 'RAMS', 'MAST', 'IRS', 'Website']
  const now = new Date().toISOString()
  const healthy = { configured: true, authenticated: true, healthy: true, capabilities: ['read'], rate_limit: null, error: null, diagnostics: null }
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/auth/session')) return route.fulfill({ json: { ok: true, authenticated: true } })
    if (path.endsWith('/v1/repositories')) return route.fulfill({ json: { repositories: ids.map(repository_id => ({
      repository_id, fingerprint: 'fixture-exact-fingerprint', source_fingerprint: 'fixture-exact-fingerprint',
      source_commit_sha: 'a'.repeat(40), snapshot_status: 'current', memory_status: 'ready', memory_ready: true,
      intelligence_status: 'current', intelligence_ready: true, ai_search_status: 'ready',
      qa_status: 'current', council_status: 'current', repair_required: false,
      file_count: 7, total_bytes: 1200, indexed_version: 3,
    })) } })
    if (path.endsWith('/v1/system/sage-repository-evidence')) return route.fulfill({ json: {
      repository: 'SAGE', observer_only: true, native_protected_auto_merge: 'unverified',
      native_scope: ['sage-edge', 'hive-sage', 'rams-sage-staging'],
      ci_status: 'unverified', deployment_status: 'unverified', ci: null, deployment: null,
    } })
    if (path.endsWith('/system/production-manager')) return route.fulfill({ json: {
      ok: true, state: 'DEGRADED', release_decision: 'HOLD', generated_at: now,
      repositories: ids.map(repository_id => ({
        repository_id, runtime_state: 'GREEN', state: 'GREEN',
        gate_evidence: { sha: 'a'.repeat(40), required_workflows: { CI: { status: 'success' } }, deployment: { status: 'success' },
          additional_workflows_complete: true,
          additional_workflow_failures: repository_id === 'RAMS' ? [{ workflow: 'LongWorkflowNameWithoutSpaces'.repeat(4), status: 'failure' }] : [],
        },
      })),
    } })
    if (path.endsWith('/v1/connectors')) return route.fulfill({ json: { connectors: [
      { ...healthy, name: 'github' },
      { ...healthy, name: 'cloudflare_r2', configured: false },
      { ...healthy, name: 'cloudflare_ai_search', diagnostics: { indexing_error_count: 1 } },
      { ...healthy, name: 'openrouter', healthy: false, error: 'Provider unavailable' },
    ] } })
    return route.fulfill({ json: { ok: true, repositories: [], repos: [], buckets: [] } })
  })
  await page.goto('/repositories')
  const readiness = page.getByRole('region', { name: 'Ecosystem production readiness' })
  const verified = readiness.getByText('7 repositories with current evidence', { exact: true })
  await expect(verified).toBeVisible()
  const observer = page.getByRole('region', { name: 'SAGE repository observer' })
  await expect(observer.getByRole('heading', { name: /SAGE.*ninth repository/ })).toBeVisible()
  await expect(observer.getByText('Unverified', { exact: true })).toHaveCount(2)
  await expect(readiness.getByRole('heading', { name: 'RAMS' })).toBeVisible()
  await expect(readiness.getByText(/LongWorkflowNameWithoutSpaces/)).toBeVisible()
  await expect(readiness.getByRole('heading', { name: 'AIMS', exact: true })).toHaveCount(0)
  for (const width of [320, 360, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await readiness.evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(width)
    expect(await observer.evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(width)
    expect(await readiness.getByLabel('Find repository').evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
    await expect(readiness.getByRole('heading', { name: 'RAMS' })).toBeVisible()
  }
  await verified.click()
  await expect(readiness.getByRole('heading', { name: 'AIMS', exact: true })).toBeVisible()
  await page.goto('/integrations')
  const exceptions = page.getByRole('group', { name: 'Connectors needing review' })
  await expect(exceptions.getByText('Provider unavailable')).toBeVisible()
  await expect(exceptions.getByText(/1 AI Search indexing error/)).toBeVisible()
  await expect(page.getByRole('heading', { name: 'GitHub' })).toHaveCount(0)
  for (const width of [320, 360, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await exceptions.evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(width)
    const button = page.getByRole('button', { name: 'Refresh', exact: true })
    expect(await button.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
  }
  await page.getByText('Healthy connectors (1)', { exact: true }).click()
  await expect(page.getByRole('heading', { name: 'GitHub' })).toBeVisible()
})

test('daily spend table wraps long model identifiers at phone, tablet and desktop widths', async ({ page }) => {
  test.skip(Boolean(process.env.HIVE_UI_E2E_BASE_URL), 'Local fixture only')
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/auth/session')) return route.fulfill({ json: { ok: true, authenticated: true } })
    if (path.endsWith('/system/llm-spend')) return route.fulfill({ json: {
      ok: true, available: true, expected_date: '2026-11-27', comparisons: [],
      report: {
        date: '2026-11-27', timezone: 'Europe/London', collected_at: '2026-11-28T07:00:00Z',
        usd: 2.25, gbp: null, requests: 8, tokens: { tokens_prompt: 0 },
        models: [{ model: 'ProviderModelIdentifier'.repeat(4), usd: 2.25, requests: 8 }],
        provisional: true, fresh: true, reconciled: true, source: 'OpenRouter Analytics API', scope: 'Whole OpenRouter account',
      },
    } })
    return route.fulfill({ json: { ok: true } })
  })
  await page.goto('/llm-spend')
  const table = page.getByRole('table', { name: /OpenRouter model usage/ })
  await expect(table).toBeVisible()
  for (const width of [320, 360, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    const sizes = await table.evaluate(el => ({ width: el.clientWidth, content: el.scrollWidth }))
    expect(sizes.content).toBeLessThanOrEqual(sizes.width + 1)
    await expect(table.getByRole('columnheader', { name: 'Recorded USD' })).toBeVisible()
    expect(await page.getByRole('button', { name: 'View report' }).evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
  }
  const summary = page.getByText('What this report can establish', { exact: true })
  await summary.click()
  await expect(page.getByText(/Quality pass rates.*not yet linked/)).toBeVisible()
})
