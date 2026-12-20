export const publicSearchProvider = 'Tavily'
export const webSearchPath = '/v1/chat/web-search'
export const webSearchMaxQuery = 160
export const webSearchMaxBody = 1024

export interface PublicSearchResult { title: string; url: string; snippet: string }

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

export function publicSearchQuery(query: unknown): string | null {
  if (typeof query !== 'string' || query !== query.trim() || query.normalize('NFKC') !== query
    || !/^[\p{L}\p{N} ,.'’?()-]+$/u.test(query)
    || !/\p{L}/u.test(query) || /\b(?:www\.|[\w-]+\.[\w-]+)|\b[A-Za-z0-9_-]{20,}\b|(?:[0-9][ .()-]*){7,}/i.test(query)
    || /\b(?:my|mine|our|ours|sensitive|confidential|internal|attached|attachment|uploads?|files?|passwords?|credentials?|bearer|api keys?|email addresses?)\b/i.test(query)) return null
  const length = [...query].length
  return length >= 2 && length <= webSearchMaxQuery ? query : null
}

export function publicSearchInput(input: unknown): string | null {
  const value = record(input)
  return value && Object.keys(value).length === 1 && Object.hasOwn(value, 'query') ? publicSearchQuery(value.query) : null
}

function publicSearchUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 1500 || [...raw].some(character => character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127)) return null
  try {
    const url = new URL(raw)
    const host = url.hostname.toLowerCase()
    if (url.protocol !== 'https:' || url.username || url.password || url.port
      || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)
      || /(?:^|\.)(?:localhost|local|localdomain|lan|home|internal|invalid|test|example|onion|arpa|nip\.io|sslip\.io|xip\.io|localtest\.me)$/.test(host)) return null
    const credentialName = /token|secret|signature|credential|api[-_]?key|password|authorization|bearer|session|jwt|pwd|pass/i
    for (const name of url.searchParams.keys()) {
      if (credentialName.test(name)) return null
    }
    const hash = url.hash.slice(1)
    if (hash) {
      for (const pair of hash.split('&')) {
        const key = pair.split('=', 1)[0]
        if (key && credentialName.test(key)) return null
      }
    }
    return url.href
  } catch {
    return null
  }
}

export function publicSearchResults(input: unknown): PublicSearchResult[] | null {
  const value = record(input)
  if (!value || value.provider !== publicSearchProvider || !Array.isArray(value.results)) return null
  const seen = new Set<string>()
  const results: PublicSearchResult[] = []
  for (const row of value.results.slice(0, 6)) {
    const r = record(row)
    if (!r) continue
    const url = publicSearchUrl(r.url)
    if (!url || seen.has(url) || typeof r.title !== 'string' || typeof r.snippet !== 'string') continue
    const title = r.title.trim().slice(0, 220)
    if (!title) continue
    seen.add(url)
    results.push({ title, url, snippet: r.snippet.trim().slice(0, 600) })
  }
  return results
}

export function publicSearchAvailable(value: unknown): boolean {
  return record(value)?.available === true
}
