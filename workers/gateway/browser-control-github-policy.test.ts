import { expect, test } from 'vitest'
import { gitHubBrowserEntry, githubBrowserRequestAllowed as allowed } from './browser-control-github-policy'

const gh = 'https://github.com'
const home = '/Jonathan-Harris1975/HIVE'
const ui = '/Jonathan-Harris1975/HIVE-UI'
const req = (url: string, method = 'GET', phase: 'manual-auth' | 'repository-view' = 'manual-auth', kind: 'document' | 'asset' = 'document') =>
  allowed({ url, method, phase, kind })

test('accepts only the fixed GitHub manual login candidates', () => {
  expect(req(gitHubBrowserEntry)).toBe(true)
  expect(req(gh + '/session', 'POST')).toBe(true)
  expect(req(gh + '/sessions/two-factor')).toBe(true)
  expect(req(gh + '/sessions/two-factor', 'POST')).toBe(true)
  expect(req(gh + '/login?return_to=' + encodeURIComponent(ui + '/pull/378'))).toBe(true)
  expect(req(gh + '/session?return_to=' + home, 'POST')).toBe(false)
  expect(req(gh + '/login/oauth/authorize')).toBe(false)
  expect(req(gh + '/password_reset')).toBe(false)
})

test('only permits simple GitHub page reads for the two HIVE repos after sign-in', () => {
  for (const p of ['/', home, ui, home + '/pulls', ui + '/pull/378'])
    expect(req(gh + p, 'GET', 'repository-view')).toBe(true)
  for (const p of ['/settings', '/marketplace', '/AnotherOwner/HIVE', ui + '/pull/378/files', ui + '/archive/main.zip', '/login'])
    expect(req(gh + p, 'GET', 'repository-view')).toBe(false)
  expect(req(gh + ui + '/pull/378?expand=1', 'GET', 'repository-view')).toBe(false)
  expect(req(gh + '/session', 'POST', 'repository-view')).toBe(false)
  expect(req(gh + ui + '/pull/378/merge', 'POST', 'repository-view')).toBe(false)
  expect(req(gh + ui + '/pull/378', 'POST', 'manual-auth')).toBe(false)
  expect(req(gh + '/api/graphql', 'POST')).toBe(false)
})

test('uses one exact asset origin only as a classified subresource', () => {
  const css = 'https://github.githubassets.com/assets/light-a123.css'
  expect(req(css, 'GET', 'manual-auth', 'asset')).toBe(true)
  expect(req(css)).toBe(false)
  expect(req(css, 'POST', 'manual-auth', 'asset')).toBe(false)
  expect(req(css + '?x=1', 'GET', 'manual-auth', 'asset')).toBe(false)
  expect(req('https://github.githubassets.com/download/a.js', 'GET', 'manual-auth', 'asset')).toBe(false)
  expect(req('https://other.githubassets.com/assets/a.js', 'GET', 'manual-auth', 'asset')).toBe(false)
})

test('rejects alternate destinations, protocols, ambiguous paths and redirects', () => {
  for (const url of [
    'http://github.com/login', 'https://github.com.example.test/login',
    'https://github.com@other.example/login', 'https://github.com:443/login',
    'https://github.com./login', 'https://GITHUB.COM/login', 'https://github.com//login',
    'https://github.com/alternate/../login', 'https://github.com/%2elogin',
    'https://github.com/login#fragment', 'wss://github.com/login', 'blob:https://github.com/login',
    gh + '/login?return_to=https%3A%2F%2Fother.example%2F',
    gh + '/login?return_to=%2F%2Fother.example',
    gh + '/login?return_to=' + home + '&return_to=' + ui,
    gh + '/login?return_to=' + home + '&extra=anything',
    gh + '/login?return_to=' + encodeURIComponent(home + '/../../settings'),
  ]) expect(req(url)).toBe(false)
})
