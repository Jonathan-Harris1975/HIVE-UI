import { test, expect } from '@playwright/test'
import fs from 'node:fs'
const origin='https://hive.jonathan-harris.online'
const tools='/tools/private-browser'
const api='/api/v1/browser-workspace/'
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg=='
const publicPath=new Map([
 [tools+'.html',['public/tools/private-browser.html','text/html']],
 [tools+'/controls.js',['public/tools/private-browser/controls.js','application/javascript']],
 [tools+'/viewer.css',['public/tools/private-browser/viewer.css','text/css']],
])
test.use({ viewport: { width:360, height:760 }, isMobile:true, hasTouch:true })
async function fixture(page, available, public_https=false, openStatus=200, slowFrame=false, dynamic=false, statusCode=200, excerpt=false, actions=false, slowInput=false, agent=false) {
 const calls=[]
 let reviewed=false
 await page.route('**/*', async route=>{
  const url=new URL(route.request().url())
  if(url.origin!==origin) throw new Error('external request')
  const asset=publicPath.get(url.pathname)
  if(asset) {
   await route.fulfill({status:200,body:fs.readFileSync(asset[0]),contentType:asset[1]})
   return
  }
  if(!url.pathname.startsWith(api)) {await route.fulfill({status:404});return}
  const op=url.pathname.slice(api.length)
  const body=route.request().postDataJSON()
  calls.push([op,body])
  if(op==='input' && slowInput) { await new Promise(resolve=>setTimeout(resolve,300)); await route.fulfill({status:200,json:{ok:true}}) }
  else if(op==='status' && statusCode!==200) await route.fulfill({status:statusCode,json:{ok:false}})
  else if(op==='agent-resume-reviewed') {reviewed=true;await route.fulfill({json:{ok:true}})}
  else if(op==='agent-observe') await route.fulfill({json:{ticket:'a'.repeat(48),source:reviewed?'https://example.org/account':'https://example.org/docs',
    text:reviewed?'Synthetic original context':'Public document',links:[{id:'1',label:'Guide'}],
    controls:[{id:'c1',kind:'click',label:'Show more'},{id:'c2',kind:'fill',label:'Draft title'}],search:false,remaining:5,reviewed}})
  else if(op==='agent-review-fill') await route.fulfill({json:{ticket:'b'.repeat(48),source:'https://example.org/account',label:'Draft title',text:body.text}})
  else if(op==='agent-review-click') await route.fulfill({json:{ticket:'b'.repeat(48),source:'https://example.org/docs',label:'Show more'}})
  else if(op==='draft-field') await route.fulfill({json:{ticket:'a'.repeat(48),origin:'https://example.org',label:'Feedback'}})
  else if(op==='excerpt') await route.fulfill({json:{text:'A harmless webpage paragraph.'}})
  else if(op==='open' && openStatus!==200) await route.fulfill({status:openStatus,json:{ok:false}})
  else if(op==='frame' && slowFrame && calls.filter(([kind])=>kind==='frame').length===1) {
   await route.fulfill({status:503,json:{ok:false}})
  } else if(op==='frame') await route.fulfill({status:200,body:Buffer.from(png,'base64'),contentType:'image/png'})
  else await route.fulfill({status:200,json:op==='status'?{available,public_https,dynamic_viewport:dynamic,excerpt_review:excerpt,approved_actions:actions,public_task_agent:agent}:{ok:true}})
 })
 return calls
}
test('private viewer stays unavailable and makes no start request when off',async({page})=>{
 const calls=await fixture(page,false)
 await page.goto(origin+tools+'.html')
 await expect(page.locator('#status')).toHaveText('Private browsing is off.')
 await page.getByRole('textbox',{name:'Website address'}).fill('github.com')
 await expect(page.getByRole('button',{name:'Go in private browser'})).toBeDisabled()
 await expect(page.getByRole('button',{name:'Open private browser',exact:true})).toHaveCount(0)
 expect(calls).toEqual([['status',null]])
})
test('mobile viewport renders a frame, sends bounded input and clears it on close',async({page})=>{
 const calls=await fixture(page,true)
 await page.goto(origin+tools+'.html')
 await page.getByRole('textbox',{name:'Website address'}).fill('github.com')
 await page.getByRole('button',{name:'Go in private browser'}).tap()
 const screen=page.locator('#screen')
 await expect(screen).toHaveAttribute('src',/^blob:/)
 await screen.tap({position:{x:38,y:44}})
 await page.locator('#keys').fill('DUMMY-PRIVACY')
 await expect(page.locator('#keys')).toHaveValue('')
 await page.getByRole('button',{name:'Send Enter'}).tap()
 await expect.poll(()=>calls.filter(([op])=>op==='input').length).toBe(3)
 expect(calls.filter(([op])=>op==='input').map(([,value])=>value.kind)).toEqual(['click','text','key'])
 await page.getByRole('button',{name:'Close private browser'}).tap()
 await expect(screen).not.toHaveAttribute('src',/^blob:/)
 await expect.poll(()=>calls.filter(([op])=>op==='close').length).toBe(1)
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(360)
})

