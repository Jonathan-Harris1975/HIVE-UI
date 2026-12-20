/**
 * Candidate policy for the first manual private-browser target. Not loaded into
 * the deployed Worker or a provider session. The future broker must classify
 * each frame/network request itself, never trust types provided by the UI.
 * Browserbase's top-frame allowlist alone does not enforce this policy.
 */

export const gitHubBrowserEntry = 'https://github.com/login'
const GH = 'https://github.com'
const ASSETS = 'https://github.githubassets.com'
const HIVE = '/Jonathan-Harris1975/HIVE'
const HIVE_UI = '/Jonathan-Harris1975/HIVE-UI'
const AUTH_PATHS = new Set(['/login', '/sessions/two-factor'])
const AUTH_POST_PATHS = new Set(['/session', '/sessions/two-factor'])
const ASSET_PATH = /^\/assets\/[A-Za-z0-9_.-]{1,240}\.(?:css|js|svg|woff2|png|webp)$/

type Phase = 'manual-auth' | 'repository-view'
type NetworkUse = 'document' | 'asset'
type RequestCheck = { readonly url: string; readonly method: string; readonly kind: NetworkUse; readonly phase: Phase }

function viewPath(path: string): boolean {
  if (path === '/') return true // GitHub's own post-auth landing page
  return [HIVE, HIVE_UI].some(repo =>
    path === repo || path === repo + '/pulls'
    || path.startsWith(repo + '/pull/') && /^[1-9]\d{0,8}$/.test(path.slice(repo.length + 6)))
}

function parseCanonicalUrl(raw: string): URL | null {
  // Test before parsing: browsers normalise dot segments, escaped host names
  // and some ambiguous slash forms before exposing the URL object.
  if (raw.length > 512 || !/^https:\/\/[A-Za-z0-9.-]+\//.test(raw)
    || /[\\#\p{Cc}\p{Z}]/u.test(raw)) return null
  const bare = raw.split('?', 1)[0] ?? ''
  if (bare.includes('%') || bare.includes('/./') || bare.includes('/../') || /\/\.{1,2}$/.test(bare)) return null
  try {
    const parsed = new URL(raw)
    if (parsed.href !== raw || parsed.username || parsed.password || parsed.port || parsed.hash) return null
    return parsed
  } catch {
    return null
  }
}

export function githubBrowserRequestAllowed(input: RequestCheck): boolean {
  if (input.phase !== 'manual-auth' && input.phase !== 'repository-view') return false
  const parsed = parseCanonicalUrl(input.url)
  if (!parsed) return false
  if (input.kind === 'asset') {
    return parsed.origin === ASSETS && input.method === 'GET' && !parsed.search
      && ASSET_PATH.test(parsed.pathname)
  }
  if (input.kind !== 'document' || parsed.origin !== GH) return false
  if (input.phase === 'repository-view' || viewPath(parsed.pathname)) {
    return !parsed.search && input.method === 'GET' && viewPath(parsed.pathname)
  }
  if (input.method === 'POST') return !parsed.search && AUTH_POST_PATHS.has(parsed.pathname)
  if (input.method !== 'GET' || !AUTH_PATHS.has(parsed.pathname)) return false
  if (!parsed.search) return true
  if (parsed.pathname !== '/login') return false
  const keys = [...parsed.searchParams.keys()]
  const to = parsed.searchParams.get('return_to')
  return keys.length === 1 && keys[0] === 'return_to' && to !== null && viewPath(to)
    && (parsed.search === '?return_to=' + encodeURIComponent(to) || parsed.search === '?return_to=' + to)
}
