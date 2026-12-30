import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AuthProvider, useAuth } from '../context/AuthContext'
import { LoginScreen } from '../components/LoginScreen'

// Vitest's default mode is "test", not "production", so Vite computes
// import.meta.env.DEV as true unless told otherwise. AuthContext uses DEV to
// short-circuit auth via a local dev session (no fetch calls at all), which
// bypasses the fetch mocks below entirely. Force DEV false here so
// AuthProvider takes the real-backend branch (loginUi/authFetch against
// fetch) that these tests are actually exercising.

function jsonResponse(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) {
  const headers = new Headers(init.headers)
  if (!headers.has('content-type')) headers.set('content-type', 'application/json')
  return new Response(JSON.stringify(body), { status: init.status ?? 200, headers })
}

function Harness() {
  const { status, error, refreshHealth } = useAuth()
  return (
    <div>
      <p data-testid="status">{status}</p>
      {error && <p data-testid="auth-error">{error}</p>}
      <button onClick={() => { void refreshHealth() }}>Refresh shared health</button>
      <LoginScreen />
    </div>
  )
}

describe('Login / session flow', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.stubEnv('DEV', false)
    window.sessionStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('renders the login form when signed out', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ detail: 'unauthorised' }, { status: 401 })),
    )
    render(
      <AuthProvider>
        <Harness />
      </AuthProvider>,
    )

    expect(await screen.findByRole('heading', { name: /enter hive/i })).toBeInTheDocument()
    expect(screen.getByPlaceholderText(/enter access key/i)).toBeInTheDocument()
  })

  it('shares the actual in-flight runtime health request during session restoration', async () => {
    let completeHealth: (response: Response) => void = () => {}
    const pending = new Promise<Response>(resolve => { completeHealth = resolve })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ ok: true, authenticated: true }))
      .mockReturnValueOnce(pending)
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    render(<AuthProvider><Harness /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('signed-in'))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    await user.click(screen.getByRole('button', { name: 'Refresh shared health' }))
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/health'))).toHaveLength(1)
    completeHealth(jsonResponse({ ok: true }))
    await waitFor(() => expect(screen.queryByTestId('auth-error')).not.toBeInTheDocument())
  })

  it('submits the access key and signs in on success', async () => {
    const fetchMock = vi
      .fn()
      // initial restoreSession() session check -> unauthenticated
      .mockResolvedValueOnce(jsonResponse({ detail: 'no session' }, { status: 401 }))
      // login submit -> success
      .mockResolvedValueOnce(jsonResponse({ ok: true, authenticated: true }))
      // refreshHealth() after login
      .mockResolvedValueOnce(jsonResponse({ ok: true, status: 'healthy' }))
    vi.stubGlobal('fetch', fetchMock)

    const user = userEvent.setup()
    render(
      <AuthProvider>
        <Harness />
      </AuthProvider>,
    )

    const input = await screen.findByPlaceholderText(/enter access key/i)
    await user.type(input, 'a-valid-key')
    await user.click(screen.getByRole('button', { name: /unlock console/i }))

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('signed-in'))
    expect(screen.queryByTestId('auth-error')).not.toBeInTheDocument()
  })

  it('surfaces a 429 rate-limit response as a visible, human-readable error without signing in', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ detail: 'no session' }, { status: 401 }))
      .mockResolvedValueOnce(
        jsonResponse(
          { detail: 'Too many authentication attempts. Try again in a few minutes.' },
          { status: 429 },
        ),
      )
    vi.stubGlobal('fetch', fetchMock)

    const user = userEvent.setup()
    render(
      <AuthProvider>
        <Harness />
      </AuthProvider>,
    )

    const input = await screen.findByPlaceholderText(/enter access key/i)
    await user.type(input, 'guessed-key')
    await user.click(screen.getByRole('button', { name: /unlock console/i }))

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/too many authentication attempts/i),
    )
    expect(screen.getByTestId('status')).toHaveTextContent('signed-out')
  })

  it('keeps the wake screen visible and signs in automatically after a pending cold start', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ detail: 'no session' }, { status: 401 }))
      .mockResolvedValueOnce(jsonResponse({ ok: false, authenticated: false, code: 'hive_waking', hive_state: 'starting' }, { status: 202 }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, authenticated: true }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, status: 'healthy' }))
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    render(<AuthProvider><Harness /></AuthProvider>)
    await user.type(await screen.findByPlaceholderText(/enter access key/i), 'a-valid-key')
    await user.click(screen.getByRole('button', { name: /unlock console/i }))
    expect(await screen.findByRole('status')).toHaveTextContent('Bringing HIVE online')
    expect(screen.getByTestId('status')).toHaveTextContent('signed-out')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('signed-in'), { timeout: 3500 })
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/auth/login')).toHaveLength(2)
  })

  it('disables the submit button while a login request is in flight', async () => {
    let resolveLogin: (value: Response) => void = () => {}
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ detail: 'no session' }, { status: 401 }))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveLogin = resolve
          }),
      )
    vi.stubGlobal('fetch', fetchMock)

    const user = userEvent.setup()
    render(
      <AuthProvider>
        <Harness />
      </AuthProvider>,
    )

    const input = await screen.findByPlaceholderText(/enter access key/i)
    await user.type(input, 'a-valid-key')
    const submitButton = screen.getByRole('button', { name: /unlock console/i })
    await user.click(submitButton)

    await waitFor(() => expect(submitButton).toBeDisabled())
    const progress = screen.getByRole('status')
    expect(progress).toHaveTextContent('Verifying access and preparing the console.')
    expect(progress.querySelector('svg')).toHaveClass('text-hive-muted', 'motion-safe:animate-spin')
    expect(progress.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    expect(progress.querySelectorAll('[class*="emerald"]')).toHaveLength(0)
    resolveLogin(jsonResponse({ ok: true, authenticated: true }))
  })
})