test('fast typing survives a slow private connection and preserves key ordering',async({page})=>{
 const calls=await fixture(page,true,true,200,false,false,200,false,false,true)
 await page.goto(origin+tools+'.html')
 await page.getByRole('textbox',{name:'Website address'}).fill('example.org')
 await page.getByRole('button',{name:'Go in private browser'}).tap()
 await expect(page.locator('#screen')).toHaveAttribute('src',/^blob:/)
 const synthetic='HIVE test typing without sending credentials'
 await page.locator('#keys').evaluate((field,text)=>{
   for(const char of text) {
     field.value=char
     field.dispatchEvent(new Event('input',{bubbles:true}))
   }
   field.dispatchEvent(new KeyboardEvent('keydown',{key:'Backspace',bubbles:true}))
   field.value='!'
   field.dispatchEvent(new Event('input',{bubbles:true}))
 },synthetic)
 await expect.poll(()=>calls.filter(([op])=>op==='input').length).toBeGreaterThanOrEqual(3)
 await expect.poll(()=>calls.filter(([op])=>op==='input').at(-1)?.[1]).toEqual({kind:'text',text:'!'})
 const values=calls.filter(([op])=>op==='input').map(([,value])=>value)
 const backspace=values.findIndex(value=>value.kind==='key')
 expect(backspace).toBeGreaterThan(0)
 expect(values.slice(0,backspace).map(value=>value.text).join('')).toBe(synthetic)
 expect(values[backspace]).toEqual({kind:'key',key:'Backspace'})
 expect(values.slice(backspace+1)).toEqual([{kind:'text',text:'!'}])
 expect(values.every(value=>value.kind!=='text'||Buffer.byteLength(value.text)<=256)).toBe(true)
 expect(calls.filter(([op])=>op==='close')).toHaveLength(0)
 await expect(page.getByRole('button',{name:'Close private browser'})).toBeVisible()
 await page.getByRole('button',{name:'Close private browser'}).tap()
})

test('bookmarks stay local and other public URLs can open only on this device',async({page})=>{
 const calls=await fixture(page,true)
 await page.goto(origin+tools+'.html')
 const address=page.getByRole('textbox',{name:'Website address',exact:true})
 await address.fill('https://github.com/topics?secret=do-not-save#fragment')
 await page.getByRole('button',{name:'Save URL'}).tap()
 await page.getByText('Saved sites',{exact:true}).tap()
 await expect(page.getByRole('button',{name:'https://github.com/topics',exact:true})).toBeVisible()
 expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('hive:private-browser:urls:v1')))).toEqual(['https://github.com/topics'])
 expect(calls.filter(([op])=>op==='navigate')).toHaveLength(0)
 await address.fill('example.org/docs')
 await expect(page.getByRole('link',{name:'Open on this device'})).toHaveAttribute('href','https://example.org/docs')
 await expect(page.getByRole('link',{name:'Open on this device'})).toHaveAttribute('rel','noopener noreferrer')
 await expect(page.getByRole('button',{name:'Go in private browser'})).toBeDisabled()
 await address.fill('https://user:secret@github.com/')
 await expect(page.getByRole('link',{name:'Open on this device'})).toBeHidden()
 await expect(page.getByRole('button',{name:'Save URL'})).toBeDisabled()
})

