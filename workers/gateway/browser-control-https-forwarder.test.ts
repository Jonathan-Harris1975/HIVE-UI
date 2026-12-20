import { describe, expect, it, vi } from 'vitest'
import { forwardBrowserHttps } from './browser-control-https-forwarder'

const origin = 'https://browser-test.example'
const targets = [{ origin, requestAllowed: (method: string, url: string) =>
  (method === 'GET' && url === origin + '/home') ||
  (method === 'POST' && url === origin + '/session') }]

describe('isolated browser HTTPS forwarding', () => {
  it('denies unknown origins, unsupported methods/paths, upgrades and missing policy before any network call', async () => {
    const fetcher = vi.fn(async () => new Response('unexpected'))
    for (const req of [
      new Request('http://browser-test.example/home'),
      new Request('https://browser-test.example.bad.test/home'),
      new Request(origin + '/other'),
      new Request(origin + '/home', { method: 'POST' }),
      new Request(origin + '/home', { headers: { upgrade: 'websocket' } }),
    ]) expect((await forwardBrowserHttps(req, targets, fetcher)).status).toBe(403)
    expect((await forwardBrowserHttps(new Request(origin + '/home'), [], fetcher)).status).toBe(403)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('forwards the authorised form without the HIVE or edge secrets and without auto-redirect', async () => {
    const fetcher = vi.fn(async (request: Request) => {
      expect(request.headers.get('cookie')).toBe('site_cookie=fake')
      expect(request.headers.get('x-hive-browser-lease')).toBeNull()
      expect(request.headers.get('cf-access-client-secret')).toBeNull()
      expect(request.headers.get('authorization')).toBeNull()
      expect(request.headers.get('x-drop')).toBeNull()
      expect(request.redirect).toBe('manual')
      expect(request.cache).toBe('no-store')
      expect(await request.text()).toBe('test=synthetic')
      return new Response(null, { status: 303, headers: { location: '/home' } })
    })
    const request = new Request(origin + '/session', {
      method: 'POST', body: 'test=synthetic', headers: {
        cookie: 'site_cookie=fake',
        'x-hive-browser-lease': 'fake-lease',
        'cf-access-client-secret': 'fake-binding',
        authorization: 'fake-auth',
        connection: 'x-drop',
        'x-drop': 'fake-extra',
      },
    })
    expect((await forwardBrowserHttps(request, targets, fetcher)).status).toBe(303)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('blocks a login body replay even when the other origin is approved for other requests', async () => {
    const other = 'https://second-test.example'
    const fetcher = vi.fn(async () => new Response(null, { status: 307, headers: { location: other + '/session' } }))
    const otherTarget = { origin: other, requestAllowed: () => true }
    const request = new Request(origin + '/session', { method: 'POST', body: 'test=synthetic' })
    expect((await forwardBrowserHttps(request, [...targets, otherTarget], fetcher)).status).toBe(403)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('blocks unapproved redirects and never returns exception contents', async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/path?private=fake' } }))
    expect((await forwardBrowserHttps(new Request(origin + '/home'), targets, fetcher)).status).toBe(403)
    const error = await forwardBrowserHttps(new Request(origin + '/home'), targets, async () => { throw Error('synthetic sensitive error') })
    expect(error.status).toBe(502)
    expect(await error.text()).toBe('')
  })
})
