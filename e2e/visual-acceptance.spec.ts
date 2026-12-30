import { expect, test, type Page } from '@playwright/test'
import { deployedLogin } from './deployed-login'
import { observeOpsEvidence } from './ops-observation'

const live = Boolean(process.env.HIVE_UI_E2E_BASE_URL)
const acceptanceViewports = [[320, 700], [360, 800], [390, 844], [430, 932], [768, 1024], [1024, 768], [1280, 800], [1440, 900], [1920, 1080], [844, 390]]

// Keep automatic failure captures disabled: the same file also exercises private dashboards.
test.use({ screenshot: 'off', trace: 'off' })

// These checks exercise actual rendered pixels/layout and keyboard behaviour.
// They intentionally never save screenshots of authenticated operator content.
async function checkViewport(page: Page, label: string) {
  const dimensions = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }))
  expect(dimensions.document, label + ': document horizontal overflow').toBeLessThanOrEqual(dimensions.viewport + 2)
  expect(dimensions.body, label + ': body horizontal overflow').toBeLessThanOrEqual(dimensions.viewport + 2)
}

// A locator click can auto-scroll overflow:hidden, even when a real phone swipe
// can't. Drive a touch gesture before asserting visibility or clicking a control.
async function swipeContentToReach(page: Page, target: ReturnType<Page['locator']>) {
  await expect(target).toBeAttached()
  await expect(target).not.toBeInViewport()
  const bounds = await page.locator('#hive-main-content').boundingBox()
  if (!bounds) throw new Error('The HIVE content area is unavailable')
  const touch = await page.context().newCDPSession(page)
  try {
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    const x = Math.floor(bounds.x + bounds.width / 2)
    const top = bounds.y + 12
    const bottom = bounds.y + bounds.height - 12
    const maximumDistance = Math.floor(bounds.height / 2)
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const box = await target.boundingBox()
      if (!box) throw new Error('The swipe target is unavailable')
      if (box.y >= top && box.y + box.height <= bottom) break
      const distance = Math.max(-maximumDistance, Math.min(maximumDistance,
        box.y + box.height / 2 - (top + bottom) / 2))
      const startY = Math.floor(bounds.y + bounds.height * (distance > 0 ? 0.79 : 0.23))
      const endY = Math.round(startY - distance)
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: startY }] })
      for (let step = 1; step <= 8; step += 1) {
        const y = Math.round(startY + (endY - startY) * step / 8)
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] })
        // These delays define a finger's movement and hold, not an application wait.
        // Instant event bursts produce a fling that can hide the target again.
        await page.waitForTimeout(40)
      }
      await page.waitForTimeout(150)
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: endY }] })
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    await expect(target).toBeInViewport({ ratio: 1 })
  } finally {
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false })
    await touch.detach()
  }
}

async function checkControlNames(page: Page, label: string) {
  const unnamed = await page.evaluate(() => {
    return [...document.querySelectorAll('button, a[href]')]
      .filter((node) => {
        const element = node as HTMLElement
        const rect = element.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0
          && rect.right > 0 && rect.left < innerWidth
          && rect.bottom > 0 && rect.top < innerHeight
          && !element.closest('[inert], [aria-hidden="true"]')
          && (!element.closest('details:not([open])') || Boolean(element.closest('summary')))
          && getComputedStyle(element).visibility !== 'hidden'
      })
      .filter((node) => {
        const element = node as HTMLElement
        const labelledBy = element.getAttribute('aria-labelledby')
        const labelNode = labelledBy ? document.getElementById(labelledBy) : null
        const accessible = element.getAttribute('aria-label')
          || labelNode?.textContent
          || element.textContent
          || element.getAttribute('title')
          || element.querySelector('img')?.getAttribute('alt')
        return !accessible?.trim()
      })
      .map((node) => (node as HTMLElement).className || node.tagName)
      .slice(0, 8)
  })
  expect(unnamed, label + ': visible controls need accessible names').toEqual([])
}

async function login(page: Page, origin: string) {
  const key = process.env.HIVE_UI_E2E_ACCESS_KEY?.trim() || ''
  expect(key, 'Production acceptance requires the existing CI access secret').not.toBe('')
  await deployedLogin(page.request, origin, key)
}

