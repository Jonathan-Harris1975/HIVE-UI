// npm's bulk advisory endpoint can omit a package key even while a reviewed
// GHSA is known to affect its upstream version. Cross-check GitHub advisories rather
// than interpreting missing data as an empty (clean) advisory list.
const packageName = 'picomatch'
const upstreamVersion = '4.0.7'
// GHSA-FC5Q-39XC-VJPF was withdrawn on 2026-11-18 as not a security issue.
const reviewedAdvisories = new Set()
const bulkEndpoint = 'https://registry.npmjs.org/-/npm/v1/security/advisories/bulk'
const githubEndpoint = `https://api.github.com/advisories?ecosystem=npm&affects=${encodeURIComponent(packageName + '@' + upstreamVersion)}&per_page=100`

async function query(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error(`Vendored advisory query failed closed with HTTP ${response.status}`)
  const payload = await response.json()
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Vendored advisory query returned an unexpected response')
  }
  return payload
}

function ghsaIds(value) {
  return [value?.id, value?.url, ...(Array.isArray(value?.aliases) ? value.aliases : [])]
    .flatMap((field) => String(field || '').match(/GHSA-[a-z0-9-]+/gi) || [])
    .map((id) => id.toUpperCase())
}

let advisories
let source = 'npm registry'
try {
  const payload = await query(bulkEndpoint, { [packageName]: [upstreamVersion] })
  const rows = payload[packageName]
  // An omitted package key is ambiguous. Require independent exact-version
  // GitHub evidence instead of assuming a missing or malformed response is clean.
  if (!Array.isArray(rows)) throw new Error('npm bulk advisory response did not contain a valid package result array')
  advisories = rows
} catch (registryError) {
  // GitHub's public advisory database supports the exact npm package@version
  // affects filter. Empty is valid for this filter; malformed or truncated is not.
  const fetchAdvisories = (token) => fetch(githubEndpoint, {
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': 'hive-ui-vendored-audit',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(30_000),
  })
  let response
  try {
    const token = process.env.GITHUB_TOKEN
    response = await fetchAdvisories(token)
    // The public endpoint may reject a repository-scoped token. Try exactly
    // once without it, but never treat local patch metadata as external evidence.
    if (token && response.status === 403) {
      response = await fetchAdvisories(null)
    }
  } catch (cause) {
    throw new Error('Both npm and GitHub advisory verification failed', { cause: new AggregateError([registryError, cause]) })
  }
  if (!response.ok) throw new Error(`GitHub advisory verification failed closed with HTTP ${response.status}`)
  const payload = await response.json()
  if (!Array.isArray(payload) || payload.length > 100) {
    throw new Error('GitHub advisory query did not return a complete affected-package advisory list')
  }
  function isMalformedAdvisory(item) {
    const id = item?.ghsa_id ?? ''
    if (!/^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/i.test(id)) return true
    const withdrawn = item.withdrawn_at
    if (withdrawn != null && (typeof withdrawn !== 'string' || !Number.isFinite(Date.parse(withdrawn)))) return true
    return false
  }
  if (payload.some(isMalformedAdvisory)) {
    throw new Error('GitHub advisory query returned malformed advisory records')
  }
  // Ignore valid withdrawal metadata only after validating every row.
  const activeAdvisories = payload.filter((item) => item.withdrawn_at == null)
  advisories = activeAdvisories.map((item) => ({
    id: item.ghsa_id, url: item.html_url, title: item.summary,
  }))
  source = 'GitHub advisory fallback'
}

// No reviewed advisories are currently required (the only known one was withdrawn).
// Flag any active advisories that are not in the reviewed set.
const unknown = advisories.filter((advisory) => {
  const ids = ghsaIds(advisory)
  return ids.length === 0 || ids.some((id) => !reviewedAdvisories.has(id))
})
if (unknown.length > 0) {
  const details = unknown.map((item) => `${item.url ?? item.id}: ${item.title ?? item.summary ?? 'unreviewed vulnerability'}`).join('\n')
  throw new Error(`Unreviewed advisories affect vendored ${packageName}@${upstreamVersion}:\n${details}`)
}
console.log(`Vendored ${packageName}@${upstreamVersion} advisory check passed (${advisories.length} reviewed advisories via ${source}).`)
