import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { deployedLogin } from './deployed-login'
import { observeOpsEvidence } from './ops-observation'

// End-to-end coverage for the path the readiness audit found completely
// unverified: login through the edge layer, a session cookie, one streamed
// chat turn and one file upload.
//
// Network note: by default (no HIVE_UI_E2E_BASE_URL) this runs against a
// local `npm run preview` build of the frontend only, with `/api/*` calls
// mocked via page.route — there is no live HIVE backend in that mode, so
// this proves the frontend's request/response handling and DOM behaviour,
// not the real Cloudflare Worker gateway -> Koyeb backend hop.
//
// For the full, audit-required proof (edge function + session cookie +
// real backend proxy), set HIVE_UI_E2E_BASE_URL to a real Cloudflare Pages
// preview deployment URL when running this suite in CI with network access;
// in that mode the route mocks below are skipped and requests hit the real
// stack end to end.

const usingRealDeployment = Boolean(process.env.HIVE_UI_E2E_BASE_URL)
// Authenticated response bodies and credentials must not enter trace files.
// The approval scope receipt below retains only explicitly selected fields.
if (usingRealDeployment) test.use({ trace: 'off', screenshot: 'off' })

function approvalScopeReceipt(ownerResponse: unknown, queueResponse: unknown, deployedSha: unknown) {
  const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {}
  const owner = record(ownerResponse)
  const queue = record(queueResponse)
  const scope = ['governed', 'pilot', 'read_only'].includes(String(queue.write_scope)) ? String(queue.write_scope) : 'unknown'
  const checkedAt = typeof queue.checked_at === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(queue.checked_at)
    && Number.isFinite(Date.parse(queue.checked_at)) ? new Date(queue.checked_at).toISOString() : null
  const sourceSha = typeof deployedSha === 'string' && /^[a-f0-9]{40}$/.test(deployedSha) ? deployedSha : null
  const connected = typeof owner.connected === 'boolean' ? owner.connected : null
  const repositoriesChecked = typeof queue.repositories_checked === 'number' && Number.isInteger(queue.repositories_checked)
    && queue.repositories_checked >= 0 && queue.repositories_checked <= 100 ? queue.repositories_checked : null
  return {
    schema_version: 1,
    evidence_kind: 'authenticated_read_only_approval_scope',
    observed_at: new Date().toISOString(),
    worker_source_sha: sourceSha,
    worker: { ok: owner.ok === true, enabled: owner.enabled === true, connected },
    backend: { ok: queue.ok === true, write_scope: scope, live_github_read: queue.source === 'live_github_api',
      repositories_checked: repositoriesChecked, checked_at: checkedAt },
    verified: owner.ok === true && owner.enabled === true && connected !== null && queue.ok === true
      && scope === 'governed' && queue.source === 'live_github_api' && repositoriesChecked === 8
      && checkedAt !== null && sourceSha !== null,
    owner_journey_proof: false,
    review_submitted: false,
  }
}

test.describe('HIVE approval scope evidence contract', () => {
  const sha = 'a'.repeat(40)
  const owner = { ok: true, enabled: true, connected: false }
  const queue = { ok: true, write_scope: 'governed', source: 'live_github_api', repositories_checked: 8,
    checked_at: '2026-12-13T16:00:00+00:00' }

  test('keeps a strict nonsecret allowlist and makes no owner-journey claim', () => {
    const receipt = approvalScopeReceipt({ ...owner, connected: true, token: 'private-owner-value', actor: 'private-actor' },
      { ...queue, items: [{ title: 'private-pr-title' }], access_token: 'private-backend-value' }, sha)
    expect(receipt.verified).toBe(true)
    expect(receipt.worker.connected).toBe(true)
    expect(receipt.owner_journey_proof).toBe(false)
    expect(receipt.review_submitted).toBe(false)
    expect(JSON.stringify(receipt)).not.toContain('private-')
  })

  test('disabled, pilot, partial, missing and undated evidence cannot certify governed scope', () => {
    for (const changedOwner of [{ ...owner, enabled: false }, { ...owner, connected: undefined }, null]) {
      expect(approvalScopeReceipt(changedOwner, queue, sha).verified).toBe(false)
    }
    for (const changedQueue of [{ ...queue, ok: false }, { ...queue, write_scope: 'pilot' },
      { ...queue, write_scope: 'read_only' }, { ...queue, repositories_checked: 7 },
      { ...queue, source: 'cached' }, { ...queue, checked_at: '2026-12-13T16:00:00' }, null]) {
      expect(approvalScopeReceipt(owner, changedQueue, sha).verified).toBe(false)
    }
    expect(approvalScopeReceipt(owner, queue, 'development').verified).toBe(false)
  })
})

