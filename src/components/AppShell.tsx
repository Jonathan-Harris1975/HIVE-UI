import { GitHubApprovalIndicator } from './GitHubApprovalIndicator'
import {
  Activity,
  LayoutDashboard,
  Check,
  Copy,
  Files,
  FolderGit2,
  LogOut,
  Menu,
  Bot,
  RadioTower,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Pin,
  Search,
  Trash2,
  Workflow,
  Pencil,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import { useAuth } from '../context/AuthContext'
import { useChat } from '../context/ChatContext'
import { useInspector, type InspectorRow } from '../context/InspectorContext'
import { HIVE_UI_BUILD, HIVE_UI_VERSION } from '../lib/build'
import { formatCost, formatDate } from '../lib/format'
import { useOnlineStatus } from '../hooks/useOnlineStatus'
import { ConfirmDialog } from './ConfirmDialog'
import { CommandPalette } from './CommandPalette'
import { EmptyState } from './EmptyState'
import { HiveLogo } from './HiveLogo'
import { SignalLamp } from './StatusBadge'
import { GOVERNED_REPOSITORIES } from '../lib/repositories'
import { groupConversations, type WorkspaceSearchItem } from '../lib/workspace-search'

// Keep the shell deliberately small. Secondary tools remain available as contextual
// tabs inside their parent workspace rather than permanent sidebar destinations.
const navigationGroups = [
  {
    id: 'workspace',
    label: 'Workspace',
    items: [
      { to: '/overview', label: 'Overview', icon: LayoutDashboard, routes: ['/overview'] },
      { to: '/communications', label: 'Communications', icon: RadioTower, routes: ['/communications'] },
      { to: '/chat', label: 'Chat', icon: Bot, routes: ['/chat', '/chat/redacted-free', '/redacted-analysis', '/restricted-workspace'] },
      { to: '/files', label: 'Files', icon: Files, routes: ['/files', '/files/vault'] },
      { to: '/repositories', label: 'Repositories', icon: FolderGit2, routes: ['/repositories', '/memory', '/intelligence'] },
    ],
  },
  {
    id: 'system',
    label: 'System',
    items: [
      { to: '/execution', label: 'Execution', icon: Workflow, routes: ['/execution', '/execution-reviews', '/github-approvals', '/execution-simulation'] },
      { to: '/ops', label: 'Operations', icon: Activity, routes: ['/ops', '/llm-spend', '/integrations', '/growth-intelligence'] },
    ],
  },
]

const mobileDestinations = navigationGroups.flatMap((group) => group.items)
  .filter((item) => ['/overview', '/communications', '/chat', '/repositories', '/ops'].includes(item.to))

const sectionTabs = [
  { items: [{ to: '/files', label: 'Files' }, { to: '/files/vault', label: 'Private Vault' }] },
  {
    items: [
      { to: '/execution', label: 'Plan' },
      { to: '/execution-reviews', label: 'Reviews' },
      { to: '/github-approvals', label: 'GitHub risk' },
    ],
  },
  {
    items: [
      { to: '/ops', label: 'System' },
      { to: '/llm-spend', label: 'LLM spend' },
      { to: '/growth-intelligence', label: 'Growth intelligence' },
      { to: '/integrations', label: 'Integrations' },
    ],
  },
]

const pageMeta: Record<string, { title: string; subtitle: string }> = {
  '/overview': { title: 'Overview', subtitle: 'Ecosystem command centre' },
  '/chat': { title: 'Chat', subtitle: 'Private model routing and persistent conversations' },
  '/chat/redacted-free': { title: 'Redacted Free Chat', subtitle: 'Single reviewed text-only turn' },
  '/files': { title: 'Files', subtitle: 'Authenticated files and storage' },
  '/files/vault': { title: 'Private Vault', subtitle: 'Owner-only encrypted runtime preparation' },
  '/redacted-analysis': { title: 'Redacted text analysis', subtitle: 'Single-pass analysis of approved text' },
  '/restricted-workspace': { title: 'Restricted workspace', subtitle: 'Read-only availability information' },
  '/repositories': { title: 'Repositories', subtitle: 'Automated repository estate overview' },
  '/execution': { title: 'Execution', subtitle: 'Plan, preview and review controlled production work' },
  '/execution-reviews': { title: 'Execution reviews', subtitle: 'Review controlled execution plans and decisions' },
  '/github-approvals': { title: 'GitHub risk reviews', subtitle: 'Owner-authenticated review of high-risk pull requests' },
  '/growth-intelligence': { title: 'Growth intelligence', subtitle: 'Dated brand and commercial evidence' },
  '/llm-spend': { title: 'Daily LLM spend', subtitle: 'Provider charges and evidence coverage' },
  '/ops': { title: 'Operations', subtitle: 'Alerts, reviews, scheduled work and maintenance reports' },
  '/integrations': { title: 'Integrations', subtitle: 'Connector and governed storage status' },
  '/communications': { title: 'Communications', subtitle: 'Inbox, mail and outreach' },
}

interface PendingConversationDialog {
  type: 'rename' | 'delete'
  id: string
  title: string
}

type ConversationPins = { pinned: string[]; togglePin: (id: string) => void }

function ConversationSection({ closeMobile, pinned, togglePin }: ConversationPins & { closeMobile?: () => void }) {
  const navigate = useNavigate()
  const {
    conversations,
    conversationsLoading,
    conversationsError,
    currentConversationId,
    conversationLoading,
    messages,
    openConversation,
    renameConversation,
    deleteConversation,
    refreshConversations,
  } = useChat()
  const [query, setQuery] = useState('')
  const [pendingDialog, setPendingDialog] = useState<PendingConversationDialog | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [dialogBusy, setDialogBusy] = useState(false)
  const [dialogError, setDialogError] = useState<string | null>(null)
  const [selectionError, setSelectionError] = useState('')
  const opening = conversationLoading || messages.some(message => message.pending)

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return conversations
    return conversations.filter(conversation =>
      [conversation.title, conversation.id, conversation.model, conversation.mode].some(value => value?.toLowerCase().includes(needle)),
    )
  }, [conversations, query])

  const groups = useMemo(() => groupConversations(filtered, pinned), [filtered, pinned])

  function createConversation() {
    navigate('/chat?new=1')
    closeMobile?.()
  }

  async function selectConversation(id: string) {
    if (opening) return
    setSelectionError('')
    try {
      await openConversation(id)
      navigate('/chat')
      closeMobile?.()
    } catch {
      setSelectionError('Could not load that conversation. Your current conversation is unchanged.')
    }
  }

  function openRename(id: string, existingTitle: string) {
    setRenameValue(existingTitle)
    setDialogError(null)
    setPendingDialog({ type: 'rename', id, title: existingTitle })
  }

  function openDelete(id: string, title: string) {
    setDialogError(null)
    setPendingDialog({ type: 'delete', id, title })
  }

  async function confirmDialog() {
    if (!pendingDialog) return
    setDialogBusy(true)
    setDialogError(null)
    try {
      if (pendingDialog.type === 'rename') {
        const cleanTitle = renameValue.trim()
        if (cleanTitle) await renameConversation(pendingDialog.id, cleanTitle)
      } else {
        await deleteConversation(pendingDialog.id)
        if (pinned.includes(pendingDialog.id)) togglePin(pendingDialog.id)
      }
      setPendingDialog(null)
    } catch (caught) {
      setDialogError(caught instanceof Error ? caught.message : 'The request could not be completed.')
    } finally {
      setDialogBusy(false)
    }
  }

  const noResultsTitle = query.trim() ? 'No conversations match that search.' : 'No persisted conversations yet.'
  const noResultsAction = query.trim()
    ? { label: 'Clear search', onClick: () => setQuery('') }
    : undefined

  return (
    <div className="mt-5 flex min-h-0 flex-1 flex-col border-t border-white/8 pt-5">
      <button
        type="button"
        onClick={createConversation}
        disabled={opening}
        className="flex h-10 items-center justify-center gap-2 rounded-xl border border-cyan-300/20 bg-cyan-300/8 text-sm font-medium text-cyan-100 transition hover:bg-cyan-300/12 lg:hidden"
      >
        <Plus className="h-4 w-4" /> New conversation
      </button>
      <label className="relative mt-3 block">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search conversations"
          aria-label="Search conversations"
          className="min-h-11 w-full rounded-lg border border-white/8 bg-hive-surface pl-9 pr-3 text-xs text-slate-200 outline-none placeholder:text-slate-400 focus:border-cyan-300/30"
        />
      </label>

      <div className="mt-3 min-h-0 flex-1 space-y-1 overflow-y-auto pr-1">
        {conversationsLoading && !conversations.length && (
          <div className="space-y-2 py-2" role="status" aria-live="polite">
            <p className="px-2 text-xs text-hive-muted">Loading conversations…</p>
            {[0, 1, 2].map((item) => <div key={item} aria-hidden="true" className="h-14 rounded-hive bg-white/5 motion-safe:animate-pulse" />)}
          </div>
        )}
        {!conversationsLoading && conversationsError && !conversations.length && (
          <EmptyState
            title="Conversations could not be loaded."
            body={conversationsError}
            action={{ label: 'Retry', onClick: () => void refreshConversations().catch(() => undefined) }}
          />
        )}
        {!conversationsLoading && !conversationsError && !filtered.length && (
          <EmptyState
            title={noResultsTitle}
            body={query.trim() ? 'The sidebar filter is hiding every stored conversation.' : 'Start a clean HIVE thread and it will appear here once persisted.'}
            action={noResultsAction}
          />
        )}
        {selectionError && <p role="alert" className="px-2 text-xs text-rose-200">{selectionError}</p>}
        {groups.map(([group, entries]) => <section key={group} aria-label={group} className="space-y-1">
          <h3 className="px-2 pt-3 text-xs font-semibold text-hive-muted">{group}</h3>
          {entries.map((conversation) => {
          const title = conversation.title || 'Untitled conversation'
          const active = conversation.id === currentConversationId
          return (
            <div
              key={conversation.id}
              className={`group relative rounded-xl border transition ${active ? 'border-cyan-300/20 bg-cyan-300/8' : 'border-transparent hover:border-white/8 hover:bg-white/[0.035]'}`}
            >
              <button
                type="button"
                onClick={() => void selectConversation(conversation.id)}
                disabled={opening}
                aria-current={active ? 'true' : undefined}
                className="w-full px-3 py-2.5 text-left disabled:opacity-60"
              >
                <div className={`truncate text-sm font-semibold ${active ? 'text-cyan-50' : 'text-slate-200'}`}>{title}</div>
                <div className="mt-1 flex gap-2 text-xs text-slate-300">
                  <span>{conversation.message_count ?? 0} messages</span>
                  <span>·</span>
                  <span>{formatDate(conversation.updated_at)}</span>
                </div>
                <div className="mt-1 text-xs text-slate-400">
                  {(conversation.total_tokens ?? conversation.token_total) != null
                    ? Number(conversation.total_tokens ?? conversation.token_total).toLocaleString()
                    : '—'} tokens · {conversation.total_cost_usd != null || conversation.cost_usd != null
                    ? formatCost(conversation.total_cost_usd ?? conversation.cost_usd)
                    : '—'}
                </div>
              </button>
              <div className="flex justify-end border-t border-white/5 px-1">
                <button type="button" aria-label={pinned.includes(conversation.id) ? 'Unpin conversation' : 'Pin conversation'}
                  aria-pressed={pinned.includes(conversation.id)} onClick={() => togglePin(conversation.id)}
                  className="flex min-h-11 min-w-11 items-center justify-center rounded-md text-hive-muted hover:bg-white/8 hover:text-cyan-200">
                  <Pin className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Rename conversation"
                  onClick={() => openRename(conversation.id, title)}
                  className="flex min-h-11 min-w-11 items-center justify-center rounded-md text-slate-400 hover:bg-white/8 hover:text-cyan-200"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Delete conversation"
                  disabled={opening}
                  onClick={() => openDelete(conversation.id, title)}
                  className="flex min-h-11 min-w-11 items-center justify-center rounded-md text-slate-400 hover:bg-rose-400/10 hover:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )
          })}
        </section>)}
      </div>

      <ConfirmDialog
        open={Boolean(pendingDialog)}
        title={pendingDialog?.type === 'rename' ? 'Rename conversation' : 'Delete conversation'}
        summary={pendingDialog?.type === 'rename'
          ? 'This updates the stored conversation title used in the sidebar and conversation record.'
          : 'This permanently removes the persisted conversation and its related message and cost records.'}
        objectName={pendingDialog?.title}
        systems={pendingDialog?.type === 'rename' ? ['Conversation record'] : ['Conversation record', 'Message records', 'Cost records']}
        confirmLabel={pendingDialog?.type === 'rename' ? 'Rename' : 'Delete conversation'}
        tone={pendingDialog?.type === 'delete' ? 'destructive' : 'default'}
        busy={dialogBusy}
        confirmDisabled={pendingDialog?.type === 'rename' ? !renameValue.trim() : false}
        error={dialogError}
        textInput={pendingDialog?.type === 'rename' ? { label: 'Conversation title', value: renameValue, onChange: setRenameValue, required: true } : undefined}
        onConfirm={() => void confirmDialog()}
        onCancel={() => {
          setDialogError(null)
          setPendingDialog(null)
        }}
      />
    </div>
  )
}