test('one tap starts the session and opens the typed GitHub URL',async({page})=>{
 const calls=await fixture(page,true)
 await page.goto(origin+tools+'.html')
 await page.getByRole('textbox',{name:'Website address',exact:true}).fill('github.com/topics')
 await page.getByRole('button',{name:'Go in private browser'}).tap()
 await expect(page.locator('#address-status')).toHaveText('Address opened in the private browser.')
 expect(calls.filter(([op])=>op==='open'||op==='navigate')).toEqual([['open',{}],['navigate',{url:'https://github.com/topics'}]])
 await expect(page.locator('#status')).not.toHaveText('Private browser available.')
 await expect(page.locator('#screen')).toHaveAttribute('src',/^blob:/)
})

test('broader public mode opens another site in HIVE without offering a device handoff',async({page})=>{
 const calls=await fixture(page,true,true)
 await page.goto(origin+tools+'.html')
 await expect(page.locator('#browser-scope')).toContainText('inside HIVE')
 const address=page.getByRole('textbox',{name:'Website address',exact:true})
 await address.fill('www.cloudflare.com/robots.txt')
 await expect(page.getByRole('link',{name:'Open on this device'})).toBeHidden()
 await page.getByRole('button',{name:'Go in private browser'}).tap()
 await expect(page.locator('#address-status')).toHaveText('Address opened in the private browser.')
 expect(calls.filter(([op])=>op==='navigate')).toEqual([['navigate',{url:'https://www.cloudflare.com/robots.txt'}]])
 await address.fill('https://127.0.0.1')
 await expect(page.getByRole('button',{name:'Go in private browser'})).toBeDisabled()
})

test('mail login URL is not sent if the private browser fails to start',async({page})=>{
 const calls=await fixture(page,true,true,503)
 await page.goto(origin+tools+'.html')
 await page.getByRole('textbox',{name:'Website address'}).fill('https://login.one.com/mail')
 await page.getByRole('button',{name:'Go in private browser'}).tap()
 await expect(page.locator('#status')).toHaveText('The private browser could not start. No website was opened.')
 await expect(page.getByRole('button',{name:'Go in private browser'})).toBeEnabled()
 expect(calls).toEqual([['status',null],['open',{}]])
})

test('a slow first frame recovers without starting a second session',async({page})=>{
 const calls=await fixture(page,true,true,200,true)
 await page.goto(origin+tools+'.html')
 await page.getByRole('textbox',{name:'Website address'}).fill('https://login.one.com/mail')
 await page.getByRole('button',{name:'Go in private browser'}).tap()
 await expect(page.locator('#screen')).toHaveAttribute('src',/^blob:/)
 expect(calls.filter(([op])=>op==='open'||op==='navigate'||op==='close')).toEqual([
   ['open',{}],['navigate',{url:'https://login.one.com/mail'}],
 ])
 expect(calls.filter(([op])=>op==='frame').length).toBeGreaterThanOrEqual(2)
})

test('HIVE tabs and fit mode keep the remote image correctly proportioned on a phone',async({page})=>{
 await fixture(page,true,true)
 await page.goto(origin+tools+'.html')
 const tabs=page.getByRole('navigation',{name:'Chat views'})
 await expect(tabs.getByRole('link',{name:'Private browser'})).toHaveAttribute('aria-current','page')
 await expect(tabs.getByRole('link',{name:'Chat',exact:true})).toHaveAttribute('href','/chat')
 await page.getByRole('textbox',{name:'Website address'}).fill('example.org')
 await page.getByRole('button',{name:'Go in private browser'}).tap()
 const screen=page.locator('#screen')
 await expect(screen).toHaveAttribute('src',/^blob:/)
 const fit=await screen.boundingBox()
 expect(fit.width).toBeLessThanOrEqual(360)
 expect(fit.height).toBeCloseTo(fit.width*3/4,0)
 const viewport=page.getByRole('region',{name:'Browser viewport'})
 await page.getByRole('button',{name:'Actual size'}).tap()
 await expect(page.getByRole('button',{name:'Fit to screen'})).toHaveAttribute('aria-pressed','true')
 const actual=await screen.boundingBox()
 expect([actual.width,actual.height]).toEqual([1024,768])
 expect(await viewport.evaluate(el=>el.scrollWidth)).toBe(1024)
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(360)
 await page.getByRole('button',{name:'Fit to screen'}).tap()
 expect((await screen.boundingBox()).height).toBeCloseTo(fit.height,0)
 await page.setViewportSize({width:1024,height:710})
 const desktop=await screen.boundingBox()
 expect(desktop.height).toBeCloseTo(desktop.width*3/4,0)
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(1024)
})