test.describe('HIVE-UI safe browser visual baseline', () => {
  test.skip(live, 'Synthetic screenshots must never contain production operator data.')

  test('synthetic command centre renders evidence, partial failure and responsive screenshots', async ({ page }) => {
    await page.route('**/api/auth/session', (route) => route.fulfill({ json: { ok: true, authenticated: true } }))
    await page.route('**/api/auth/activity', (route) => route.fulfill({ json: { ok: true, authenticated: true } }))
    await page.route('**/api/health', (route) => route.fulfill({ json: { ok: true, env: 'synthetic', build: 'visual-fixture' } }))
    await page.route('**/api/v1/chat/conversations*', (route) => route.fulfill({ json: { ok: true, conversations: [] } }))
    await page.route('**/api/v1/system/repo-health?*', (route) => route.fulfill({ json: {
      ok: true, generated_at: new Date().toISOString(),
      repos: [{ repo: 'Example API', status: 'healthy' }, { repo: 'Example worker', status: 'standby' }, { repo: 'Example service', status: 'degraded' }],
    } }))
    let failAlerts = false
    await page.route('**/api/v1/system/ops-events?*', (route) => failAlerts
      ? route.fulfill({ status: 503, json: { error: 'fixture unavailable' } })
      : route.fulfill({ json: { ok: true, items: [
        { event_id: 'fixture-1', severity: 'critical', title: 'Example event', occurred_at: '2026-11-28T09:00:00Z' },
        { event_id: 'fixture-2', severity: 'info', title: 'Example information', occurred_at: '2026-11-28T08:00:00Z' },
      ] } }))
    await page.goto('/')
    const overview = page.getByTestId('command-centre')
    await expect(overview).toBeVisible()
    await page.keyboard.press('Control+k')
    const palette = page.getByRole('dialog', { name: 'Command palette' })
    await expect(palette).toBeVisible()
    await palette.getByRole('combobox', { name: 'Search workspace' }).fill('repositories')
    await expect(palette.getByRole('option', { name: 'Repositories' })).toBeVisible()
    await expect(palette.getByRole('option', { name: 'Overview' })).toHaveCount(0)
    await expect(palette.getByRole('option', { name: 'Repositories' })).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Escape')
    await expect(palette).toHaveCount(0)
    await expect(overview.getByText('Example API')).toHaveCount(0)
    await expect(overview.getByText('Example service', { exact: true })).toHaveCount(1)
    await expect(overview.getByRole('link', { name: 'View repository evidence' })).toHaveAttribute('href', '/repositories')
    await expect(overview.getByRole('link', { name: 'View alerts' })).toHaveAttribute('href', '/ops#operational-alerts')
    await expect(overview.getByText('Example information')).toHaveCount(0)
    await expect(overview.getByText('Example event')).toHaveCount(0)
    await expect(overview.getByText('1/3', { exact: true })).toBeVisible()
    for (const [width, height] of acceptanceViewports) {
      await page.setViewportSize({ width, height })
      await checkViewport(page, 'Synthetic command centre ' + width)
      await checkControlNames(page, 'Synthetic command centre ' + width)
      const attentionLamp = overview.locator('.hive-evidence-list [title="Degraded"]')
      await expect(attentionLamp).toHaveCount(1)
      await expect(attentionLamp.locator('.signal-lamp')).toHaveCSS('border-top-color', 'rgb(82, 104, 124)')
      await expect(attentionLamp.locator('.signal-lamp')).toHaveCSS('border-top-left-radius', '999px')
      await expect(attentionLamp.locator('[data-active="true"]')).toHaveCSS('border-top-left-radius', '50%')
      await expect(attentionLamp.locator('[data-active="true"]')).toHaveCSS('background-color', 'rgb(255, 207, 50)')
      await expect(attentionLamp).toHaveCSS('color', 'rgb(252, 211, 77)')
      await expect(attentionLamp.getByText('Degraded', { exact: true })).toBeVisible()
      await test.info().attach('synthetic-command-centre-' + width + '.png', {
        body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png',
      })
    }
    failAlerts = true
    await overview.getByRole('button', { name: 'Refresh' }).click()
    await expect(overview.getByText('Some sources are unavailable.', { exact: false })).toBeVisible()
    await expect(overview.getByText('Alert evidence unavailable.')).toBeVisible()
    await expect(overview.getByText('1/3', { exact: true })).toBeVisible()
  })

  test('mobile Communications opens from HIVE and handles handoff failure without trapping navigation', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 })
    await page.route('**/api/auth/session', (route) => route.fulfill({ json: { ok: true, authenticated: true } }))
    await page.route('**/api/auth/activity', (route) => route.fulfill({ json: { ok: true, authenticated: true } }))
    await page.route('**/api/health', (route) => route.fulfill({ json: { ok: true, env: 'synthetic' } }))
    await page.route('**/api/v1/chat/conversations*', (route) => route.fulfill({ json: { ok: true, conversations: [] } }))
    let releaseHandoff!: () => void
    const pending = new Promise<void>((resolve) => { releaseHandoff = resolve })
    await page.route('**/api/auth/comms-handoff?*', async (route) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([pending, new Promise<void>(resolve => { timer = setTimeout(resolve, 10_000) })])
        await route.fulfill({ status: 503, json: { detail: 'Synthetic handoff unavailable' } })
      } finally { clearTimeout(timer) }
    })
    await page.goto('/')
    const navigation = page.getByRole('navigation', { name: 'Quick navigation' })
    await navigation.getByRole('link', { name: 'Communications' }).click()
    await expect(page).toHaveURL(/\/communications$/)
    try {
      await expect(page.getByText('Loading communications…')).toBeVisible()
      await expect(page.getByText('Opening AIMS Comms Hub')).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Reload Communications Interface' })).toHaveCount(0)
      await checkViewport(page, 'Mobile Communications loading')
      const icons = await navigation.locator('a svg').evaluateAll(nodes => nodes.map(node => node.innerHTML))
      expect(new Set(icons).size).toBe(icons.length)
      await test.info().attach('synthetic-communications-loading-320.png', {
        body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png',
      })
    } finally { releaseHandoff() }
    await expect(page.getByRole('alert').getByText('Synthetic handoff unavailable')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
    await expect(page.locator('iframe[title="AIMS Comms Hub"]')).toHaveCount(0)
    await checkViewport(page, 'Mobile Communications error')
    await expect(navigation.getByRole('link', { name: 'Communications' })).toHaveAttribute('aria-current', 'page')
    await expect(navigation.getByRole('link', { name: 'Operations' })).toBeVisible()
    await page.getByRole('navigation', { name: 'Quick navigation' }).getByRole('link', { name: 'Overview', exact: true }).click()
    await expect(page).toHaveURL(/\/overview$/)
    await expect(navigation.getByRole('link', { name: 'Communications' })).toBeVisible()
  })

  test('synthetic GitHub status outage does not ask the owner to reconnect', async ({ page }) => {
    let unavailable = true
    await page.setViewportSize({ width: 360, height: 720 })
    await page.route('**/api/auth/session', route => route.fulfill({ json: { ok: true, authenticated: true } }))
    await page.route('**/api/auth/activity', route => route.fulfill({ json: { ok: true, authenticated: true } }))
    await page.route('**/api/health', route => route.fulfill({ json: { ok: true, env: 'synthetic' } }))
    await page.route('**/api/v1/chat/conversations*', route => route.fulfill({ json: { ok: true, conversations: [] } }))
    await page.route('**/api/auth/github/status', route => unavailable
      ? route.fulfill({ status: 503, json: { ok: false, detail: 'GitHub could not verify the connection right now.' } })
      : route.fulfill({ json: { ok: true, enabled: true, connected: true, actor: 'fixture-owner' } }))
    await page.route('**/api/v1/github-approvals?*', route => route.fulfill({ json: { ok: true, items: [] } }))
    await page.goto('/github-approvals')
    await expect(page.getByText('GitHub connection status could not be verified.', { exact: false })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Connect GitHub owner' })).toHaveCount(0)
    unavailable = false
    await page.getByRole('button', { name: 'Refresh live state' }).click()
    await expect(page.getByText('fixture-owner', { exact: true })).toBeVisible()
  })

  test('synthetic approval list shows a GitHub-only pilot item without enabling HIVE review', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 720 })
    await page.route('**/api/auth/session', route => route.fulfill({ json: { ok: true, authenticated: true } }))
    await page.route('**/api/auth/activity', route => route.fulfill({ json: { ok: true, authenticated: true } }))
    await page.route('**/api/health', route => route.fulfill({ json: { ok: true, env: 'synthetic' } }))
    await page.route('**/api/v1/chat/conversations*', route => route.fulfill({ json: { ok: true, conversations: [] } }))
    await page.route('**/api/auth/github/status', route => route.fulfill({ json: { ok: true, enabled: true, connected: false } }))
    await page.route('**/api/v1/github-approvals?*', route => route.fulfill({ json: {
      ok: true,
      items: [{
        repository: 'fixture-owner/Example', number: 43, title: 'Approval outside the pilot', head_sha: 'b'.repeat(40),
        head_branch: 'fixture-change', base_branch: 'main', author: 'fixture-author', labels: ['risk:high'],
        risk: 'high', review_in_hive: false, url: 'https://github.com/fixture-owner/Example/pull/43',
      }],
    } }))
    await page.goto('/github-approvals')
    await expect(page.getByRole('link', { name: 'Review on GitHub' })).toHaveAttribute('href', 'https://github.com/fixture-owner/Example/pull/43')
    await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Connect GitHub owner' })).toBeVisible()
  })

  test('synthetic high-risk approval confirms the exact commit in the existing dialog at desktop, tablet and phone widths', async ({ page }) => {
    const sha = 'a'.repeat(40)
    await page.route('**/api/v1/github-approvals/audit?*', route => route.fulfill({ json: { ok: true, items: [] } }))
    await page.route('**/api/v1/github-approvals/detail?*', route => route.fulfill({ json: { ok: true, detail: {
      schema_version: 1, repository: 'fixture-owner/Example', number: 42, head_sha: sha, base_sha: 'b'.repeat(40),
      snapshot_id: 'fixture-review-snapshot', snapshot_expires_at: new Date(Date.now() + 600_000).toISOString(),
      observed_at: new Date().toISOString(), eligible_for_decision: true, evidence_state: 'current', blocked_reasons: [],
      risk: { status: 'current', risk: 'high', policy_version: 'fixture-policy-v1', reason: 'Deployment workflow changes require owner approval.' },
      change_summary: 'One deployment verification change at the displayed revision.',
      changed_paths: [{ path: 'scripts/deployment-verification.ts', status: 'modified', additions: 8, deletions: 2 }],
      checks: [{ name: 'ci-gate', conclusion: 'success', head_sha: sha, app: 'github-actions' }], statuses: [], reviews: [],
      independent_review_requirements: { status: 'unavailable', reason: 'Repository review requirements remain enforced by native merge.' },
      deployment_impact: { status: 'unavailable', reason: 'No repository impact receipt is available in this isolated fixture.' },
      rollback: { status: 'unavailable', reason: 'No revision-bound rollback receipt is available in this isolated fixture.' },
    } } }))
    await page.route('**/api/auth/session', (route) => route.fulfill({ json: { ok: true, authenticated: true } }))
    await page.route('**/api/auth/activity', (route) => route.fulfill({ json: { ok: true, authenticated: true } }))
    await page.route('**/api/health', (route) => route.fulfill({ json: { ok: true, env: 'synthetic' } }))
    await page.route('**/api/v1/chat/conversations*', (route) => route.fulfill({ json: { ok: true, conversations: [] } }))
    await page.route('**/api/auth/github/status', (route) => route.fulfill({ json: { ok: true, enabled: true, connected: true, actor: 'fixture-owner' } }))
    await page.route('**/api/v1/github-approvals?*', (route) => route.fulfill({ json: {
      ok: true,
      items: [{
        repository: 'fixture-owner/Example', number: 42, title: 'Synthetic review for a deployment change', head_sha: sha,
        head_branch: 'fixture-change', base_branch: 'main', author: 'fixture-author', labels: ['risk:high'], risk: 'high',
        review_in_hive: true, url: 'https://github.com/fixture-owner/Example/pull/42',
      }],
    } }))
    const submissions: unknown[] = []
    await page.route('**/api/v1/github-approvals/decision', (route) => {
      submissions.push(route.request().postDataJSON())
      return route.fulfill({ json: { ok: true, decision: 'approve', audit_id: 'fixture-audit', review_id: 1 } })
    })
    for (const [width, height] of [[320, 600], [360, 720], [768, 1024], [1440, 900]]) {
      await page.setViewportSize({ width, height })
      await page.goto('/github-approvals')
      await expect(page.getByRole('heading', { name: 'GitHub risk reviews', level: 1 })).toBeVisible()
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
      await expect(page.getByRole('main')).toHaveCount(1)
      const approve = page.getByRole('button', { name: 'Approve', exact: true })
      if (width <= 360) await swipeContentToReach(page, approve)
      await approve.click()
      const dialog = page.getByRole('dialog', { name: 'Approve this exact commit?' })
      await expect(dialog.getByText(sha, { exact: true })).toBeVisible()
      await expect(dialog.getByRole('textbox')).toHaveCount(0)
      await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
      const changedPaths = dialog.locator('summary').filter({ hasText: 'Changed paths' })
      await changedPaths.press('Enter')
      await expect(dialog.getByText('scripts/deployment-verification.ts', { exact: true })).toBeVisible()
      expect(submissions).toHaveLength(0)
      await checkViewport(page, 'Synthetic high-risk approval ' + width)
      await checkControlNames(page, 'Synthetic high-risk approval ' + width)
      const screenshot = test.info().outputPath('synthetic-github-approval-' + width + '.png')
      await page.screenshot({ path: screenshot, animations: 'disabled' })
      await test.info().attach('synthetic-github-approval-' + width, { path: screenshot, contentType: 'image/png' })
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(approve).toBeFocused()
    }
    expect(submissions).toHaveLength(0)
    await page.getByRole('button', { name: 'Approve', exact: true }).click()
    await page.getByRole('button', { name: 'Confirm approval' }).click()
    await expect(page.getByText(/GitHub approval recorded. Repository automation handles the merge/)).toBeVisible()
    expect(submissions).toEqual([expect.objectContaining({ expected_head_sha: sha, decision: 'approve' })])
  })

  test('phone swipes reach the bottom of a populated spend report', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 720 })
    await page.route('**/api/auth/session', (route) => route.fulfill({ json: { ok: true, authenticated: true } }))
    await page.route('**/api/auth/activity', (route) => route.fulfill({ json: { ok: true, authenticated: true } }))
    await page.route('**/api/health', (route) => route.fulfill({ json: { ok: true, env: 'synthetic' } }))
    await page.route('**/api/v1/chat/conversations*', (route) => route.fulfill({ json: { ok: true, conversations: [] } }))
    await page.route('**/api/v1/system/llm-spend', (route) => route.fulfill({ json: {
      ok: true, available: true, comparisons: [], report: {
        date: '2026-12-02', collected_at: '2026-12-03T01:00:00Z', source: 'Fixture', scope: 'Account',
        usd: 0.5, requests: 10, fresh: true, tokens: { tokens_prompt: 100 },
        models: [{ model: 'fixture/model', usd: 0.5, requests: 10 }],
      },
    } }))
    await page.goto('/llm-spend')
    await expect(page.getByText('fixture/model', { exact: true })).toBeAttached()
    const method = page.locator('summary').filter({ hasText: 'What this report can establish' })
    await swipeContentToReach(page, method)
    await method.click()
    await expect(page.getByText(/Quality pass rates.*not yet linked/)).toBeVisible()
    await checkViewport(page, 'Mobile spend report')
    await expect(page.getByRole('navigation', { name: 'Quick navigation' })).toBeInViewport({ ratio: 1 })
  })

  test('high-risk approval warning is one tap away at phone and desktop sizes', async ({ page }) => {
    const item = {
      repository: 'fixture/example', number: 7, risk: 'high', head_sha: 'a'.repeat(40),
      title: 'Synthetic high-risk review', author: 'fixture-author', labels: ['risk:high'],
      head_branch: 'fixture-change', base_branch: 'main', url: 'https://github.com/fixture/example/pull/7',
      review_in_hive: false,
    }
    let queueState: 'pending' | 'unavailable' | 'empty' = 'pending'
    await page.route('**/api/auth/session', route => route.fulfill({ json: { ok: true, authenticated: true } }))
    await page.route('**/api/auth/activity', route => route.fulfill({ json: { ok: true, authenticated: true } }))
    await page.route('**/api/health', route => route.fulfill({ json: { ok: true } }))
    await page.route('**/api/v1/chat/conversations*', route => route.fulfill({ json: { ok: true, conversations: [] } }))
    await page.route('**/api/auth/github/status', route => route.fulfill({ json: { ok: true, enabled: true, connected: false } }))
    await page.route('**/api/v1/github-approvals?*', route => queueState === 'unavailable'
      ? route.fulfill({ status: 503, json: { ok: false } })
      : route.fulfill({ json: { ok: true, items: queueState === 'pending' ? [item, item] : [] } }))

    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: 800 })
      await page.goto('/overview')
      const shortcut = page.getByRole('link', { name: /GitHub risk reviews.*1 high-risk PR needs approval/i })
      await expect(shortcut).toBeInViewport({ ratio: 1 })
      await checkViewport(page, 'GitHub approval shortcut at ' + width)
      const title = page.getByRole('banner').getByRole('heading', { name: 'Overview', exact: true })
      expect(await title.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
      await shortcut.click()
      await expect(page).toHaveURL(/\/github-approvals$/)
      await expect(shortcut).toHaveAttribute('aria-current', 'page')
    }

    const recheck = () => page.evaluate(() => window.dispatchEvent(new Event('hive:github-approval-queue-changed')))
    queueState = 'unavailable'
    await recheck()
    await expect(page.getByRole('link', { name: /GitHub risk reviews.*count unavailable/i })).toBeVisible()
    queueState = 'empty'
    await recheck()
    await expect(page.getByRole('link', { name: /GitHub risk reviews.*no high-risk approvals in the current queue/i })).toBeVisible()
  })

  test('synthetic Operations evidence fits a 320 px viewport without hiding identifiers', async ({ page }) => {
    const now = new Date().toISOString()
    const sha = 'b'.repeat(40)
    const r2Key = 'repository-evidence/synthetic-owner/weekly-lifecycle-report-' + 'a'.repeat(72) + '.json'
    const historyKey = 'repository-lifecycle/history/' + 'd'.repeat(72) + '.json'
    const repositories = ['HIVE', 'HIVE-UI', 'AIMS', 'AIMS-UI', 'RAMS', 'MAST', 'IRS', 'jonathan-harris-website']
    const reportPath = '/v1/system/lifecycle-reports/repository-html?year=2026&week=49&repository='
    const checkName = 'repository_evidence_reconciliation_' + 'c'.repeat(48)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.addInitScript(() => localStorage.setItem('hive-describe-lamps', 'false'))
    await page.route('**/api/auth/session', (route) => route.fulfill({ json: { ok: true, authenticated: true } }))
    await page.route('**/api/auth/activity', (route) => route.fulfill({ json: { ok: true, authenticated: true } }))
    await page.route('**/api/health', (route) => route.fulfill({ json: { ok: true, env: 'synthetic', build: 'visual-fixture' } }))
    await page.route('**/api/v1/chat/conversations*', (route) => route.fulfill({ json: { ok: true, conversations: [] } }))
    await page.route('**/api/v1/workflow-graphs/templates', (route) => route.fulfill({ json: { ok: true, templates: {} } }))
    await page.route('**/api/v1/db/purge-reset/targets', (route) => route.fulfill({ json: { ok: true, targets: [] } }))
    await page.route('**/api/v1/system/ops-events?*', (route) => route.fulfill({ json: { ok: true, count: 2, items: [
      { event_id: 'mast-alert', service: 'MAST', source: 'mast_runtime', event_type: 'scheduled_job_failure',
        title: 'MAST job Synthetic scheduled execution failed', severity: 'warning', occurred_at: now,
        details: { job: 'Synthetic scheduled execution', runKey: 'fixture' }, summary: 'Synthetic failure detail' },
      { event_id: 'unrelated-alert', title: 'Unrelated deployment alert', severity: 'critical', occurred_at: now },
    ] } }))
    await page.route('**/api/v1/system/repo-health?*', (route) => route.fulfill({ json: {
      ok: true, generated_at: now, repos: [{ repo: 'MAST', status: 'healthy',
        operational: { status: 'healthy', payload: { last_tick_at: now, recent_jobs: [
          { job: 'Synthetic scheduled execution', group: 'test', ok: false, finished_at: now },
          { job: 'successful-execution', group: 'test', ok: true, finished_at: now },
        ] } } }],
    } }))
    await page.route('**/api/v1/system/lifecycle-reviews', (route) => route.fulfill({ json: {
      ok: true, scope: 'persisted_human_review_records', verification_status: 'verified', observed_at: now,
      count: 1, unverified_count: 0, unverified_items: [], items: [{
        review_id: 'synthetic-review-1', source_verification: 'exact_head_match', source: 'synthetic-owner/Example',
        head_sha: sha, pr_number: 42, title: 'Synthetic review', summary: 'Fixture review summary',
        evidence: { failed_check: checkName },
      }],
    } }))
    await page.route('**/api/v1/system/lifecycle-reports/current', (route) => route.fulfill({ json: {
      ok: true, available: true, scope: 'historical_weekly_snapshot', live_status_verified: false, observed_at: now, r2_key: r2Key,
      report: { report_id: 'weekly-fixture', generated_at: now, overall_status: 'COVERAGE_UNVERIFIED', period: { iso_year: 2026, iso_week: 49 },
        repositories: [
          ...repositories.map((repository) => ({
            repository, status: 'COVERAGE_UNVERIFIED', evidence_count: 6, report_url: reportPath + repository,
            evidence_summary: { deployment: 'verified', required_checks: repository === 'HIVE' ? 'unverified' : 'pass', coverage: 'unverified' },
          })),
          { repository: 'synthetic-owner/Example', status: 'UNKNOWN', evidence_count: 0, report_url: 'https://outside.example/report' },
        ] },
    } }))
    await page.route('**/api/v1/system/lifecycle-reports/history?*', (route) => route.fulfill({ json: {
      items: [{
        report_id: 'weekly-fixture-history', overall_status: 'partial', evidence_complete: false, r2_key: historyKey,
        period: { iso_year: 2026, iso_week: 48 }, html_r2_key: 'reports/weekly/2026-W48.html',
      }],
    } }))
    await page.goto('/ops', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('ops-snapshot-time')).toBeVisible()
    const activity = page.getByRole('region', { name: 'Operational activity' })
    await expect(activity.getByRole('heading', { name: 'Synthetic scheduled execution', exact: true })).toHaveCount(1)
    await expect(activity.getByText('Failed execution: 1 of 2', { exact: true })).toBeVisible()
    await expect(activity.getByText('2 recent alerts', { exact: true })).toBeVisible()
    await expect(activity.getByText('Unrelated deployment alert')).toBeVisible()
    await expect(activity.getByText('Synthetic failure detail')).toBeHidden()
    await activity.getByText('Stored failure alerts (1)', { exact: true }).click()
    await expect(activity.getByText('Synthetic failure detail')).toBeVisible()
    await expect(activity.getByText('MAST job Synthetic scheduled execution failed', { exact: true })).toHaveCount(0)
    await expect(activity.getByRole('button', { name: 'Inspect alert: MAST job Synthetic scheduled execution failed' })).toBeVisible()
    await activity.getByRole('button', { name: 'Delete alert: MAST job Synthetic scheduled execution failed' }).click()
    await expect(page.getByRole('dialog', { name: 'Delete this operational alert?' })).toBeVisible()
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(activity.getByText('Synthetic failure detail')).toBeVisible()
    await activity.getByText('Successful work (1)', { exact: true }).click()
    await expect(activity.getByRole('heading', { name: 'successful-execution' })).toBeVisible()
    await page.setViewportSize({ width: 360, height: 780 })
    await checkViewport(page, 'Synthetic Ops activity at 360 px')
    await expect(activity.getByText('Failed execution: 1 of 2', { exact: true })).toBeVisible()
    await expect(activity.getByText('2 recent alerts', { exact: true })).toBeVisible()
    expect(await activity.evaluate(node => node.scrollWidth)).toBeLessThanOrEqual(await activity.evaluate(node => node.clientWidth + 1))
    await expect(page.getByRole('region', { name: 'Ecosystem production readiness' })).toHaveCount(0)

    await expect(page.getByText(r2Key, { exact: false })).toBeVisible()
    await expect(page.getByText(sha, { exact: false })).toBeVisible()
    const menu = page.getByRole('button', { name: 'Open navigation' })
    await menu.click()
    await page.keyboard.press('Escape')
    await expect(menu).toBeFocused()
    await page.setViewportSize({ width: 320, height: 700 })
    const scrollRegion = page.locator('#hive-main-content > div').first()
    const checkOpsScrollRegion = async () => {
      const sizes = await scrollRegion.evaluate((element) => ({ visible: element.clientWidth, total: element.scrollWidth }))
      expect(sizes.total, 'Operations content must not scroll horizontally').toBeLessThanOrEqual(sizes.visible + 2)
    }
    await checkViewport(page, 'Synthetic Ops at 320 px')
    await checkOpsScrollRegion()
    await page.getByText('Review details', { exact: true }).click()
    await expect(page.getByText('Per-repository report evidence', { exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Open report for HIVE', exact: true })).toBeHidden()
    await page.getByText('Per-repository report evidence', { exact: true }).click()
    await page.getByText('Report history (1)', { exact: true }).click()
    await expect(page.getByText(checkName, { exact: false })).toBeVisible()
    await expect(page.getByText(historyKey, { exact: true })).toBeVisible()
    await checkViewport(page, 'Synthetic Ops expanded at 320 px')
    await checkOpsScrollRegion()
    await checkControlNames(page, 'Synthetic Ops expanded at 320 px')

    const weeklySection = page.getByRole('region', { name: /Weekly maintenance reports/ })
    await expect(weeklySection.getByRole('link', { name: /Open report for/ })).toHaveCount(8)
    await expect(weeklySection.getByText('Verified at observation', { exact: true })).toHaveCount(8)
    const hiveRow = weeklySection.getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Open report for HIVE', exact: true }) })
    await expect(hiveRow).toContainText('Deployment: Verified at observation')
    await expect(hiveRow).toContainText('Required CI/security: Not verified')
    await expect(hiveRow).toContainText('Coverage: Not verified')
    await expect(weeklySection.getByText('Report unavailable')).toBeVisible()
    await expect(weeklySection.getByRole('link', { name: 'Open overview for weekly-fixture-history' }))
      .toHaveAttribute('href', '/api/v1/system/lifecycle-reports/html?year=2026&week=48')
    for (const repository of repositories) {
      await expect(weeklySection.getByRole('link', { name: `Open report for ${repository}`, exact: true }))
        .toHaveAttribute('href', '/api' + reportPath + repository)
    }
    const websiteLink = weeklySection.getByRole('link', { name: 'Open report for jonathan-harris-website' })
    const websitePath = '/api' + reportPath + 'jonathan-harris-website'
    const isWebsiteReport = (url: URL) => url.pathname + url.search === websitePath
    await page.route(isWebsiteReport, (route) => route.fulfill({ status: 404, json: { detail: 'Fixture artifact missing' } }))
    await websiteLink.click()
    await expect(weeklySection.getByRole('alert')).toHaveText('This repository’s weekly HTML report is unavailable.')
    await page.unroute(isWebsiteReport)
    await page.route(isWebsiteReport, (route) => route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html><body><h1>Website weekly report</h1></body></html>',
    }))
    await websiteLink.click()
    await expect(page.getByRole('heading', { name: 'Website weekly report' })).toBeVisible()
    await expect(page).toHaveURL(isWebsiteReport)
  })

  test('public login renders at desktop, tablet and narrow phone widths', async ({ page }) => {
    await page.route('**/api/auth/session', (route) =>
      route.fulfill({ status: 401, json: { detail: 'no session' } }),
    )
    for (const [width, height] of acceptanceViewports) {
      await page.setViewportSize({ width, height })
      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await expect(page.getByRole('heading', { name: /Enter HIVE/i })).toBeVisible()
      await checkViewport(page, 'HIVE login ' + width)
      await checkControlNames(page, 'HIVE login ' + width)
      await test.info().attach('public-login-' + width + '.png', {
        body: await page.screenshot({ animations: 'disabled' }),
        contentType: 'image/png',
      })
    }
    await page.getByPlaceholder(/Enter access key/i).focus()
    await expect(page.getByPlaceholder(/Enter access key/i)).toBeFocused()
    await expect(page.getByPlaceholder(/Enter access key/i)).toHaveCSS('outline-color', 'rgb(36, 200, 240)')
    await expect(page.getByPlaceholder(/Enter access key/i)).toHaveCSS('outline-style', 'solid')
  })
})

