import { expect, test } from '@playwright/test'
import { mandatoryShape, opsLane } from './ops-observation'

const origin = 'https://fixture.invalid'

test('diagnostic labels accept only exact same-origin read routes, not arbitrary URL data', () => {
  expect(opsLane(origin + '/api/health?private=synthetic', origin, 'GET')).toBe('health')
  expect(opsLane(origin + '/api/v1/workflow-graphs/templates', origin, 'GET')).toBe('templates')
  expect(opsLane(origin + '/api/v1/chat/conversations', origin, 'GET')).toBeNull()
  expect(opsLane(origin + '/api/health/extra', origin, 'GET')).toBeNull()
  expect(opsLane(origin + '/api/health', origin, 'POST')).toBeNull()
  expect(opsLane('https://other.invalid/api/health', origin, 'GET')).toBeNull()
})

test('diagnostic shape reports fixed enums only, without private body fields', () => {
  const extra = { private: 'synthetic do not retain', token: 'synthetic' }
  expect(mandatoryShape('health', { ...extra, ok: true })).toBe('verified')
  expect(mandatoryShape('health', { ...extra, ok: 'true' })).toBe('unverified')
  expect(mandatoryShape('templates', { ...extra, ok: true, templates: {} })).toBe('verified')
  expect(mandatoryShape('templates', { ...extra, ok: true, templates: [] })).toBe('unverified')
  expect(mandatoryShape('session', { ...extra, ok: true, authenticated: true })).toBe('verified')
  expect(mandatoryShape('session', { ...extra, ok: true, authenticated: false })).toBe('unverified')
  expect(mandatoryShape('alerts', extra)).toBe('not-sampled')
  expect(mandatoryShape('spend', { ...extra, ok: true, available: true, comparisons: [],
    report: { reconciled: true, usd: 0, models: [], tokens: {} } })).toBe('verified')
  expect(mandatoryShape('spend', { ...extra, available: true, report: { reconciled: true, usd: 0 } })).toBe('unverified')
})
