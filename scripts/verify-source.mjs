import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'

async function filesUnder(directory) {
  const output = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) output.push(...await filesUnder(path))
    else output.push(path)
  }
  return output
}

const browserFiles = (await filesUnder('src')).filter((path) => ['.ts', '.tsx', '.js', '.jsx'].includes(extname(path)))
const browserSource = (await Promise.all(browserFiles.map((path) => readFile(path, 'utf8')))).join('\n')

const maxTypeScriptLineLength = 200
const typeScriptSourceRoots = ['src', 'workers', 'shared', 'e2e']
for (const root of typeScriptSourceRoots) {
  for (const path of await filesUnder(root)) {
    if (!['.ts', '.tsx'].includes(extname(path))) continue
    const lines = (await readFile(path, 'utf8')).split(/\r?\n/)
    lines.forEach((line, index) => {
      if (line.length > maxTypeScriptLineLength) {
        throw new Error(
          `TypeScript source line exceeds ${maxTypeScriptLineLength} characters: ${path}:${index + 1} (${line.length})`,
        )
      }
    })
  }
}

for (const forbidden of [
  'VITE_HIVE_ADMIN_TOKEN',
  'VITE_HIVE_UI_ACCESS_KEY',
  'hive-ui-access-key',
  'X-HIVE-UI-Key',
]) {
  if (browserSource.includes(forbidden)) throw new Error(`Browser source contains forbidden legacy secret pattern: ${forbidden}`)
}

const functionSource = await readFile('workers/gateway/index.ts', 'utf8')
for (const required of [
  '__Host-hive_session',
  'HttpOnly',
  'SameSite=Strict',
  'secureStringEqual',
  'proxy_path_denied',
  'x-hive-auth-state',
  'HIVE_UI_SESSION_SECRET',
  'HIVE_COMMS_HANDOFF_SECRET',
  'LOGIN_RATE_LIMITER',
  'backend_write_outcome_unknown',
  'hiveIngress(env)',
  'HIVE_API_TIMEOUT_MS',
  'AbortSignal.timeout',
  "script-src-attr 'none'",
  "|| 'read_only'",
]) {
  const combined = functionSource + await readFile('workers/gateway/security.ts', 'utf8')
  if (!combined.includes(required)) throw new Error(`Worker gateway security control is missing: ${required}`)
}


// The static viewer must load only the reviewed, integrity-pinned script.
const browserViewer = await readFile('public/tools/private-browser.html', 'utf8')
const browserControls = await readFile('public/tools/private-browser/controls.js')
const browserHash = 'sha256-' + createHash('sha256').update(browserControls).digest('base64')
if (!browserViewer.includes(`script-src '${browserHash}'`) ||
    !browserViewer.includes(`src="/tools/private-browser/controls.js" integrity="${browserHash}"`)) {
  throw new Error('The private browser control script must match its CSP and subresource integrity pins.')
}

const securitySource = await readFile('workers/gateway/security.ts', 'utf8')
for (const forbidden of [
  'hive-ui/session-signing/v1',
  'hive-ui/comms-handoff/v1',
]) {
  if (securitySource.includes(forbidden)) throw new Error(`Worker gateway must not derive dedicated signing secrets from the login access key: ${forbidden}`)
}

const wranglerSource = await readFile('wrangler.toml', 'utf8')
if (!/\[observability\]\s*\r?\n\s*enabled\s*=\s*true\b/.test(wranglerSource)) {
  throw new Error('Cloudflare Workers observability must be enabled in production.')
}
if (!/\[observability\.logs\]\s*\r?\n\s*enabled\s*=\s*true\b/.test(wranglerSource)) {
  throw new Error('Cloudflare Workers logs must be enabled in production.')
}
if (!/\[observability\.traces\]\s*\r?\n\s*enabled\s*=\s*true\b/.test(wranglerSource)) {
  throw new Error('Cloudflare Workers traces must be enabled in production.')
}

