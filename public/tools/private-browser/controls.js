(() => {
  'use strict'
  const base = '/api/v1/browser-workspace/'
  const open = document.querySelector('#open')
  const close = document.querySelector('#close')
  const panel = document.querySelector('#panel')
  const screen = document.querySelector('#screen')
  const keys = document.querySelector('#keys')
  const status = document.querySelector('#status')
  const encoder = new TextEncoder()
  const allowed = new Set(['Enter','Backspace','Delete','Tab','Escape','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'])
  let active = false, image = '', pending = 0, frames, version = 0
  let actions = Promise.resolve()
  const note = text => { status.textContent = text }
  const request = (operation, body, signal, keepalive = false) => fetch(base + operation, {
    method: body === undefined ? 'GET' : 'POST',
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal, keepalive,
  })
  function hide() {
    active = false
    ++version
    frames?.abort()
    keys.value = ''
    panel.hidden = true
    screen.removeAttribute('src')
    if (image) URL.revokeObjectURL(image)
    image = ''
  }
  function end(message) {
    if (!active) return
    hide()
    open.disabled = true
    note(message)
    // Do not retry keyboard input or a click when delivery is uncertain.
    void request('close', {}, AbortSignal.timeout(4000), true).then(r => {
      if (r.ok) open.disabled = false
      else note('Controls stopped. Remote closure could not be confirmed.')
    }).catch(() => note('Controls stopped. Remote closure could not be confirmed.'))
  }
  async function showFrames(epoch) {
    frames = new AbortController()
    while (active && epoch === version) {
      try {
        const r = await request('frame', undefined, AbortSignal.any([frames.signal, AbortSignal.timeout(4000)]))
        if (!r.ok || r.headers.get('content-type') !== 'image/png') throw new Error('frame unavailable')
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
    if (!active) return
    if (pending >= 16) { end('The connection could not keep up. The controls stopped.'); return }
    const epoch = version
    ++pending
    actions = actions.then(async () => {
      if (!active || epoch !== version) return
      const r = await request('input', value, AbortSignal.timeout(4200))
      if (!r.ok) throw new Error('input unavailable')
    }).catch(() => {
      if (active && epoch === version) end('A remote action could not be confirmed. The controls stopped.')
    }).finally(() => { --pending })
  }
  function locationInFrame(event) {
    const rect = screen.getBoundingClientRect()
    if (!screen.naturalWidth || rect.width <= 0 || rect.height <= 0) return null
    const x = Math.floor((event.clientX - rect.left) * 1024 / rect.width)
    const y = Math.floor((event.clientY - rect.top) * 768 / rect.height)
    return x >= 0 && x < 1024 && y >= 0 && y < 768 ? { x, y } : null
  }
  screen.addEventListener('click', event => {
    const where = locationInFrame(event)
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
  open.addEventListener('click', async () => {
    open.disabled = true
    note('Opening the private browser…')
    try {
      const r = await request('open', {}, AbortSignal.timeout(28000))
      if (!r.ok) { note(r.status === 409 ? 'A private browser session is already open.' : 'The private browser could not be opened.'); return }
      active = true
      panel.hidden = false
      note('Private browser open. Tap the remote page to focus a field.')
      close.focus()
      void showFrames(++version)
    } catch { note('The private browser could not be opened.') }
    finally { if (!active) open.disabled = false }
  })
  close.addEventListener('click', () => end('Private browser closed on this device.'))
  window.addEventListener('pagehide', () => {
    if (!active) return
    hide()
    void request('close', {}, undefined, true).catch(() => {})
  })
  void request('status', undefined, AbortSignal.timeout(6000)).then(async r => {
    if (r.status === 401) { note('Sign in to HIVE to use the private browser.'); return }
    if (!r.ok || (await r.json()).available !== true) { note('Private browsing is off.'); return }
    note('Private browser available.')
    open.disabled = false
  }).catch(() => note('Private browsing is unavailable.'))
})()
