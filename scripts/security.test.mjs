import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  clearSessionCookie,
  createCommsHandoffToken,
  createSessionToken,
  parseIdleTimeout,
  parseSessionTtl,
  resolveCommsHandoffSecret,
  resolveSessionSigningSecret,
  secureStringEqual,
  sessionCookie,
  verifyCommsHandoffToken,
  verifySessionToken,
} from '../.security-test/security.js'

import {
  backendTimeoutMs,
  configuredBackends,
  isRetryableUpstreamStatus,
  isTimeoutError,
  validateBackendBaseUrl,
} from '../.security-test/upstream.js'

test('access-key comparison accepts exact values and rejects different values', async () => {
  assert.equal(await secureStringEqual('correct horse battery staple', 'correct horse battery staple'), true)
  assert.equal(await secureStringEqual('correct horse battery staple', 'correct horse battery stapler'), false)
  assert.equal(await secureStringEqual('', 'x'), false)
})

test('session signing requires an independent configured secret', async () => {
  assert.equal(await resolveSessionSigningSecret(undefined), '')
  assert.equal(await resolveSessionSigningSecret(''), '')
  assert.equal(await resolveSessionSigningSecret(' dedicated-session-secret '), 'dedicated-session-secret')
})

test('communications handoff requires an independent configured secret', async () => {
  assert.equal(await resolveCommsHandoffSecret(undefined), '')
  assert.equal(await resolveCommsHandoffSecret(''), '')
  assert.equal(await resolveCommsHandoffSecret(' dedicated-comms-secret '), 'dedicated-comms-secret')
})

test('signed sessions verify, expire and reject tampering', async () => {
  const secret = 'test-only-secret-with-enough-entropy'
  const { token, payload } = await createSessionToken(secret, 3600, 1800, true, true, 1_700_000_000)

  const verified = await verifySessionToken(token, secret, 1_700_000_100)
  assert.equal(verified?.sid, payload.sid)
  assert.equal(verified?.hive_owner, true)
  assert.equal(verified?.aims_owner, true)
  assert.equal(await verifySessionToken(token, secret, 1_700_001_801), null)
  assert.equal((await verifySessionToken(token, secret, 1_700_001_801, true))?.sid, payload.sid)
  assert.equal(await verifySessionToken(token, secret, 1_700_003_601, true), null)
  assert.equal(await verifySessionToken(`${token.slice(0, -1)}x`, secret, 1_700_000_100), null)
  assert.equal(await verifySessionToken(token, `${secret}-wrong`, 1_700_000_100), null)
})

test('idle timeout is clamped independently from the absolute session TTL', () => {
  assert.equal(parseIdleTimeout(undefined), 1_800)
  assert.equal(parseIdleTimeout('10'), 300)
  assert.equal(parseIdleTimeout('999999'), 7_200)
  assert.equal(parseIdleTimeout('not-a-number'), 1_800)
})

test('session TTL is clamped to the supported production range', () => {
  assert.equal(parseSessionTtl(undefined), 43_200)
  assert.equal(parseSessionTtl('10'), 900)
  assert.equal(parseSessionTtl('999999'), 86_400)
  assert.equal(parseSessionTtl('not-a-number'), 43_200)
})

