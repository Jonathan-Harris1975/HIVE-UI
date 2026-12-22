import { execFileSync } from 'node:child_process'
import { test, expect } from '@playwright/test'

function fieldGuard() {
 const script = [
  'import ast,pathlib',
  't=ast.parse(pathlib.Path("services/hive-private-browser/github-runner.py").read_text())',
  'f=next(n for n in ast.walk(t) if isinstance(n,ast.FunctionDef) and n.name=="text_field")',
  'print(next(n.value.value for n in f.body if isinstance(n,ast.Assign) and any(isinstance(x,ast.Name) and x.id=="js" for x in n.targets)))',
 ].join('\n')
 return execFileSync('python3',['-c',script],{encoding:'utf8'})
}

test('isolated approval binds text to the reviewed field and never submits the form',async({page})=>{
 const origin='https://example.org'
 await page.route(origin+'/**',route=>route.fulfill({
  contentType:'text/html',
  body:'<title>Feedback</title><form><label>Comment<textarea id="comment"></textarea></label><label>Enter code<input id="otp" name="otp"></label><button>Submit</button></form>',
 }))
 await page.goto(origin+'/feedback')
 await page.evaluate(()=>{window.submitCount=0;document.querySelector('form').onsubmit=e=>{e.preventDefault();window.submitCount++}})
 const session=await page.context().newCDPSession(page)
 const {frameTree}=await session.send('Page.getFrameTree')
 const {executionContextId}=await session.send('Page.createIsolatedWorld',{frameId:frameTree.frame.id,worldName:'HIVE approved text'})
 const evaluate=async expression=>(await session.send('Runtime.evaluate',{contextId:executionContextId,expression,returnByValue:true})).result.value
 const guard=fieldGuard()
 const apply='globalThis.hiveApprovedText("Approved draft")'
 await page.locator('#otp').focus()
 expect(await evaluate(guard)).toBeNull()
 await page.locator('#comment').focus()
 expect(await evaluate(guard)).toEqual({origin,label:'Comment'})
 await page.locator('#otp').focus()
 expect(await evaluate(apply)).toBe(false)
 await expect(page.locator('#otp')).toHaveValue('')
 await page.locator('#comment').focus()
 expect(await evaluate(guard)).toEqual({origin,label:'Comment'})
 expect(await evaluate(apply)).toBe(true)
 await expect(page.locator('#comment')).toHaveValue('Approved draft')
 expect(await page.evaluate(()=>window.submitCount)).toBe(0)
})