// A deployment replaces service bindings even when keep_vars preserves vars/secrets.
const services = [...wranglerSource.matchAll(/\[\[services\]\]([\s\S]*?)(?=\n\[\[|$)/g)].map((match) => match[1])
const sageIngress = services.filter((service) => /^\s*binding\s*=\s*"HIVE_SAGE_INGRESS"\s*$/m.test(service))
if (sageIngress.length !== 1 || !/^\s*service\s*=\s*"sage-edge"\s*$/m.test(sageIngress[0])
  || /^\s*entrypoint\s*=/m.test(sageIngress[0])) {
  throw new Error('wrangler.toml must persist exactly one HIVE_SAGE_INGRESS binding to the default sage-edge service.')
}
if (/^\s*HIVE_SAGE_INGRESS_ENABLED\s*=/m.test(wranglerSource)) {
  throw new Error('HIVE SAGE ingress selection must remain operator-controlled, not committed in vars.')
}

const githubOwner = services.filter(service => /^\s*binding\s*=\s*"HIVE_SAGE_OWNER_DECISION"\s*$/m.test(service))
if (githubOwner.length !== 1 || !/^\s*service\s*=\s*"hive-sage"\s*$/m.test(githubOwner[0])
  || !/^\s*entrypoint\s*=\s*"HiveOwnerDecision"\s*$/m.test(githubOwner[0])
  || /^\s*HIVE_GITHUB_OWNER_SAGE_ENABLED\s*=/m.test(wranglerSource)) {
  throw new Error('GitHub owner decisions require the exact private named SAGE role and operator-selected activation.')
}

const vaultWake = services.filter(service => /^\s*binding\s*=\s*"VAULT_SAGE_WAKE"\s*$/m.test(service))
if (vaultWake.length !== 1 || !/^\s*service\s*=\s*"sage-edge"\s*$/m.test(vaultWake[0]) || /^\s*entrypoint\s*=/m.test(vaultWake[0])
  || /^\s*HIVE_VAULT_WAKE_ENABLED\s*=/m.test(wranglerSource)) {
  throw new Error('Vault wake must retain its distinct route-less SAGE binding and operator-controlled activation.')
}
// Candidate enrollment persists exact narrow named roles only. Activation and
// verified client-disconnect handling remain independent production gates.
for (const [binding, service, entrypoint] of [
  ['VAULT_CANDIDATE_OWNER_CLAIM', 'hive-vault-entry-producer', 'VaultCandidateOwnerClaim'],
  ['VAULT_CANDIDATE_GATEWAY', 'hive-vault-owner-prerequisites', 'VaultCandidateGateway'],
  ['VAULT_BROWSER_APPROVAL_SIGNER', 'hive-vault-approval-signer', null],
  ['VAULT_BROWSER_OWNER_EVIDENCE', 'hive-vault-owner-evidence', 'VaultEvidenceGateway'],
  ['VAULT_LOGIN_REVIEW_PRODUCER', 'hive-vault-entry-producer', 'VaultReviewLoginIntake'],
  ['VAULT_OWNER_DOWNLOAD_GATEWAY', 'hive-vault-owner-download', 'VaultOwnerDownloadGateway'],
]) {
  const value = (block, field) => [...block.matchAll(new RegExp(`^\\s*${field}\\s*=\\s*"([^"\\n]+)"\\s*$`, 'gm'))].map(match => match[1])
  const matches = services.filter(block => value(block, 'binding').includes(binding))
  if (matches.length !== 1 || JSON.stringify(value(matches[0], 'binding')) !== JSON.stringify([binding])
    || JSON.stringify(value(matches[0], 'service')) !== JSON.stringify([service])
    || JSON.stringify(value(matches[0], 'entrypoint')) !== JSON.stringify(entrypoint === null ? [] : [entrypoint])) {
    throw new Error(`Vault candidate must persist the exact named ${binding} service role.`)
  }
}
if (/^\s*(?:HIVE_VAULT_(?:CANDIDATE_PAGE|CANDIDATE_HANDOFF|IDENTITY_PAGE)_ENABLED|VAULT_CANDIDATE_INVITATION_GATEWAY)\s*=/m.test(wranglerSource)
  || services.some(block => /^\s*binding\s*=\s*"VAULT_CANDIDATE_INVITATION_GATEWAY"\s*$/m.test(block)
    || /^\s*entrypoint\s*=\s*"(?:VaultCandidatePrestageAdmin|VaultCandidateAdminRead|VaultCandidateInvitationGateway)"\s*$/m.test(block))) {
  throw new Error('Vault candidate activation and administrative roles must remain outside committed UI configuration.')
}
if (/^\s*HIVE_API_(?:BASE_URL|FALLBACK_URLS)\s*=/m.test(wranglerSource)) {
  throw new Error('HIVE production ingress must not configure a direct or fallback origin.')
}

const ingressSource = await readFile('workers/gateway/hive-sage-ingress.ts', 'utf8')
if (/env\.HIVE_API_(?:BASE_URL|FALLBACK_URLS)|\bfetch\(input,/m.test(ingressSource)
  || !ingressSource.includes("env.HIVE_SAGE_INGRESS_ENABLED === 'true'")
  || !ingressSource.includes('binding.fetch(new Request(')) {
  throw new Error('HIVE ingress must use only the explicitly enabled SAGE service binding.')
}
const durableObjectBinding = wranglerSource.match(/\[\[durable_objects\.bindings\]\]([\s\S]*?)(?=\n\[\[|$)/)?.[1] ?? ''
if (!/name\s*=\s*"LOGIN_RATE_LIMITER"/.test(durableObjectBinding) || !/class_name\s*=\s*"LoginRateLimiter"/.test(durableObjectBinding)) {
  throw new Error('wrangler.toml must bind LOGIN_RATE_LIMITER to the LoginRateLimiter Durable Object class.')
}
const durableBindings = [...wranglerSource.matchAll(/\[\[durable_objects\.bindings\]\]([\s\S]*?)(?=\n\[\[|$)/g)].map(match => match[1])
const ownerGrantBindings = durableBindings.filter(binding => /^\s*name\s*=\s*"HIVE_GITHUB_OWNER_GRANT_CUSTODY"\s*$/m.test(binding))
if (ownerGrantBindings.length !== 1 || !/^\s*class_name\s*=\s*"LoginRateLimiter"\s*$/m.test(ownerGrantBindings[0])) {
  throw new Error('GitHub owner grant custody must use the existing private SQLite class with separate object identity.')
}
const custodyBindings = durableBindings.filter(binding => /^\s*name\s*=\s*"HIVE_SESSION_CUSTODY"\s*$/m.test(binding))
if (custodyBindings.length !== 1 || !/^\s*class_name\s*=\s*"LoginRateLimiter"\s*$/m.test(custodyBindings[0])) {
  throw new Error('wrangler.toml must persist the route-less HIVE session custody Durable Object.')
}
if (/^\s*HIVE_(?:SESSION|POWER)_CUSTODY_ENABLED\s*=/m.test(wranglerSource)) {
  throw new Error('HIVE session custody selection must remain operator-controlled.')
}
// The live worker already uses declarative exports. The exact three existing
// namespaces must remain live SQLite classes, without tombstones or migrations.
if (/^\s*\[\[migrations\]\]/m.test(wranglerSource)) throw new Error('Do not combine legacy migrations with Durable Object exports.')
const classExports = [...wranglerSource.matchAll(/^\[exports\.([A-Za-z0-9_]+)\]\s*\n([\s\S]*?)(?=^\[|(?![\s\S]))/gm)]
const expectedClasses = ['LoginRateLimiter', 'NotificationPushHub', 'PrivateBrowserTest']
if (classExports.length !== expectedClasses.length) throw new Error('Production requires exactly three existing Durable Object exports.')
for (const name of expectedClasses) {
  const matches = classExports.filter(match => match[1] === name)
  const lines = (matches[0]?.[2] ?? '').split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'))
  if (matches.length !== 1 || JSON.stringify(lines.sort()) !== JSON.stringify(['storage = "sqlite"', 'type = "durable-object"'])) {
    throw new Error(`Production must retain ${name} as an existing live SQLite export, without tombstones.`)
  }
}
for (const [binding, className] of [['NOTIFICATION_PUSH_HUB','NotificationPushHub'], ['PRIVATE_BROWSER_TEST','PrivateBrowserTest']]) {
  const matches = durableBindings.filter(block => new RegExp(`^\\s*name\\s*=\\s*"${binding}"\\s*$`, 'm').test(block))
  if (matches.length !== 1 || !new RegExp(`^\\s*class_name\\s*=\\s*"${className}"\\s*$`, 'm').test(matches[0])) throw new Error(`Production must preserve ${binding} -> ${className}.`)
}

const productionDocs = {
  'README.md': await readFile('README.md', 'utf8'),
  'SECURITY.md': await readFile('SECURITY.md', 'utf8'),
  'docs/API_CONTRACT.md': await readFile('docs/API_CONTRACT.md', 'utf8'),
  'docs/OPERATIONS.md': await readFile('docs/OPERATIONS.md', 'utf8'),
  'docs/PRODUCTION_READINESS.md': await readFile('docs/PRODUCTION_READINESS.md', 'utf8'),
  'docs/DEPLOYMENT_CHECKLIST.md': await readFile('docs/DEPLOYMENT_CHECKLIST.md', 'utf8'),
}
for (const [path, source] of Object.entries(productionDocs)) {
  for (const required of ['LOGIN_RATE_LIMITER', 'LoginRateLimiter']) {
    if (!source.includes(required)) throw new Error(`${path} must document the ${required} authentication contract.`)
  }
  for (const stale of [
    /best-effort per-client edge throttling/i,
    /Durable global rate limiting using KV or Durable Objects/i,
  ]) {
    if (stale.test(source)) throw new Error(`${path} contains a stale login-rate-limiter description: ${stale}`)
  }
}
const apiContract = productionDocs['docs/API_CONTRACT.md']
if (/session is HMAC-signed using the configured UI access secret/i.test(apiContract)) {
  throw new Error('API contract must not describe HIVE_UI_ACCESS_KEY as the session-signing secret.')
}
if (!apiContract.includes('HIVE_UI_SESSION_SECRET') || !apiContract.includes('login_rate_limiter_unavailable')) {
  throw new Error('API contract must document the independent session secret and fail-closed login limiter.')
}

const productionReadiness = productionDocs['docs/PRODUCTION_READINESS.md']
for (const required of ['10 minutes', 'fifth', 'HTTP 503', 'login_rate_limiter_unavailable', 'storage = "sqlite"']) {
  if (!productionReadiness.includes(required)) {
    throw new Error(`Production-readiness documentation is missing login limiter detail: ${required}`)
  }
}
const envExample = await readFile('.env.example', 'utf8')
if (/HIVE_UI_SESSION_SECRET=.*optional/i.test(envExample) || /If omitted.*HIVE_UI_ACCESS_KEY/i.test(envExample)) {
  throw new Error('.env.example must not describe mandatory signing secrets as optional or derived from HIVE_UI_ACCESS_KEY.')
}

const packageMetadata = JSON.parse(await readFile('package.json', 'utf8'))
const packageLock = JSON.parse(await readFile('package-lock.json', 'utf8'))
const declaredReactRouter = packageMetadata.dependencies?.['react-router']
const lockedReactRouter = packageLock.packages?.['node_modules/react-router']?.version
if (declaredReactRouter !== '8.5.5' || lockedReactRouter !== '8.5.5') {
  throw new Error(`React Router must remain on the explicitly pinned 8.5.5 release (manifest=${declaredReactRouter || 'missing'}, lock=${lockedReactRouter || 'missing'}).`)
}
if (!packageLock.packages?.['node_modules/react-router']?.dependencies?.['@remix-run/route-pattern']) {
  throw new Error('React Router 8.5.5 lock entry must retain its @remix-run/route-pattern dependency.')
}
const bundleBudget = JSON.parse(await readFile('config/bundle-budget.json', 'utf8'))
if (bundleBudget.policyVersion !== packageMetadata.version) {
  throw new Error(`Bundle budget policy version (${bundleBudget.policyVersion}) must match package version (${packageMetadata.version}). Review bundle measurements when releasing.`)
}
const sharedVersionSource = await readFile('shared/version.ts', 'utf8')
const sharedVersionMatch = sharedVersionSource.match(/HIVE_UI_VERSION\s*=\s*'([^']+)'/)
if (!sharedVersionMatch || sharedVersionMatch[1] !== packageMetadata.version) {
  throw new Error(`Shared UI version (${sharedVersionMatch?.[1] || 'missing'}) must match package version (${packageMetadata.version}).`)
}
if (!/const UI_VERSION\s*=\s*HIVE_UI_VERSION\b/.test(functionSource)) {
  throw new Error('Worker UI version must consume the shared HIVE_UI_VERSION source.')
}
const browserBuildSource = await readFile('src/lib/build.ts', 'utf8')
if (!browserBuildSource.includes("export { HIVE_UI_VERSION } from '../../shared/version'")) {
  throw new Error('Browser UI version must consume the shared HIVE_UI_VERSION source.')
}

// Guard against reintroducing dead/duplicate source files (e.g. copy-pasted
// .d.ts shims) across the app, worker, and shared source trees.
const dedupExtensions = new Set(['.ts', '.tsx', '.d.ts'])
const dedupRoots = ['src', 'workers', 'shared']
const contentByHash = new Map()
for (const root of dedupRoots) {
  for (const path of await filesUnder(root)) {
    if (!dedupExtensions.has(extname(path)) && !path.endsWith('.d.ts')) continue
    const content = await readFile(path, 'utf8')
    const hash = createHash('sha1').update(content).digest('hex')
    const existing = contentByHash.get(hash) ?? []
    existing.push(path)
    contentByHash.set(hash, existing)
  }
}
for (const paths of contentByHash.values()) {
  if (paths.length > 1) {
    throw new Error(`Duplicate source files with identical content found (keep exactly one): ${paths.join(', ')}`)
  }
}

console.log('HIVE-UI source verification passed.')
