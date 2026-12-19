import { describe, expect, test } from 'vitest'
import { projectBrandReport, projectCommercialReport } from '../../shared/growth-intelligence'

function commercialReport(costsCoverage: 'partial' | 'unavailable' = 'partial') {
  return {
    ok: true,
    report: {
      month: '2026-11',
      currency: 'GBP',
      status: 'partial',
      coverage: { kdp: 'complete', affiliate: 'complete', costs: costsCoverage, discovery: 'complete' },
      components: { kdpEarned: 'complete', affiliateActions: 'complete' },
      earnings: { kdpRoyaltyMinor: 100, affiliateLockedMinor: 200, totalMinor: 300 },
      cash: { kdpPaidMinor: 10, affiliatePaidMinor: 20 },
      affiliate: { pendingMinor: 1, reversedMinor: 2 },
      costs: {
        totalMinor: 50,
        byCategory: { hosting: 5, model: 10, api: 15, subscription: 20 },
      },
      economics: { surplusMinor: 250, breakEvenRevenueMinor: 300, costRecoveryBps: 100_000 },
      discovery: {
        referralSessions: 1,
        outboundRetailerClicks: 2,
        verifiedBacklinks: 3,
        verifiedReferringDomains: 4,
        audienceMetricRows: [],
      },
    },
  }
}

describe('commercial costs evidence boundary', () => {
  test('keeps the total and every category at the same partial-evidence boundary', () => {
    const report = projectCommercialReport(commercialReport('partial'), '2026-11')
    expect(report?.costs).toEqual({
      totalMinor: 50,
      byCategory: { hosting: 5, model: 10, api: 15, subscription: 20 },
    })
  })

  test('hides the total and every category when costs coverage is unavailable', () => {
    const report = projectCommercialReport(commercialReport('unavailable'), '2026-11')
    expect(report?.costs).toEqual({
      totalMinor: null,
      byCategory: { hosting: null, model: null, api: null, subscription: null },
    })
  })
})

describe('brand metric type boundary', () => {
  test('separates unavailable and malformed handoff evidence from measured zero', () => {
    const base = { schemaVersion: 1, month: '2026-11', status: 'partial' }
    expect(projectBrandReport(base, '2026-11')).not.toHaveProperty('handoff')
    for (const [status, observedAt, expected] of [
      ['unavailable', '2026-12-01T09:00:00Z', 'unavailable'],
      ['complete', '2026-11-31T09:00:00Z', 'invalid'],
      ['complete', '2099-01-01T00:00:00Z', 'invalid'],
      ['partial', 'unsafe-marker', 'invalid'],
    ]) {
      const row = projectBrandReport({ ...base, handoff: { status, observedAt, pendingReview: 0, alreadyQueued: 9, held: 5 } }, '2026-11')
      expect(row?.handoff).toEqual({ status: expected, observedAt: null, pendingReview: null, alreadyQueued: null, held: null })
    }
  })
  test('accepts only safe integers and rejects fractional or unsafe values', () => {
    const report = projectBrandReport({
      schemaVersion: 1,
      month: '2026-11',
      status: 'complete',
      brands: [{
        id: 'b1',
        label: 'Brand',
        sources: [
          {
            id: 'fractional',
            label: 'Fractional',
            status: 'complete',
            metric: 'mentions',
            value: 3.5,
            previousValue: 1,
            delta: 2.5,
            unit: 'count',
          },
          {
            id: 'unsafe',
            label: 'Unsafe',
            status: 'complete',
            metric: 'views',
            value: Number.MAX_SAFE_INTEGER + 1,
            previousValue: Number.MAX_SAFE_INTEGER + 1,
            delta: -0.5,
            unit: 'count',
          },
          {
            id: 'safe',
            label: 'Safe',
            status: 'complete',
            metric: 'clicks',
            value: 3,
            previousValue: 1,
            delta: -2,
            unit: 'count',
          },
        ],
      }],
      opportunities: {
        status: 'complete',
        qualifiedForReview: 0,
        corroborated: 0,
        outcomes: { reply_received: 0, accepted: 0, published: 0, earned_backlink_observed: 0 },
      },
      facebookGroups: { status: 'complete', posted: 0, engaged: 0, moderationActions: 0 },
      sources: [],
    }, '2026-11')

    expect(report?.brands[0].sources).toEqual([
      expect.objectContaining({ id: 'fractional', value: null, previousValue: 1, delta: null }),
      expect.objectContaining({ id: 'unsafe', value: null, previousValue: null, delta: null }),
      expect.objectContaining({ id: 'safe', value: 3, previousValue: 1, delta: -2 }),
    ])
  })
})
