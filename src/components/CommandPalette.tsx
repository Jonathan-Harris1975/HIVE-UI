import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Search, X } from 'lucide-react'
import { createPortal } from 'react-dom'
import { searchWorkspace, type WorkspaceSearchItem } from '../lib/workspace-search'

interface Props {
  items: WorkspaceSearchItem[]
  onClose: () => void
  onSelect: (item: WorkspaceSearchItem) => Promise<void> | void
}

export function CommandPalette({ items, onClose, onSelect }: Props) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const results = searchWorkspace(items, query)
  const selected = Math.min(index, Math.max(0, results.length - 1))
  const activeId = results.length ? `hive-command-${selected}` : undefined
  useEffect(() => { if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' }) }, [activeId])
  useEffect(() => {
    const element = dialog.current
    const prior = document.activeElement as HTMLElement | null
    element?.showModal()
    input.current?.focus()
    return () => { element?.close(); prior?.focus() }
  }, [])
  async function select(item: WorkspaceSearchItem) {
    if (busy) return
    setBusy(true)
    setError('')
    try { await onSelect(item) } catch {
      setError('Could not open that item. Try again.')
    } finally { setBusy(false) }
  }
  function keydown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (results.length) setIndex((selected + results.length + (event.key === 'ArrowDown' ? 1 : -1)) % results.length)
    } else if (event.key === 'Enter' && results[selected] && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void select(results[selected])
    }
  }
  return createPortal(
    <dialog ref={dialog} aria-label="Command palette" onCancel={event => { event.preventDefault(); if (!busy) onClose() }}
      className="hive-command-palette w-[min(480px,calc(100vw-24px))] max-h-[80dvh] overflow-y-auto rounded-hive border border-hive-border bg-hive-panel p-3 text-hive-text">
      <div className="flex items-center gap-2 border-b border-hive-border pb-2">
        <Search className="h-5 w-5 shrink-0 text-cyan-300" aria-hidden="true" />
        <input ref={input} value={query} onChange={event => { setQuery(event.target.value); setIndex(0); setError('') }}
          onKeyDown={keydown} aria-label="Search workspace" placeholder="Find pages, chats, reports…" autoComplete="off"
          role="combobox" aria-expanded="true" aria-autocomplete="list" aria-activedescendant={activeId}
          aria-controls="hive-command-results" className="min-h-11 min-w-0 flex-1 bg-transparent text-base outline-none" />
        <button type="button" aria-label="Close command palette" disabled={busy} onClick={onClose}
          className="grid min-h-11 min-w-11 place-items-center rounded-hive"><X className="h-5 w-5" /></button>
      </div>
      <ul id="hive-command-results" role="listbox" aria-label="Search results" className="mt-2 grid gap-1">
        {results.map((item, i) => <li key={item.conversationId ?? item.to} role="presentation">
          <button id={`hive-command-${i}`} role="option" aria-selected={i === selected} tabIndex={-1}
            type="button" disabled={busy} onClick={() => void select(item)} data-selected={i === selected}
            className="hive-command-result flex min-h-11 w-full items-center justify-between gap-3 rounded-hive px-3 text-left text-sm">
            <span className="min-w-0 break-words">{item.label}</span>
            {item.kind && <span className="shrink-0 text-xs text-hive-muted">{item.kind}</span>}
          </button>
        </li>)}
      </ul>
      {busy && <p role="status" className="p-3 text-sm text-hive-muted">Opening item…</p>}
      {error && <p role="alert" className="p-3 text-sm text-rose-200">{error}</p>}
      {!results.length && <p role="status" className="p-3 text-sm text-hive-muted">No matching items.</p>}
    </dialog>, document.body,
  )
}
