import { describe, expect, it, vi } from 'vitest'
import type { SessionPayload } from './security'
import { privateBrowserGateway, privateBrowserRoot, releasePrivateBrowser } from './private-browser-gateway'

const origin = 'https://hive.jonathan-harris.online'
const secret = 'test-session-signing-secret-at-least-24'
const owner: SessionPayload = {
  v: 1, iat: 50, exp: 500, idle_exp: 300, sid: 'only_test_session_handle_A',
  hive_owner: true, aims_owner: false, browser_fixture_operator: true,
}
function request(op: string, body?: unknown, headers?: HeadersInit) {
  const h = new Headers({ cookie: 'session=do-not-forward', authorization: 'Bearer do-not-forward', 'sec-fetch-site': 'same-origin' })
  if (body !== undefined) {
    h.set('content-type','application/json')
    h.set('origin',origin)
  }
  for (const [key, value] of new Headers(headers)) h.set(key,value)
  return new Request(origin + privateBrowserRoot + '/' + op, {
    method: body === undefined ? 'GET' : 'POST', headers: h, body: body === undefined ? undefined : JSON.stringify(body),
  })
}
function setup(response: (req: Request) => Response = () => new Response(null, { status: 204 })) {
  const fetch = vi.fn(async (req: Request) => response(req))
  return { env: { HIVE_PRIVATE_BROWSER_ENABLED: 'true', HIVE_PRIVATE_BROWSER_BROKER: { fetch } }, fetch }
}