test('rotation sends new viewport dimensions within the same private session',async({page})=>{
 const calls=await fixture(page,true,true,200,false,true)
 await page.goto(origin+tools+'.html')
 await page.getByRole('textbox',{name:'Website address'}).fill('example.org')
 await page.getByRole('button',{name:'Go in private browser'}).tap()
 await expect.poll(()=>calls.filter(([op])=>op==='resize').length).toBe(1)
 const first=calls.find(([op])=>op==='resize')[1]
 expect(first.width).toBeLessThan(360)
 expect(first.height).toBeGreaterThan(400)
 await expect.poll(()=>calls.filter(([op])=>['open','resize','navigate'].includes(op)).map(([op])=>op)).toEqual(['open','resize','navigate'])
 await page.setViewportSize({width:760,height:360})
 await expect.poll(()=>calls.filter(([op])=>op==='resize').length).toBe(2)
 const landscape=calls.filter(([op])=>op==='resize')[1][1]
 expect(landscape.width).toBeGreaterThan(650)
 expect(landscape.height).toBeLessThan(300)
 await page.getByRole('button',{name:'Desktop size'}).tap()
 await expect.poll(()=>calls.filter(([op])=>op==='resize').at(-1)?.[1]).toEqual({width:1024,height:768})
 await page.getByRole('button',{name:'Fit to screen'}).tap()
 await expect.poll(()=>calls.filter(([op])=>op==='resize').at(-1)?.[1]).toEqual(landscape)
 expect(calls.filter(([op])=>op==='open')).toHaveLength(1)
 expect(calls.filter(([op])=>op==='navigate')).toHaveLength(1)
})

test('signed-out viewer does not mislabel one.com or offer a device handoff',async({page})=>{
 const calls=await fixture(page,true,true,200,false,true,401)
 await page.goto(origin+tools+'.html')
 await page.getByRole('textbox',{name:'Website address'}).fill('https://login.one.com/mail?test=not-for-storage#fragment')
 await expect(page.getByRole('button',{name:'Go in private browser'})).toBeDisabled()
 await expect(page.getByRole('link',{name:'Open on this device'})).toBeHidden()
 await expect(page.locator('#browser-scope')).not.toContainText('GitHub')
 const login=page.getByRole('link',{name:'Sign in to HIVE',exact:true})
 await expect(login).toHaveAttribute('href','/resume-private-browser')
 await Promise.all([page.waitForURL('**/resume-private-browser',{waitUntil:'load'}),login.tap()])
 const value=await page.evaluate(()=>sessionStorage.getItem('hive:private-browser:resume:v1'))
 expect(value).toBe('https://login.one.com/mail')
 expect(calls).toEqual([['status',null]])
})

test('an expired HIVE session during startup offers the same recovery',async({page})=>{
 const calls=await fixture(page,true,true,401)
 await page.goto(origin+tools+'.html')
 await page.getByRole('textbox',{name:'Website address'}).fill('https://login.one.com/mail')
 await page.getByRole('button',{name:'Go in private browser'}).tap()
 await expect(page.getByRole('link',{name:'Sign in to HIVE',exact:true})).toBeVisible()
 await expect(page.getByRole('link',{name:'Open on this device'})).toBeHidden()
 expect(calls).toEqual([['status',null],['open',{}]])
})

test('text picking is explicit, previews a paragraph and never clicks the site',async({page})=>{
 const calls=await fixture(page,true,true,200,false,false,200,true)
 await page.goto(origin+tools+'.html')
 await page.getByRole('textbox',{name:'Website address'}).fill('example.org')
 await page.getByRole('button',{name:'Go in private browser'}).tap()
 const screen=page.locator('#screen')
 await expect(screen).toHaveAttribute('src',/^blob:/)
 await page.getByRole('button',{name:'Pick text for Chat'}).tap()
 await screen.tap({position:{x:30,y:40}})
 await expect(page.getByRole('textbox',{name:'Text to share'})).toHaveValue('A harmless webpage paragraph.')
 expect(calls.filter(([op])=>op==='input')).toHaveLength(0)
 expect(calls.filter(([op])=>op==='excerpt')).toHaveLength(1)
 await page.getByRole('button',{name:'Discard',exact:true}).tap()
 await expect(page.getByRole('textbox',{name:'Text to share'})).toBeHidden()
 expect(calls.every(([op])=>['status','open','navigate','frame','excerpt'].includes(op))).toBe(true)
})