test('session cookies use hardened host-only attributes', () => {
  const cookie = sessionCookie('signed-token', 3600)
  for (const required of ['__Host-hive_session=', 'Path=/', 'HttpOnly', 'Secure', 'SameSite=Strict', 'Max-Age=3600']) {
    assert.match(cookie, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  }
  assert.match(clearSessionCookie(), /Max-Age=0/)
})


test('communications handoff token is short-lived, verifiable and contains no HIVE access key', async () => {
  const secret = 'shared-comms-handoff-secret'
  const token = await createCommsHandoffToken(secret, 'hive-owner', 'admin', 300, 1_700_000_000)
  assert.match(token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
  assert.equal(token.includes('shared-comms-handoff-secret'), false)
  const payload = JSON.parse(Buffer.from(token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'))
  assert.equal(payload.aud, 'aims-comms')
  assert.equal(payload.actor, 'hive-owner')
  assert.equal(payload.role, 'admin')
  assert.equal(payload.exp - payload.iat, 300)
  assert.equal((await verifyCommsHandoffToken(token, secret, 1_700_000_100))?.actor, 'hive-owner')
  assert.equal(await verifyCommsHandoffToken(token, secret, 1_700_000_301), null)
  assert.equal(await verifyCommsHandoffToken(`${token}x`, secret, 1_700_000_100), null)
})


test('backend origins are HTTPS-only, deduplicated and never proxy back to the UI origin', () => {
  assert.equal(validateBackendBaseUrl('http://backend.example'), null)
  assert.equal(validateBackendBaseUrl('https://user:pass@backend.example'), null)
  assert.equal(validateBackendBaseUrl('https://backend.example/api'), null)

  const backends = configuredBackends(
    'https://primary.example',
    'https://fallback.example, https://primary.example, https://ui.example',
    'https://ui.example',
  )
  assert.deepEqual(backends.map((value) => value.origin), [
    'https://primary.example',
    'https://fallback.example',
  ])
})

test('backend timeout is bounded and only transient gateway statuses are retryable', () => {
  assert.equal(backendTimeoutMs(undefined), 10_000)
  assert.equal(backendTimeoutMs('50'), 1_000)
  assert.equal(backendTimeoutMs('5000'), 5_000)
  assert.equal(backendTimeoutMs('999999'), 30_000)
  assert.equal(isRetryableUpstreamStatus(502), true)
  assert.equal(isRetryableUpstreamStatus(503), true)
  assert.equal(isRetryableUpstreamStatus(504), true)
  assert.equal(isRetryableUpstreamStatus(500), false)
  assert.equal(isRetryableUpstreamStatus(401), false)
  assert.equal(isTimeoutError(new DOMException('deadline', 'TimeoutError')), true)
  assert.equal(isTimeoutError(new Error('deadline')), false)
})

test('R2 persistence trims only outer endpoint whitespace and rejects invalid endpoints before invoking AWS', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hive-ui-r2-test-'))
  try {
    const evidence = join(root, 'evidence')
    const calls = join(root, 'aws-calls')
    const endpoint = 'https://fixture.r2.cloudflarestorage.com'
    await mkdir(evidence)
    await writeFile(join(evidence, 'evidence.json'), '{}')
    await writeFile(join(root, 'aws'), [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      '[[ "$AWS_ACCESS_KEY_ID" == " fake-access " ]]',
      '[[ "$AWS_SECRET_ACCESS_KEY" == $\'fake-secret\\r\\n\' ]]',
      'seen=false',
      'while (($#)); do',
      '  if [[ "$1" == "--endpoint-url" ]]; then',
      '    [[ "$2" == "$EXPECTED_ENDPOINT" ]]',
      '    seen=true',
      '    break',
      '  fi',
      '  shift',
      'done',
      '[[ "$seen" == true ]]',
      'printf "%s\\n" "$EXPECTED_ENDPOINT" >>"$AWS_CALLS"',
    ].join('\n'), { mode: 0o700 })
    const script = fileURLToPath(new URL('../.github/scripts/persist_r2_evidence.sh', import.meta.url))
    const run = (value) => spawnSync('bash', [script, 'council', 'a'.repeat(40), evidence], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${root}:${process.env.PATH}`,
        GITHUB_REPOSITORY: 'fixture/hive-ui',
        GITHUB_RUN_ID: '12',
        GITHUB_RUN_ATTEMPT: '1',
        R2_BUCKET: 'hive-repositories',
        R2_ENDPOINT_URL: value,
        R2_ACCESS_KEY_ID: ' fake-access ',
        R2_SECRET_ACCESS_KEY: 'fake-secret\r\n',
        EXPECTED_ENDPOINT: endpoint,
        AWS_CALLS: calls,
      },
    })
    const good = run(` \t${endpoint}\r\n \t`)
    assert.equal(good.status, 0, good.stderr)
    assert.match(good.stdout, /persisted and verified.*1 files/)
    const originalCalls = await readFile(calls, 'utf8')
    assert.equal(originalCalls, `${endpoint}\n${endpoint}\n`)
    for (const invalid of [' \r\n\t', 'https://fixture. r2.invalid', 'https://fixture.\nr2.invalid', 'https://fixture.invalid\u007f']) {
      const bad = run(invalid)
      assert.equal(bad.status, 1, bad.stderr)
      assert.match(bad.stdout, /R2 endpoint is empty or contains whitespace or control characters/)
      assert.doesNotMatch(bad.stdout + bad.stderr, /fixture\.invalid|r2\.invalid|fake-secret/)
      assert.equal(await readFile(calls, 'utf8'), originalCalls)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