describe('private browser HIVE owner gateway', () => {
  it('denies unauthenticated and non-owner sessions before reaching the private service', async () => {
    const { env, fetch } = setup()
    expect((await privateBrowserGateway(request('open',{}),env,null,secret)).status).toBe(401)
    expect((await privateBrowserGateway(request('open',{}),env,{ ...owner, hive_owner: false },secret)).status).toBe(403)
    expect((await privateBrowserGateway(request('open',{}),env,{ ...owner, browser_fixture_operator: undefined },secret)).status).toBe(403)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('supports the signed HIVE login on an explicitly single-owner installation only', async () => {
    const { env, fetch } = setup()
    const accessKeySession = { ...owner, hive_owner: false }
    expect((await privateBrowserGateway(request('status'),env,accessKeySession,secret)).status).toBe(403)
    const singleOwner = { ...env, HIVE_PRIVATE_BROWSER_SINGLE_OWNER_ACCESS_KEY: 'true' }
    expect((await privateBrowserGateway(request('status'),singleOwner,accessKeySession,secret)).status).toBe(200)
    expect((await privateBrowserGateway(request('status'),singleOwner,{ ...accessKeySession, browser_fixture_operator: undefined },secret)).status).toBe(403)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0][0].headers.get('cookie')).toBeNull()
  })

  it('never admits cross-origin, encoded, query-bearing or top-level frame requests', async () => {
    const { env, fetch } = setup()
    expect((await privateBrowserGateway(request('open',{}, { origin:'https://foreign.example' }),env,owner,secret)).status).toBe(403)
    expect((await privateBrowserGateway(request('frame',undefined,{ 'sec-fetch-mode':'navigate' }),env,owner,secret)).status).toBe(403)
    expect((await privateBrowserGateway(request('%6fpen',{}),env,owner,secret)).status).toBe(404)
    expect((await privateBrowserGateway(request('status?target=foo'),env,owner,secret)).status).toBe(404)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('is off without an exact flag and binding, without exposing a setup or viewer URL', async () => {
    const { fetch, env } = setup()
    const res = await privateBrowserGateway(request('status'), { ...env, HIVE_PRIVATE_BROWSER_ENABLED: 'false' }, owner, secret)
    expect(await res.json()).toEqual({ available: false })
    expect((await privateBrowserGateway(request('open',{}), {}, owner, secret)).status).toBe(503)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('forwards only a derived session handle and bounded canonical input', async () => {
    const { env, fetch } = setup()
    const input = { kind: 'text', text:'DUMMY-642' }
    expect((await privateBrowserGateway(request('input',input),env,owner,secret)).status).toBe(200)
    await privateBrowserGateway(request('open',{}),env,{ ...owner, idle_exp: 400 },secret)
    await privateBrowserGateway(request('open',{}),env,{ ...owner, sid: 'only_test_session_handle_B' },secret)
    const [one,two,three] = fetch.mock.calls.map(args => args[0])
    expect(one.url).toBe('https://browser-workspace.internal/input')
    expect(one.headers.get('cookie')).toBeNull()
    expect(one.headers.get('authorization')).toBeNull()
    const handle = one.headers.get('x-hive-workspace-owner')
    expect(handle).toMatch(/^[a-f0-9]{64}$/)
    expect(handle).not.toContain(owner.sid)
    expect(two.headers.get('x-hive-workspace-owner')).toBe(handle)
    expect(three.headers.get('x-hive-workspace-owner')).not.toBe(handle)
    expect(one.headers.get('x-hive-workspace-expires')).toBe('300')
    expect(await one.json()).toEqual(input)
  })

  it('navigates only to a canonical HTTPS GitHub URL without credentials', async () => {
    const { env, fetch } = setup()
    for (const url of [
      'http://github.com/', 'https://example.org/', 'https://github.com.example.org/',
      'https://user:password@github.com/', 'https://github.com:444/', 'javascript:alert(1)',
      'https://127.0.0.1/', 'https://github.com\\@example.org/', 
    ]) expect((await privateBrowserGateway(request('navigate',{ url }),env,owner,secret)).status).toBe(400)
    expect(fetch).not.toHaveBeenCalled()
    expect((await privateBrowserGateway(request('navigate',{ url: 'https://GitHub.com:443/topics' }),env,owner,secret)).status).toBe(200)
    expect(fetch.mock.calls[0][0].url).toBe('https://browser-workspace.internal/navigate')
    expect(await fetch.mock.calls[0][0].json()).toEqual({ url: 'https://github.com/topics' })
  })

  it('admits approved public HTTPS only when the broad-mode gate is enabled', async () => {
    const { env, fetch } = setup(() => new Response(null,{status:204,headers:{'x-hive-browser-scope':'public-https'}}))
    const scoped = { ...env, HIVE_PRIVATE_BROWSER_PUBLIC_HTTPS: 'true' }
    const current = await privateBrowserGateway(request('status'),env,owner,secret)
    expect(await current.json()).toEqual({ available:true, public_https:false })
    expect(await (await privateBrowserGateway(request('status'),scoped,owner,secret)).json()).toEqual({ available:true, public_https:true })
    const first = 'https://www.cloudflare.com/robots.txt'
    expect((await privateBrowserGateway(request('navigate',{ url:first }),scoped,owner,secret)).status).toBe(200)
    expect(await fetch.mock.calls.at(-1)?.[0].json()).toEqual({url:first})
    for (const wrong of [
      'http://example.org/', 'https://localhost/', 'https://gateway.internal/', 'https://127.0.0.1/',
      'https://169.254.169.254/', 'https://[::1]/', 'https://example.org:444/', 'https://u:p@example.org/',
    ]) {
      expect((await privateBrowserGateway(request('navigate',{ url:wrong }),scoped,owner,secret)).status).toBe(400)
    }
    expect(fetch.mock.calls).toHaveLength(3)
  })

  it('reports only allowlisted relay failure classes to the authenticated owner', async () => {
    const input = request('navigate',{url:'https://example.org/'})
    const {env,fetch} = setup(() => new Response(null,{status:502,headers:{
      'x-hive-browser-relay-failure':'relay-http-404','x-secret':'not-for-user',
    }}))
    const scoped = {...env,HIVE_PRIVATE_BROWSER_PUBLIC_HTTPS:'true'}
    expect((await privateBrowserGateway(input,scoped,null,secret)).status).toBe(401)
    expect(fetch).not.toHaveBeenCalled()
    const reply=await privateBrowserGateway(request('navigate',{url:'https://example.org/'}),scoped,owner,secret)
    expect(reply.status).toBe(503)
    expect(await reply.json()).toEqual({ok:false,code:'browser_workspace_relay_expired'})
    expect(reply.headers.get('x-secret')).toBeNull()
    const untrusted=setup(()=>new Response(null,{status:502,headers:{'x-hive-browser-relay-failure':'untrusted data'}}))
    const fallback=await privateBrowserGateway(request('navigate',{url:'https://example.org/'}),
      {...untrusted.env,HIVE_PRIVATE_BROWSER_PUBLIC_HTTPS:'true'},owner,secret)
    expect(await fallback.json()).toEqual({ok:false,code:'browser_workspace_unavailable'})
  })

  it('denies invalid controls, arbitrary destinations and oversized bodies', async () => {
    const { env, fetch } = setup()
    for (const [op, payload] of [
      ['open', { url:'https://example.org' }], ['input', { kind:'javascript',script:'dummy' }],
      ['input', { kind:'click',x:1024,y:0 }], ['input', { kind:'key',key:'Control+L' }],
      ['input', { kind:'text',text:'x'.repeat(1025) }], ['input', { kind:'text',text:'bad\n' }],
    ] as const) expect((await privateBrowserGateway(request(op,payload),env,owner,secret)).status).toBe(400)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('advertises dynamic viewport only from a supporting private runtime and bounds dimensions', async () => {
    const { env, fetch } = setup(() => new Response(null,{status:204,headers:{
      'x-hive-browser-scope':'public-https','x-hive-browser-viewport':'dynamic-v1',
    }}))
    const scoped = { ...env, HIVE_PRIVATE_BROWSER_PUBLIC_HTTPS: 'true' }
    const status = await privateBrowserGateway(request('status'),scoped,owner,secret)
    expect(await status.json()).toEqual({ available:true, public_https:true, dynamic_viewport:true })
    expect((await privateBrowserGateway(request('resize',{width:320,height:520}),scoped,owner,secret)).status).toBe(200)
    expect(await fetch.mock.calls.at(-1)?.[0].json()).toEqual({width:320,height:520})
    for (const v of [{width:279,height:520},{width:1025,height:700},{width:320,height:769},
      {width:360,height:219},{width:'360',height:520},{width:365.5,height:520},{width:300,height:520,url:'https://example.org'}]) {
      expect((await privateBrowserGateway(request('resize',v),scoped,owner,secret)).status).toBe(400)
    }
    expect((await privateBrowserGateway(request('resize',{width:320,height:520}),env,owner,secret)).status).toBe(400)
    const before = fetch.mock.calls.length
    const foreign = request('resize',{width:320,height:520},{origin:'https://external.example'})
    expect((await privateBrowserGateway(foreign,scoped,owner,secret)).status).toBe(403)
    expect(fetch.mock.calls).toHaveLength(before)
  })

  it('returns only short reviewed text through the existing owner gate', async () => {
    const { env, fetch } = setup(() => Response.json({ text:'Example Domain' }))
    const scoped = { ...env, HIVE_PRIVATE_BROWSER_PUBLIC_HTTPS:'true' }
    expect((await privateBrowserGateway(request('excerpt',{x:100,y:200}),scoped,null,secret)).status).toBe(401)
    expect((await privateBrowserGateway(request('excerpt',{x:100,y:200}),env,owner,secret)).status).toBe(400)
    expect((await privateBrowserGateway(request('excerpt',{x:1024,y:200}),scoped,owner,secret)).status).toBe(400)
    expect((await privateBrowserGateway(request('excerpt',{x:100,y:200,url:'https://example.org'}),scoped,owner,secret)).status).toBe(400)
    expect(fetch).toHaveBeenCalledTimes(0)
    const reply=await privateBrowserGateway(request('excerpt',{x:100,y:200}),scoped,owner,secret)
    expect(reply.status).toBe(200)
    expect(await reply.json()).toEqual({ text:'Example Domain' })
    expect(reply.headers.get('cache-control')).toContain('no-store')
    const flagged=setup(()=>Response.json({text:'password: fake-secret-value'}))
    const unsafe=await privateBrowserGateway(request('excerpt',{x:100,y:200}),
      {...flagged.env,HIVE_PRIVATE_BROWSER_PUBLIC_HTTPS:'true'},owner,secret)
    expect(unsafe.status).toBe(400)
  })

  it('requires a scoped owner and bounded, non-sensitive text for approved field actions', async () => {
    const ticket='c'.repeat(48)
    const {env,fetch}=setup(req=>new URL(req.url).pathname.endsWith('draft-field')
      ? Response.json({origin:'https://example.org',label:'Feedback',ticket}) : new Response(null,{status:204}))
    const scoped={...env,HIVE_PRIVATE_BROWSER_PUBLIC_HTTPS:'true'}
    expect((await privateBrowserGateway(request('draft-field',{}),scoped,null,secret)).status).toBe(401)
    expect((await privateBrowserGateway(request('draft-field',{}),env,owner,secret)).status).toBe(400)
    expect((await privateBrowserGateway(request('draft-fill',{ticket,text:'password: test-secret'}),scoped,owner,secret)).status).toBe(400)
    expect((await privateBrowserGateway(request('draft-fill',{ticket:'bogus',text:'A public draft'}),scoped,owner,secret)).status).toBe(400)
    expect((await privateBrowserGateway(request('draft-fill',{ticket,text:'x'.repeat(601)}),scoped,owner,secret)).status).toBe(400)
    expect((await privateBrowserGateway(request('draft-fill',{ticket,text:'A public draft',submit:true}),scoped,owner,secret)).status).toBe(400)
    expect(fetch).toHaveBeenCalledTimes(0)
    const field=await privateBrowserGateway(request('draft-field',{}),scoped,owner,secret)
    expect(await field.json()).toEqual({origin:'https://example.org',label:'Feedback',ticket})
    const fill=await privateBrowserGateway(request('draft-fill',{ticket,text:'A public draft'}),scoped,owner,secret)
    expect(fill.status).toBe(200)
    expect(await fetch.mock.calls.at(-1)?.[0].json()).toEqual({ticket,text:'A public draft'})
  })

  it('never redirects or forwards broker headers; frames are PNG and cannot be cached', async () => {
    const frame = Uint8Array.of(137,80,78,71,13,10,26,10,0)
    const { env } = setup(() => new Response(frame, { headers: { 'content-type':'image/png', 'set-cookie':'hidden' } }))
    const out = await privateBrowserGateway(request('frame'),env,owner,secret)
    expect(out.headers.get('set-cookie')).toBeNull()
    expect(out.headers.get('cache-control')).toContain('no-store')
    expect(new Uint8Array(await out.arrayBuffer())).toEqual(frame)
    const bad = setup(() => new Response('not PNG', { headers: { 'content-type':'image/png' } }))
    expect((await privateBrowserGateway(request('frame'),bad.env,owner,secret)).status).toBe(502)
    const redir = setup(() => new Response(null,{ status:302,headers:{ location:'https://outside.example/' } }))
    const denied = await privateBrowserGateway(request('frame'),redir.env,owner,secret)
    expect(denied.status).toBe(503)
    expect(denied.headers.get('location')).toBeNull()
  })

  it('revokes the private handle on logout even when new sessions are disabled', async () => {
    const { env, fetch } = setup()
    expect(await releasePrivateBrowser({ ...env, HIVE_PRIVATE_BROWSER_ENABLED:'false' },owner,secret)).toBe('closed')
    expect(fetch.mock.calls[0][0].url).toBe('https://browser-workspace.internal/revoke')
    expect(fetch.mock.calls[0][0].headers.get('x-hive-workspace-expires')).toBe('500')
  })
})

describe('public autonomous browser task gateway',()=>{
  const taskEnv={ HIVE_PRIVATE_BROWSER_PUBLIC_HTTPS:'true', HIVE_PRIVATE_BROWSER_AGENT:'true' }
  const ticket='a'.repeat(48)
  const snapshot={ticket,source:'https://www.example.com/docs',text:'A public guide',links:[{id:'1',label:'Guide'}],
    controls:[{id:'c1',kind:'expand',label:'Details'},{id:'c2',kind:'click',label:'Show more'}],search:true,remaining:5,reviewed:false}
  it('requires both flags, a signed owner and same-origin requests',async()=>{
    const {env,fetch}=setup()
    const scoped={...env,...taskEnv}
    expect((await privateBrowserGateway(request('agent-observe',{}),env,owner,secret)).status).toBe(503)
    expect((await privateBrowserGateway(request('agent-observe',{}),scoped,null,secret)).status).toBe(401)
    expect((await privateBrowserGateway(request('agent-observe',{}, {origin:'https://evil.example'}),scoped,owner,secret)).status).toBe(403)
    expect(fetch).not.toHaveBeenCalled()
  })
  it('advertises only the exact runtime contract and preserves other capabilities',async()=>{
    const {env}=setup(()=>new Response(null,{status:204,headers:{'x-hive-browser-scope':'public-https','x-hive-browser-agent':'public-task-v1'}}))
    expect(await (await privateBrowserGateway(request('status'),{...env,...taskEnv},owner,secret)).json()).toEqual({available:true,public_https:true,public_task_agent:true})
    expect(await (await privateBrowserGateway(request('status'),{...env,HIVE_PRIVATE_BROWSER_PUBLIC_HTTPS:'true'},owner,secret)).json()).toEqual({available:true,public_https:true})
  })
  it('only forwards scoped start, opaque handles, bounded search and exact owner approval',async()=>{
    const {env,fetch}=setup()
    const scoped={...env,...taskEnv}
    for(const [op,payload] of [
      ['agent-start',{url:'https://127.0.0.1/'}],
      ['agent-start',{url:'https://example.com/?token=sensitive'}],
      ['agent-follow',{ticket,id:'1',url:'https://other.example.com'}],
      ['agent-expand',{ticket,id:'1'}],
      ['agent-search',{ticket,query:'private@example.com'}],
      ['agent-review-click',{ticket,id:'1'}],
      ['agent-approve-click',{ticket,script:'doSomething'}],
      ['agent-approve-click',{ticket:'not-a-ticket'}],
    ] as const)expect((await privateBrowserGateway(request(op,payload),scoped,owner,secret)).status).toBe(400)
    expect(fetch).not.toHaveBeenCalled()
    expect((await privateBrowserGateway(request('agent-follow',{ticket,id:'1'}),scoped,owner,secret)).status).toBe(200)
    expect((await privateBrowserGateway(request('agent-search',{ticket,query:'public guide'}),scoped,owner,secret)).status).toBe(200)
    expect((await privateBrowserGateway(request('agent-approve-click',{ticket}),scoped,owner,secret)).status).toBe(200)
  })
  it('allows only a bounded redacted observation, never secrets or arbitrary runtime fields',async()=>{
    const issue=async(payload:unknown)=>{
      const {env}=setup(()=>new Response(JSON.stringify(payload),{status:200,headers:{'content-type':'application/json'}}))
      return privateBrowserGateway(request('agent-observe',{}),{...env,...taskEnv},owner,secret)
    }
    const accepted=await issue(snapshot)
    expect(accepted.status).toBe(200)
    expect(await accepted.json()).toEqual(snapshot)
    for(const value of [
      {...snapshot,text:'password: actualSecret1234'},
      {...snapshot,text:'private@example.com'},
      {...snapshot,links:[{id:'1',label:'Guide',href:'https://example.com/private'}]},
      {...snapshot,controls:[{id:'c1',kind:'submit',label:'Payment'}]},
      {...snapshot,source:'https://example.com/?secret=test'},
      {...snapshot,cookies:'synthetic'}
    ])expect((await issue(value)).status).toBe(400)
  })
})