test('linked Chat proposes navigation and filling, but only user approval runs either',async({page})=>{
 const calls=await fixture(page,true,true,200,false,false,200,true,true)
 await page.addInitScript(()=>{window.open=url=>{window.testLinkedUrl=url;return null}})
 await page.goto(origin+tools+'.html')
 await page.getByRole('textbox',{name:'Website address'}).fill('https://example.org/')
 await page.getByRole('button',{name:'Go in private browser'}).tap()
 await expect(page.locator('#screen')).toHaveAttribute('src',/^blob:/)
 await page.getByRole('button',{name:'Link Chat'}).tap()
 await page.evaluate(()=>{
  const id=window.testLinkedUrl.split('=')[1]
  window.testAction=new BroadcastChannel('hive-browser-actions:'+id)
  window.testAction.postMessage({type:'proposal',kind:'navigate',value:'https://example.org/next'})
 })
 await expect(page.getByText('https://example.org/next',{exact:false})).toBeVisible()
 expect(calls.filter(([op])=>op==='navigate')).toHaveLength(1)
 await page.getByRole('button',{name:'Open this address'}).tap()
 await expect.poll(()=>calls.filter(([op])=>op==='navigate').length).toBe(2)
 await expect(page.locator('#screen')).toHaveAttribute('src',/^blob:/)
 await page.evaluate(()=>window.testAction.postMessage({type:'proposal',kind:'fill',value:'Approved sample'}))
 await expect(page.getByRole('button',{name:'Insert reviewed text'})).toBeDisabled()
 await page.getByRole('button',{name:'Review focused field'}).tap()
 await expect(page.getByText('Insert into Feedback on https://example.org?',{exact:false})).toBeVisible()
 expect(calls.filter(([op])=>op==='draft-fill')).toHaveLength(0)
 await page.getByRole('button',{name:'Insert reviewed text'}).tap()
 await expect.poll(()=>calls.filter(([op])=>op==='draft-fill')).toEqual([['draft-fill',{ticket:'a'.repeat(48),text:'Approved sample'}]])
 expect(calls.filter(([op])=>op==='input')).toHaveLength(0)
})