test.describe('HIVE-UI critical path', () => {
  test.skip(
    usingRealDeployment,
    'Route mocks are for the local-preview mode only; against a real preview deployment this suite should run unmocked.',
  )

  test('login, streamed chat, and grounded chat with a newly uploaded file', async ({ page }) => {
    await page.route('**/api/auth/session', (route) =>
      route.fulfill({ status: 401, json: { detail: 'no session' } }),
    )
    await page.route('**/api/auth/login', (route) =>
      route.fulfill({ status: 200, json: { ok: true, authenticated: true } }),
    )
    await page.route('**/api/health', (route) =>
      route.fulfill({ status: 200, json: { ok: true, status: 'healthy' } }),
    )
    await page.route('**/api/v1/chat/conversations*', (route) =>
      route.fulfill({ status: 200, json: { ok: true, conversations: [] } }),
    )
    await page.route('**/api/v1/models', (route) =>
      route.fulfill({
        status: 200,
        json: {
          count: 1,
          models: [{ id: 'test/model', name: 'Test model', primary_group: 'general', chat_selectable: true }],
        },
      }),
    )
    await page.route('**/api/v1/workflow-presets', (route) =>
      route.fulfill({ status: 200, json: { presets: [] } }),
    )
    await page.route('**/api/v1/chat/stream', (route) => {
      const message = route.request().postDataJSON().message
      const fixtures = {
        'Test truncated unsaved': { text: 'Unsaved visible answer', finish_reason: 'length', db_recorded: false },
        'Test paused unknown': { text: 'Paused visible answer', finish_reason: 'stream_timeout' },
        'Test truncated saved': { text: 'Saved visible answer', finish_reason: 'length', db_recorded: true },
      }
      const fixture = fixtures[message as keyof typeof fixtures]
      const token = JSON.stringify({ message: fixture?.text ?? 'Hi there!' })
      const timedOut = fixture?.finish_reason === 'stream_timeout'
      const done = JSON.stringify(fixture
        ? { ok: !timedOut, completion_truncated: true, partial_response: timedOut, ...fixture }
        : { message: '' })
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: 'event: token\ndata: ' + token + '\n\nevent: done\ndata: ' + done + '\n\n',
      })
    })
    const fixtureFile = { object_key: 'uploads/e2e-test.txt', filename: 'e2e-test.txt', content_type: 'text/plain' }
    let uploaded = false
    await page.route('**/api/v1/files/r2-lanes', (route) =>
      route.fulfill({ json: { ok: true, lanes: [
        { lane: 'uploads', configured: true, primary_upload_lane: true, readable: true, writable: true, chat_supported: true },
      ] } }),
    )
    await page.route('**/api/v1/files/r2/uploads/objects?*', (route) =>
      route.fulfill({ json: { ok: true, files: uploaded ? [fixtureFile] : [], prefixes: [] } }),
    )
    await page.route('**/api/v1/files/upload?*', (route) => {
      uploaded = true
      return route.fulfill({ json: { ok: true, file: fixtureFile } })
    })
    await page.route('**/api/v1/chat/with-file', (route) => {
      expect(route.request().postDataJSON()).toMatchObject({
        message: 'What does the synthetic file say?',
        files: [{ lane: 'uploads', object_key: fixtureFile.object_key }],
        include_source_evidence: true,
      })
      return route.fulfill({ json: {
        ok: true, reply: 'The synthetic reference is VIOLET-8421.', completion_truncated: true, db_recorded: false,
        source_citations: [{ label: fixtureFile.filename, object_key: fixtureFile.object_key }],
        source_evidence: [{ source_index: 1, excerpt: 'The synthetic reference is VIOLET-8421.',
          excerpt_start: 0, excerpt_end: 39, chunk_index: null, preview_truncated: false }],
      } })
    })

    await page.goto('/')

    // --- Login ---
    await expect(page.getByRole('heading', { name: /enter hive/i })).toBeVisible()
    await page.getByPlaceholder(/enter access key/i).fill('e2e-test-key')
    await page.getByRole('button', { name: /unlock console/i }).click()

    await expect(page.getByTestId('command-centre')).toBeVisible({ timeout: 15_000 })
    await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', { name: 'Chat', exact: true }).click()

    // --- Chat controls and one streamed turn ---
    const chatInput = page.getByRole('textbox', { name: 'Message HIVE' })
    await expect(chatInput).toBeVisible({ timeout: 15_000 })

    await chatInput.fill('discard this draft')
    await page.locator('#hive-main-content').getByRole('button', { name: /new (chat|conversation)/i }).click()
    await expect(chatInput).toHaveValue('')

    await page.getByLabel('Chat mode').selectOption('code')
    await page.getByRole('button', { name: 'Choose HIVE model' }).click()
    await page.getByRole('option', { name: /Test model/i }).click()
    await chatInput.fill('Hello HIVE')
    await page.getByRole('button', { name: 'Send message' }).click()
    await expect(page.getByText('Hi there!')).toBeVisible({ timeout: 15_000 })

    await chatInput.fill('Test truncated unsaved')
    await page.getByRole('button', { name: 'Send message' }).click()
    await expect(page.getByText('Unsaved visible answer', { exact: true })).toBeVisible()
    await expect(page.getByText(/token limit.*not saved to history.*Copy it before reloading/)).toBeVisible()
    await expect(page.getByText(/partial answer was saved; send/)).toHaveCount(0)

    await chatInput.fill('Test paused unknown')
    await page.getByRole('button', { name: 'Send message' }).click()
    await expect(page.getByText('Paused visible answer', { exact: true })).toBeVisible()
    await expect(page.getByText(/stream paused.*could not confirm it was saved/)).toBeVisible()
    await expect(page.getByText(/partial answer was saved; send/)).toHaveCount(0)

    await chatInput.fill('Test truncated saved')
    await page.getByRole('button', { name: 'Send message' }).click()
    await expect(page.getByText('Saved visible answer', { exact: true })).toBeVisible()
    await expect(page.getByText(/partial answer was saved; send/)).toBeVisible()


    // Same SPA session; verify the upload refreshes the unchanged root listing without clicking Refresh.
    await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', { name: 'Files', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Folder is empty' })).toBeVisible()
    await page.getByRole('button', { name: 'Upload a file', exact: true }).click()
    await page.locator('input[type="file"]').setInputFiles({
      name: 'e2e-test.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('The synthetic reference is VIOLET-8421.'),
    })
    await expect(page.getByRole('heading', { name: 'e2e-test.txt', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Chat', exact: true }).click()
    await page.getByRole('textbox', { name: 'Ask about the attached files' }).fill('What does the synthetic file say?')
    await page.getByRole('button', { name: 'Send message' }).click()
    await expect(page.getByRole('paragraph').filter({ hasText: /^The synthetic reference is VIOLET-8421\.$/ })).toBeVisible()
    await expect(page.getByText(/File answers use excerpts, not an exhaustive review/)).toBeVisible()
    await expect(page.getByText(/Draft and analyse without applying changes/)).toBeVisible()
    const fileReply = page.getByRole('paragraph').filter({ hasText: /^The synthetic reference is VIOLET-8421\.$/ })
    const fileMessage = page.getByRole('article').filter({ has: fileReply })
    await expect(fileMessage.getByRole('status').filter({ hasText: 'This reply was not saved to history' })).toBeVisible()
    await expect(fileMessage.getByText(/based on selected excerpts/)).toBeVisible()
    await fileMessage.getByText('View source excerpts (1)', { exact: true }).click()
    await expect(fileMessage.getByText('Source 1: e2e-test.txt', { exact: true })).toBeVisible()
    await expect(fileMessage.locator('blockquote')).toHaveText('The synthetic reference is VIOLET-8421.')

  })
})

