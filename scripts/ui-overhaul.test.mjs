import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

function source(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
}

function walk(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name)
    return statSync(path).isDirectory() ? walk(path) : [path]
  })
}

test('shell keeps keyboard and mobile viewport affordances', () => {
  const shell = source('src/components/AppShell.tsx')
  assert.match(shell, /href="#hive-main-content"/)
  assert.match(shell, /h-dvh/)
  assert.match(shell, /aria-label="Search conversations"/)
  assert.match(shell, /role="dialog"/)
  assert.match(shell, /aria-controls="hive-mobile-navigation"/)
  assert.match(shell, /aria-label="Inspector"/)
  assert.match(shell, /flex h-dvh min-h-\[320px\] overflow-hidden/)
  assert.match(shell, /id="hive-main-content" className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"/)
})

test('core HIVE palette is expressed through theme tokens rather than repeated hex utilities', () => {
  const root = new URL('../src/', import.meta.url)
  const files = walk(root.pathname).filter((path) => /\.tsx$/.test(path))
  const joined = files.map((path) => readFileSync(path, 'utf8')).join('\n')
  for (const literal of ['bg-[#061126]', 'bg-[#0a192d]', 'bg-[#071426]', 'bg-[#0b1b31]', 'text-[#052035]']) {
    assert.doesNotMatch(joined, new RegExp(literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  }
  const css = source('src/index.css')
  assert.match(css, /--color-hive-canvas:/)
  assert.match(css, /--color-hive-panel:/)
  assert.match(css, /--color-hive-surface:/)
})

test('dense controls and copy retain a readable interaction baseline', () => {
  const css = source('src/index.css')
  assert.match(css, /--text-hive-xs: 0\.75rem;/)
  assert.doesNotMatch(css, /\.text-xs \{ font-size:/)
  assert.match(css, /@media \(pointer: coarse\)/)
  assert.match(css, /min-height: 44px/)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/)
})

test('chat and operational cards expose native and announced interaction semantics', () => {
  const chat = source('src/pages/ChatPage.tsx')
  const ops = source('src/pages/OpsPage.tsx')
  const dialog = source('src/components/ConfirmDialog.tsx')
  assert.match(chat, /aria-label="Chat mode"/)
  assert.match(chat, /aria-label="Workflow preset"/)
  assert.match(chat, /value="redacted_analysis"/)
  assert.match(chat, /navigate\('\/redacted-analysis'\)/)
  assert.match(chat, /Restricted workspace status: Off/)
  assert.doesNotMatch(chat, /const starters|submitMessage\(starter/)
  assert.match(chat, /role="alert"/)
  assert.doesNotMatch(ops, /role="button"/)
  assert.match(dialog, /aria-busy=\{busy\}/)
  assert.match(dialog, /role="alert"/)

  const communications = source('src/pages/CommunicationsPage.tsx')
  const files = source('src/pages/FilesPage.tsx')
  assert.match(communications, /aria-busy=\{!ready && !error\}/)
  assert.match(communications, /role="status"/)
  assert.match(files, /Storage area/)
  assert.match(files, /Clear search/)
  assert.match(files, /Folder is empty/)
})


test('chat mobile controls remain reachable and reset cleanly', () => {
  const chat = source('src/pages/ChatPage.tsx')
  const shell = source('src/components/AppShell.tsx')
  const css = source('src/index.css')
  assert.match(chat, /chat-empty-state/)
  assert.match(css, /\.chat-empty-state \{ justify-content: safe center; \}/)
  assert.match(chat, /aria-label="Send message"/)
  assert.match(chat, /aria-label="Choose files for chat"/)
  assert.match(chat, /event\.nativeEvent\.isComposing/)
  assert.match(chat, /newConversationRequested/)
  assert.match(shell, /navigate\('\/chat\?new=1'\)/)
})

test('model picker escapes composer clipping with a viewport-positioned portal', () => {
  const picker = source('src/components/ModelPicker.tsx')
  assert.match(picker, /createPortal/)
  assert.match(picker, /getBoundingClientRect\(\)/)
  assert.match(picker, /window\.visualViewport/)
  assert.match(picker, /className="fixed z-\[80\]/)
  assert.match(picker, /popupRef\.current\?\.contains/)
})


test('repositories are a read-only overview of the automated estate', () => {
  const repositories = source('src/pages/RepositoriesPage.tsx')
  const catalogue = source('src/hooks/useRepositoryCatalog.ts')

  assert.match(catalogue, /apiFetch<RepositoryListResponse>\('\/v1\/repositories'\)/)
  assert.match(source('src/components/AppShell.tsx'), /Automated repository estate overview/)
  assert.match(repositories, /Repository overview/)
  assert.match(repositories, /backend automation and repository CI/)
  assert.match(repositories, /\/v1\/repositories\/refresh-config/)
  assert.doesNotMatch(repositories, /\/v1\/system\/repo-health/)
  assert.doesNotMatch(repositories, /ScheduledWorkPanel/)
  assert.match(repositories, /EcosystemProductionPanel repositoryNeedsAttention=/)
  assert.match(repositories, /renderRepositoryDetails=/)
  assert.match(repositories, /No governed snapshot registered for this repository/)
  const production = source('src/components/EcosystemProductionPanel.tsx')
  assert.match(production, /visibleIds\.map\(renderCard\)/)
  assert.match(production, /readyIds\.map\(renderCard\)/)
  assert.match(production, /Needs attention/)
  assert.match(production, /Runtime health means the service responded/)
  assert.match(production, /Failed execution/)
  assert.match(production, /More exceptions and notices/)
  assert.match(production, /Successful work/)
  assert.match(production, /Stored failure alerts/)
  assert.match(repositories, /loading \? 'Loading…' : error \? 'Unavailable'/)
  assert.doesNotMatch(repositories, /method: 'POST'/)
  assert.doesNotMatch(repositories, /method: 'DELETE'/)
  assert.doesNotMatch(repositories, /RepositoryOperationsPanel/)
  assert.doesNotMatch(repositories, /Run Repository Intelligence/)
  assert.doesNotMatch(repositories, /Carry out improvements/)
})

test('legacy repository routes collapse into the single overview', () => {
  const app = source('src/App.tsx')
  const shell = source('src/components/AppShell.tsx')

  assert.match(app, /function LegacyRepositoriesRedirect\(\)/)
  assert.match(app, /Navigate to=\{`\/repositories\$\{location\.search\}`\} replace/)
  assert.match(app, /path="memory" element=\{<LegacyRepositoriesRedirect \/>\}/)
  assert.match(app, /path="intelligence" element=\{<LegacyRepositoriesRedirect \/>\}/)
  assert.doesNotMatch(app, /RepositoryIntelligencePage/)
  assert.doesNotMatch(shell, /Memory & Intelligence/)
  assert.match(shell, /Automated repository estate overview/)
})

test('operations does not duplicate repository overview status', () => {
  const ops = source('src/pages/OpsPage.tsx')
  const repositories = source('src/pages/RepositoriesPage.tsx')

  assert.doesNotMatch(repositories, /\/v1\/system\/repo-health/)
  assert.match(ops, /\/v1\/system\/repo-health\?force_refresh=false/)
  assert.match(ops, /<ScheduledWorkPanel\s+sectionRef=/)
  assert.match(ops, /Per-repository report evidence/)
  assert.doesNotMatch(repositories, /Services healthy/)
  assert.doesNotMatch(ops, /RepoHealthCard/)
  assert.doesNotMatch(ops, /repository_manager/)
  assert.doesNotMatch(ops, /Services healthy/)
  assert.match(ops, /HIVE capability readiness/)
  assert.match(ops, /This week’s report is unavailable/)
  assert.match(ops, /open=\{lifecycleReport\?\.available === false\}/)
  assert.match(ops, /open=\{integrationAttentionCount > 0 \|\| integrationUnknownCount > 0\}/)
  assert.match(ops, /Notification preferences/)
  assert.match(ops, /Snapshot fetched/)
  assert.match(ops, /HIVE runtime status/)
  assert.match(source('src/components/EcosystemProductionPanel.tsx'), /Operational activity/)
  assert.doesNotMatch(ops, /Live system snapshot/)
  assert.match(ops, /Delete all alerts/)
  assert.match(ops, /onDelete=/)
  assert.match(ops, /Workflow lab/)
})

test('TypeScript source stays within the UI line-length budget', () => {
  const roots = ['src', 'workers', 'shared', 'e2e']

  for (const root of roots) {
    const directory = new URL(`../${root}/`, import.meta.url)
    const files = walk(directory.pathname).filter((path) => /\.tsx?$/.test(path))

    for (const path of files) {
      const lines = readFileSync(path, 'utf8').split(/\r?\n/)
      lines.forEach((line, index) => {
        assert.ok(
          line.length <= 200,
          `${path}:${index + 1} exceeds the 200-character Repository Intelligence source limit (${line.length})`,
        )
      })
    }
  }
})

test('execution planning is separated from optimisation and retains legacy routing', () => {
  const app = source('src/App.tsx')
  const shell = source('src/components/AppShell.tsx')
  const plan = source('src/pages/ExecutionPlanPage.tsx')
  const reviews = source('src/pages/ExecutionReviewsPage.tsx')
  const optimisation = source('src/pages/OptimisationPage.tsx')
  const types = source('src/types/api.ts')

  assert.match(app, /path="execution" element={<ExecutionPlanPage \/>}/)
  assert.match(app, /path="execution-simulation" element={<Navigate to="\/execution" replace \/>}/)
  assert.match(shell, /to: '\/execution', label: 'Execution'/)
  assert.doesNotMatch(shell, /to: '\/optimisation'.*execution-reviews/)
  assert.match(plan, /\['Preview', 'Review', 'Approve', 'Execute'\]/)
  assert.match(plan, /GOVERNED_REPOSITORIES\.map/)
  assert.match(plan, /Use the preset identifier configured for your workflow/)
  assert.match(plan, /Enter a task description to enable Preview plan/)
  assert.match(plan, /source_preview_id: sourcePreviewId/)
  assert.match(plan, /preview_id: simulation\.preview_id \|\| null/)
  assert.match(plan, /simulation_id: simulation\.simulation_id \|\| null/)
  assert.match(plan, /workflow_preset: simulation\.workflow_preset \?\? null/)
  assert.match(plan, /await persistPreview\(\)/)
  assert.match(reviews, /Build an execution preview first/)
  assert.match(reviews, /Manual review plan/)
  assert.match(reviews, /response\.export_document/)
  assert.doesNotMatch(reviews, /response\.content[^_]/)
  assert.match(reviews, /review\.metadata/)
  assert.match(optimisation, /ConfirmDialog/)
  assert.match(optimisation, /statsResponse\.ok === false/)
  assert.match(optimisation, /Ledger records/)
  assert.match(optimisation, /proposed, not applied/)
  assert.match(optimisation, /Mark reverted/)
  assert.match(optimisation, /External state was not changed/)
  assert.doesNotMatch(optimisation, /Environment Variable Audit/)
  assert.match(types, /export interface ExecutionServiceRequirement/)
  assert.match(types, /export interface ExecutionReviewExportResponse/)
})

test('declarative router keeps protected routes and compatibility redirects stable', () => {
  const main = source('src/main.tsx')
  const app = source('src/App.tsx')

  assert.match(main, /import \{ BrowserRouter \} from 'react-router'/)
  assert.match(main, /<BrowserRouter>[\s\S]*<AuthProvider>[\s\S]*<App \/>[\s\S]*<\/AuthProvider>[\s\S]*<\/BrowserRouter>/)
  assert.match(app, /import \{ Navigate, Route, Routes, useLocation \} from 'react-router'/)
  assert.match(app, /if \(status === 'signed-out'\) return <LoginScreen \/>/)
  assert.match(app, /<Route index element={<Navigate to="\/overview" replace \/>} \/>/)
  assert.match(app, /return <Navigate to={`\/repositories\$\{location\.search\}`} replace \/>/)
  assert.match(app, /path="execution-simulation" element={<Navigate to="\/execution" replace \/>}/)
  assert.match(app, /path="\*" element={<Navigate to="\/chat" replace \/>}/)
  assert.doesNotMatch(app, /\b(?:loader|action)=/)
})



test('retired model council workspace redirects to operational evidence', () => {
  const app = source('src/App.tsx')
  const shell = source('src/components/AppShell.tsx')
  assert.doesNotMatch(shell, /Models & optimisation|label: 'Registry'/)
  assert.match(app, /path="models" element=\{<Navigate to="\/llm-spend" replace \/>\}/)
  assert.match(app, /path="optimisation" element=\{<Navigate to="\/ops" replace \/>\}/)
  assert.match(app, /path="monthly-review" element=\{<Navigate to="\/ops" replace \/>\}/)
  assert.doesNotMatch(shell, /to: '\/monthly-review'/)
  assert.doesNotMatch(app, /MonthlyReviewPage/)
  assert.doesNotMatch(app, /import\('\.\/pages\/(ModelRegistryPage|OptimisationPage)'\)/)
})

// A route or background auth update must not reset an open mobile dialog's focus trap.
test('navigation focus remains stable across rerenders and route transitions', () => {
  const shell = source('src/components/AppShell.tsx')
  assert.match(shell, /useCallback\(\(\) => setMobileMenuOpen\(false\), \[\]\)/)
  assert.match(shell, /document\.getElementById\('hive-main-content'\)\?\.focus\(\{ preventScroll: true \}\)/)
  assert.match(shell, /absolute -right-5 top-5 z-10 grid h-10 w-10/)
})

// Screenshot acceptance: operator data must never be hidden by HIVE's reload affordance.
test('mobile Communications keeps the iframe unobscured after secure handoff', async () => {
  const file = source('src/pages/CommunicationsPage.tsx')
  assert.match(file, /Loading communications…/)
  assert.doesNotMatch(file, /Opening AIMS Comms Hub|Reload Communications Interface/)
  assert.match(file, /onClick=\{reload\}/)
})

test('retired monthly review cannot be opened from Operations', () => {
  const app = source('src/App.tsx')
  const shell = source('src/components/AppShell.tsx')
  assert.match(app, /path="monthly-review" element=\{<Navigate to="\/ops" replace \/>\}/)
  assert.doesNotMatch(shell, /label: 'Monthly review'/)
  assert.doesNotMatch(app, /MonthlyReviewPage/)
})


test('ecosystem design alignment preserves the AIMS reference palette and accessible shell', () => {
  const css = source('src/index.css')
  const shell = source('src/components/AppShell.tsx')
  assert.ok(css.includes('--color-hive-canvas: #061126;'))
  assert.ok(css.includes('--color-hive-accent: #24c8f0;'))
  assert.ok(css.includes('--color-hive-muted: #a9c1d1;'))
  assert.ok(shell.includes('aria-label={label}'))
  assert.ok(shell.includes('if (!available || !open) return null'))
  assert.ok(shell.includes('Last API check: responded'))
  assert.ok(shell.includes('API status unknown'))
  assert.ok(css.includes('button.w-7.h-7, button.w-8.h-8 { min-width: 44px; }'))
})


test('command centre routes to independent read-only evidence and responsive workspaces', () => {
  const page = source('src/pages/OverviewPage.tsx')
  const shell = source('src/components/AppShell.tsx')
  const css = source('src/index.css')
  assert.ok(page.includes('Promise.allSettled'))
  assert.ok(page.includes('/v1/system/repo-health?force_refresh=false'))
  assert.ok(page.includes('/v1/system/ops-events?limit=6'))
  assert.ok(page.includes('Unknown values are not treated as healthy or zero'))
  assert.ok(page.includes('request.signal.aborted'))
  assert.ok(shell.includes('aria-label="Quick navigation"'))
  assert.ok(shell.includes('inert={mobileMenuOpen || paletteOpen || mobileInspectorOpen}'))
  assert.ok(css.includes('.hive-metric-grid'))
  assert.ok(css.includes('repeat(4, minmax(0,1fr))'))
  assert.doesNotMatch(page, /method:\s*['"](?:POST|DELETE|PATCH|PUT)/)
})


test('ecosystem navigation provides a direct mobile Communications entry and a clear return', () => {
  const shell = source('src/components/AppShell.tsx')
  const css = source('src/index.css')
  const comms = source('src/pages/CommunicationsPage.tsx')
  const destinations = shell.match(/\.filter\(\(item\)\s*=>\s*\[([^\]]+)\]\.includes\(item\.to\)\)/)?.[1] ?? ''
  assert.deepEqual([...destinations.matchAll(/'([^']+)'/g)].map(match => match[1]), ['/overview', '/communications', '/chat', '/repositories', '/ops'])
  assert.doesNotMatch(shell, /aria-label="Return to HIVE overview"/)
  assert.match(css, /\.hive-mobile-nav\s*\{[^}]*grid-template-columns\s*:\s*repeat\(\s*5\s*,\s*minmax\(\s*0\s*,\s*1fr\s*\)\s*\)/)
  assert.ok(comms.includes('tabIndex={ready && !error ? 0 : -1}'))
  assert.ok(comms.includes('signal: controller.signal'))
  assert.ok(comms.includes('controller.abort()'))
  assert.ok(comms.includes('event.origin !== AIMS_ORIGIN'))
  assert.ok(comms.includes('event.source !== frameRef.current?.contentWindow'))
})


test('Communications remains within the same HIVE global shell and mobile navigation', () => {
  const shell = source('src/components/AppShell.tsx')
  assert.match(shell, /'\/communications': \{ title: 'Communications'/)
  assert.match(shell, /aria-label="Quick navigation"/)
  assert.ok(shell.includes('<HeaderActions health={health}'))
  assert.doesNotMatch(shell, /pathname !== '\/chat' && \(\s*<nav/)
})


test('global navigation uses one distinct icon per destination', () => {
  const shell = source('src/components/AppShell.tsx')
  const groups = shell.slice(shell.indexOf('const navigationGroups'), shell.indexOf('const mobileDestinations'))
  const icons = [...groups.matchAll(/icon: (\w+)/g)].map(match => match[1])
  assert.equal(icons.length, 7)
  assert.equal(new Set(icons).size, icons.length)
})

test('shell owns secondary page titles and keeps one main landmark', () => {
  const shell = source('src/components/AppShell.tsx')
  assert.match(shell, /title: 'GitHub risk reviews'/)
  assert.match(shell, /title: 'Daily LLM spend'/)
  assert.match(shell, /title: 'Growth intelligence'/)
  assert.match(shell, /title: 'Redacted text analysis'/)
  const approvals = source('src/pages/GitHubApprovalsPage.tsx')
  assert.doesNotMatch(approvals, /<main\b|<h1\b/)
  for (const page of ['GrowthIntelligencePage', 'LlmSpendPage', 'RedactedAnalysisPage']) {
    assert.doesNotMatch(source('src/pages/' + page + '.tsx'), /PageHeader/)
  }
})

test('chat keeps one visible restricted state and avoids fixed composer offsets', () => {
  const chat = source('src/pages/ChatPage.tsx')
  const css = source('src/index.css')
  assert.match(chat, /Restricted workspace status: Off/)
  assert.match(chat, /hive-restricted-lamp/)
  assert.match(css, /\.hive-restricted-lamp \.hive-signal-description \{ display: none; \}/)
  assert.match(chat, /className="chat-conversation-stage" data-empty=\{emptyConversation\}/)
  assert.match(css, /\.chat-composer-region \{[^}]*max-height: 75%; overflow-y: auto;/)
  assert.match(css, /\.chat-conversation-stage\[data-empty="true"\] \{ justify-content: safe center; overflow-y: auto; \}/)
  assert.doesNotMatch(chat, /absolute bottom-\[112px\]/)
  assert.match(chat, /<PrivateBrowserActions/)
  assert.match(chat, /<PrivateBrowserExcerpt/)
  assert.match(chat, /<PublicWebSearch/)
})

test('workspace search ranks direct pages and searches only the provided metadata', async () => {
  const { searchWorkspace } = await import('../src/lib/workspace-search.ts')
  const items = [
    { to: '/ops', label: 'Operations' },
    { to: '/chat', label: 'Synthetic review', kind: 'Conversation', conversationId: 'chat-1', keywords: 'code model' },
    { to: '/ops#review', label: 'Needs my review', kind: 'Report', keywords: 'maintenance operations' },
  ]
  assert.deepEqual(searchWorkspace(items, '').map(item => item.to), ['/ops'])
  assert.equal(searchWorkspace(items, 'MODEL synthetic')[0].conversationId, 'chat-1')
  assert.deepEqual(searchWorkspace(items, 'operations').map(item => item.to), ['/ops', '/ops#review'])
  assert.equal(searchWorkspace(items, 'unavailable message body').length, 0)
})

test('conversation grouping preserves pins, exact date order, unknown dates and one row per entry', async () => {
  const { groupConversations } = await import('../src/lib/workspace-search.ts')
  const conversations = [
    { id: 'older', updated_at: '2026-12-20T10:00:00Z' },
    { id: 'unknown' },
    { id: 'newer', updated_at: '2026-12-22T12:00:00Z' },
  ]
  const groups = groupConversations(conversations, ['older', 'missing'])
  assert.equal(groups[0][0], 'Pinned')
  assert.equal(groups[0][1][0].id, 'older')
  assert.equal(groups[1][1][0].id, 'newer')
  assert.equal(groups[2][0], 'Date unavailable')
  assert.equal(groups.flatMap(([, rows]) => rows).length, conversations.length)
})


test('overview keeps actionable exceptions and links to authoritative detail', () => {
  const page = source('src/pages/OverviewPage.tsx')
  assert.match(page, /View repository evidence/)
  assert.match(page, /View alerts/)
  assert.match(page, /attention.map/)
  assert.doesNotMatch(page, /displayedAlerts|otherRepos|Hide informational events|Your workspaces/)
  const css = source('src/index.css')
  const viewer = source('public/tools/private-browser/viewer.css')
  for (const colour of ['#061126', '#0a192d', '#10223a', '#24c8f0', '#eaf7ff', '#a9c1d1', '#6ee7b7', '#fcd34d', '#fda4af']) {
    assert.ok(css.includes(colour))
    assert.ok(viewer.includes(colour))
  }
})

test('shared headend contract governs tokens, non-operational colour and focus', () => {
  const contract = source('docs/HEADEND-DESIGN.md')
  const css = source('src/index.css')
  const viewer = source('public/tools/private-browser/viewer.css')
  for (const token of ['#061126', '#0a192d', '#10223a', '#24c8f0', '#eaf7ff', '#a9c1d1', '#6ee7b7', '#fcd34d', '#fda4af']) {
    assert.ok(contract.includes(token))
    assert.ok(css.includes(token))
    assert.ok(viewer.includes(token))
  }
  assert.match(source('docs/UI_COHESION.md'), /\(HEADEND-DESIGN.md\)/)
  assert.match(css, /:is\(button, a\[href\], input, textarea, select, summary, \[role="listbox"\]\):focus-visible/)
  assert.match(css, /\.hive-status-badge\[data-tone="bg-emerald-300"\] \{ color: var\(--color-hive-success\); \}/)
  assert.match(css, /\.hive-status-badge\[data-tone="bg-amber-300"\] \{ color: var\(--color-hive-warning\); \}/)
  assert.match(css, /\.hive-status-badge\[data-tone="bg-rose-300"\] \{ color: var\(--color-hive-danger\); \}/)
  assert.match(css, /\.hive-status-badge \{ color: var\(--color-hive-muted\); \}/)
  assert.match(viewer, /:focus-visible \{ outline: 2px solid var\(--accent\)/)
  assert.match(viewer, /prefers-reduced-motion: reduce/)
  assert.doesNotMatch(source('src/components/LoginScreen.tsx'), /radial-gradient|emerald-|animate-pulse/)
  for (const path of ['src/components/ModelPicker.tsx', 'src/components/ChatMessage.tsx', 'src/pages/ChatPage.tsx']) {
    assert.doesNotMatch(source(path), /emerald-/)
  }
})