test('autonomous browser runs ordinary steps and pauses a button until exact owner approval',async({page})=>{
 const calls=await fixture(page,true,true,200,false,false,200,true,true,false,true)
 await page.addInitScript(()=>{window.open=url=>{window.testLinkedUrl=url;return null}})
 await page.goto(origin+tools+'.html')
 await page.getByRole('button',{name:'Start an autonomous browser task'}).tap()
 await expect(page.getByRole('button',{name:'Link Chat'})).toBeVisible()
 expect(calls.filter(([op])=>op==='navigate')).toHaveLength(0)
 await page.getByRole('button',{name:'Link Chat'}).tap()
 await page.evaluate(()=>{
  window.testAction=new BroadcastChannel('hive-browser-actions:'+window.testLinkedUrl.split('=')[1]);
  window.testResponses=[];
  window.testAction.onmessage=event=>window.testResponses.push(event.data);
  window.testAction.postMessage({type:'request'});
 })
 await expect.poll(()=>page.evaluate(()=>window.testResponses.some(x=>x.type==='connected'&&x.publicTask===true))).toBe(true)
 const command=async(operation,body,id)=>{
  await page.evaluate(({operation,body,id})=>window.testAction.postMessage({type:'agent-command',requestId:id,operation,body}),{operation,body,id})
 }
 const rid1='11111111-1111-1111-1111-111111111111'
 const rid2='22222222-2222-2222-2222-222222222222'
 const rid3='33333333-3333-3333-3333-333333333333'
 const rid4='44444444-4444-4444-4444-444444444444'
 await command('agent-start',{url:'https://example.org/docs'},rid1)
 await expect.poll(()=>page.evaluate(()=>window.testResponses.some(x=>x.requestId==='11111111-1111-1111-1111-111111111111'&&x.ok))).toBe(true)
 await expect(page.getByRole('button',{name:'Stop task and take control'})).toBeVisible()
 await command('agent-observe',{},rid2)
 await expect.poll(()=>page.evaluate(()=>window.testResponses.some(x=>x.requestId==='22222222-2222-2222-2222-222222222222'&&x.value?.text==='Public document'))).toBe(true)
 await command('agent-follow',{ticket:'a'.repeat(48),id:'1'},rid3)
 await expect.poll(()=>calls.filter(([op])=>op==='agent-follow').length).toBe(1)
 await expect.poll(()=>page.evaluate(()=>window.testResponses.some(x=>x.requestId==='33333333-3333-3333-3333-333333333333'&&x.ok))).toBe(true)
 await command('agent-click',{ticket:'a'.repeat(48),id:'c1'},rid4)
 await expect(page.getByText('Click “Show more” on https://example.org/docs?')).toBeVisible()
 expect(calls.filter(([op])=>op==='agent-approve-click')).toHaveLength(0)
 await page.getByRole('button',{name:'Approve this exact click'}).tap()
 await expect.poll(()=>calls.filter(([op])=>op==='agent-approve-click')).toEqual([['agent-approve-click',{ticket:'b'.repeat(48)}]])
 await expect.poll(()=>page.evaluate(()=>window.testResponses.some(x=>x.requestId==='44444444-4444-4444-4444-444444444444'&&x.ok))).toBe(true)
 await page.getByRole('button',{name:'Stop task and take control'}).tap()
 await expect.poll(()=>calls.filter(([op])=>op==='agent-stop').length).toBe(1)
 await expect(page.getByRole('button',{name:'Stop task and take control'})).toBeHidden()
 await page.getByRole('button',{name:'Close private browser'}).tap()
})

test('ordinary manual browsing cannot be changed into an autonomous public task',async({page})=>{
 await fixture(page,true,true,200,false,false,200,true,true,false,true)
 await page.addInitScript(()=>{window.open=url=>{window.testLinkedUrl=url;return null}})
 await page.goto(origin+tools+'.html')
 await page.getByRole('textbox',{name:'Website address'}).fill('https://example.org/')
 await page.getByRole('button',{name:'Go in private browser'}).tap()
 await expect(page.locator('#screen')).toHaveAttribute('src',/^blob:/)
 await page.getByRole('button',{name:'Link Chat'}).tap()
 await page.evaluate(()=>{
  window.testAction=new BroadcastChannel('hive-browser-actions:'+window.testLinkedUrl.split('=')[1]);
  window.testResponses=[];
  window.testAction.onmessage=e=>window.testResponses.push(e.data);
  window.testAction.postMessage({type:'request'});
 })
 await expect.poll(()=>page.evaluate(()=>window.testResponses.some(x=>x.type==='connected'&&x.publicTask===false))).toBe(true)
})

