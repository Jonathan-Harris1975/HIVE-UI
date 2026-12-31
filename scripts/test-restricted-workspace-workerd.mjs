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
const analysis = '/api/v1/system/redacted-analysis'
const redactedSchema = 'redacted-analysis/v1'
const redactedReady = { schema: redactedSchema, enabled: true, mode: 'redacted_only', reason: 'ready' }
const redactedOff = { schema: redactedSchema, enabled: false, mode: 'off', reason: 'unverified' }
const redactedDisabled = { ...redactedOff, reason: 'disabled' }
const redactedSuccess = { schema: redactedSchema, ok: true, result: 'Synthetic result.' }
const redactedInput = { schema: redactedSchema, acknowledged: true, text: 'Synthetic redacted input.' }
const denied = { schema: 'restricted-workspace/v1', enabled: false, mode: 'off', reason: 'policy_unavailable' }
const verifiedOff = { ...denied, reason: 'processor_unverified' }

test('restricted status and isolated redacted analysis use the primary on the deployed Workerd date without redirect or fallback', {
  timeout: 25_000,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hive-restricted-workerd-'))
  let processHandle
  let output = ''
  try {
    const wrangler = await readFile(join(root, 'wrangler.toml'), 'utf8')
    const compatibilityDate = /^compatibility_date\s*=\s*"([\d-]+)"\s*$/m.exec(wrangler)?.[1]
    assert.match(compatibilityDate ?? '', /^\d{4}-\d{2}-\d{2}$/)
    const flagsLine = /^compatibility_flags\s*=\s*(\[[^\n]*\])\s*$/m.exec(wrangler)?.[1]
    assert.ok(flagsLine, 'mirror exact required Worker flags')
    const compatibilityFlags = JSON.parse(flagsLine)
    assert.deepEqual(compatibilityFlags, ['fetch_redirect_error', 'enable_request_signal'])
    const flags = JSON.stringify(compatibilityFlags)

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
    const advertised = request.headers.get('x-test-primary')
    const allowedPrimaries = new Set(['redirect.stub.invalid', 'analysis-redirect.stub.invalid'])
    const selected = allowedPrimaries.has(advertised) ? advertised : 'normal.stub.invalid'
    const selectedBinding = selected === 'redirect.stub.invalid' ? env.REDIRECT_BINDING
      : selected === 'analysis-redirect.stub.invalid' ? env.ANALYSIS_REDIRECT_BINDING : env.NORMAL_BINDING
    return gateway.fetch(request, { ...env,
      HIVE_API_BASE_URL: 'https://stale-public.stub.invalid', HIVE_API_FALLBACK_URLS: 'https://fallback.stub.invalid',
      HIVE_SAGE_INGRESS_ENABLED: request.headers.get('x-test-ingress') === 'off' ? 'false' : 'true',
      HIVE_SAGE_INGRESS: selectedBinding, HIVE_SAGE_INGRESS_TOKEN: 'z'.repeat(43),
      HIVE_REDACTED_ANALYSIS_ENABLED: request.headers.get('x-test-enable') === '1' ? 'true' : undefined,
    })
  },
}
`)
    await writeFile(join(dir, 'outbound.mjs'), `
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.hostname !== 'hive.sage.internal' || request.headers.get('x-sage-hive-ingress-token') !== 'z'.repeat(43)) {
      console.error('fixture-redirect-or-fallback-target-reached')
      return Response.json(${JSON.stringify(verifiedOff)})
    }
    if (url.pathname.startsWith('/v1/system/redacted-analysis/')) {
      if (url.search || request.headers.get('authorization') !== 'Bearer fixture-hive-bearer'
          || request.headers.get('accept') !== 'application/json' || request.headers.has('cookie')
          || request.headers.has('origin') || request.headers.has('x-test-enable')
          || request.headers.has('x-test-primary') || request.headers.has('x-test-do-not-forward')) {
        console.error('fixture-unexpected-redacted-request')
        return new Response(null, { status: 422 })
      }
      if (request.method === 'GET' && url.pathname.endsWith('/readiness') && !request.body) {
        console.log('fixture-redacted-readiness')
        if (env.FIXTURE_MODE === 'redirect') return Response.redirect('https://must-not-follow.invalid/target', 301)
        return Response.json(${JSON.stringify(redactedReady)})
      }
      if (request.method === 'POST' && url.pathname.endsWith('/analyse')) {
        console.log('fixture-redacted-analysis')
        if (env.FIXTURE_MODE === 'analysis-redirect') return Response.redirect('https://must-not-follow.invalid/target', 307)
        if (request.headers.get('content-type') !== 'application/json'
            || JSON.stringify(await request.json()) !== ${JSON.stringify(JSON.stringify(redactedInput))}) {
          return new Response(null, { status: 422 })
        }
        return Response.json(${JSON.stringify(redactedSuccess)}, { headers: { 'x-internal': 'discard' } })
      }
      return new Response(null, { status: 422 })
    }
    if (request.method !== 'GET' || url.pathname !== '/v1/system/restricted-workspace/capability'
        || url.search || request.headers.get('authorization') !== 'Bearer fixture-hive-bearer'
        || request.headers.get('accept') !== 'application/json' || request.headers.has('cookie')) {
      return new Response(null, { status: 422 })
    }
    if (env.FIXTURE_MODE === 'redirect') {
      return Response.redirect('https://must-not-follow.invalid/target', 302)
    }
    return Response.json({ ...${JSON.stringify(verifiedOff)}, ignoredFixture: true })
  },
}
`)
    await writeFile(join(dir, 'forbidden-outbound.mjs'), `
