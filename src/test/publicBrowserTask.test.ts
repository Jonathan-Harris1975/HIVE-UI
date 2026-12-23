import { describe, expect, it, vi } from 'vitest'
import { decision, observation, runPublicBrowserTask, type Observation, type BrowserCommand } from '../lib/publicBrowserTask'

const ticket='a'.repeat(48)
const page: Observation={ticket,source:'https://www.example.com/docs',text:'Public overview',links:[{id:'1',label:'Read the guide'}],
  controls:[{id:'c1',kind:'expand',label:'Details'},{id:'c2',kind:'click',label:'Show more'}],search:true,remaining:5,reviewed:false}
const signal=new AbortController().signal

describe('public browser task decisions',()=>{
  it('only permits explicit observed handles and ordinary search, never URLs or generic scripts',()=>{
    expect(decision('{"action":"follow","id":"1"}',page)).toEqual({action:'follow',id:'1'})
    expect(decision('{"action":"expand","id":"c1"}',page)).toEqual({action:'expand',id:'c1'})
    expect(decision('{"action":"click","id":"c2"}',page)).toEqual({action:'click',id:'c2'})
    expect(decision('{"action":"search","query":"official guide"}',page)).toEqual({action:'search',query:'official guide'})
    for(const raw of [
      '{"action":"navigate","url":"https://example.org"}',
      '{"action":"follow","id":"2"}',
      '{"action":"click","id":"c1"}',
      '{"action":"search","query":"private@example.org"}',
      '{"action":"follow","id":"1","approve":true}',
      '{"action":"submit","id":"c2"}',
      '{"action":"script","script":"read cookies"}',
    ])expect(()=>decision(raw,page)).toThrow()
    expect(()=>decision('{"action":"follow","id":"1"}',{...page,remaining:0})).toThrow()
    expect(()=>observation({...page,text:'password: sampleSecret987'})).toThrow()
  })
  it('uses fresh observations for an autonomous link and disclosure before answering',async()=>{
    const next={...page,source:'https://www.example.com/docs/guide',text:'Guide has details',remaining:4}
    const final={...next,text:'The guide specifies three steps.',remaining:3}
    const snapshots=[page,next,final]
    const command=vi.fn<BrowserCommand>(async op=>op==='agent-observe'?snapshots.shift():null)
    const planner=vi.fn().mockResolvedValueOnce({action:'follow',id:'1'}).mockResolvedValueOnce({action:'expand',id:'c1'})
      .mockResolvedValueOnce({action:'finish',answer:'Three steps.'})
    const result=await runPublicBrowserTask({goal:'Find how many steps the guide specifies',url:page.source,signal,command,progress:()=>{},planner})
    expect(result).toEqual({outcome:'finished',answer:'Three steps.',sources:[page.source,next.source]})
    expect(command.mock.calls.map(c=>c[0])).toEqual(['agent-start','agent-observe','agent-follow','agent-observe','agent-expand','agent-observe'])
    expect(command.mock.calls[2]?.[1]).toEqual({ticket,id:'1'})
  })
  it('requires the approval bridge for buttons and stops on a denied action without retry',async()=>{
    const command=vi.fn<BrowserCommand>(async op=>{
      if(op==='agent-observe')return page
      if(op==='agent-click')throw new Error('Owner declined')
      return null
    })
    const planner=vi.fn().mockResolvedValue({action:'click',id:'c2'})
    await expect(runPublicBrowserTask({goal:'Find guide',url:page.source,signal,command,progress:()=>{},planner})).rejects.toThrow('Owner declined')
    expect(command.mock.calls.map(c=>c[0])).toEqual(['agent-start','agent-observe','agent-click'])
  })
  it('stops before model inference when origin changes or owner cancels',async()=>{
    const planner=vi.fn()
    const command=vi.fn<BrowserCommand>(async op=>op==='agent-observe'?{...page,source:'https://other.example.org/'}:null)
    await expect(runPublicBrowserTask({goal:'Find guide',url:page.source,signal,command,progress:()=>{},planner})).rejects.toThrow('different')
    expect(planner).not.toHaveBeenCalled()
    const c=new AbortController()
    const stopped=vi.fn<BrowserCommand>(async op=>{if(op==='agent-observe'){c.abort();return page}return null})
    await expect(runPublicBrowserTask({goal:'Find guide',url:page.source,signal:c.signal,command:stopped,progress:()=>{},planner})).rejects.toThrow()
    expect(planner).not.toHaveBeenCalled()
  })
})

describe('reviewed handoff continuation',()=>{
  it('never invokes the model for a signed-in page without owner-reviewed evidence',async()=>{
    const privatePage={...page,source:'https://www.example.com/account',reviewed:true}
    const command=vi.fn<BrowserCommand>(async op=>op==='agent-observe'?privatePage:null)
    const planner=vi.fn()
    await expect(runPublicBrowserTask({goal:'Review the account draft',url:'',reviewed:true,signal,command,progress:()=>{},planner})).rejects.toThrow()
    expect(planner).not.toHaveBeenCalled()
    expect(command.mock.calls.map(c=>c[0])).toEqual(['agent-resume-reviewed','agent-observe'])
  })
  it('can resume in the same browser with separately reviewed evidence and an exact approved field',async()=>{
    const reviewed={...page,source:'https://www.example.com/account',reviewed:true,ownerReviewed:true,
      text:'Reviewed redacted draft',controls:[{id:'c3',kind:'fill',label:'Draft title'}],remaining:3}
    const next={...reviewed,text:'Reviewed draft updated',remaining:2}
    const snapshots=[reviewed,next]
    const command=vi.fn<BrowserCommand>(async op=>op==='agent-observe'?snapshots.shift():null)
    const planner=vi.fn().mockResolvedValueOnce({action:'fill',id:'c3',text:'Synthetic title'})
      .mockResolvedValueOnce({action:'finish',answer:'Draft updated in the fixture.'})
    const result=await runPublicBrowserTask({goal:'Draft a synthetic title',url:'',reviewed:true,signal,command,progress:()=>{},planner})
    expect(result.outcome).toBe('finished')
    expect(command.mock.calls.map(c=>c[0])).toEqual(['agent-resume-reviewed','agent-observe','agent-fill','agent-observe'])
    expect(command.mock.calls[2]?.[1]).toEqual({id:'c3',ticket,text:'Synthetic title'})
    expect(()=>observation({...reviewed,text:'Private email john@example.com'})).toThrow()
  })
})