type DisplayOptions = { comfortable: boolean; describeLamps: boolean; onDisplayChange: (key: 'comfortable' | 'describeLamps') => void }
function SidebarContent({ closeMobile, compact = false, comfortable, describeLamps, onDisplayChange, pinned, togglePin }:
  DisplayOptions & ConversationPins & { closeMobile?: () => void; compact?: boolean }) {
  const { logout } = useAuth()
  const { pathname } = useLocation()

  return (
    <div className="flex h-full flex-col overflow-y-auto overscroll-contain p-3">
      <div className={`flex items-center ${compact ? 'justify-center' : 'justify-between'} px-1`}>
        <HiveLogo size="sm" showWordmark={!compact} />
        {closeMobile && (
          <button type="button" onClick={closeMobile} aria-label="Close navigation" className="rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-white">
            <X className="h-5 w-5" />
          </button>
        )}
      </div>

      <nav className="mt-6 space-y-5" aria-label="Primary navigation">
        {navigationGroups.map((group) => <div key={group.id} className="space-y-1">
          {!compact && <p className="px-3 pb-1 text-xs font-semibold tracking-wide text-hive-muted">{group.label}</p>}
          {group.items.map(({ to, label, icon: Icon, routes }) => {
          const active = routes.includes(pathname)
          return (
            <Link key={to} to={to} onClick={closeMobile} aria-current={active ? 'page' : undefined} aria-label={label} title={compact ? label : undefined}
              className={[
                'hive-nav-link flex min-h-11 items-center rounded-hive text-sm font-medium transition',
                compact ? 'justify-center px-2' : 'gap-3 px-3',
                active ? 'bg-hive-accent/10 text-hive-accent' : 'text-hive-muted hover:bg-white/[0.04] hover:text-white',
              ].join(' ')}>
              <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
              {!compact && <span className="truncate">{label}</span>}
            </Link>
          )
          })}
        </div>)}
      </nav>

      {pathname === '/chat' && !compact ? <ConversationSection closeMobile={closeMobile} pinned={pinned} togglePin={togglePin} /> : <div className="flex-1" />}

      <div className="mt-4 border-t border-white/[0.06] pt-3">
        {!compact && <details className="hive-display-settings px-3 pb-2">
          <summary>Display preferences</summary>
          <label><input type="checkbox" checked={comfortable} onChange={() => onDisplayChange('comfortable')} /> Comfortable layout</label>
          <label><input type="checkbox" checked={describeLamps} onChange={() => onDisplayChange('describeLamps')} /> Show indicator descriptions</label>
        </details>}
        {!compact && <p className="mb-1 px-3 text-xs text-slate-400" title={HIVE_UI_BUILD}>UI {HIVE_UI_VERSION}</p>}
        <button type="button" onClick={logout} title={compact ? 'Sign out' : undefined}
          className={`flex w-full items-center ${compact ? 'justify-center' : 'gap-3'} rounded-hive px-3 py-2.5 text-sm text-hive-muted transition hover:bg-white/[0.04] hover:text-white`}>
          <LogOut className="h-4 w-4" /> {!compact && 'Sign out'}
        </button>
      </div>
    </div>
  )
}