export default { async fetch() {
  console.error('fixture-redirect-or-fallback-target-reached')
  return new Response(null, { status: 500 })
} }
`)
    await writeFile(join(dir, 'fixture.capnp'), `
using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "gateway", worker = (
      modules = [(name = "gateway.mjs", esModule = embed "gateway.mjs")],
      compatibilityDate = "${compatibilityDate}", compatibilityFlags = ${flags}, globalOutbound = "forbidden-outbound",
      bindings = [
        (name = "HIVE_UI_SESSION_SECRET", text = "workerd-fixture-only-session-signing-key"),
        (name = "HIVE_ADMIN_TOKEN", text = "fixture-hive-bearer"),
        (name = "NORMAL_BINDING", service = "fixture-normal"),
        (name = "REDIRECT_BINDING", service = "fixture-redirect"),
        (name = "ANALYSIS_REDIRECT_BINDING", service = "fixture-analysis-redirect")
      ]
    )),
    ${['normal','redirect','analysis-redirect'].map(mode => `(name = "fixture-${mode}", worker = (
      modules = [(name = "outbound.mjs", esModule = embed "outbound.mjs")],
      compatibilityDate = "${compatibilityDate}", globalOutbound = "internet",
      bindings = [(name = "FIXTURE_MODE", text = "${mode}")]
    )),`).join('\n')}
    (name = "forbidden-outbound", worker = (
      modules = [(name = "forbidden-outbound.mjs", esModule = embed "forbidden-outbound.mjs")],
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
    const disabledIngress = await fetch(base + capability, { headers: { cookie, 'x-test-ingress': 'off' }, signal: AbortSignal.timeout(5000) })
    assert.deepEqual(await disabledIngress.json(), denied)
    const ready = await fetch(base + capability, { headers: { cookie }, signal: AbortSignal.timeout(5000) })
    assert.equal(ready.status, 200)
    assert.deepEqual(await ready.json(), verifiedOff)
    const redirect = await fetch(base + capability, { headers: { cookie, 'x-test-primary': 'redirect.stub.invalid' }, signal: AbortSignal.timeout(5000) })
    assert.equal(redirect.status, 200)
    assert.deepEqual(await redirect.json(), denied)
    assert.equal(redirect.headers.get('location'), null)
    assert.equal((await fetch(base + analysis + '/readiness')).status, 401)
    assert.deepEqual(await (await fetch(base + analysis + '/readiness', { headers: { cookie } })).json(), redactedDisabled)
    const redactedHeaders = { cookie, 'x-test-enable': '1', 'x-test-do-not-forward': 'synthetic' }
    const check = await fetch(base + analysis + '/readiness', { headers: redactedHeaders })
    assert.equal(check.status, 200)
    assert.deepEqual(await check.json(), redactedReady)
    const unverified = await fetch(base + analysis + '/readiness', {
      headers: { ...redactedHeaders, 'x-test-primary': 'redirect.stub.invalid' },
    })
    assert.equal(unverified.status, 200)
    assert.deepEqual(await unverified.json(), redactedOff)
    assert.equal(unverified.headers.get('location'), null)
    const analyse = (input, extraHeaders = {}) => fetch(base + analysis + '/analyse', {
      method: 'POST', headers: { ...redactedHeaders, origin: base, 'content-type': 'application/json', ...extraHeaders },
      body: JSON.stringify(input),
    })
    assert.equal((await analyse({ ...redactedInput, text: 'Bearer ' + 'a'.repeat(20) })).status, 400)
    const received = await analyse(redactedInput)
    assert.equal(received.status, 200)
    assert.deepEqual(await received.json(), redactedSuccess)
    assert.equal(received.headers.get('x-internal'), null)
    assert.match(received.headers.get('cache-control') ?? '', /no-store/)
    const deniedRedirect = await analyse(redactedInput, { 'x-test-primary': 'analysis-redirect.stub.invalid' })
    assert.equal(deniedRedirect.status, 503)
    assert.deepEqual(await deniedRedirect.json(), { schema: redactedSchema, ok: false, reason: 'processor_unavailable' })
    assert.equal(deniedRedirect.headers.get('location'), null)
    // Worker output travels on a separate pipe from the HTTP responses.
    for (let attempt = 0; attempt < 10 && (output.match(/fixture-redacted-analysis/g) ?? []).length < 2; attempt += 1) {
      await delay(25)
    }
    assert.equal((output.match(/fixture-redacted-readiness/g) ?? []).length, 4)
    assert.equal((output.match(/fixture-redacted-analysis/g) ?? []).length, 2)
    assert.doesNotMatch(output, /fixture-(?:redirect-or-fallback-target-reached|unexpected-redacted-request)/)
  } finally {
    if (processHandle?.pid && processHandle.exitCode === null && processHandle.signalCode === null) {
      const stopped = once(processHandle, 'exit')
      processHandle.kill()
      await stopped
    }
    await rm(dir, { recursive: true, force: true })
  }
})

