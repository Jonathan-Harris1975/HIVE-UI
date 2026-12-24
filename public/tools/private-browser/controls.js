(() => {
  'use strict'
  const base = '/api/v1/browser-workspace/'
  const close = document.querySelector('#close')
  const panel = document.querySelector('#panel')
  const screen = document.querySelector('#screen')
  const viewport = document.querySelector('#viewport')
  const actualSize = document.querySelector('#actual-size')
  const zoomHint = document.querySelector('#zoom-hint')
  const keys = document.querySelector('#keys')
  const pickExcerpt = document.querySelector('#pick-excerpt')
  const excerptReview = document.querySelector('#excerpt-review')
  const excerptText = document.querySelector('#excerpt-text')
  const shareExcerpt = document.querySelector('#share-excerpt')
  let selectingExcerpt = false, readingExcerpt = false
  let excerptChannel, excerptTimer
  const linkActionChat = document.querySelector('#link-action-chat')
  const actionReview = document.querySelector('#action-review')
  const actionDetail = document.querySelector('#action-detail')
  const actionTarget = document.querySelector('#action-target')
  const prepareAction = document.querySelector('#prepare-action')
  const approveAction = document.querySelector('#approve-action')
  let actionsSupported = false, actionChannel, proposed, targetField, actionBusy = false
  const startTask = document.querySelector('#start-task')
  const takeoverTask = document.querySelector('#takeover-task')
  const agentApproval = document.querySelector('#agent-approval')
  const agentApprovalDetail = document.querySelector('#agent-approval-detail')
  const agentApprove = document.querySelector('#agent-approve-click')
  let pendingApproval = null, approvalTimer
  const contextReview = document.querySelector('#agent-context-review')
  const contextText = document.querySelector('#agent-context-text')
  const contextSource = document.querySelector('#agent-context-source')
  const contextLabels = document.querySelector('#agent-context-labels')
  let pendingContext = null, contextTimer
  let agentReviewed = false
  let agentSupported = false, agentFresh = false, agentRunning = false, agentCancelled = false
  const status = document.querySelector('#status')
  const scope = document.querySelector('#browser-scope')
  const signIn = document.querySelector('#sign-in')
  const resumeKey = 'hive:private-browser:resume:v1'
  const encoder = new TextEncoder()
  const form = document.querySelector('#address-form')
  const address = document.querySelector('#address')
  const navigate = document.querySelector('#navigate')
  const save = document.querySelector('#save')
  const deviceLink = document.querySelector('#device-link')
  const feedback = document.querySelector('#address-status')
  const savedSites = document.querySelector('#saved-sites')
  const bookKey = 'hive:private-browser:urls:v1'
  const bookLimit = 20
  let navigating = false, opening = false, closing = false
  let available = false, publicHttps = false, dynamicViewport = false
  let frameWidth = 1024, frameHeight = 768, sizing = false, resizeTimer

  function validAddress(text) {
    const raw = text.trim()
    if (!raw || encoder.encode(raw).length > 512 || Array.from(raw).some(char => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127) || raw.includes('\\')) return null
    try {
      const candidate = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : 'https://' + raw
      const u = new URL(candidate)
      if (u.protocol !== 'https:' || u.username || u.password || u.port) return null
      if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(u.hostname)) return null
      if (/(?:^|\.)(?:localhost|local|internal|test|invalid|onion|example|home|corp|lan)$/.test(u.hostname)) return null
      return encoder.encode(u.href).length <= 512 ? u : null
    } catch { return null }
  }
  const approved = u => !!u && (publicHttps || u.hostname === 'github.com')
  function bookmark(u) {
    const copy = new URL(u.href)
    copy.search = ''
    copy.hash = ''
    return copy.href
  }
  function readBook() {
    try {
      const list = JSON.parse(localStorage.getItem(bookKey) || '[]')
      if (!Array.isArray(list)) return []
      return [...new Set(list.slice(0, bookLimit).flatMap(raw => {
        if (typeof raw !== 'string') return []
        const url = validAddress(raw)
        return url ? [bookmark(url)] : []
      }))]
    } catch { return [] }
  }
  function refreshBook() {
    const list = readBook()
    savedSites.replaceChildren()
    if (!list.length) {
      const li = document.createElement('li')
      li.textContent = 'No saved sites.'
      savedSites.append(li)
      return
    }
    for (const url of list) {
      const li = document.createElement('li')
      const use = document.createElement('button')
      use.type = 'button'
      use.textContent = url
      use.addEventListener('click', () => { address.value = url; refreshAddress(); address.focus() })
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.textContent = 'Remove'
      remove.setAttribute('aria-label', 'Remove ' + url)
      remove.addEventListener('click', () => {
        try {
          localStorage.setItem(bookKey, JSON.stringify(readBook().filter(value => value !== url)))
          refreshBook()
          feedback.textContent = 'Saved site removed.'
        } catch { feedback.textContent = 'The saved site could not be removed on this device.' }
      })
      li.append(use, remove)
      savedSites.append(li)
    }
  }
  function refreshAddress() {
    const u = validAddress(address.value)
    startTask.hidden = !agentSupported || active
    startTask.disabled = opening || closing || !available
    navigate.disabled = agentRunning || !available || opening || closing || navigating || sizing || readingExcerpt || actionBusy || !approved(u)
    save.disabled = !u
    const onDevice = available && u && !approved(u)
    deviceLink.hidden = !onDevice
    if (onDevice) deviceLink.href = u.href
    else deviceLink.removeAttribute('href')
  }
  signIn.addEventListener('click', () => {
    const u = validAddress(address.value)
    try {
      if (u) sessionStorage.setItem(resumeKey, bookmark(u))
      else sessionStorage.removeItem(resumeKey)
    } catch { /* The user can re-enter the address after signing in. */ }
  })
  try {
    const resumed = sessionStorage.getItem(resumeKey)
    sessionStorage.removeItem(resumeKey)
    const u = resumed ? validAddress(resumed) : null
    if (u) address.value = bookmark(u)
  } catch { /* Keep sign-in usable even when browser storage is unavailable. */ }
  address.addEventListener('input', () => {
    refreshAddress()
    feedback.textContent = ''
  })
  save.addEventListener('click', () => {
    const u = validAddress(address.value)
    if (!u) return
    const saved = bookmark(u)
    try {
      localStorage.setItem(bookKey, JSON.stringify([saved, ...readBook().filter(value => value !== saved)].slice(0, bookLimit)))
      refreshBook()
      feedback.textContent = (u.search || u.hash) ? 'Saved without the query string or fragment.' : 'Site saved on this device.'
    } catch { feedback.textContent = 'This device did not allow the site to be saved.' }
  })
  form.addEventListener('submit', async event => {
    event.preventDefault()
    const u = validAddress(address.value)
    if (agentRunning || !available || opening || closing || !approved(u) || navigating || sizing || readingExcerpt || actionBusy) return
    if (!active && !await start()) return
    if (pending) { feedback.textContent = 'Wait for the current browser action to finish.'; return }
    agentFresh = false
    navigating = true
    clearBrowserProposal()
    clearExcerpt()
    // Stop polling until the remote navigation completes. The old screen
    // should not remain interactive while a different page is loading.
    const epoch = ++version
    frames?.abort()
    screen.removeAttribute('src')
    if (image) URL.revokeObjectURL(image)
    image = ''
    refreshAddress()
    feedback.textContent = 'Opening ' + u.hostname + ' in the private browser…'
    try {
      const r = await request('navigate', { url: u.href }, AbortSignal.timeout(15500))
      if (active && epoch === version && r.status === 401) { signInRequired(); return }
      if (active && epoch === version) {
        const failure = r.ok ? null : await r.json().catch(() => null)
        if (active && epoch === version) {
          if (failure?.code === 'browser_workspace_relay_expired') {
            feedback.textContent = 'The private connection expired. Close and reopen the private browser.'
          } else if (failure?.code === 'browser_workspace_relay_unavailable') {
            feedback.textContent = 'The private network connection is unavailable. No information was sent to Chat.'
          } else feedback.textContent = r.ok ? 'Address opened in the private browser.' : 'The private browser could not open that address.'
        }
      }
    } catch {
      if (active && epoch === version) feedback.textContent = 'The navigation result could not be confirmed.'
    } finally {
      if (epoch === version) {
        navigating = false
        refreshAddress()
        if (active) void showFrames(version)
      }
    }
  })
  const allowed = new Set(['Enter','Backspace','Delete','Tab','Escape','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'])
  let active = false, image = '', pending = 0, frames, version = 0
  let actions = Promise.resolve(), queuedText = null
  const note = text => { status.textContent = text }
  const request = (operation, body, signal, keepalive = false) => fetch(base + operation, {
    method: body === undefined ? 'GET' : 'POST',
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal, keepalive,
  })
  function hide() {
    active = false
    agentFresh = false
    agentRunning = false
    agentCancelled = true
    takeoverTask.hidden = true
    clearAgentApproval()
    clearAgentContext()
    agentReviewed=false
    queuedText = null
    endChatLink()
    clearExcerpt()
    clearTimeout(resizeTimer)
    ++version
    navigating = false
    refreshAddress()
    frames?.abort()
    keys.value = ''
    panel.hidden = true
    screen.removeAttribute('src')
    if (image) URL.revokeObjectURL(image)
    image = ''
  }
  function signInRequired() {
    available = false
    hide()
    feedback.textContent = ''
    scope.textContent = 'Sign in to browse public HTTPS websites inside HIVE.'
    signIn.hidden = false
    note('HIVE sign-in is required. No website will open until you continue.')
  }
  function end(message) {
    if (!active) return
    hide()
    closing = true
    refreshAddress()
    note(message)
    // Do not retry keyboard input or a click when delivery is uncertain.
    void request('close', {}, AbortSignal.timeout(4000), true).then(r => {
      if (r.status === 401) { signInRequired(); return }
      if (!r.ok && r.status !== 404) note('Controls stopped. Remote closure could not be confirmed.')
    }).catch(() => note('Controls stopped. Remote closure could not be confirmed.')).finally(() => {
      closing = false
      refreshAddress()
    })
  }
  async function showFrames(epoch) {
    frames = new AbortController()
    let missed = 0
    while (active && epoch === version) {
      try {
        const r = await request('frame', undefined, AbortSignal.any([frames.signal, AbortSignal.timeout(10500)]))
        if (active && epoch === version && r.status === 401) { signInRequired(); return }
        if (r.status === 503 && missed++ === 0) {
          await new Promise(resolve => setTimeout(resolve, 700))
          continue
        }
        if (!r.ok || r.headers.get('content-type') !== 'image/png') throw new Error('frame unavailable')
        missed = 0
        const png = await r.blob()
        if (png.size < 8 || png.size > 1572864) throw new Error('frame rejected')
        if (!active || epoch !== version) return
        const newer = URL.createObjectURL(png)
        if (image) URL.revokeObjectURL(image)
        screen.src = image = newer
      } catch {
        if (active && epoch === version) end('The remote browser ended or the connection was lost.')
        return
      }
      await new Promise(resolve => setTimeout(resolve, 850))
    }
  }
  function input(value) {
    if (!active || agentRunning || navigating || sizing || readingExcerpt || actionBusy) return
    agentFresh = false
    const epoch = version
    // Merge only consecutive text events that are still waiting locally.
    // This preserves key/click ordering and never modifies or repeats an
    // in-flight request. Each packet remains within the existing byte cap.
    if (value.kind === 'text' && queuedText?.epoch === epoch) {
      const combined = queuedText.value.text + value.text
      if (encoder.encode(combined).length <= 256) {
        queuedText.value.text = combined
        return
      }
    }
    if (pending >= 16) { end('The connection could not keep up. The controls stopped.'); return }
    const entry = { epoch, value }
    queuedText = value.kind === 'text' ? entry : null
    ++pending
    actions = actions.then(async () => {
      if (queuedText === entry) queuedText = null
      if (!active || epoch !== version) return
      const r = await request('input', entry.value, AbortSignal.timeout(4200))
      if (active && epoch === version && r.status === 401) { signInRequired(); return }
      if (!r.ok) throw new Error('input unavailable')
    }).catch(() => {
      if (active && epoch === version) end('A remote action could not be confirmed. The controls stopped.')
    }).finally(() => {
      if (entry.value.kind === 'text') entry.value.text = ''
      --pending
    })
  }
  function locationInFrame(event) {
    const rect = screen.getBoundingClientRect()
    if (!screen.naturalWidth || rect.width <= 0 || rect.height <= 0) return null
    if (dynamicViewport && (screen.naturalWidth !== frameWidth || screen.naturalHeight !== frameHeight)) return null
    const x = Math.floor((event.clientX - rect.left) * frameWidth / rect.width)
    const y = Math.floor((event.clientY - rect.top) * frameHeight / rect.height)
    return x >= 0 && x < frameWidth && y >= 0 && y < frameHeight ? { x, y } : null
  }
  function clearExcerpt() {
    selectingExcerpt = false
    pickExcerpt.setAttribute('aria-pressed','false')
    excerptReview.hidden = true
    excerptText.value = ''
    clearTimeout(excerptTimer)
    excerptChannel?.close()
    excerptChannel = null
  }
  pickExcerpt.addEventListener('click', () => {
    if (agentRunning) return
    agentFresh = false
    selectingExcerpt = !selectingExcerpt
    pickExcerpt.setAttribute('aria-pressed', String(selectingExcerpt))
    note(selectingExcerpt ? 'Tap a paragraph, heading or list item to review it. This tap won’t click the website.' : '')
  })
  async function reviewExcerpt(where) {
    selectingExcerpt = false
    pickExcerpt.setAttribute('aria-pressed','false')
    if (!active || navigating || pending || sizing || readingExcerpt) { note('Wait for the current page action to finish.'); return }
    readingExcerpt = true
    const epoch = ++version
    frames?.abort()
    refreshAddress()
    try {
      const r = await request('excerpt', where, AbortSignal.timeout(14800))
      if (!active || epoch !== version) return
      if (r.status === 401) { signInRequired(); return }
      const result = r.ok ? await r.json() : null
      if (!active || epoch !== version) return
      if (!result || typeof result.text !== 'string' || encoder.encode(result.text).length > 1800) {
        note('No shareable paragraph was found. Try a heading or another paragraph.');
        return
      }
      excerptText.value = result.text
      excerptReview.hidden = false
      note('Review the excerpt before sharing.')
      excerptText.focus()
    } catch { if (active && epoch === version) note('The excerpt could not be read.') }
    finally {
      readingExcerpt = false
      refreshAddress()
      if (active && epoch === version) void showFrames(version)
    }
  }
  document.querySelector('#discard-excerpt').addEventListener('click', () => { clearExcerpt(); note('Excerpt discarded.') })
  function clearBrowserProposal() {
    proposed = null
    targetField = null
    actionReview.hidden = true
    actionDetail.textContent = ''
    actionTarget.textContent = ''
  }
  function endChatLink() {
    clearBrowserProposal()
    actionChannel?.postMessage({type:'closed'})
    actionChannel?.close()
    actionChannel = null
  }
  function clearAgentApproval() {
    clearTimeout(approvalTimer)
    pendingApproval = null
    agentApproval.hidden = true
    agentApprovalDetail.textContent = ''
    agentApprove.disabled = false
    agentApprove.textContent = 'Approve this exact click'
  }
  function clearAgentContext() {
    clearTimeout(contextTimer)
    pendingContext = null
    contextReview.hidden = true
    contextText.value = ''
    contextSource.textContent = ''
    contextLabels.replaceChildren()
  }
  function showAgentContext(channel,rid,value) {
    clearAgentContext()
    pendingContext={channel,rid,value}
    contextText.value=value.text
    contextSource.textContent='Current page: '+value.source
    for(const [kind,items] of [['link',value.links],['control',value.controls]]){
      for(const item of items){
        const row=document.createElement('label'),box=document.createElement('input')
        box.type='checkbox';box.checked=true;box.dataset.kind=kind;box.dataset.id=item.id
        row.append(box,document.createTextNode(' '+item.label))
        contextLabels.append(row,document.createElement('br'))
      }
    }
    contextReview.hidden=false
    note('Task paused. Review and redact the page text and selected labels before sharing.')
    contextTimer=setTimeout(cancelAgent,55000)
  }
  document.querySelector('#agent-context-decline').addEventListener('click',cancelAgent)
  document.querySelector('#agent-context-share').addEventListener('click',()=>{
    const current=pendingContext
    if(!current||!active||!agentRunning||!agentReviewed||agentCancelled||current.channel!==actionChannel)return
    const value=current.value
    const selected=new Set(Array.from(contextLabels.querySelectorAll('input:checked')).map(box=>box.dataset.id))
    const text=contextText.value.trim()
    if(!text||encoder.encode(text).length>4096){note('Enter bounded redacted page text before sharing.');return}
    // Only reviewed text and the explicitly retained labels leave the viewer.
    // The Chat side repeats credential/identifier checks before any model call.
    const reviewed={...value,text,links:value.links.filter(l=>selected.has(l.id)),controls:value.controls.filter(c=>selected.has(c.id)),ownerReviewed:true}
    clearAgentContext()
    current.channel.postMessage({type:'agent-result',requestId:current.rid,ok:true,value:reviewed})
    note('Reviewed context shared with HIVE Chat. You can stop the task at any time.')
  })
  function cancelAgent() {
    if (!agentRunning) return
    agentCancelled = true
    clearAgentApproval()
    clearAgentContext()
    actionChannel?.postMessage({type:'agent-stopped'})
    if (!actionBusy) void finishAgent()
    else note('Stopping the task after the current action finishes…')
  }
  async function finishAgent() {
    if (!active || !agentRunning) return
    actionBusy = true
    try {
      const r = await request('agent-stop',{},AbortSignal.timeout(12000))
      if (r.status === 401) { signInRequired(); return }
      if (!r.ok) throw new Error('stop unconfirmed')
      note('Browser task stopped. You can now take control; no further page context is sent to Chat.')
    } catch { end('The task could not confirm safe handoff. The browser was closed.'); return }
    finally {
      clearAgentApproval()
      clearAgentContext()
      agentReviewed=false
      agentRunning = false
      agentFresh = false
      agentCancelled = false
      takeoverTask.hidden = true
      actionBusy = false
      refreshAddress()
      queueResize()
    }
  }
  takeoverTask.addEventListener('click',cancelAgent)
  async function handleAgentCommand(channel,data) {
    const op=data.operation, rid=data.requestId
    if (!/^[a-f0-9-]{36}$/.test(rid || '') || !['agent-start','agent-observe','agent-follow','agent-stop','agent-search','agent-expand','agent-click','agent-resume-reviewed','agent-fill'].includes(op))return
    const send = payload => channel.postMessage({type:'agent-result',requestId:rid,...payload})
    if (pendingApproval || pendingContext || !agentSupported || !active || agentCancelled || actionBusy || pending || navigating || sizing || readingExcerpt || proposed) {
      send({ok:false});return
    }
    if (op === 'agent-resume-reviewed') {
      if (agentRunning || agentFresh) {send({ok:false});return}
      agentReviewed=true
      agentRunning=true
      takeoverTask.hidden=false
      note('Reviewed-context task started. Each page disclosure requires your approval.')
    } else if (op === 'agent-start') {
      if (!agentFresh || agentRunning || typeof data.body?.url !== 'string' || !validAddress(data.body.url)) {send({ok:false}); return}
      agentFresh=false
      agentReviewed=false
      agentRunning=true
      takeoverTask.hidden=false
      note('HIVE Chat is operating this fresh public browser. Stop task to take control.')
    } else if (!agentRunning) {send({ok:false});return}
    actionBusy = true
    const epoch = ++version
    frames?.abort()
    refreshAddress()
    try {
      const r = await request(op==='agent-click'?'agent-review-click':op==='agent-fill'?'agent-review-fill':op,data.body,AbortSignal.timeout(15500))
      if (!active || epoch !== version || channel !== actionChannel) return
      if (r.status === 401) { signInRequired(); return }
      if (agentCancelled) {send({ok:false});return}
      if (!r.ok) {
        send({ok:false})
        agentCancelled=true
        return
      }
      const value = ['agent-observe','agent-click','agent-fill'].includes(op) ? await r.json() : null
      if (agentCancelled || !active || epoch !== version) {send({ok:false});return}
      if (op === 'agent-observe' && typeof value?.source === 'string') {
        address.value = value.source
        feedback.textContent = 'Opened by HIVE Chat.'
      }
      if(op==='agent-observe'){
        if(!value || value.reviewed!==agentReviewed || typeof value.text!=='string' || !Array.isArray(value.links) || !Array.isArray(value.controls)){
          send({ok:false});agentCancelled=true;return
        }
        if(agentReviewed){showAgentContext(channel,rid,value);return}
      }
      if(op==='agent-click'||op==='agent-fill'){
        if(!value || typeof value.label!=='string' || typeof value.source!=='string' || !/^[a-f0-9]{48}$/.test(value.ticket)) {
          send({ok:false});agentCancelled=true;return
        }
        if(op==='agent-fill'&&(typeof value.text!=='string'||value.text!==data.body?.text)){send({ok:false});agentCancelled=true;return}
        pendingApproval={channel,rid,ticket:value.ticket}
        agentApprovalDetail.textContent=op==='agent-fill'?'Replace the text in “'+value.label+'” on '+value.source+' with: '+value.text+'?':'Click “'+value.label+'” on '+value.source+'?'
        agentApprove.textContent=op==='agent-fill'?'Approve this exact insertion':'Approve this exact click'
        agentApproval.hidden=false
        approvalTimer=setTimeout(cancelAgent,55000)
        note('Task paused for your approval.')
        return
      }
      send({ok:true,value})
      if(op==='agent-stop'){
        agentRunning=false
        agentReviewed=false
        takeoverTask.hidden=true
        note('Task ended. You can take control of the private browser.')
        queueResize()
      }
    } catch {send({ok:false});agentCancelled=true}
    finally {
      actionBusy=false
      refreshAddress()
      if(active && epoch===version)void showFrames(version)
      if(agentCancelled && active && agentRunning)void finishAgent()
    }
  }
  document.querySelector('#agent-decline-click').addEventListener('click',cancelAgent)
  agentApprove.addEventListener('click',async ()=>{
    const approved=pendingApproval
    if(!approved||!active||!agentRunning||agentCancelled||actionBusy||approved.channel!==actionChannel)return
    clearAgentApproval()
    actionBusy=true
    const epoch=++version
    frames?.abort()
    refreshAddress()
    let ok=false
    try{
      const r=await request('agent-approve-click',{ticket:approved.ticket},AbortSignal.timeout(15500))
      if(r.status===401){signInRequired();return}
      ok=r.ok&&!agentCancelled&&active&&epoch===version
    }catch{}
    finally{
      actionBusy=false
      if(active&&epoch===version){
        approved.channel.postMessage({type:'agent-result',requestId:approved.rid,ok})
        if(!ok)agentCancelled=true
        refreshAddress()
        void showFrames(version)
        if(agentCancelled)void finishAgent()
      }
    }
  })
  startTask.addEventListener('click', async () => {
    if (!agentSupported || active || opening || closing || !available) return
    if(await start()){
      agentFresh=true
      note('Fresh public browser ready. Select Link Chat to enter a task.')
      void showFrames(version)
    }
  })
  function openChatLink() {
    if (!actionsSupported || !active || agentRunning) return ''
    endChatLink()
    const id = crypto.randomUUID()
    const channel = new BroadcastChannel('hive-browser-actions:' + id)
    actionChannel = channel
    channel.onmessage = event => {
      if (!active || actionChannel !== channel) return
      const data = event.data
      if (data?.type === 'request') { channel.postMessage({type:'connected',publicTask:agentSupported && agentFresh,reviewedTask:agentSupported}); return }
      if (data?.type === 'agent-command') {
        void handleAgentCommand(channel,data)
        return
      }
      if (data?.type === 'agent-cancel') {
        cancelAgent()
        return
      }
      if (agentRunning || data?.type !== 'proposal' || typeof data.value !== 'string' || proposed || actionBusy || navigating || sizing) return
      agentFresh = false
      const value = data.value.trim()
      if (data.kind === 'navigate') {
        const u = validAddress(value)
        if (!approved(u) || u.search || u.hash) {
          channel.postMessage({type:'message',text:'Enter a public HTTPS page address without a query or fragment.'})
          return
        }
        proposed = {kind:'navigate', value:u.href}
        actionDetail.textContent = 'Open this address in the current private browser:\n' + u.href
        approveAction.textContent = 'Open this address'
        approveAction.disabled = false
        prepareAction.hidden = true
      } else if (data.kind === 'fill') {
        if (!value || encoder.encode(value).length > 600) {
          channel.postMessage({type:'message',text:'Enter up to 600 UTF-8 bytes of public or redacted draft text.'})
          return
        }
        proposed = {kind:'fill',value}
        actionDetail.textContent = value
        actionTarget.textContent = 'Tap a non-sensitive field on the webpage, then review the focused field. Some sites save text as you type.'
        approveAction.textContent = 'Insert reviewed text'
        approveAction.disabled = true
        prepareAction.hidden = false
      } else return
      actionReview.hidden = false
      channel.postMessage({type:'message',text:'Proposal is ready to review in the private browser. Nothing has run.'})
    }
    return id
  }
  linkActionChat.addEventListener('click', () => {
    const id = openChatLink()
    if (id) window.open('/chat#browser-actions=' + id, '_blank', 'noopener,noreferrer')
  })
  document.querySelector('#discard-action').addEventListener('click', () => {
    clearBrowserProposal()
    actionChannel?.postMessage({type:'message',text:'Proposal was discarded.'})
  })
  async function runFieldAction(operation, payload) {
    actionBusy = true
    const epoch = ++version
    frames?.abort()
    approveAction.disabled = true
    prepareAction.disabled = true
    refreshAddress()
    try {
      const r = await request(operation, payload, AbortSignal.timeout(14800))
      if (!active || epoch !== version) return
      if (r.status === 401) { signInRequired(); return }
      if (operation === 'draft-field') {
        const value = r.ok ? await r.json() : null
        if (!active || epoch !== version || !proposed) return
        if (!value || typeof value.origin !== 'string' || typeof value.label !== 'string' || !/^[a-f0-9]{48}$/.test(value.ticket)) {
          actionTarget.textContent = 'An eligible field could not be confirmed. Tap a normal text field and try again.'
          return
        }
        targetField = value
        actionTarget.textContent = 'Insert into ' + (value.label || 'the selected text field') + ' on ' + value.origin +
          '? This will not press Submit. The website may save edits automatically.'
        approveAction.disabled = false
      } else {
        clearBrowserProposal()
        actionChannel?.postMessage({type:'message',text:r.ok ? 'Approved text was inserted. No submit click was sent.' : 'Insertion was not confirmed. Nothing will be retried automatically.'})
        note(r.ok ? 'Text inserted. Review the website before submitting.' : 'Insertion was not confirmed. Check the field before trying again.')
      }
    } catch {
      clearBrowserProposal()
      note('The action result could not be confirmed. Check the page before trying again.')
    } finally {
      actionBusy = false
      prepareAction.disabled = false
      refreshAddress()
      if (active && epoch === version) void showFrames(version)
    }
  }
  prepareAction.addEventListener('click', () => {
    if (!active || agentRunning || proposed?.kind !== 'fill' || actionBusy || pending || navigating || sizing || readingExcerpt) return
    targetField = null
    void runFieldAction('draft-field', {})
  })
  approveAction.addEventListener('click', () => {
    if (!active || agentRunning || !proposed || actionBusy || pending || navigating || sizing || readingExcerpt) return
    if (proposed.kind === 'navigate') {
      address.value = proposed.value
      clearBrowserProposal()
      refreshAddress()
      form.requestSubmit()
    } else if (targetField) {
      const ticket = targetField.ticket
      targetField = null
      void runFieldAction('draft-fill', {ticket,text:proposed.value})
    }
  })

  shareExcerpt.addEventListener('click', () => {
    if (!active || excerptReview.hidden || excerptChannel) return
    const text = excerptText.value.trim()
    if (!text || encoder.encode(text).length > 1800) { note('Enter a shorter redacted excerpt.'); return }
    // Broadcast only after a click, to a one-use, same-origin inbox. The address holds only the random ticket.
    const ticket = crypto.randomUUID()
    excerptChannel = new BroadcastChannel('hive-browser-excerpt:' + ticket)
    excerptChannel.onmessage = event => {
      if (event.data === 'request') excerptChannel?.postMessage({ text })
      if (event.data === 'received') { clearExcerpt(); note('Excerpt opened as a HIVE Chat draft.') }
    }
    excerptTimer = setTimeout(() => {
      excerptChannel?.close()
      excerptChannel = null
      note('The Chat tab did not confirm receipt. Tap Open Chat draft to try again.')
    }, 15000)
    const linked = openChatLink()
    const fragment = 'browser-excerpt=' + ticket + (linked ? '&browser-actions=' + linked : '')
    window.open('/chat#' + fragment, '_blank', 'noopener,noreferrer')
  })

  screen.addEventListener('click', event => {
    const where = locationInFrame(event)
    if (selectingExcerpt) { if (where) void reviewExcerpt(where); return }
    if (where) {
      input({ kind: 'click', ...where })
      keys.focus({ preventScroll: true })
    }
  })
  let scrolledAt = 0
  screen.addEventListener('wheel', event => {
    const where = locationInFrame(event)
    if (!where || Date.now() < scrolledAt + 240) return
    scrolledAt = Date.now()
    const dy = Math.max(-1200, Math.min(1200, Math.round(event.deltaY)))
    if (dy) input({ kind: 'scroll', ...where, dy })
  }, { passive: true })
  keys.addEventListener('input', () => {
    const text = keys.value
    keys.value = ''
    if (!text.length || encoder.encode(text).length > 256) return
    input({ kind: 'text', text })
  })
  for (const event of ['paste', 'drop']) keys.addEventListener(event, e => e.preventDefault())
  keys.addEventListener('keydown', event => {
    if (!allowed.has(event.key) || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.key === 'Tab') return
    event.preventDefault()
    input({ kind: 'key', key: event.key })
  })
  for (const button of document.querySelectorAll('[data-key]')) button.addEventListener('click', () => input({ kind: 'key', key: button.dataset.key }))
  async function start() {
    opening = true
    refreshAddress()
    note('Starting the private browser…')
    try {
      const r = await request('open', {}, AbortSignal.timeout(45000))
      if (!r.ok) {
        if (r.status === 401) {
          signInRequired()
        } else if (r.status === 409) {
          note('A private browser session is already open or today’s start limit was reached.')
        } else {
          note('The private browser could not start. No website was opened.')
        }
        return false
      }
      active = true
      agentFresh = true
      panel.hidden = false
      frameWidth = 1024
      frameHeight = 768
      screen.width = frameWidth
      screen.height = frameHeight
      await resizeViewport(false)
      if (active) note('Tap a field on the remote page before typing.')
      return active
    } catch {
      note('The private browser did not confirm startup. No website was opened.')
      return false
    } finally {
      opening = false
      refreshAddress()
    }
  }
  // Android standalone mode can report a layout viewport taller than the
  // visible window. Fit all shell rows to the visual viewport (no new requests).
  function fitShell() {
    const visual = window.visualViewport
    if (visual && Math.abs(visual.scale - 1) > .01) return
    const height = Math.floor(Math.min(window.innerHeight, visual?.height ?? window.innerHeight))
    const top = Math.max(0, Math.floor(visual?.offsetTop ?? 0))
    if (Number.isFinite(height) && height > 0) {
      document.documentElement.style.setProperty('--viewer-height', height + 'px')
      document.documentElement.style.setProperty('--viewer-top', top + 'px')
    }
  }
  function viewportSize() {
    if (viewport.classList.contains('actual-size')) return { width: 1024, height: 768 }
    const width = Math.max(280, Math.min(1024, Math.floor(viewport.clientWidth)))
    const height = Math.max(220, Math.min(768, Math.floor(document.body.clientHeight * .68)))
    // The on-screen keyboard must not continually resize the remote page while typing.
    return { width, height: document.activeElement === keys && width === frameWidth ? frameHeight : height }
  }

  async function resizeViewport(resumeFrames = true) {
    if (!active || agentRunning || !dynamicViewport) return
    const target = viewportSize()
    if (target.width === frameWidth && target.height === frameHeight) return
    sizing = true
    const epoch = ++version
    frames?.abort()
    screen.removeAttribute('src')
    if (image) URL.revokeObjectURL(image)
    image = ''
    refreshAddress()
    note('Resizing private browser…')
    try {
      const r = await request('resize', target, AbortSignal.timeout(13400))
      if (!active || epoch !== version) return
      if (r.status === 401) { signInRequired(); return }
      if (!r.ok) throw new Error('viewport unavailable')
      frameWidth = target.width
      frameHeight = target.height
      screen.width = frameWidth
      screen.height = frameHeight
      note('')
    } catch {
      if (active && epoch === version) end('The browser could not confirm the new size. The session was closed for safety.')
    } finally {
      sizing = false
      refreshAddress()
      if (active && epoch === version && resumeFrames) void showFrames(version)
    }
  }

  function queueResize() {
    clearTimeout(resizeTimer)
    if (!active || !dynamicViewport) return
    resizeTimer = setTimeout(() => {
      if (!active) return
      if (agentRunning) return
      if (opening || navigating || sizing || pending || readingExcerpt || actionBusy) { queueResize(); return }
      void resizeViewport()
    }, 240)
  }
  new ResizeObserver(queueResize).observe(viewport)
  function onWindowResize() { fitShell(); queueResize() }
  window.addEventListener('resize', onWindowResize)
  window.visualViewport?.addEventListener('resize', onWindowResize)
  window.visualViewport?.addEventListener('scroll', fitShell)
  fitShell()
  keys.addEventListener('blur', queueResize)

  actualSize.addEventListener('click', () => {
    const zoomed = viewport.classList.toggle('actual-size')
    actualSize.setAttribute('aria-pressed', String(zoomed))
    actualSize.textContent = zoomed ? 'Fit to screen' : dynamicViewport ? 'Desktop size' : 'Actual size'
    zoomHint.hidden = !zoomed
    viewport.scrollTo(0, 0)
    queueResize()
  })
  close.addEventListener('click', () => end('Private browser closed on this device.'))
  window.addEventListener('pagehide', () => {
    if (!active) return
    hide()
    void request('close', {}, undefined, true).catch(() => {})
  })
  refreshBook()
  refreshAddress()
  void request('status', undefined, AbortSignal.timeout(6000)).then(async r => {
    if (r.status === 401) { signInRequired(); return }
    if (!r.ok) { note('Private browsing is off.'); return }
    const capability = await r.json()
    if (capability.available !== true) { note('Private browsing is off.'); return }
    publicHttps = capability.public_https === true
    pickExcerpt.hidden = !(publicHttps && capability.excerpt_review === true && 'BroadcastChannel' in window)
    agentSupported = publicHttps && capability.public_task_agent === true && 'BroadcastChannel' in window
    actionsSupported = publicHttps && capability.approved_actions === true && 'BroadcastChannel' in window
    linkActionChat.hidden = !actionsSupported
    dynamicViewport = publicHttps && capability.dynamic_viewport === true
    viewport.classList.toggle('responsive', dynamicViewport)
    if (dynamicViewport) actualSize.textContent = 'Desktop size'
    scope.textContent = publicHttps
      ? 'Open public HTTPS websites inside HIVE. Local and private network addresses are blocked.'
      : 'The private browser opens GitHub. Other public sites can be saved here and opened on this device.'
    available = true
    refreshAddress()
    note('')
  }).catch(() => note('Private browsing is unavailable.'))
})()