test.describe('HIVE-UI deployed gateway', () => {
  // Do not repeat a live wake or any other authenticated operation automatically.
  test.describe.configure({ retries: 0 })
  test.skip(!usingRealDeployment, 'Requires HIVE_UI_E2E_BASE_URL pointing at the deployed Worker.')

  test('spend evidence renders and Operations remains fresh', async ({ page, baseURL }) => {
    // Bounded cold login, three ordinary 60s refresh cycles, and final logout.
    test.setTimeout(540_000)
    const accessKey = process.env.HIVE_UI_E2E_ACCESS_KEY?.trim() ?? ''
    expect(Boolean(accessKey)).toBe(true)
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
      await deployedLogin(page.request, origin, accessKey)
      const spend = await page.request.get('/api/v1/system/llm-spend', { timeout: 20_000 })
      expect(spend.status()).toBe(200)
      const evidence = await spend.json()
      // Keep actual private account charges out of public Actions logs.
      expect(evidence.available === true && evidence.report?.reconciled === true
        && Number.isFinite(evidence.report?.usd)).toBe(true)
      console.info('Verified private spend evidence through the authenticated HIVE-UI gateway')
      const weekly = await page.request.get('/api/v1/system/lifecycle-reports/current', { timeout: 20_000 })
      expect(weekly.status()).toBe(200)
      const overview = await weekly.json()
      expect(overview.available === true && overview.report?.repositories?.length === 8).toBe(true)
      const repositoryReport = await page.request.get(
        overview.report.repositories.find((row: { repository: string }) => row.repository === 'HIVE').report_url,
        { timeout: 20_000 },
      )
      expect(repositoryReport.status()).toBe(200)
      expect(repositoryReport.headers()['content-type']?.includes('text/html')).toBe(true)
      console.info('Verified the restored weekly overview and authenticated repository HTML link')
      // Real deployed evidence must use real wall time: advancing browser time
      // would make server-signed review timestamps artificially stale.
      await page.goto('/llm-spend', { waitUntil: 'domcontentloaded' })
      await expect(page.getByText('Recorded USD spend', { exact: true })).toBeVisible({ timeout: 30_000 })
      await expect(page.getByText('Spend by model', { exact: true })).toBeVisible()
      finishOpsObservation = observeOpsEvidence(page, origin)
      await page.goto('/ops', { waitUntil: 'domcontentloaded' })
      const snapshotTime = page.getByTestId('ops-snapshot-time')
      await expect(snapshotTime).toBeVisible({ timeout: 30_000 })
      for (let pass = 0; pass < 3; pass += 1) {
        const previousTime = await snapshotTime.getAttribute('datetime')
        // Wait for each of three ordinary scheduled refreshes to commit the
        // complete snapshot; the 60s interval and bounded 20s reads stay intact.
        await expect(snapshotTime).not.toHaveAttribute('datetime', previousTime!, { timeout: 85_000 })
        await expect(snapshotTime).toBeVisible()
        await expect(page.getByText(/Operational data is stale/)).toHaveCount(0)
      }
      console.info('Verified visible spend page and three complete Operations refresh cycles')
    } catch (error) {
      // Only fixed endpoint names and HTTP status are emitted; no private payloads.
      console.info('Operations read outcomes: ' + opsReads.slice(-50).join('; '))
      throw error
    } finally {
      await page.request.post('/api/auth/logout', { headers: { origin }, timeout: 10_000 }).catch(() => undefined)
    }
  })

  test('real Worker login, session, HIVE proxy, communications handoff and AIMS delegation', async ({ request, baseURL }, testInfo) => {
    test.setTimeout(300_000)
    const accessKey = process.env.HIVE_UI_E2E_ACCESS_KEY?.trim() ?? ''
    expect(accessKey, 'HIVE_UI_E2E_ACCESS_KEY must be configured for deployed integration').not.toBe('')
    expect(baseURL).toBeTruthy()
    const hiveOrigin = new URL(baseURL!).origin

    const health = await request.get('/health')
    expect(health.status()).toBe(200)
    const healthBody = await health.json()
    expect(healthBody.ok).toBe(true)
    expect(String(healthBody.service).toLowerCase()).toContain('hive')
    const expectedSha = process.env.EXPECTED_DEPLOYMENT_SHA?.trim() ?? ''
    if (expectedSha) {
      expect(expectedSha).toMatch(/^[0-9a-f]{40}$/)
      expect(healthBody.source_sha).toBe(expectedSha)
    }

    const restrictedCapability = '/api/v1/system/restricted-workspace/capability'
    const anonymousRestricted = await request.get(restrictedCapability, { maxRedirects: 0, timeout: 10_000 })
    expect(anonymousRestricted.status(), 'restricted capability requires a UI session').toBe(401)

    try {
      await deployedLogin(request, hiveOrigin, accessKey)
      const session = await request.get('/api/auth/session', { headers: { origin: hiveOrigin } })
      expect(session.status()).toBe(200)
      expect((await session.json()).authenticated).toBe(true)

      const restricted = await request.get(restrictedCapability, {
        headers: { origin: hiveOrigin }, maxRedirects: 0, timeout: 10_000,
      })
      expect(restricted.status()).toBe(200)
      expect(restricted.headers()['cache-control']?.includes('no-store')).toBe(true)
      const restrictedValue: unknown = await restricted.json().catch(() => null)
      const status = restrictedValue && typeof restrictedValue === 'object' && !Array.isArray(restrictedValue)
        ? restrictedValue as Record<string, unknown> : null
      // Never print a malformed response body; unavailable is not verified policy.
      expect(status !== null && Object.keys(status).length === 4
        && status.schema === 'restricted-workspace/v1' && status.enabled === false
        && status.mode === 'off' && status.reason === 'processor_unverified',
      'Restricted workspace must remain off and have verified HIVE/AIMS policy evidence').toBe(true)
      console.info('Verified authenticated restricted readiness (inactive; no file or model request)')

      const backendHealth = await request.get('/api/health', { headers: { origin: hiveOrigin } })
      expect(backendHealth.status()).toBe(200)
      const backendHealthBody = await backendHealth.json()
      expect(backendHealthBody.ok === true || backendHealthBody.status === 'healthy').toBe(true)

      const ownerStatus = await request.get('/api/auth/github/status', { headers: { origin: hiveOrigin }, timeout: 20_000 })
      expect(ownerStatus.status()).toBe(200)
      const approvalQueue = await request.get('/api/v1/github-approvals?include_read_only=true', {
        headers: { origin: hiveOrigin }, timeout: 20_000,
      })
      expect(approvalQueue.status()).toBe(200)
      // Malformed private responses must fail as unavailable without echoing their bodies.
      const approvalScope = approvalScopeReceipt(await ownerStatus.json().catch(() => null),
        await approvalQueue.json().catch(() => null), healthBody.source_sha)
      const scopeJson = JSON.stringify(approvalScope, null, 2) + '\n'
      await testInfo.attach('github-approval-scope', { body: Buffer.from(scopeJson), contentType: 'application/json' })
      console.info('Authenticated GitHub approval scope:', JSON.stringify(approvalScope))
      expect(approvalScope.verified, 'Live approval enablement and all-eight governed backend scope must be evidenced').toBe(true)
      if (process.env.HIVE_APPROVAL_SCOPE_EVIDENCE_PATH) {
        await writeFile(process.env.HIVE_APPROVAL_SCOPE_EVIDENCE_PATH, scopeJson, { encoding: 'utf8', mode: 0o600 })
      }

      const handoff = await request.get('/api/auth/comms-handoff?format=json', { headers: { origin: hiveOrigin } })
      expect(handoff.status()).toBe(200)
      const handoffBody = await handoff.json()
      const communicationsUrl = new URL(String(handoffBody.url || ''))
      expect(communicationsUrl.protocol).toBe('https:')
      expect(communicationsUrl.pathname).toBe('/console/')
      const handoffToken = new URLSearchParams(communicationsUrl.hash.replace(/^#/, '')).get('handoff') || ''
      expect(handoffToken).not.toBe('')

      const identity = await request.get('/api/auth/comms-identity', {
        headers: { origin: hiveOrigin, authorization: `Bearer ${handoffToken}` },
      })
      expect(identity.status()).toBe(200)
      const identityBody = await identity.json()
      expect(identityBody.actor).toBeTruthy()
      expect(identityBody.role).toBeTruthy()

      const aimsOrigin = communicationsUrl.origin
      const exchange = await request.post(`${aimsOrigin}/console/api/auth/handoff`, {
        headers: { origin: aimsOrigin, authorization: `Bearer ${handoffToken}` },
      })
      expect(exchange.status()).toBe(200)
      const exchangeBody = await exchange.json()
      expect(exchangeBody.authenticated).toBe(true)
      expect(exchangeBody.actor).toBe(identityBody.actor)
      expect(exchangeBody.role).toBe(identityBody.role)

      const delegatedHealth = await request.get(`${aimsOrigin}/console/api/health`, {
        headers: { origin: aimsOrigin },
      })
      expect(delegatedHealth.status()).toBe(200)
      const delegatedBody = await delegatedHealth.json()
      expect(delegatedBody.ok).toBe(true)
      expect(delegatedBody.service).toBe('comms-hub')
    } finally {
      const logout = await request.post('/api/auth/logout', { headers: { origin: hiveOrigin } })
      expect(logout.status()).toBe(200)
    }
  })
})