test.describe('HIVE-UI deployed gateway browser acceptance', () => {
  test.describe.configure({ retries: 0 })
  test.skip(!live, 'Requires live Worker and the existing HIVE_UI_ACCESS_KEY CI secret.')

  test('authenticated HIVE operations survive responsive layout and mobile keyboard navigation', async ({ page, baseURL }) => {
    test.setTimeout(300_000)
    const origin = new URL(baseURL!).origin
    const opsReads: string[] = []
    const recordOpsRead = (url: string, status: string) => {
      const path = new URL(url).pathname
      const known = [
        '/api/health', '/api/v1/workflow-graphs/templates', '/api/v1/system/ops-events',
        '/api/v1/system/lifecycle-reports/current', '/api/v1/system/lifecycle-reviews',
        '/api/v1/system/lifecycle-reports/history', '/api/v1/system/repo-health',
      ]
      if (known.includes(path)) opsReads.push(`${path}: ${status}`)
    }
    page.on('response', response => recordOpsRead(response.url(), String(response.status())))
    page.on('requestfailed', request => recordOpsRead(request.url(), 'network-failure'))
    try {
      await login(page, origin)
      await page.setViewportSize({ width: 390, height: 844 })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await expect(page.getByTestId('command-centre')).toBeVisible({ timeout: 30_000 })
      await expect(page.getByRole('heading', { name: 'Your ecosystem at a glance' })).toBeVisible()
      for (const [width, height] of acceptanceViewports) {
        await page.setViewportSize({ width, height })
        await checkViewport(page, 'HIVE command centre ' + width)
        await checkControlNames(page, 'HIVE command centre ' + width)
      }
      await page.setViewportSize({ width: 390, height: 844 })
      finishOpsObservation = observeOpsEvidence(page, origin)
      await page.getByRole('navigation', { name: 'Quick navigation' }).getByRole('link', { name: 'Operations' }).click()
      await expect(page).toHaveURL(/\/ops$/)
      await expect(page.locator('#hive-main-content')).toBeVisible()
      await expect(page.getByTestId('ops-snapshot-time')).toBeVisible({ timeout: 30_000 })
      await checkViewport(page, 'HIVE ops phone')
      await checkControlNames(page, 'HIVE ops phone')
      const menu = page.getByRole('button', { name: 'Open navigation' })
      await menu.click()
      const drawer = page.getByRole('dialog', { name: 'Navigation' })
      await expect(drawer).toBeVisible()
      const items = drawer.locator('button:visible, a[href]:visible, input:visible')
      await expect(items.first()).toBeVisible()
      await items.last().focus()
      await expect(items.last()).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(items.first()).toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(items.last()).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(drawer).toHaveCount(0)
      await expect(menu).toBeFocused()

      for (const [width, height] of acceptanceViewports) {
        await page.setViewportSize({ width, height })
        await checkViewport(page, 'HIVE ops ' + width)
        await checkControlNames(page, 'HIVE ops ' + width)
      }
      await page.setViewportSize({ width: 1440, height: 900 })
      const rail = page.getByRole('button', { name: 'Collapse navigation' })
      await rail.click()
      await expect(page.getByRole('button', { name: 'Expand navigation' })).toHaveAttribute('aria-expanded', 'false')
      await expect(page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', { name: 'Operations' })).toBeVisible()
      await page.getByRole('button', { name: 'Expand navigation' }).click()
      await finishOpsObservation?.()
      finishOpsObservation = undefined
      // Open the actual authenticated Chat and idle private viewer, without
      // starting a remote browser or sending any model/search request.
      await page.setViewportSize({ width: 360, height: 760 })
      await page.goto('/chat', {waitUntil:'domcontentloaded'})
      const chatViews = page.getByRole('navigation',{name:'Chat views'})
      await expect(chatViews.getByRole('link',{name:'Private browser'})).toBeVisible({timeout:30_000})
      const row = await page.locator('.hive-chat-toolbar').boundingBox()
      for (const action of ['New chat','Search the web']) {
        const box = await page.getByRole('button',{name:action,exact:true}).boundingBox()
        expect(box && row && box.y >= row.y && box.y + box.height <= row.y + row.height + 1).toBe(true)
      }
      await page.keyboard.press('Tab')
      const newChat = page.getByRole('button', { name: 'New chat', exact: true })
      await newChat.focus()
      await expect(newChat).toHaveCSS('outline-color', 'rgb(36, 200, 240)')
      await expect(newChat).toHaveCSS('outline-style', 'solid')
      await chatViews.getByRole('link',{name:'Private browser'}).click()
      const address = page.getByRole('textbox',{name:'Website address'})
      await expect(address).toBeVisible()
      await address.focus()
      await expect(address).toHaveCSS('outline-color', 'rgb(36, 200, 240)')
      await expect(address).toHaveCSS('outline-style', 'solid')
      const quick = page.getByRole('navigation',{name:'Quick navigation'})
      for (const [width,height] of [[320,640],[360,760],[760,360],[768,1024]]) {
        await page.setViewportSize({width,height})
        await expect.poll(async () => {
          const box = await quick.boundingBox()
          const visibleHeight = await page.evaluate(() => window.visualViewport?.height ?? window.innerHeight)
          return !!box && box.height >= 52 && box.y + box.height <= visibleHeight + 1
            && box.y + box.height >= visibleHeight - 2
        }).toBe(true)
        await expect(quick.getByRole('link',{name:'Operations'})).toBeInViewport()
        await checkViewport(page, 'HIVE private browser ' + width)
      }
      await expect(page.getByRole('region',{name:'Remote browser controls'})).toBeHidden()
      console.info('HIVE live Chat and private browser: shared navigation and visible bottom bar passed (no remote session started)')
      console.info('HIVE browser acceptance: responsive and keyboard checks passed (no private snapshot exported)')
    } catch (error) {
      console.info('Operations read outcomes: ' + opsReads.slice(-50).join('; '))
      throw error
    } finally {
      await finishOpsObservation?.()
      await page.request.post(origin + '/api/auth/logout', { headers: { origin } }).catch(() => undefined)
    }
  })

  test('real authenticated AIMS Comms Hub remains usable at phone, tablet and desktop widths', async ({ page, baseURL }) => {
    test.setTimeout(330_000)
    const hiveOrigin = new URL(baseURL!).origin
    try {
      await login(page, hiveOrigin)
      const handoff = await page.request.get(hiveOrigin + '/api/auth/comms-handoff?format=json', {
        headers: { origin: hiveOrigin },
      })
      expect(handoff.status()).toBe(200)
      const destination = new URL(String((await handoff.json()).url || ''))
      expect(destination.protocol).toBe('https:')
      expect(destination.pathname).toBe('/console/')
      const token = new URLSearchParams(destination.hash.replace(/^#/, '')).get('handoff')
      expect(token).toBeTruthy()
      const aimsOrigin = destination.origin
      const exchange = await page.request.post(aimsOrigin + '/console/api/auth/handoff', {
        headers: { origin: aimsOrigin, authorization: 'Bearer ' + token },
      })
      expect(exchange.status()).toBe(200)

      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(aimsOrigin + '/console/#dashboard', { waitUntil: 'domcontentloaded' })
      await expect(page.locator('#aims-main-content')).toBeVisible({ timeout: 30_000 })
      await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible({ timeout: 30_000 })
      await checkViewport(page, 'AIMS dashboard phone')
      await checkControlNames(page, 'AIMS dashboard phone')

      const menu = page.getByRole('button', { name: 'Open AIMS navigation' })
      await menu.click()
      const drawer = page.locator('#aims-sidebar[role="dialog"][aria-modal="true"]')
      await expect(drawer).toBeVisible()
      await expect(page.locator('#aims-main-content')).toHaveAttribute('inert', '')
      const items = drawer.locator('button:visible, a[href]:visible')
      await items.last().focus()
      await expect(items.last()).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(items.first()).toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(items.last()).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(page.locator('#aims-main-content')).not.toHaveAttribute('inert')
      await expect(menu).toBeFocused()

      for (const [width, height] of acceptanceViewports) {
        await page.setViewportSize({ width, height })
        await checkViewport(page, 'AIMS dashboard ' + width)
        await checkControlNames(page, 'AIMS dashboard ' + width)
      }

      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(aimsOrigin + '/console/?embed=1#dashboard', { waitUntil: 'domcontentloaded' })
      const embedded = page.getByRole('navigation', { name: 'Communications sections' })
      await expect(embedded).toBeVisible({ timeout: 30_000 })
      await expect(embedded.locator('[data-view="inbox"]')).toHaveAttribute('aria-label', 'Unified inbox')
      await checkViewport(page, 'AIMS embedded phone')

      // Exercise the actual integrated navigation, not just a standalone handoff.
      await page.goto(hiveOrigin + '/overview', { waitUntil: 'domcontentloaded' })
      await page.getByRole('navigation', { name: 'Quick navigation' }).getByRole('link', { name: /Communications/ }).click()
      await expect(page).toHaveURL(/\/communications$/)
      const frame = page.locator('iframe[title="AIMS Comms Hub"]')
      await expect(frame).toBeVisible({ timeout: 30_000 })
      const sections = page.frameLocator('iframe[title="AIMS Comms Hub"]').getByRole('navigation', { name: 'Communications sections' })
      await expect(sections).toBeVisible({ timeout: 30_000 })
      await expect(sections.locator('[data-view="inbox"] span')).toBeVisible()
      await checkViewport(page, 'Integrated HIVE to AIMS phone')
      await expect(page.getByRole('navigation', { name: 'Quick navigation' })).toBeVisible()
      for (const [width, height] of acceptanceViewports) {
        await page.setViewportSize({ width, height })
        await checkViewport(page, 'Integrated HIVE to AIMS ' + width)
        await expect(frame).toBeVisible()
        await expect(page.frameLocator('iframe[title="AIMS Comms Hub"]').locator('#aims-sidebar')).toBeHidden()
      }
      await page.setViewportSize({ width: 390, height: 844 })
      await page.getByRole('navigation', { name: 'Quick navigation' }).getByRole('link', { name: 'Overview', exact: true }).click()
      await expect(page).toHaveURL(/\/overview$/)
      console.info('AIMS browser acceptance: live handoff, layout and keyboard checks passed (no private snapshot exported)')
    } finally {
      await page.request.post(hiveOrigin + '/api/auth/logout', { headers: { origin: hiveOrigin } }).catch(() => undefined)
    }
  })
})


// Only an explicit manual, current-main deployed-integration dispatch may
// consume one included inference. Normal CI and production pushes never do.
test.describe('HIVE-UI deployed gateway secure chat acceptance', () => {
  test.describe.configure({ retries: 0 })
  test.skip(!live || process.env.HIVE_UI_SECURE_ACCEPTANCE !== 'true',
    'Requires a manually authorised live synthetic acceptance.')
  test('isolated Free reviewed text succeeds through the real owner interface', async ({ page, baseURL }) => {
    test.setTimeout(240_000)
    const url = new URL(baseURL!).origin
    const readinessPath = '/api/v1/system/redacted-analysis/readiness'
    const analysePath = '/api/v1/system/redacted-analysis/analyse'
    const unsigned = await page.request.get(url + readinessPath)
    expect(unsigned.status()).toBe(401)
    const origin = url
    try {
      await login(page, origin)
      const readiness = await page.request.get(origin + readinessPath)
      expect(readiness.status()).toBe(200)
      expect(await readiness.json()).toEqual({ schema: 'redacted-analysis/v1', enabled: true, mode: 'redacted_only', reason: 'ready' })
      await page.goto('/redacted-analysis', { waitUntil: 'domcontentloaded' })
      const excerpt = page.getByRole('textbox', { name: 'Redacted text' })
      await expect(excerpt).toBeVisible({ timeout: 30_000 })
      await expect(page.getByText('Free route; no paid fallback', { exact: false })).toBeVisible()
      await expect(page.getByRole('checkbox', { name: /Use paid zero-data-retention/ })).toHaveCount(0)
      const blocked = await page.request.post(origin + analysePath, {
        headers: { origin }, data: { schema: 'redacted-analysis/v1', acknowledged: true,
          text: 'password=' + 'SyntheticFixtureNeverSend123' },
      })
      expect(blocked.status()).toBe(400)
      expect((await blocked.json()).reason).toBe('secret_detected')
      let attempts = 0
      page.on('request', request => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === analysePath) attempts++
      })
      await excerpt.fill('A fictional museum has exactly three red chairs and opens at noon.')
      await page.getByRole('checkbox', { name: /removed personal information/ }).check()
      const response = page.waitForResponse(r => new URL(r.url()).pathname === analysePath && r.request().method() === 'POST')
      await page.getByRole('button', { name: 'Analyse redacted text', exact: true }).click()
      expect((await response).status()).toBe(200)
      const result = page.getByRole('region', { name: 'Analysis result' })
      await expect(result).toBeVisible({ timeout: 30_000 })
      await expect(result).toContainText(/three|3/i)
      await expect(result).toContainText(/chairs/i)
      await expect(result).toContainText(/noon|12:00|12 pm/i)
      expect(attempts).toBe(1)
      await page.getByRole('button', { name: 'Clear result' }).click()
      await expect(result).toHaveCount(0)
      console.info('Secure Chat: signed-out denial, secret refusal, one synthetic Free analysis and clear passed.')
    } finally {
      await page.request.post(origin + '/api/auth/logout', { headers: { origin } }).catch(() => undefined)
    }
  })
})
