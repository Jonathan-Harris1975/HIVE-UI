const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const encoded = new TextEncoder()
const MAX = 24_576
export function out(status, data) {
  const body = encoded.encode(JSON.stringify(data))
  return new Response(body, { status, headers: { 'content-type':'application/json','cache-control':'no-store',
    'content-length':String(body.byteLength),'x-content-type-options':'nosniff' } })
}
export const deny = () => out(403, { status: 'denied' })
export function route(request, host, paths) {
  const u = new URL(request.url)
  if (u.origin !== host || u.search || u.hash || request.method !== 'POST' ||
    request.headers.has('cookie') || request.headers.has('origin') ||
    request.headers.has('content-encoding') || request.headers.has('transfer-encoding') ||
    !paths.includes(u.pathname)) throw Error('denied')
  return u.pathname
}
export async function json(request, max = MAX) {
  if (!/^application\/json(?:; charset=utf-8)?$/i.test(request.headers.get('content-type') ?? '')) throw Error('denied')
  const reader = request.body?.getReader()
  if (!reader) throw Error('denied')
  const data = new Uint8Array(max)
  let size = 0, complete = false, timer
  try {
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('denied')), 3500) })
    for (;;) {
      const { value,done } = await Promise.race([reader.read(), timeout])
      if (done) break
      if (size + value.byteLength > max) throw Error('denied')
      data.set(value,size)
      size += value.byteLength
    }
    complete = true
  } finally {
    clearTimeout(timer)
    if (!complete) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  const raw = text.decode(data.subarray(0, size))
  const payload = JSON.parse(raw)
  if (!payload || Object.getPrototypeOf(payload) !== Object.prototype || JSON.stringify(payload) !== raw) throw Error('denied')
  return payload
}
export function atomic(storage) {
  return { atomic(fn) { return storage.transaction(async (tx) => {
    const selected = await fn(await tx.get('single'))
    if (selected.next === undefined) await tx.delete('single')
    else await tx.put('single',selected.next)
    return selected.result
  }) } }
}
export function b64urlDecode(s) {
  if (typeof s !== 'string' || !/^[\w-]{43}$/.test(s)) throw Error('denied')
  const binary = atob(s.replaceAll('-','+').replaceAll('_','/'))
  if (btoa(binary).replaceAll('=','').replaceAll('+','-').replaceAll('/','_') !== s || binary.length !== 32) throw Error('denied')
  return Uint8Array.from(binary,c=>c.charCodeAt(0))
}