function InspectorRowView({ row }: { row: InspectorRow }) {
  const [copied, setCopied] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const long = row.value.length > 120
  const value = long && !expanded ? `${row.value.slice(0, 120)}…` : row.value

  async function copyRow() {
    await navigator.clipboard.writeText(row.value)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1400)
  }

  return (
    <div className="rounded-xl border border-white/8 bg-hive-surface p-3">
      <div className="flex items-center justify-between gap-3">
        <dt className="text-xs font-semibold text-hive-muted">{row.label}</dt>
        <button
          type="button"
          onClick={() => void copyRow()}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-slate-400 hover:bg-white/5 hover:text-cyan-200"
          aria-label={`Copy ${row.label}`}
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <dd className="mt-1 break-words text-sm leading-6 text-slate-200">{value}</dd>
      {long && (
        <button type="button" onClick={() => setExpanded((current) => !current)} className="mt-2 text-xs font-medium text-cyan-200 hover:text-cyan-100">
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  )
}

function InspectorPanel() {
  const { open, available, payload, setOpen } = useInspector()
  const [mobile, setMobile] = useState(() => window.matchMedia('(max-width: 1023px)').matches)
  useEffect(() => {
    const media = window.matchMedia('(max-width: 1023px)')
    const update = () => setMobile(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const close = useCallback(() => setOpen(false), [setOpen])
  const drawer = useMobileDrawer(mobile && available && open, close)
  if (!available || !open) return null

  return (
    <>
    {mobile && <button className="fixed inset-0 z-30 bg-black/60 lg:hidden" type="button"
      aria-label="Dismiss inspector" tabIndex={-1} onClick={close} />}
    <aside
      ref={drawer}
      role={mobile ? 'dialog' : undefined}
      aria-modal={mobile || undefined}
      aria-label="Inspector"
      className={
        [
          "fixed inset-y-0 right-0 z-40 w-[min(360px,92vw)] border-l border-white/8 ",
          "bg-hive-panel shadow-2xl shadow-black/40 ",
          "transition-transform lg:static lg:z-auto lg:shadow-none ",
          String(
            open
              ? 'translate-x-0'
              : 'translate-x-full lg:hidden',
          ),
        ].join('')
      }
    >
      <div className="flex h-full flex-col">
        <div className="flex h-[73px] items-center justify-between border-b border-white/8 px-5">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-cyan-300/80">{payload.eyebrow ?? 'Inspector'}</p>
            <h2 className="mt-1 truncate text-sm font-semibold text-white">{payload.title}</h2>
          </div>
          <button type="button" onClick={() => setOpen(false)} aria-label="Close inspector"
            className="grid min-h-11 min-w-11 place-items-center rounded-hive text-slate-400 hover:bg-white/5 hover:text-white">
            <PanelRightClose className="h-5 w-5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {payload.description && <p className="text-sm leading-6 text-slate-400">{payload.description}</p>}
          {payload.loading ? (
            <div className="mt-5 space-y-3" role="status" aria-live="polite" aria-label="Inspector loading" aria-busy="true">
              {[0, 1, 2].map((item) => <div key={item} className="h-16 rounded-hive border border-hive-border bg-white/[0.035] motion-safe:animate-pulse" />)}
            </div>
          ) : payload.rows && payload.rows.length > 0 ? (
            <dl className="mt-5 space-y-3">
              {payload.rows.map((row) => <InspectorRowView key={`${row.label}-${row.value}`} row={row} />)}
            </dl>
          ) : null}
          {payload.json !== undefined && !payload.loading && (
            <pre className="mt-5 overflow-x-auto whitespace-pre-wrap rounded-xl border border-white/8 bg-hive-code p-4 text-xs leading-5 text-slate-400">
              {JSON.stringify(payload.json, null, 2)}
            </pre>
          )}
        </div>
      </div>
    </aside>
    </>
  )
}

function ContextTabs({ pathname }: { pathname: string }) {
  const navigate = useNavigate()
  const section = sectionTabs.find((entry) => entry.items.some(item => item.to === pathname))
  if (!section) return null

  return (
    <nav
      aria-label="Section navigation"
      className="border-t border-white/6 bg-hive-surface/85 px-4 py-1.5 sm:px-6 sm:py-0"
    >
      <label className="block sm:hidden">
        <span className="sr-only">Current workspace view</span>
        <select
          value={section.items.find((item) => item.to === pathname)?.to ?? section.items[0].to}
          onChange={(event) => navigate(event.target.value)}
          className="h-9 w-full rounded-lg border border-white/8 bg-hive-panel px-3 text-sm text-slate-100 outline-none"
        >
          {section.items.map((item) => <option key={item.to} value={item.to}>{item.label}</option>)}
        </select>
      </label>
      <div className="ui-scroll-region hidden h-10 min-w-0 items-center gap-1 overflow-x-auto sm:flex">
        {section.items.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            className={({ isActive }) => [
              'border-b-2 border-transparent px-3 py-2 text-sm font-medium transition ',
              String(
                isActive
                  ? 'border-hive-accent text-white'
                  : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-200',
              ),
            ].join('')}
          >
            {item.label}
          </NavLink>
        ))}
      </div>
    </nav>
  )
}

function HeaderActions({ health, open, available, toggle }: { health: ReturnType<typeof useAuth>['health']; open: boolean; available: boolean; toggle: () => void }) {
  const apiStatus = health == null ? 'API status unknown' : health.ok ? 'Last API check: responded' : 'Last API check: failed'
  return (
    <div className="flex shrink-0 items-center gap-2">
      <Link to="/ops" title={health?.build ? `${apiStatus} · HIVE build: ${health.build}` : apiStatus}
        aria-label={`${apiStatus}. Open Operations`}
        className="flex min-h-11 items-center gap-2 rounded-hive px-2 py-1.5 text-xs text-hive-muted hover:text-hive-text">
        <SignalLamp
          tone={health?.ok === false ? 'bg-rose-300' : health?.ok ? 'bg-cyan-300' : 'bg-slate-500'}
          activeLens={health?.ok === false ? 'red' : 'amber'}
        />
      </Link>
      {available && <button
        type="button"
        onClick={toggle}
        aria-pressed={open}
        aria-label={open ? 'Close inspector' : 'Open inspector'}
        className={`rounded-xl border p-2.5 transition ${open ? 'border-cyan-300/30 bg-cyan-300/10 text-cyan-200' : 'border-white/8 bg-white/[0.035] text-slate-400 hover:text-white'}`}
        title="Toggle inspector"
      >
        {open ? <PanelRightClose className="h-4.5 w-4.5" /> : <PanelRightOpen className="h-4.5 w-4.5" />}
      </button>}
    </div>
  )
}

function useMobileDrawer(open: boolean, close: () => void) {
  const drawerRef = useRef<HTMLElement | null>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!open) return undefined
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const raf = window.requestAnimationFrame(() => {
      drawerRef.current?.querySelector<HTMLElement>('button, [href], input, [tabindex]:not([tabindex="-1"])')?.focus()
    })

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
        return
      }
      if (event.key !== 'Tab' || !drawerRef.current) return
      const items = Array.from(
        drawerRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter(item => item.getClientRects().length && !item.closest('[inert], [aria-hidden="true"]'))
      if (!items.length) return
      const first = items[0]
      const last = items[items.length - 1]
      if (!drawerRef.current.contains(document.activeElement)) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.cancelAnimationFrame(raf)
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = previousOverflow
      const previous = previousFocusRef.current
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [open, close])

  return drawerRef
}

