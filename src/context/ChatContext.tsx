import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { apiFetch } from '../lib/api'
import { createChatDraftStore } from '../lib/chatDrafts'
import type {
  ConversationListResponse,
  ConversationResponse,
  ConversationSummary,
  UiMessage,
} from '../types/api'

interface ChatContextValue {
  conversations: ConversationSummary[]
  conversationsLoading: boolean
  conversationsError: string | null
  currentConversationId: string | null
  messages: UiMessage[]
  drafts: ReturnType<typeof createChatDraftStore>
  conversationLoading: boolean
  setMessages: React.Dispatch<React.SetStateAction<UiMessage[]>>
  setCurrentConversationId: (id: string | null) => void
  refreshConversations: () => Promise<void>
  openConversation: (id: string) => Promise<void>
  newConversation: () => void
  renameConversation: (id: string, title: string) => Promise<void>
  deleteConversation: (id: string) => Promise<void>
  autoTitleConversation: (id: string) => Promise<void>
}

const ChatContext = createContext<ChatContextValue | null>(null)

export function ChatProvider({ children }: { children: ReactNode }) {
  const [conversations, setConversations] = useState<ConversationSummary[]>([])
  const [conversationsLoading, setConversationsLoading] = useState(false)
  const [conversationsError, setConversationsError] = useState<string | null>(null)
  const [currentConversationId, setCurrentConversationId] = useState<string | null>(null)
  const [drafts] = useState(createChatDraftStore)
  const [messages, setMessages] = useState<UiMessage[]>([])
  const [conversationLoading, setConversationLoading] = useState(false)

  const refreshConversations = useCallback(async () => {
    setConversationsLoading(true)
    try {
      const response = await apiFetch<ConversationListResponse>('/v1/chat/conversations?limit=100')
      if (!response.ok) throw new Error(response.error || 'Conversation storage is unavailable.')
      setConversations(response.conversations ?? [])
      setConversationsError(null)
    } catch (caught) {
      setConversationsError(caught instanceof Error ? caught.message : 'Conversations could not be loaded.')
      throw caught
    } finally {
      setConversationsLoading(false)
    }
  }, [])

  const openConversation = useCallback(async (id: string) => {
    setConversationLoading(true)
    try {
      const response = await apiFetch<ConversationResponse>(`/v1/db/conversations/${encodeURIComponent(id)}?limit=200`)
      if (!response.ok) throw new Error(response.error || 'Conversation could not be loaded.')
      setCurrentConversationId(id)
      setMessages((response.messages ?? []).map((message) => {
        const metadata = message.metadata
        const interrupted = message.role === 'assistant' && (metadata?.stream_ended_early === true || metadata?.partial_response === true)
        const truncated = message.role === 'assistant' && metadata?.completion_truncated === true
        const failed = message.role === 'assistant' && metadata?.ok === false
        return {
          ...message,
          pending: false,
          local: false,
          warning: interrupted ? 'This response was interrupted before completion.' : truncated ? 'This response was truncated.' : failed ? 'This response did not complete successfully.' : null,
        }
      }))
      // Opening a conversation may reconcile delayed provider usage. Refresh the
      // sidebar so its aggregate never remains stale or displays an unknown value
      // as zero after the detail view has authoritative data.
      await refreshConversations().catch(() => undefined)
    } finally {
      setConversationLoading(false)
    }
  }, [refreshConversations])

  const newConversation = useCallback(() => {
    setCurrentConversationId(null)
    setMessages([])
    drafts.removeConversation(null)
  }, [drafts])

  const renameConversation = useCallback(async (id: string, title: string) => {
    const response = await apiFetch<{ ok: boolean; error?: string }>(`/v1/db/conversations/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    })
    if (!response.ok) throw new Error(response.error || 'Conversation could not be renamed.')
    await refreshConversations()
  }, [refreshConversations])

  const deleteConversation = useCallback(async (id: string) => {
    const response = await apiFetch<{ ok: boolean; error?: string }>(`/v1/db/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' })
    if (!response.ok) throw new Error(response.error || 'Conversation could not be deleted.')
    drafts.removeConversation(id)
    if (id === currentConversationId) newConversation()
    await refreshConversations()
  }, [drafts, currentConversationId, newConversation, refreshConversations])

  const autoTitleConversation = useCallback(async (id: string) => {
    const response = await apiFetch<{ ok: boolean; error?: string }>(`/v1/chat/conversations/${encodeURIComponent(id)}/auto-title`, { method: 'POST' })
    if (!response.ok) throw new Error(response.error || 'Conversation title could not be generated.')
    await refreshConversations()
  }, [refreshConversations])

  useEffect(() => {
    void refreshConversations().catch(() => undefined)
  }, [refreshConversations])

  useEffect(() => {
    window.addEventListener('pagehide', drafts.clear)
    return () => window.removeEventListener('pagehide', drafts.clear)
  }, [drafts])

  const value = useMemo<ChatContextValue>(() => ({
    conversations,
    conversationsLoading,
    conversationsError,
    currentConversationId,
    messages,
    drafts,
    conversationLoading,
    setMessages,
    setCurrentConversationId,
    refreshConversations,
    openConversation,
    newConversation,
    renameConversation,
    deleteConversation,
    autoTitleConversation,
  }), [
    conversations,
    conversationsLoading,
    conversationsError,
    currentConversationId,
    messages,
    drafts,
    conversationLoading,
    refreshConversations,
    openConversation,
    newConversation,
    renameConversation,
    deleteConversation,
    autoTitleConversation,
  ])

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>
}

export function useChat(): ChatContextValue {
  const value = useContext(ChatContext)
  if (!value) throw new Error('useChat must be used inside ChatProvider')
  return value
}
