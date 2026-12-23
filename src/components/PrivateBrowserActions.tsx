import { useEffect, useRef, useState } from 'react'
import { runPublicBrowserTask, type BrowserCommand, type TaskResult } from '../lib/publicBrowserTask'
import { StatusBadge } from './StatusBadge'
import { redactedTextIssue } from '../../shared/redacted-analysis'

type BrowserAction = 'navigate' | 'fill'

export function PrivateBrowserActions({ suggestion, model }: { suggestion: string; model?: string }) {
  const [id] = useState(() => {
    const value = new URLSearchParams(window.location.hash.slice(1)).get('browser-actions') || ''
    return /^[a-f0-9-]{36}$/.test(value) ? value : ''
  })
  const channelRef = useRef<BroadcastChannel | null>(null)
  const [connected, setConnected] = useState(false)
  const [notice, setNotice] = useState('Waiting for the private browser…')
  const [kind, setKind] = useState<BrowserAction>('navigate')
  const [value, setValue] = useState('')
  const [publicTask, setPublicTask] = useState(false)
  const [reviewedAvailable,setReviewedAvailable]=useState(false)
  const [reviewedMode,setReviewedMode]=useState(false)
  const [taskUrl, setTaskUrl] = useState('')
  const [goal, setGoal] = useState('')
  const [consent, setConsent] = useState(false)
  const [taskRunning, setTaskRunning] = useState(false)
  const [taskResult, setTaskResult] = useState<TaskResult | null>(null)
  const taskRef = useRef<AbortController | null>(null)
  const pending = useRef<{id:string; resolve:(value:unknown)=>void; reject:(err:Error)=>void} | null>(null)

  useEffect(() => {
    if (!id || !('BroadcastChannel' in window)) return
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
    const channel = new BroadcastChannel('hive-browser-actions:' + id)
    channelRef.current = channel
    const timer = window.setTimeout(() => setNotice('Open Link Chat from your private browser to reconnect.'), 15000)
    channel.onmessage = event => {
      if (event.data?.type === 'connected') {
        window.clearTimeout(timer)
        setConnected(true)
        setPublicTask(event.data.publicTask === true)
        setReviewedAvailable(event.data.reviewedTask === true)
        setNotice(event.data.publicTask === true ? 'Fresh public browser connected. Start a task below.' : 'Connected. Each proposed action needs your approval in the browser tab.')
      } else if (event.data?.type === 'closed') {
        window.clearTimeout(timer)
        setConnected(false)
        taskRef.current?.abort()
        setNotice('The browser tab closed or its link ended.')
      } else if (event.data?.type === 'agent-stopped') {
        taskRef.current?.abort()
        setNotice('Task stopped. Return to the private browser to take control.')
      } else if (event.data?.type === 'agent-result' && pending.current?.id === event.data.requestId) {
        if (event.data.ok === true) pending.current?.resolve(event.data.value)
        else pending.current?.reject(new Error('The action or page could not be safely confirmed. Take control in the browser; if needed, sign in and continue with reviewed context.'))
      } else if (event.data?.type === 'message' && typeof event.data.text === 'string') {
        setNotice(event.data.text.slice(0, 180))
      }
    }
    channel.postMessage({ type:'request' })
    return () => {
      window.clearTimeout(timer)
      if (taskRef.current) { taskRef.current.abort(); channel.postMessage({type:'agent-cancel'}) }
      channel.close()
      if (channelRef.current === channel) channelRef.current = null
    }
  }, [id])

  const command: BrowserCommand = (operation,body,signal) => new Promise((resolve,reject)=>{
    if (!channelRef.current || signal.aborted || pending.current) {reject(new Error('Browser task is no longer connected.'));return}
    const requestId=crypto.randomUUID()
    const cleanup=()=>{
      window.clearTimeout(timer)
      signal.removeEventListener('abort',abort)
      if(pending.current?.id===requestId)pending.current=null
    }
    const abort=()=>{cleanup();reject(new Error('Task stopped.'))}
    const needsReview = operation==='agent-click'||operation==='agent-fill'||(operation==='agent-observe'&&reviewedMode)
    const timer=window.setTimeout(()=>{cleanup();reject(new Error('The browser action was not confirmed in time.'))},needsReview?80000:18000)
    pending.current={id:requestId,resolve:(v)=>{cleanup();resolve(v)},reject:(e)=>{cleanup();reject(e)}}
    signal.addEventListener('abort',abort,{once:true})
    channelRef.current.postMessage({type:'agent-command',operation,body,requestId})
  })
  function stopTask() {
    if (!taskRef.current) return
    taskRef.current.abort()
    channelRef.current?.postMessage({type:'agent-cancel'})
  }
  async function startPublicTask() {
    if (!connected || (!publicTask && !(reviewedAvailable && reviewedMode)) || !consent || taskRef.current) return
    const url=taskUrl.trim(), task=goal.trim()
    try {
      const u=reviewedMode ? null : new URL(url)
      if ((u && (u.protocol!=='https:' || u.search || u.hash || u.username || u.password || u.port)) || redactedTextIssue(task) || task.length>600) {
        throw new Error('Enter a public HTTPS address and a public task without secrets or links.')
      }
    } catch {
      setNotice('Enter a redacted task without credentials, private details or links. Public tasks also require a public HTTPS address.')
      return
    }
    const controller=new AbortController()
    taskRef.current=controller
    setTaskRunning(true);setTaskResult(null)
    const timer=window.setTimeout(()=>controller.abort(),240000)
    try {
      const result=await runPublicBrowserTask({goal:task,url,reviewed:reviewedMode,model,command,signal:controller.signal,progress:setNotice})
      await command('agent-stop',{},controller.signal)
      setTaskResult(result)
      setNotice(result.outcome === 'finished' ? 'Browser task completed. Review the answer and sources.' : 'Owner handoff required. Continue in the private browser.')
    } catch (error) {
      channelRef.current?.postMessage({type:'agent-cancel'})
      setNotice(controller.signal.aborted ? 'Task stopped. Take control in the private browser.' : error instanceof Error ? error.message : 'Task stopped before completion.')
    } finally {
      window.clearTimeout(timer)
      if (taskRef.current===controller)taskRef.current=null
      setTaskRunning(false);setPublicTask(false);setReviewedMode(false);setConsent(false)
    }
  }
  if (!id) return null
  function propose() {
    const text = value.trim()
    if (!connected || !text) return
    if (kind === 'fill' && (new TextEncoder().encode(text).length > 600 || redactedTextIssue(text))) {
      setNotice('Use up to 600 bytes of public or redacted draft text, without links or credentials.')
      return
    }
    channelRef.current?.postMessage({ type:'proposal', kind, value:text })
    setNotice('Return to the private browser tab to review this proposal.')
  }

  return (
    <section aria-label="Linked private browser" className="mx-auto mb-2 max-w-4xl rounded-hive border border-hive-border bg-hive-raised p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Linked private browser</h2>
        <StatusBadge status={connected ? 'ready' : 'unknown'} label={connected ? 'Connected' : 'Not connected'} />
      </div>
      <p role="status" className="mt-1 text-xs text-hive-muted">{notice}</p>
      {connected && !publicTask && !reviewedMode && !taskRunning && reviewedAvailable && (
        <button type="button" className="mt-2 min-h-11 rounded-hive border border-hive-border px-3 text-sm hover:bg-hive-surface"
          onClick={()=>{setReviewedMode(true);setConsent(false)}}>
          Continue with reviewed page context
        </button>
      )}
      {connected && (publicTask || reviewedMode) && (
        <div className="mt-2 space-y-2">
          <h3 className="text-sm font-semibold">{reviewedMode ? "Continue after secure browser handoff" : "Autonomous public website task"}</h3>
          {reviewedMode ? <p className="text-xs text-hive-muted">
            First sign in yourself in the private browser, if needed. HIVE can then continue on the current site.
            Every page excerpt must be redacted and approved in the browser before the ordinary Chat model receives it.
            Passwords, sign-in codes, form values and protected operations are not shared. The model provider may retain the reviewed text.
          </p> : <p className="text-xs text-hive-muted">
            HIVE can follow document links, use public search and expand native sections without repeated approval, up to six steps.
            Other eligible buttons and field text require your review. It stops for sign-in, protected pages and actions outside scope.
            Public task and page text may be processed and logged by your normal HIVE Chat provider. Never enter confidential information.
          </p>}
          {!reviewedMode && <label className="block text-sm">Starting public HTTPS address
            <input type="url" maxLength={512} value={taskUrl} disabled={taskRunning} onChange={event=>setTaskUrl(event.target.value)}
              className="mt-1 block w-full rounded-hive border border-hive-border bg-hive-canvas p-2" placeholder="https://www.gov.uk/" />
          </label>}
          <label className="block text-sm">What should HIVE do?
            <textarea maxLength={600} rows={3} value={goal} disabled={taskRunning} onChange={event=>setGoal(event.target.value)}
              className="mt-1 block w-full rounded-hive border border-hive-border bg-hive-canvas p-2" />
          </label>
          <label className="flex gap-2 text-xs">
            <input type="checkbox" disabled={taskRunning} checked={consent} onChange={event=>setConsent(event.target.checked)} />
            {reviewedMode ? "Only share the redacted page context I review and approve separately." : "Allow public page text to be shared with HIVE Chat. No signed-in content."}
          </label>
          {taskRunning ? <button type="button" className="min-h-11 rounded-hive border border-hive-border px-3 text-sm hover:bg-hive-surface" onClick={stopTask}>Stop task</button> :
            <button type="button" className="min-h-11 rounded-hive bg-hive-accent px-3 text-sm font-semibold text-hive-accent-deep disabled:opacity-50"
              disabled={!consent || !goal.trim() || (!reviewedMode && !taskUrl.trim())}
              onClick={()=>void startPublicTask()}>{reviewedMode ? "Resume reviewed task" : "Run browser task"}</button>}
          {reviewedMode && !taskRunning && <button type="button" className="ml-2 text-xs" onClick={()=>setReviewedMode(false)}>Cancel</button>}
        </div>
      )}
      {taskResult && <div className="mt-3 space-y-2" aria-label="Browser task result">
        <p className="whitespace-pre-wrap text-sm">{taskResult.answer}</p>
        <h3 className="text-xs font-semibold">Pages observed (not necessarily cited by the model)</h3>
        <ul className="list-disc pl-5 text-xs break-all">{taskResult.sources.map(source=><li key={source}>{source}</li>)}</ul>
      </div>}
      {connected && !publicTask && !reviewedMode && !taskRunning && (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap gap-2">
            <button type="button" aria-pressed={kind === 'navigate'} 
              className="aria-pressed:border-hive-accent aria-pressed:bg-hive-surface min-h-11 rounded-hive border border-hive-border px-3 text-sm hover:bg-hive-surface"
              onClick={() => { setKind('navigate'); setValue('') }}>Open a page</button>
            <button type="button" aria-pressed={kind === 'fill'} 
              className="aria-pressed:border-hive-accent aria-pressed:bg-hive-surface min-h-11 rounded-hive border border-hive-border px-3 text-sm hover:bg-hive-surface"
              onClick={() => { setKind('fill'); setValue('') }}>Fill a text field</button>
          </div>
          <label className="block text-sm">
            {kind === 'navigate' ? 'Public HTTPS address' : 'Public or redacted draft text'}
            <textarea value={value} maxLength={600} rows={2} onChange={event => setValue(event.target.value)}
              className="mt-1 block w-full rounded-hive border border-hive-border bg-hive-canvas p-2" />
          </label>
          <div className="flex flex-wrap gap-2">
            {kind === 'fill' && suggestion && (
              <button type="button" className="min-h-11 rounded-hive border border-hive-border px-3 text-sm hover:bg-hive-surface"
                onClick={() => setValue(suggestion.slice(0,600))}>Use latest Chat reply</button>
            )}
            <button type="button" className="min-h-11 rounded-hive bg-hive-accent px-3 text-sm font-semibold text-hive-accent-deep disabled:opacity-50" disabled={!value.trim()}
              onClick={propose}>Propose in browser</button>
          </div>
        </div>
      )}
    </section>
  )
}
