// Self-contained static page. No API, network, upload, storage or telemetry.
(() => {
  const maxSource = 128 * 1024
  const maxCopy = 4096
  const encoder = new TextEncoder()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const text = document.getElementById('copy')
  const file = document.getElementById('source-file')
  const mask = document.getElementById('mask')
  const selection = document.getElementById('selection')
  const clear = document.getElementById('clear')
  const review = document.getElementById('review')
  const copy = document.getElementById('copy-reviewed')
  const status = document.getElementById('status')
  const patterns = [
    /-----BEGIN [A-Z0-9 ]{0,55}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,55}PRIVATE KEY(?: BLOCK)?-----|$)/gi,
    /\b(?:password|passwd|authorization|cookie|api[ _-]?key|access[ _-]?token|client[ _-]?secret)\b[ \t]*[:=][^\r\n]*/gi,
    /\b(?:gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{26,}|sk-[a-z0-9_-]{20,}|xox[baprs]-[a-z0-9-]{18,})\b/gi,
    /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
    /\b(?:bearer|basic)[ \t]+[a-z0-9_./+=~-]{12,}/gi,
    /\beyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}/gi,
    /\b[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,63}\b/gi,
    /(?:\b[a-z][a-z0-9+.-]{0,18}:\/\/|\bwww\.)[^\s<>]+/gi,
    /(?:\+\d{1,3}[ .-]?)?(?:\(\d{2,5}\)|\b\d{2,5})[ .-]\d{2,5}[ .-]\d{3,7}\b/g,
  ]
  let revision = 0
  const bytes = () => encoder.encode(text.value).byteLength
  function sync(message) {
    const valid = Boolean(text.value.trim()) && bytes() <= maxCopy
    review.disabled = !valid
    copy.disabled = !valid || !review.checked
    mask.disabled = !text.value
    selection.disabled = !text.value
    clear.disabled = !text.value
    status.textContent = message ?? (bytes() + ' of ' + maxCopy + ' bytes for HIVE.')
  }
  function change(message) {
    revision++
    review.checked = false
    sync(message)
  }
  function reset() {
    text.value = ''
    file.value = ''
    change('Editor cleared. This does not clear your system clipboard.')
  }
  file.addEventListener('change', async () => {
    const item = file.files?.[0]
    file.value = ''
    if (!item) return
    const current = ++revision
    review.checked = false
    if (!/\.(?:txt|md|csv|json)$/i.test(item.name) || item.size > maxSource) {
      sync('Open a plain-text file of 128 KiB or less.')
      return
    }
    sync('Reading the file on this device…')
    try {
      const value = decoder.decode(await item.arrayBuffer())
      if (current !== revision) return
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) throw new Error()
      text.value = value
      change('Text opened locally. Review and redact before copying.')
    } catch {
      if (current === revision) sync('This file is not valid UTF-8 plain text.')
    }
  })
  text.addEventListener('input', () => change())
  review.addEventListener('change', () => sync())
  mask.addEventListener('click', () => {
    const before = text.value
    if (bytes() > maxSource) return sync('Shorten the original before masking.')
    let next = before.normalize('NFKC')
    for (const pattern of patterns) next = next.replace(pattern, '[REDACTED]')
    text.value = next
    change(next === before ? 'No common patterns found. Check the text yourself.' : 'Common patterns masked. Check the whole copy yourself.')
  })
  selection.addEventListener('click', () => {
    if (text.selectionStart === text.selectionEnd) return sync('Select text in the editor first.')
    text.setRangeText('[REDACTED]', text.selectionStart, text.selectionEnd, 'end')
    text.focus()
    change('Selection replaced. Check the whole copy yourself.')
  })
  copy.addEventListener('click', async () => {
    if (!review.checked || review.disabled || bytes() > maxCopy) return
    const current = revision
    try {
      await navigator.clipboard.writeText(text.value)
      if (current === revision) sync('Reviewed text copied. Nothing was sent to HIVE.')
    } catch {
      if (current !== revision) return
      text.focus()
      text.select()
      sync('Reviewed text selected. Use your device’s Copy command.')
    }
  })
  clear.addEventListener('click', reset)
  window.addEventListener('pagehide', reset)
  window.addEventListener('pageshow', event => { if (event.persisted) reset() })
  text.disabled = false
  file.disabled = false
  sync()
})()
