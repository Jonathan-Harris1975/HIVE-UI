import type { ConversationSummary } from '../types/api'

export interface WorkspaceSearchItem {
  to: string
  label: string
  kind?: 'Conversation' | 'Repository' | 'Report' | 'Tool'
  conversationId?: string
  keywords?: string
}

export function searchWorkspace(items: readonly WorkspaceSearchItem[], query: string): WorkspaceSearchItem[] {
  const terms = query.trim().toLocaleLowerCase('en-GB').split(/\s+/).filter(Boolean)
  if (!terms.length) return items.filter(item => !item.kind)
  return items.filter(item => {
    const haystack = [item.label, item.kind, item.keywords].filter(Boolean).join(' ').toLocaleLowerCase('en-GB')
    return terms.every(term => haystack.includes(term))
  }).sort((a, b) => Number(Boolean(a.kind)) - Number(Boolean(b.kind))).slice(0, 40)
}

const dayFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Europe/London' })

export function groupConversations(conversations: readonly ConversationSummary[], pinned: readonly string[]) {
  const groups = new Map<string, ConversationSummary[]>()
  const pinnedSet = new Set(pinned)
  const timestamp = (item: ConversationSummary) => Date.parse(item.updated_at || item.created_at || '') || 0
  for (const item of [...conversations].sort((a, b) => timestamp(b) - timestamp(a))) {
    const date = new Date(item.updated_at || item.created_at || '')
    const group = pinnedSet.has(item.id) ? 'Pinned' : Number.isFinite(date.getTime()) ? dayFormat.format(date) : 'Date unavailable'
    const entries = groups.get(group) ?? []
    entries.push(item)
    groups.set(group, entries)
  }
  return [...groups].sort(([a], [b]) => Number(b === 'Pinned') - Number(a === 'Pinned'))
}
