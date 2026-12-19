// Offline CI uses the isolated binary lockfile under .github/workerd-fixture.
// WORKERD_BIN=/path/to/workerd ESBUILD_BIN=/path/to/esbuild node --test scripts/test-restricted-workspace-workerd.mjs
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const capability = '/api/v1/system/restricted-workspace/capability'
const denied = { schema: 'restricted-workspace/v1', enabled: false, mode: 'off', reason: 'policy_unavailable' }
const verifiedOff = { ...denied, reason: 'processor_unverified' }

test('restricted readiness reaches its primary on the deployed Workerd date, but never follows a redirect', {
  timeout: 25_000,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hive-restricted-workerd-'))
  let processHandle
  let output = ''
  try {
    const wrangler = await readFile(join(root, 'wrangler.toml'), 'utf8')
    const compatibilityDate = /^compatibility_date\s*=\s*"([\d-]+)"\s*$/m.exec(wrangler)?.[1]
    assert.match(compatibilityDate ?? '', /^\d{4}-\d{2}-\d{2}$/)
    assert.doesNotMatch(wrangler, /^compatibility_flags\s*=/m, 'mirror Worker flags in this fixture before changing them')

    const entry = join(dir, 'entry.ts')
    const template = (relative) => JSON.stringify(join(root, relative))
    await writeFile(entry, `
import gateway from ${template('workers/gateway/index.ts')}
import { createSessionToken, sessionCookie } from ${template('workers/gateway/security.ts')}
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === '/__fixture_session') {
      const { token } = await createSessionToken(env.HIVE_UI_SESSION_SECRET, 3600, 1800, true, true)
      return new Response(null, { status: 204, headers: { 'set-cookie': sessionCookie(token, 3600) } })
    }
    const selected = request.headers.get('x-test-redirect') === '1' ? 'redirect.stub.invalid' : 'normal.stub.invalid'
    return gateway.fetch(request, { ...env, HIVE_API_BASE_URL: 'https://' + selected })
  },
}
`)
    await writeFile(join(dir, 'outbound.mjs'), `
export default {
  async fetch(request) {
    const url = new URL(request.url)
    if (url.hostname === 'must-not-follow.invalid') {
      console.error('fixture-redirect-target-reached')
      return Response.json(${JSON.stringify(verifiedOff)})
    }
    if (request.method !== 'GET' || url.pathname !== '/v1/system/restricted-workspace/capability'
        || url.search || request.headers.get('authorization') !== 'Bearer fixture-hive-bearer'
        || request.headers.get('accept') !== 'application/json' || request.headers.has('cookie')) {
      return new Response(null, { status: 422 })
    }
    if (url.hostname === 'redirect.stub.invalid') {
      return Response.redirect('https://must-not-follow.invalid/target', 302)
    }
    return Response.json({ ...${JSON.stringify(verifiedOff)}, ignoredFixture: true })
  },
}
`)
    await writeFile(join(dir, 'fixture.capnp'), `
using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "gateway", worker = (
      modules = [(name = "gateway.mjs", esModule = embed "gateway.mjs")],
      compatibilityDate = "${compatibilityDate}", globalOutbound = "fixture-outbound",
      bindings = [
        (name = "HIVE_UI_SESSION_SECRET", text = "workerd-fixture-only-session-signing-key"),
        (name = "HIVE_ADMIN_TOKEN", text = "fixture-hive-bearer")
      ]
    )),
    (name = "fixture-outbound", worker = (
      modules = [(name = "outbound.mjs", esModule = embed "outbound.mjs")],
      compatibilityDate = "${compatibilityDate}", globalOutbound = "internet"
    )),
    (name = "internet", network = (allow = []))
  ],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "gateway")]
);
`)
    // Binaries need only search paths. Do not inherit keys, proxies or CI credentials.
    const fixtureEnv = { PATH: process.env.PATH }
    const build = spawnSync(process.env.ESBUILD_BIN ?? 'esbuild', [
      entry, '--bundle', '--platform=browser', '--format=esm', '--target=es2022', '--outfile=' + join(dir, 'gateway.mjs'),
    ], { encoding: 'utf8', timeout: 7_000, env: fixtureEnv })
    assert.equal(build.status, 0, build.error?.message ?? build.stderr)

    const socket = createServer().listen(0, '127.0.0.1')
    await once(socket, 'listening')
    const { port } = socket.address()
    await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()))
    processHandle = spawn(process.env.WORKERD_BIN ?? 'workerd',
      ['serve', '-s', `http=127.0.0.1:${port}`, 'fixture.capnp'], { cwd: dir, env: fixtureEnv })
    let startupError
    processHandle.on('error', (error) => { startupError = error })
    for (const stream of [processHandle.stdout, processHandle.stderr]) {
      stream.on('data', chunk => { output += chunk })
    }
    const base = `http://127.0.0.1:${port}`
    let session
    for (let attempt = 0; !session && !startupError && attempt < 40; attempt += 1) {
      try {
        session = await fetch(base + '/__fixture_session', { signal: AbortSignal.timeout(500) })
      } catch {
        await delay(75)
      }
    }
    assert.equal(session?.status, 204, startupError?.message ?? output)
    const cookie = session.headers.get('set-cookie')?.split(';', 1)[0]
    assert.ok(cookie)
    assert.equal((await fetch(base + capability, { signal: AbortSignal.timeout(5000) })).status, 401)
    const ready = await fetch(base + capability, { headers: { cookie }, signal: AbortSignal.timeout(5000) })
    assert.equal(ready.status, 200)
    assert.deepEqual(await ready.json(), verifiedOff)
    const redirect = await fetch(base + capability, { headers: { cookie, 'x-test-redirect': '1' }, signal: AbortSignal.timeout(5000) })
    assert.equal(redirect.status, 200)
    assert.deepEqual(await redirect.json(), denied)
    assert.equal(redirect.headers.get('location'), null)
    assert.doesNotMatch(output, /fixture-redirect-target-reached/)
  } finally {
    if (processHandle?.pid && processHandle.exitCode === null && processHandle.signalCode === null) {
      const stopped = once(processHandle, 'exit')
      processHandle.kill()
      await stopped
    }
    await rm(dir, { recursive: true, force: true })
  }
})