function WorkspacePalette({ onClose }: { onClose: () => void }) {
  const { conversations, openConversation, conversationLoading, messages } = useChat()
  const navigate = useNavigate()
  return <CommandPalette items={[
        ...Array.from(new Map(
          [...sectionTabs.flatMap(group => group.items), ...navigationGroups.flatMap(group => group.items)]
            .map(({ to, label }) => [to, { to, label: pageMeta[to]?.title ?? label }]),
        ).values()),
        ...GOVERNED_REPOSITORIES.map(repo => ({ to: '/repositories?repo=' + encodeURIComponent(repo), label: repo, kind: 'Repository' as const })),
        ...conversations.map(conversation => ({
          to: '/chat', label: conversation.title || 'Untitled conversation', conversationId: conversation.id, kind: 'Conversation' as const,
          keywords: [conversation.mode, conversation.model].filter(Boolean).join(' '),
        })),
        { to: '/ops#weekly-lifecycle-report-title', label: 'Weekly maintenance reports', kind: 'Report', keywords: 'CI maintenance report' },
        { to: '/ops#lifecycle-review-title', label: 'Needs my review', kind: 'Report', keywords: 'maintenance approvals' },
        { to: '/ops#operational-alerts', label: 'Operational alerts', kind: 'Tool', keywords: 'events activity timeline' },
        { to: '/redacted-analysis', label: 'Redacted text analysis', kind: 'Tool' },
        { to: '/restricted-workspace', label: 'Restricted workspace status', kind: 'Tool' },
      ]} onClose={onClose} onSelect={async (item: WorkspaceSearchItem) => {
        if (item.conversationId) {
          if (conversationLoading || messages.some(message => message.pending)) throw new Error('Chat is busy')
          await openConversation(item.conversationId)
        }
        onClose()
        navigate(item.to)
      }} />
}