// Reproduce the actual cross-Worker request construction and deserialize path:
// fetch_redirect_error must be present on BOTH old-date Workers. A redirect
// may not reach an alternate host, and explicit cancellation stays fail-closed.
test('Vault old-date named bindings support strict redirect rejection and explicit abort', {timeout:15_000}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hive-vault-compat-workerd-'))
  let child
  let output = ''
  try {
    const wrangler = await readFile(join(root, 'wrangler.toml'), 'utf8')
    const gatewayFlags = JSON.parse(/^compatibility_flags\s*=\s*(\[[^\n]*\])\s*$/m.exec(wrangler)[1])
    const gatewayDate = /^compatibility_date\s*=\s*"([\d-]+)"\s*$/m.exec(wrangler)[1]
    for (const file of [
      'workers/gateway/wrangler.vault-approval-signer.jsonc',
      'services/vault-owner-evidence/wrangler.entry-producer.jsonc',
      'services/vault-owner-evidence/wrangler.prerequisites.jsonc',
      'services/vault-owner-evidence/wrangler.delivery-access.jsonc',
      'services/vault-owner-evidence/wrangler.jsonc',
      'services/vault-owner-download/wrangler.jsonc',
    ]) {
      const source = await readFile(join(root, file), 'utf8')
      const flags = JSON.parse(/"compatibility_flags"\s*:\s*(\[[^\n]*\])/.exec(source)[1])
      assert.ok(flags.includes('fetch_redirect_error'), file)
    }
    const receiver = await readFile(join(root, 'services/vault-owner-evidence/wrangler.entry-producer.jsonc'), 'utf8')
    const receiverFlags = JSON.parse(/"compatibility_flags"\s*:\s*(\[[^\n]*\])/.exec(receiver)[1])
    const receiverDate = /"compatibility_date"\s*:\s*"([\d-]+)"/.exec(receiver)[1]
    await writeFile(join(dir,'caller.mjs'), `
      export default {async fetch(r,env) {
        const path=new URL(r.url).pathname
        const controller=new AbortController()
        const target=new Request('https://fixed.internal'+path,{method:'POST',redirect:'error',signal:controller.signal,body:'fixture'})
        if(path==='/abort')setTimeout(()=>controller.abort(),80)
        try {
          const response=await env.VAULT.fetch(target)
          if(response.status!==200)return new Response('blocked',{status:403})
          return new Response(await response.text(),{status:response.status})
        } catch {return new Response('blocked',{status:403})}
      }}
    `)
    await writeFile(join(dir,'receiver.mjs'), `
      import { WorkerEntrypoint } from 'cloudflare:workers'
      export class Fixture extends WorkerEntrypoint {
        async fetch(r) {
          const path=new URL(r.url).pathname
          if(path==='/redirect')return Response.redirect('https://must-not-follow.invalid/',307)
          if(path==='/abort')return new Promise(resolve=>{
            r.signal.addEventListener('abort',()=>resolve(new Response('aborted',{status:403})),{once:true})
            setTimeout(()=>resolve(new Response('missed',{status:500})),700)
          })
          return r.method==='POST'&&await r.text()==='fixture' ? new Response('strict'):new Response('invalid',{status:500})
        }
      }
      export default {fetch(){return new Response('denied',{status:403})}}
    `)
    await writeFile(join(dir,'fixture.capnp'),`
      using Workerd = import "/workerd/workerd.capnp";
      const config :Workerd.Config = (services=[
        (name="caller",worker=(modules=[(name="caller.mjs",esModule=embed "caller.mjs")],compatibilityDate="${gatewayDate}",compatibilityFlags=${JSON.stringify(gatewayFlags)},bindings=[(name="VAULT",service=(name="receiver",entrypoint="Fixture"))],globalOutbound="internet")),
        (name="receiver",worker=(modules=[(name="receiver.mjs",esModule=embed "receiver.mjs")],compatibilityDate="${receiverDate}",compatibilityFlags=${JSON.stringify(receiverFlags)},globalOutbound="internet")),
        (name="internet",network=(allow=[]))
      ],sockets=[(name="http",address="127.0.0.1:0",http=(),service="caller")]);
    `)
    const socket=createServer().listen(0,'127.0.0.1');await once(socket,'listening')
    const {port}=socket.address();await new Promise(resolve=>socket.close(resolve))
    child=spawn(process.env.WORKERD_BIN ?? 'workerd',['serve','-s',`http=127.0.0.1:${port}`,'fixture.capnp'],{cwd:dir})
    child.stderr.on('data',b=>output+=b);child.stdout.on('data',b=>output+=b)
    let response
    for(let i=0;i<80;i++){try{response=await fetch(`http://127.0.0.1:${port}/ok`);break}catch{}await delay(40)}
    assert.equal(response?.status,200,output);assert.equal(await response.text(),'strict')
    const redirect=await fetch(`http://127.0.0.1:${port}/redirect`,{redirect:'manual'})
    // RPC fetch does not follow the response redirect; the caller must still
    // reject any non-200 response. It cannot contact the alternate location.
    assert.equal(redirect.status,403,output)
    const aborted=await fetch(`http://127.0.0.1:${port}/abort`)
    assert.equal(aborted.status,403,output)
  } finally {
    if(child&&child.exitCode===null){const exited=once(child,'exit');child.kill();await exited}
    await rm(dir,{recursive:true,force:true})
  }
})
