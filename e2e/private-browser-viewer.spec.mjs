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
async function fixture(page, available) {
 const calls=[]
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
  if(op==='frame') await route.fulfill({status:200,body:Buffer.from(png,'base64'),contentType:'image/png'})
  else await route.fulfill({status:200,json:op==='status'?{available}:{ok:true}})
 })
 return calls
}
test('private viewer stays unavailable and makes no start request when off',async({page})=>{
 const calls=await fixture(page,false)
 await page.goto(origin+tools+'.html')
 await expect(page.getByRole('status')).toHaveText('Private browsing is off.')
 await expect(page.getByRole('button',{name:'Open private browser'})).toBeDisabled()
 expect(calls).toEqual([['status',null]])
})
test('mobile viewport renders a frame, sends bounded input and clears it on close',async({page})=>{
 const calls=await fixture(page,true)
 await page.goto(origin+tools+'.html')
 await page.getByRole('button',{name:'Open private browser'}).tap()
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
