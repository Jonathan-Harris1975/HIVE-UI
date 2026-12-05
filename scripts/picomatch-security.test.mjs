import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import picomatch from 'picomatch'

const vulnerablePatterns = new Map([
  ['+(*)', '^(?:\\+\\(\\*\\))$'],
  ['+(*a)', '^(?:\\+\\(\\*a\\))$'],
  ['+(a*)', '^(?:\\+\\(a\\*\\))$'],
  ['*(a*|b)', '^(?:\\*\\(a\\*\\|b\\))$'],
  ['+(ab|abab)', '^(?:\\+\\(ab\\|abab\\))$'],
])

test('vendored picomatch literalises CVE-2026-112366 patterns', () => {
  for (const [pattern, expectedSource] of vulnerablePatterns) {
    const source = picomatch.makeRe(pattern).source
    assert.equal(source, expectedSource, `${pattern} was not literalised`)
  }
})

test('vendored picomatch rejects crafted ReDoS inputs promptly', () => {
  const startedAt = performance.now()

  assert.equal(picomatch.isMatch(`${'a'.repeat(100)}!`, '+(*a)'), false)
  assert.equal(picomatch.isMatch(`${'ab'.repeat(100)}c`, '+(ab|abab)'), false)

  assert.ok(performance.now() - startedAt < 2000, 'crafted patterns exceeded 2000 ms')
})

test('ordinary extglobs retain their expected behaviour', () => {
  assert.equal(picomatch.isMatch('jsjsx', '+(js|jsx)'), true)
  assert.equal(picomatch.isMatch('foobar', '*(foo|bar)'), true)
})

test('unescaping handles repeated unmatched brackets promptly', () => {
  const input = `${'\\['.repeat(20_000)}/file*.js`
  const startedAt = performance.now()
  const result = picomatch.scan(input, { unescape: true })

  assert.equal(result.base, '['.repeat(20_000))
  assert.equal(result.glob, 'file*.js')
  assert.equal(picomatch.scan('foo\\[bar\\]/*.js', { unescape: true }).base, 'foo[bar]')
  assert.ok(performance.now() - startedAt < 1000, 'unescaping exceeded 1000 ms')
})

function runAdvisoryCheck(mode, npmMode = "omitted") {
  const preload = `
    globalThis.fetch = async (url, options) => {
      if (String(url).startsWith('https://registry.npmjs.org/')) {
        if (${JSON.stringify(npmMode)} === 'unavailable') throw new Error('npm registry unavailable')
        if (${JSON.stringify(npmMode)} === 'malformed') return Response.json({picomatch: {}})
        if (${JSON.stringify(npmMode)} === 'explicit-empty') return Response.json({picomatch: []})
        return Response.json({})
      }
      if (!String(url).startsWith('https://api.github.com/advisories?')) {
        throw new Error('Unexpected URL')
      }
      if (options.headers.authorization) {
        if (options.headers.authorization !== 'Bearer test-scoped-token') throw new Error('Unexpected token')
        return new Response(null, { status: 403 })
      }
      if (${JSON.stringify(mode)} === 'unavailable') return new Response(null, { status: 429 })
      const known = { ghsa_id: 'GHSA-FC5Q-39XC-VJPF', html_url: 'https://github.com/advisories/GHSA-FC5Q-39XC-VJPF', withdrawn_at: '2026-11-18T15:38:56Z' }
      const unknown = { ghsa_id: 'GHSA-AAAA-BBBB-CCCC', html_url: 'https://github.com/advisories/GHSA-AAAA-BBBB-CCCC' }
      if (${JSON.stringify(mode)} === 'malformed') return Response.json([{...unknown, withdrawn_at:true}])
      return Response.json(${JSON.stringify(mode)} === 'unknown' ? [known, unknown] : ${JSON.stringify(mode)} === 'empty' ? [] : [known])
    }
  `
  return spawnSync(process.execPath, [
    '--import', 'data:text/javascript,' + encodeURIComponent(preload),
    'scripts/verify-vendored-advisories.mjs',
  ], { encoding: 'utf8', timeout: 10000, env: { ...process.env, GITHUB_TOKEN: 'test-scoped-token' } })
}

test('advisory verification independently confirms empty or withdrawn GitHub results after an omitted npm result', () => {
  for (const mode of ['known', 'empty']) {
    const result = runAdvisoryCheck(mode)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /GitHub advisory fallback/)
    assert.match(result.stdout, /0 reviewed advisories/)
  }
})

test('advisory verification accepts explicit empty npm package evidence', () => {
  const result = runAdvisoryCheck('unavailable', 'explicit-empty')
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /npm registry/)
})

test('advisory verification fails closed on absent or malformed npm evidence and unavailable GitHub', () => {
  for (const npmMode of ['omitted', 'malformed', 'unavailable']) {
    const result = runAdvisoryCheck('unavailable', npmMode)
    assert.equal(result.status, 1, result.stderr)
    assert.doesNotMatch(result.stdout, /advisory check passed/)
  }
})

test('advisory verification rejects unknown active advisories and malformed withdrawal metadata', () => {
  for (const mode of ['unknown', 'malformed']) {
    const result = runAdvisoryCheck(mode)
    assert.equal(result.status, 1, result.stderr)
    assert.doesNotMatch(result.stdout, /advisory check passed/)
  }
})
