import { describe, expect, it } from 'vitest'
import { weeklyEvidenceLabel, weeklyHistoryHtmlHref, weeklyReportHtmlHref, weeklyRepositoryReportHtmlHref } from '../lib/weekly-lifecycle-report'

describe('weekly lifecycle report link', () => {
  it('builds a route for a valid ISO year and week', () => {
    expect(weeklyReportHtmlHref({ period: { iso_year: 2026, iso_week: 43 } }))
      .toBe('/v1/system/lifecycle-reports/html?year=2026&week=43')
    expect(weeklyReportHtmlHref({ period: { iso_year: '2026', iso_week: '43' } }))
      .toBe('/v1/system/lifecycle-reports/html?year=2026&week=43')
  })

  it.each([
    null,
    undefined,
    '',
    false,
    0,
    { period: null },
    { period: { iso_year: null, iso_week: 43 } },
    { period: { iso_year: '', iso_week: 43 } },
    { period: { iso_year: false, iso_week: 43 } },
    { period: { iso_year: 1999, iso_week: 43 } },
    { period: { iso_year: 10000, iso_week: 43 } },
    { period: { iso_year: 2026, iso_week: 0 } },
    { period: { iso_year: 2026, iso_week: 54 } },
    { period: { iso_year: 2026, iso_week: 1.5 } },
  ])('rejects an invalid report period: %j', (report) => {
    expect(weeklyReportHtmlHref(report)).toBeNull()
  })
})

describe('weekly repository HTML route', () => {
  const report = { period: { iso_year: 2026, iso_week: 49 } }
  const path = '/v1/system/lifecycle-reports/repository-html'
  const valid = `${path}?year=2026&week=49&repository=HIVE`

  it.each(['SAGE', 'HIVE', 'HIVE-UI', 'AIMS', 'AIMS-UI', 'RAMS', 'MAST', 'IRS', 'jonathan-harris-website'])(
    'canonicalises the persisted %s report link',
    (repository) => {
      const canonical = `${path}?year=2026&week=49&repository=${repository}`
      expect(weeklyRepositoryReportHtmlHref(report, { repository, report_url: canonical })).toBe(canonical)
      expect(weeklyRepositoryReportHtmlHref(report, { repository, report_url: `/api${canonical}` })).toBe(canonical)
    },
  )

  it.each([
    undefined, '', `https://hive.example${valid}`, `//hive.example${valid}`, 'javascript:alert(1)',
    `/\\hive.example${valid}`, `/api/..${valid}`, `/prefix${valid}`, `${valid}#fragment`,
    `${valid}&repository=HIVE`, `${valid}&redirect=https://example.com`,
    valid.replace('week=49', 'week=48'), valid.replace('year=2026', 'year=2027'),
    valid.replace('repository=HIVE', 'repository=IRS'), valid.replace('repository-html', 'html'),
  ])('rejects an unsafe or mismatched persisted link: %s', (report_url) => {
    expect(weeklyRepositoryReportHtmlHref(report, { repository: 'HIVE', report_url })).toBeNull()
  })

  it('rejects unknown repositories or an invalid report period', () => {
    expect(weeklyRepositoryReportHtmlHref(report, {
      repository: 'unknown', report_url: valid.replace('repository=HIVE', 'repository=unknown'),
    })).toBeNull()
    expect(weeklyRepositoryReportHtmlHref({ period: { iso_year: '0x7EA', iso_week: 49 } }, {
      repository: 'HIVE', report_url: valid,
    })).toBeNull()
  })
})

it('opens the matching flat stored overview for the previous ISO week only', () => {
  const period = { iso_year: 2026, iso_week: 9 }
  expect(weeklyHistoryHtmlHref({ period, html_r2_key: 'reports/weekly/2026-W09.html' }))
    .toBe('/v1/system/lifecycle-reports/html?year=2026&week=9')
  expect(weeklyHistoryHtmlHref({ period })).toBeNull()
  expect(weeklyHistoryHtmlHref({ period, html_r2_key: 'reports/weekly/2026-W10.html' })).toBeNull()
  expect(weeklyHistoryHtmlHref({ period, html_r2_key: 'reports/weekly/2026/09/overview.html' })).toBeNull()
})

it('keeps deployment, required checks and coverage independent', () => {
  const row = { status: 'UNKNOWN', evidence_summary: { deployment: 'verified', required_checks: 'fail', coverage: 'unverified' } }
  expect(weeklyEvidenceLabel(row, 'deployment')).toBe('Verified at observation')
  expect(weeklyEvidenceLabel(row, 'required_checks')).toBe('Failed')
  expect(weeklyEvidenceLabel(row, 'coverage')).toBe('Not verified')
})

it('does not infer deployment or check results from legacy aggregate status', () => {
  expect(weeklyEvidenceLabel({ status: 'GREEN' }, 'deployment')).toBe('Not verified')
  expect(weeklyEvidenceLabel({ evidence_summary: { deployment: 'pass' } }, 'deployment')).toBe('Not verified')
  expect(weeklyEvidenceLabel({ evidence_summary: { required_checks: 'verified' } }, 'required_checks')).toBe('Not verified')
})
