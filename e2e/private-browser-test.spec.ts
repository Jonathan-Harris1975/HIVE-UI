import { expect, test } from '@playwright/test'

test('Chat shows only the live private browser and leaves public search available', async ({ page }) => {
  test.skip(Boolean(process.env.HIVE_UI_E2E_BASE_URL), 'This test uses synthetic API responses')
  await page.setViewportSize({ width: 360, height: 760 })
  let productionAvailable = false
  const fixtureRequests: string[] = []
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path.startsWith('/api/private-browser-fixture/')) {
      fixtureRequests.push(path)
      return route.fulfill({ json: { available: true } })
    }
    if (path === '/api/v1/browser-workspace/status') {
      return route.fulfill({ json: { available: productionAvailable } })
    }
    return route.fulfill({ json: { ok: true, authenticated: true, conversations: [], models: [], presets: [] } })
  })

  const views = page.getByRole('navigation', { name: 'Chat views' })
  const live = views.getByRole('link', { name: 'Private browser', exact: true })
  const legacy = page.getByRole('button', { name: 'Start private browser test', exact: true })
  const search = page.getByRole('button', { name: 'Search the web', exact: true })
  const statusRead = () => page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/browser-workspace/status')

  const disabled = statusRead()
  await page.goto('/chat')
  await disabled
  await expect(live).toHaveCount(0)
  await expect(legacy).toHaveCount(0)
  await expect(search).toBeVisible()

  productionAvailable = true
  const enabled = statusRead()
  await page.reload()
  await enabled
  await expect(live).toBeVisible()
  await expect(live).toHaveAttribute('href', '/tools/private-browser')
  await expect(views.getByRole('link', { name: 'Chat', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(legacy).toHaveCount(0)
  await expect(search).toBeVisible()
  expect(fixtureRequests).toEqual([])
})

test('private browser returns to the viewer after HIVE sign-in',async({page})=>{
  test.skip(Boolean(process.env.HIVE_UI_E2E_BASE_URL), 'This test uses synthetic API responses')
  await page.setViewportSize({width:360,height:760})
  let signedIn=false
  await page.route('**/tools/private-browser', r=>r.fulfill({path:'dist/tools/private-browser.html',contentType:'text/html'}))
  await page.route('**/api/**', r=>{
    const path=new URL(r.request().url()).pathname
    if(path==='/api/auth/login' && r.request().method()==='POST')signedIn=true
    if(path==='/api/v1/browser-workspace/status')
      return r.fulfill({status:signedIn?200:401,json:{available:signedIn,public_https:true,dynamic_viewport:true}})
    return r.fulfill({status:signedIn?200:401,json:{ok:signedIn,authenticated:signedIn,conversations:[],models:[],presets:[]}})
  })
  await page.goto('/tools/private-browser')
  const address=page.getByRole('textbox',{name:'Website address'})
  await address.fill('https://login.one.com/mail?token=synthetic#fragment')
  await page.getByRole('link',{name:'Sign in to HIVE',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Enter HIVE'})).toBeVisible()
  await page.getByLabel('UI access key',{exact:false}).fill('synthetic-test-only')
  await page.getByRole('button',{name:'Unlock console',exact:true}).click()
  await expect(page).toHaveURL(/\/tools\/private-browser$/)
  await expect(address).toHaveValue('https://login.one.com/mail')
  await expect(page.getByRole('button',{name:'Go in private browser'})).toBeEnabled()
  expect(await page.evaluate(()=>sessionStorage.getItem('hive:private-browser:resume:v1'))).toBeNull()
})

test('a private browser excerpt stays a draft until the operator sends it',async({page})=>{
  test.skip(Boolean(process.env.HIVE_UI_E2E_BASE_URL),'This test uses a local same-origin handoff')
  const writes: string[]=[]
  await page.route('**/api/**',r=>{
    if(r.request().method()==='POST')writes.push(new URL(r.request().url()).pathname)
    return r.fulfill({json:{ok:true,authenticated:true,conversations:[],models:[],presets:[]}})
  })
  const id='4167bedc-ef99-47dc-b794-86ceb1f44fa0'
  await page.addInitScript(ticket=>{
    const c=new BroadcastChannel('hive-browser-excerpt:'+ticket)
    c.onmessage=e=>{ if(e.data==='request')c.postMessage({text:'Synthetic paragraph for review.'}) }
  },id)
  await page.goto('/chat#browser-excerpt='+id)
  await page.getByRole('button',{name:'Add to draft',exact:true}).click()
  await expect(page.locator('textarea').last()).toHaveValue(/Synthetic paragraph for review/)
  expect(writes.filter(p=>/(chat|stream|conversation)/i.test(p))).toEqual([])
})
