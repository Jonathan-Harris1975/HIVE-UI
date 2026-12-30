import { expect, test, type APIResponse, type Page } from '@playwright/test'
import { runObservedBrowserJourney } from './deployed-browser-journey'

const origin = 'https://fixture.invalid'
function fixture(failDiagnostics = false, loginStatus = 200) {
  const calls: string[] = []
  const listeners = new Set<string>()
  const page = {
    request: {
      post: async (path: string) => {
        calls.push(path)
        return {
          status: () => path === '/api/auth/login' ? loginStatus : 200,
          json: async () => ({ ok: true, authenticated: true }),
          dispose: async () => undefined,
        } as unknown as APIResponse
      },
    },
    on: (event: string) => { listeners.add(event) },
    off: (event: string) => {
      listeners.delete(event)
      if (failDiagnostics) throw new Error('synthetic diagnostic failure')
    },
  } as unknown as Page
  return { page, calls, listeners }
}

test('actual visual-journey cleanup logs out after a failing browser assertion', async () => {
  const f = fixture()
  await expect(runObservedBrowserJourney(f.page, origin, 'fixture', async () => {
    expect(false, 'synthetic visual assertion').toBe(true)
  })).rejects.toThrow('synthetic visual assertion')
  expect(f.calls).toEqual(['/api/auth/login', origin + '/api/auth/logout'])
  expect(f.listeners.size).toBe(0)
})

test('diagnostic cleanup failure cannot mask visual failure or prevent logout', async () => {
  const f = fixture(true)
  await expect(runObservedBrowserJourney(f.page, origin, 'fixture', async () => {
    throw new Error('synthetic original failure')
  })).rejects.toThrow('synthetic original failure')
  expect(f.calls).toEqual(['/api/auth/login', origin + '/api/auth/logout'])
})

test('early failed login still cleans up and does not execute the visual journey', async () => {
  const f = fixture(false, 403)
  let started = false
  await expect(runObservedBrowserJourney(f.page, origin, 'fixture', async () => { started = true }))
    .rejects.toThrow('HTTP 403')
  expect(started).toBe(false)
  expect(f.calls).toEqual(['/api/auth/login', origin + '/api/auth/logout'])
  expect(f.listeners.size).toBe(0)
})
