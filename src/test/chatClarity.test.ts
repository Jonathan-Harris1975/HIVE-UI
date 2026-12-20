import { expect, it } from 'vitest'
import { chatDraftKey, createChatDraftStore } from '../lib/chatDrafts'
import { readFileEvidence } from '../lib/chatFileEvidence'

it('retains a tab draft per conversation and file scope, then clears it without browser storage', () => {
  const store = createChatDraftStore()
  const first = chatDraftKey('a', [])
  const fresh = chatDraftKey(null, [])
  const file = chatDraftKey('a', [{ lane: 'uploads', object_key: 'a.txt' }])
  store.set(first, 'conversation')
  store.set(fresh, 'new draft')
  store.set(file, 'file-specific')
  expect(store.get(first)).toBe('conversation')
  expect(store.get(file)).toBe('file-specific')
  expect(store.get(chatDraftKey('b', []))).toBe('')
  store.removeConversation(null)
  expect(store.get(fresh)).toBe('')
  expect(store.get(first)).toBe('conversation')
  store.removeConversation('a')
  expect(store.get(file)).toBe('')
  store.set(first, 'again')
  store.clear()
  expect(store.get(first)).toBe('')
})

it('shows only server-supplied excerpts with a matching source and valid range', () => {
  const entry = { source_index: 1, excerpt: 'Exact text', excerpt_start: 4, excerpt_end: 14, chunk_index: 0, preview_truncated: false }
  const sources = [{ label: 'sample.txt' }]
  expect(readFileEvidence([entry, entry, { ...entry, source_index: 2 }, { ...entry, excerpt_end: 2 }], sources))
    .toEqual([{ ...entry, label: 'sample.txt' }])
  expect(readFileEvidence(undefined, sources)).toEqual([])
  expect(readFileEvidence([entry], undefined)).toEqual([])
})
