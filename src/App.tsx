import { lazy, Suspense, useEffect } from 'react'
import { LoaderCircle } from 'lucide-react'
import { Navigate, Route, Routes, useLocation } from 'react-router'
import { AppShell } from './components/AppShell'
import { LoginScreen } from './components/LoginScreen'
import { useAuth } from './context/AuthContext'
import { ChatProvider } from './context/ChatContext'
import { InspectorProvider } from './context/InspectorContext'

const OverviewPage = lazy(() => import('./pages/OverviewPage').then((module) => ({ default: module.OverviewPage })))
const ChatPage = lazy(() => import('./pages/ChatPage').then((module) => ({ default: module.ChatPage })))
const RestrictedWorkspacePage = lazy(() => import('./pages/RestrictedWorkspacePage').then((module) => ({ default: module.RestrictedWorkspacePage })))
const RedactedFreeChatPage = lazy(() => import('./pages/RedactedFreeChatPage').then((module) => ({ default: module.RedactedFreeChatPage })))
const RedactedAnalysisPage = lazy(() =>
  import('./pages/RedactedAnalysisPage').then((module) => ({ default: module.RedactedAnalysisPage })),
)
const FilesPage = lazy(() => import('./pages/FilesPage').then((module) => ({ default: module.FilesPage })))
const VaultRuntimePage = lazy(() => import('./pages/VaultRuntimePage').then((module) => ({ default: module.VaultRuntimePage })))
const LlmSpendPage = lazy(() => import('./pages/LlmSpendPage').then((module) => ({ default: module.LlmSpendPage })))
const GrowthIntelligencePage = lazy(() => import('./pages/GrowthIntelligencePage').then((module) => ({ default: module.GrowthIntelligencePage })))
const OpsPage = lazy(() => import('./pages/OpsPage').then((module) => ({ default: module.OpsPage })))

const RepositoriesPage = lazy(() =>
  import('./pages/RepositoriesPage').then((module) => ({ default: module.RepositoriesPage })),
)
const IntegrationsPage = lazy(() =>
  import('./pages/IntegrationsPage').then((module) => ({ default: module.IntegrationsPage })),
)
const ExecutionReviewsPage = lazy(() =>
  import('./pages/ExecutionReviewsPage').then((module) => ({ default: module.ExecutionReviewsPage })),
)
const GitHubApprovalsPage = lazy(() =>
  import('./pages/GitHubApprovalsPage').then((module) => ({ default: module.GitHubApprovalsPage })),
)
const ExecutionPlanPage = lazy(() =>
  import('./pages/ExecutionPlanPage').then((module) => ({ default: module.ExecutionPlanPage })),
)

const CommunicationsPage = lazy(() =>
  import('./pages/CommunicationsPage').then((module) => ({ default: module.CommunicationsPage })),
)

function LegacyRepositoriesRedirect() {
  const location = useLocation()
  return <Navigate to={`/repositories${location.search}`} replace />
}

function LoadingScreen({ compact = false }: { compact?: boolean }) {
  return (
    <main role="status" aria-live="polite" aria-busy="true" className={`flex items-center justify-center bg-hive-canvas text-slate-300 ${compact ? 'h-full' : 'min-h-dvh'}`}>
      <LoaderCircle className="mr-2 h-5 w-5 animate-spin text-cyan-300" aria-hidden="true" /> Verifying HIVE access
    </main>
  )
}

function ResumePrivateBrowser() {
  useEffect(() => {
    window.location.replace('/tools/private-browser')
  }, [])
  return <LoadingScreen />
}

export default function App() {
  const { status } = useAuth()

  if (status === 'checking') return <LoadingScreen />
  if (status === 'signed-out') return <LoginScreen />

  return (
    <InspectorProvider>
      <ChatProvider>
        <Suspense fallback={<LoadingScreen compact />}>
          <Routes>
            <Route path="resume-private-browser" element={<ResumePrivateBrowser />} />
            <Route element={<AppShell />}>
              <Route index element={<Navigate to="/overview" replace />} />
              <Route path="overview" element={<OverviewPage />} />
              <Route path="chat" element={<ChatPage />} />
              <Route path="chat/redacted-free" element={<RedactedFreeChatPage />} />
              <Route path="files" element={<FilesPage />} />
              <Route path="files/vault" element={<VaultRuntimePage />} />
              <Route path="restricted-workspace" element={<RestrictedWorkspacePage />} />
              <Route path="redacted-analysis" element={<RedactedAnalysisPage />} />
              <Route path="memory" element={<LegacyRepositoriesRedirect />} />
              <Route path="repositories" element={<RepositoriesPage />} />
              <Route path="intelligence" element={<LegacyRepositoriesRedirect />} />
              <Route path="integrations" element={<IntegrationsPage />} />
              <Route path="execution" element={<ExecutionPlanPage />} />
              <Route path="execution-reviews" element={<ExecutionReviewsPage />} />
              <Route path="github-approvals" element={<GitHubApprovalsPage />} />
              <Route path="execution-simulation" element={<Navigate to="/execution" replace />} />
              <Route path="optimisation" element={<Navigate to="/ops" replace />} />
              <Route path="monthly-review" element={<Navigate to="/ops" replace />} />
              <Route path="models" element={<Navigate to="/llm-spend" replace />} />
              <Route path="ops" element={<OpsPage />} />
              <Route path="growth-intelligence" element={<GrowthIntelligencePage />} />
              <Route path="llm-spend" element={<LlmSpendPage />} />
              <Route path="communications" element={<CommunicationsPage />} />
              <Route path="*" element={<Navigate to="/chat" replace />} />
            </Route>
          </Routes>
        </Suspense>
      </ChatProvider>
    </InspectorProvider>
  )
}
