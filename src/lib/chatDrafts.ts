import type { FileSourceSelection } from '../types/api'

export function chatDraftKey(conversationId: string | null, files: FileSourceSelection[]): string {
  const sources = files.map(({ lane, object_key }) => JSON.stringify([lane, object_key])).sort()
  return (conversationId === null ? 'new' : 'conversation:' + JSON.stringify(conversationId)) + '|' + JSON.stringify(sources)
}

export function createChatDraftStore() {
  const drafts = new Map<string, string>()
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach(listener => listener())
  return {
    get: (key: string) => drafts.get(key) ?? '',
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(key: string, value: string) {
      if ((drafts.get(key) ?? '') === value) return
      drafts.delete(key)
      if (value) drafts.set(key, value)
      if (drafts.size > 24) {
        const oldest = drafts.keys().next()
        if (!oldest.done) drafts.delete(oldest.value)
      }
      notify()
    },
    removeConversation(id: string | null) {
      const prefix = (id === null ? 'new' : 'conversation:' + JSON.stringify(id)) + '|'
      for (const key of drafts.keys()) {
        if (key.startsWith(prefix)) drafts.delete(key)
      }
      notify()
    },
    clear() {
      if (!drafts.size) return
      drafts.clear()
      notify()
    },
  }
}