test('after manual handoff, only the edited approved context leaves the viewer and text insertion requires separate approval',async({page})=>{
 const calls=await fixture(page,true,true,200,false,false,200,true,true,false,true)
 await page.addInitScript(()=>{window.open=url=>{window.testLinkedUrl=url;return null}})
 await page.goto(origin+tools+'.html')
 // Dummy sign-in handoff happens in the manual viewer, not via the model.
 await page.getByRole('textbox',{name:'Website address'}).fill('https://example.org/login')
 await page.getByRole('button',{name:'Go in private browser'}).tap()
 await expect(page.locator('#screen')).toHaveAttribute('src',/^blob:/)
 await page.getByRole('textbox',{name:'Website address'}).fill('https://example.org/account')
 await page.getByRole('button',{name:'Go in private browser'}).tap()
 await expect(page.locator('#screen')).toHaveAttribute('src',/^blob:/)
 await page.getByRole('button',{name:'Link Chat'}).tap()
 await page.evaluate(()=>{
  window.testAction=new BroadcastChannel('hive-browser-actions:'+window.testLinkedUrl.split('=')[1]);
  window.testResponses=[];
  window.testAction.onmessage=event=>window.testResponses.push(event.data);
  window.testAction.postMessage({type:'request'});
 })
 await expect.poll(()=>page.evaluate(()=>window.testResponses.some(x=>x.type==='connected'&&x.reviewedTask===true))).toBe(true)
 const send=async(operation,body,requestId)=>page.evaluate(({operation,body,requestId})=>window.testAction.postMessage({type:'agent-command',operation,body,requestId}),{operation,body,requestId})
 const resume='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', observe='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',fill='cccccccc-cccc-cccc-cccc-cccccccccccc'
 await send('agent-resume-reviewed',{},resume)
 await expect.poll(()=>page.evaluate(()=>window.testResponses.some(x=>x.requestId==='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'&&x.ok))).toBe(true)
 await send('agent-observe',{},observe)
 await expect(page.getByRole('textbox',{name:'Redacted page text to share'})).toHaveValue('Synthetic original context')
 expect(await page.evaluate(()=>window.testResponses.some(x=>x.requestId==='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'))).toBe(false)
 await page.getByRole('textbox',{name:'Redacted page text to share'}).fill('Approved redacted context')
 await page.getByRole('checkbox',{name:'Guide'}).uncheck()
 await page.getByRole('button',{name:'Approve this reviewed context'}).tap()
 await expect.poll(()=>page.evaluate(()=>window.testResponses.find(x=>x.requestId==='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb')?.value?.text)).toBe('Approved redacted context')
 const approved=await page.evaluate(()=>window.testResponses.find(x=>x.requestId==='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb').value)
 expect(approved.ownerReviewed).toBe(true);expect(approved.links).toEqual([])
 expect(JSON.stringify(approved)).not.toContain('Synthetic original context')
 await send('agent-fill',{ticket:'a'.repeat(48),id:'c2',text:'Synthetic title'},fill)
 await expect(page.getByText('Replace the text in “Draft title” on https://example.org/account with: Synthetic title?')).toBeVisible()
 expect(calls.filter(([op])=>op==='agent-approve-click')).toHaveLength(0)
 await page.getByRole('button',{name:'Approve this exact insertion'}).tap()
 await expect.poll(()=>calls.filter(([op])=>op==='agent-approve-click')).toEqual([['agent-approve-click',{ticket:'b'.repeat(48)}]])
 await expect.poll(()=>page.evaluate(()=>window.testResponses.some(x=>x.requestId==='cccccccc-cccc-cccc-cccc-cccccccccccc'&&x.ok))).toBe(true)
 expect(calls.filter(([op])=>op==='open')).toHaveLength(1)
 await page.getByRole('button',{name:'Stop task and take control'}).tap()
 await expect(page.getByRole('button',{name:'Stop task and take control'})).toBeHidden()
})

test('standalone Android visual viewport keeps the entire bottom navigation inside the visible area', async ({page}) => {
  await page.addInitScript(() => {
    // Reproduce an installed Android window where CSS layout height exceeds visible height.
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => window.innerHeight - 56 })
  })
  const calls = await fixture(page,true,true,200,false,true)
  await page.goto(origin+tools+'.html')
  const nav = page.getByRole('navigation',{name:'Quick navigation'})
  async function verifyFooter() {
    const visibleHeight = await page.evaluate(() => window.visualViewport.height)
    const box = await nav.boundingBox()
    expect(box && box.height).toBeGreaterThanOrEqual(52)
    expect(box && box.y + box.height).toBeLessThanOrEqual(visibleHeight + 1)
    expect(box && box.y + box.height).toBeGreaterThanOrEqual(visibleHeight - 2)
    for (const link of await nav.getByRole('link').all()) await expect(link).toBeInViewport()
  }
  await verifyFooter()
  await page.getByRole('textbox',{name:'Website address'}).fill('example.org')
  await page.getByRole('button',{name:'Go in private browser'}).tap()
  await expect(page.locator('#screen')).toHaveAttribute('src',/^blob:/)
  await verifyFooter()
  await page.setViewportSize({width:760,height:360})
  await expect.poll(()=>calls.filter(([op])=>op==='resize').length).toBe(2)
  await verifyFooter()
  expect(calls.filter(([op])=>op==='open')).toHaveLength(1)
})