export function AppShell() {
  const { pathname, hash } = useLocation()
  const { health } = useAuth()
  // Conversation identifiers remain in memory and disappear with the signed-in shell.
  const [pinned, setPinned] = useState<string[]>([])
  const togglePin = (id: string) => setPinned(previous => previous.includes(id) ? previous.filter(item => item !== id) : [...previous, id])
  const online = useOnlineStatus()
  const { open, available, toggle } = useInspector()
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [railCollapsed, setRailCollapsed] = useState(() => {
    try { return localStorage.getItem('hive-rail-collapsed') === 'true' } catch { return false }
  })
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [mobile, setMobile] = useState(() => window.matchMedia('(max-width: 1023px)').matches)
  useEffect(() => {
    const media = window.matchMedia('(max-width: 1023px)')
    const update = () => setMobile(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const mobileInspectorOpen = mobile && open && available
  useEffect(() => {
    try { localStorage.setItem('hive-rail-collapsed', String(railCollapsed)) } catch { /* optional preference */ }
  }, [railCollapsed])
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k'
        && !event.isComposing && !mobileMenuOpen && !open && !document.querySelector('[aria-modal="true"], dialog[open]')) {
        event.preventDefault()
        setPaletteOpen(true)
      }
    }
    document.addEventListener('keydown', shortcut)
    return () => document.removeEventListener('keydown', shortcut)
  }, [mobileMenuOpen, open])

  const [display, setDisplay] = useState(() => {
    try {
      return { comfortable: localStorage.getItem('hive-comfortable') === 'true', describeLamps: localStorage.getItem('hive-describe-lamps') !== 'false' }
    } catch { return { comfortable: false, describeLamps: true } }
  })
  const changeDisplay = (key: 'comfortable' | 'describeLamps') => setDisplay((prior) => ({ ...prior, [key]: !prior[key] }))
  useEffect(() => {
    try {
      localStorage.setItem('hive-comfortable', String(display.comfortable))
      localStorage.setItem('hive-describe-lamps', String(display.describeLamps))
    } catch { /* Preferences are optional. */ }
  }, [display])
  const closeMobileMenu = useCallback(() => setMobileMenuOpen(false), [])
  const mobileDrawerRef = useMobileDrawer(mobileMenuOpen, closeMobileMenu)
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 1024px)')
    const closeOnDesktop = () => { if (desktop.matches) closeMobileMenu() }
    desktop.addEventListener('change', closeOnDesktop)
    return () => desktop.removeEventListener('change', closeOnDesktop)
  }, [closeMobileMenu])
  const meta = pageMeta[pathname] ?? { title: 'HIVE', subtitle: 'Private operations console' }

  useEffect(() => {
    document.title = `${meta.title} · HIVE`
    document.getElementById('hive-main-content')?.focus({ preventScroll: true })
  }, [pathname, meta.title])

  useEffect(() => {
    if (!hash) return
    const id = hash.slice(1)
    const target = () => {
      const element = document.getElementById(id)
      if (!element) return false
      element.closest('details')?.setAttribute('open', '')
      element.scrollIntoView({ block: 'start' })
      return true
    }
    if (target()) return
    const observer = new MutationObserver(() => { if (target()) observer.disconnect() })
    const root = document.getElementById('hive-main-content')
    if (root) observer.observe(root, { childList: true, subtree: true })
    const timeout = window.setTimeout(() => observer.disconnect(), 5000)
    return () => { observer.disconnect(); window.clearTimeout(timeout) }
  }, [pathname, hash])

  return (
    <div className="flex h-dvh min-h-[320px] overflow-hidden bg-hive-canvas text-slate-100" data-density={display.comfortable ? "comfortable" : "compact"} data-describe-lamps={display.describeLamps}>
      <a
        href="#hive-main-content"
        className="sr-only z-[100] rounded-lg bg-cyan-300 px-3 py-2 font-semibold text-hive-accent-deep focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >Skip to main content</a>
      <aside className={`relative hidden shrink-0 border-r border-white/[0.06] bg-hive-panel transition-[width] lg:block ${railCollapsed ? 'w-[76px]' : 'w-[280px]'}`}>
        <SidebarContent compact={railCollapsed} pinned={pinned} togglePin={togglePin} {...display} onDisplayChange={changeDisplay} />
        <button type="button" onClick={() => setRailCollapsed((value) => !value)} aria-expanded={!railCollapsed}
          aria-label={railCollapsed ? 'Expand navigation' : 'Collapse navigation'}
          className="absolute -right-5 top-5 z-10 grid h-10 w-10 place-items-center rounded-full border border-white/10 bg-hive-raised text-hive-muted shadow-hive hover:text-white">
          {railCollapsed ? <PanelRightOpen className="h-4 w-4" /> : <PanelRightClose className="h-4 w-4" />}
        </button>
      </aside>

      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button type="button" aria-label="Close navigation" className="absolute inset-0 bg-black/65 backdrop-blur-sm" onClick={closeMobileMenu} />
          <aside
            id="hive-mobile-navigation"
            ref={mobileDrawerRef}
            role="dialog"
            aria-modal="true"
            aria-label="Navigation"
            className="absolute inset-y-0 left-0 w-[min(320px,90vw)] border-r border-white/10 bg-hive-panel shadow-2xl"
          >
            <SidebarContent closeMobile={closeMobileMenu} pinned={pinned} togglePin={togglePin} {...display} onDisplayChange={changeDisplay} />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col" inert={mobileMenuOpen || paletteOpen || mobileInspectorOpen}>
        {!online && (
          <div role="status" className="shrink-0 border-b border-amber-300/20 bg-amber-300/8 px-4 py-2 text-center text-xs text-amber-100">
            Browser offline. Stored pages remain visible, but HIVE requests will wait for the connection to return.
          </div>
        )}
        <header className="flex min-h-[64px] shrink-0 items-center justify-between gap-1 border-b border-hive-border bg-hive-canvas px-2.5 py-3 sm:gap-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              aria-expanded={mobileMenuOpen}
              aria-controls="hive-mobile-navigation"
              className="flex min-h-11 min-w-11 shrink-0 flex-col items-center justify-center rounded-hive text-slate-200 hover:bg-white/5 hover:text-white lg:hidden"
            >
              <Menu className="h-5 w-5" aria-hidden="true" /><span className="text-[10px] leading-none">Menu</span>
            </button>
            <div className="min-w-0">
              <h1 className="truncate text-base font-semibold tracking-tight text-white sm:text-xl">{meta.title}</h1>
              <p className="hidden truncate text-xs text-slate-400 sm:block">{meta.subtitle}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            <GitHubApprovalIndicator online={online} current={pathname === '/github-approvals'} />
            <button type="button" aria-label="Open command palette" title="Search workspace (Ctrl+K)"
              className="grid min-h-11 min-w-11 place-items-center rounded-hive text-hive-muted hover:text-white"
              disabled={open} onClick={() => setPaletteOpen(true)}><Search className="h-5 w-5" aria-hidden="true" /></button>
            <HeaderActions health={health} open={open} available={available && pathname !== '/communications'} toggle={toggle} />
          </div>
        </header>
        <ContextTabs pathname={pathname} />

        {/* Long routes can scroll here; fitted panes such as Chat keep their own scrolling. */}
        <main id="hive-main-content" className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto" tabIndex={-1}>
          <Outlet />
        </main>
        <nav aria-label="Quick navigation" className="hive-mobile-nav lg:hidden">
          {mobileDestinations.map(({ to, label, icon: Icon, routes }) => {
            const shortLabel = to === '/communications' ? 'Comms' : to === '/repositories' ? 'Repos' : label
            const accessibleLabel = shortLabel === label ? label : shortLabel + ' (' + label + ')'
            return (
              <Link key={to} to={to} aria-current={routes.includes(pathname) ? 'page' : undefined} aria-label={accessibleLabel}>
                <Icon className="h-5 w-5" aria-hidden="true" />
                <span>{shortLabel}</span>
              </Link>
            )
          })}
        </nav>
      </div>

      <InspectorPanel />
      {paletteOpen && <WorkspacePalette onClose={() => setPaletteOpen(false)} />}
    </div>
  )
}
