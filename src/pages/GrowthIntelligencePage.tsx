import { useEffect, useState, type FormEvent } from 'react'
import { Card, PageHeader } from '../components/ui'
import { apiFetch } from '../lib/api'
import { formatDate } from '../lib/format'
import { validGrowthMonth, type BrandReport, type CommercialReport, type MetricValue } from '../../shared/growth-intelligence'

const formatPounds = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' })
const formatNumber = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 })
const unavailable = 'Unavailable'
const buttonClass = 'rounded-lg border border-white/15 px-3 py-2 text-sm text-slate-100 hover:bg-white/10 disabled:opacity-50'
const sourceNames = { kdp: 'KDP', affiliate: 'Affiliate', costs: 'Costs', discovery: 'Discovery' } as const

function metric(value: MetricValue | undefined, kind: 'count' | 'money' | 'percent' = 'count') {
  if (typeof value !== 'number' || !Number.isFinite(value)) return unavailable
  if (kind === 'money') return formatPounds.format(value / 100)
  if (kind === 'percent') return `${formatNumber.format(value / 100)}%`
  return formatNumber.format(value)
}

function lastCompletedMonth() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC', month: 'numeric', year: 'numeric',
  }).formatToParts(new Date())
  const month = Number(parts.find(part => part.type === 'month')?.value)
  const year = Number(parts.find(part => part.type === 'year')?.value)
  return `${month === 1 ? year - 1 : year}-${String(month === 1 ? 12 : month - 1).padStart(2, '0')}`
}

function Totals({ items }: { items: [string, string][] }) {
  return (
    <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {items.map(([label, value]) => (
        <div className="min-w-0 rounded-lg border border-white/8 px-3 py-2" key={label}>
          <dt className="text-sm text-slate-400">{label}</dt>
          <dd className="break-words font-medium text-white">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function BrandEvidence({ report }: { report: BrandReport }) {
  const collection = report.collection
  const handoff = report.handoff
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-400">Coverage: {report.status}. Trends use the retained comparable observation, where available.</p>
      {collection && (
        <p className="text-sm text-slate-400">
          Automated collection: {collection.status}.
          {collection.observedAt && <> Last observed <time dateTime={collection.observedAt}>{formatDate(collection.observedAt)}</time>.</>}
        </p>
      )}
      {report.brands.map((brand) => (
        <div key={brand.id} className="space-y-2">
          <h4 className="font-semibold text-white">{brand.label}</h4>
          {brand.sources.length ? <ul className="space-y-2">
            {brand.sources.map(source => (
              <li key={source.id} className="break-words rounded-lg bg-white/5 px-3 py-2 text-sm text-slate-300">
                <span className="font-medium text-white">{source.label}</span>{source.metric ? ` · ${source.metric}` : ''} · {source.status}
                <div>Current {metric(source.value)}{source.value !== null && source.unit ? ` ${source.unit}` : ''} · Previous {metric(source.previousValue)} · Change {metric(source.delta)}</div>
              </li>
            ))}
          </ul> : <p className="text-sm text-slate-400">No verified observations for this brand.</p>}
        </div>
      ))}
      {!report.brands.length && <p className="text-sm text-slate-400">No verified brand observations for this month.</p>}
      {!!report.sources.length && <div className="space-y-2">
        <h4 className="font-semibold text-white">Source coverage</h4>
        <Totals items={report.sources.map(source => [source.label, source.status])} />
      </div>}
      <div className="space-y-2">
        <h4 className="font-semibold text-white">Editorial and backlink opportunities</h4>
        <p className="text-sm text-slate-400">Review evidence only. Qualified does not mean contacted, accepted or published.</p>
        <Totals items={[
          ['Coverage', report.opportunities.status],
          ['Qualified for review', metric(report.opportunities.qualifiedForReview)],
          ['Corroborated', metric(report.opportunities.corroborated)],
          ['Verified replies', metric(report.opportunities.outcomes.replied)],
          ['Accepted opportunities', metric(report.opportunities.outcomes.accepted)],
          ['Published outcomes', metric(report.opportunities.outcomes.published)],
          ['Earned backlinks observed', metric(report.opportunities.outcomes.earnedBacklinks)],
        ]} />
      </div>
      {handoff && <div className="space-y-2">
        <h4 className="font-semibold text-white">Outreach review queue</h4>
        <p className="text-sm text-slate-400">
          Review only. No messages are sent by this handoff.
          {handoff.observedAt && <> Last observed <time dateTime={handoff.observedAt}>{formatDate(handoff.observedAt)}</time>.</>}
        </p>
        <Totals items={[
          ['Handoff coverage', handoff.status],
          ['Added for review', metric(handoff.pendingReview)],
          ['Already in review', metric(handoff.alreadyQueued)],
          ['Held by safeguards', metric(handoff.held)],
        ]} />
      </div>}
      <div className="space-y-2">
        <h4 className="font-semibold text-white">Facebook groups · manual activity</h4>
        <p className="text-sm text-slate-400">Reporting only. This console does not publish or moderate group posts.</p>
        <Totals items={[
          ['Coverage', report.facebookGroups.status],
          ['Posted manually', metric(report.facebookGroups.posted)],
          ['Engagement actions observed', metric(report.facebookGroups.engaged)],
          ['Moderation actions', metric(report.facebookGroups.moderationActions)],
        ]} />
      </div>
    </div>
  )
}

function CommercialEvidence({ report }: { report: CommercialReport }) {
  const { earnings, cash, affiliate, costs, economics, discovery } = report
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-400">Coverage: {report.status}. Amounts in GBP. Partial or missing evidence does not establish break-even.</p>
      <Totals items={Object.entries(report.coverage).map(([source, status]) => [sourceNames[source as keyof typeof sourceNames], status])} />
      <h4 className="font-semibold text-white">Earnings and cash receipts</h4>
      <Totals items={[
        ['Earned KDP royalties', metric(earnings.kdpRoyaltyMinor, 'money')],
        ['Locked affiliate commissions', metric(earnings.affiliateLockedMinor, 'money')],
        ['Total earned', metric(earnings.totalMinor, 'money')],
        ['KDP cash paid', metric(cash.kdpPaidMinor, 'money')],
        ['Affiliate cash paid', metric(cash.affiliatePaidMinor, 'money')],
        ['Pending commissions', metric(affiliate.pendingMinor, 'money')],
        ['Reversed commissions', metric(affiliate.reversedMinor, 'money')],
      ]} />
      <h4 className="font-semibold text-white">Costs and break-even</h4>
      <Totals items={[
        ['Hosting costs', metric(costs.byCategory.hosting, 'money')],
        ['Model costs', metric(costs.byCategory.model, 'money')],
        ['API costs', metric(costs.byCategory.api, 'money')],
        ['Subscription costs', metric(costs.byCategory.subscription, 'money')],
        ['Total costs', metric(costs.totalMinor, 'money')],
        ['Operating surplus / shortfall', metric(economics.surplusMinor, 'money')],
        ['Break-even revenue', metric(economics.breakEvenRevenueMinor, 'money')],
        ['Cost recovery', metric(economics.costRecoveryBps, 'percent')],
      ]} />
      <h4 className="font-semibold text-white">Referral and discovery evidence</h4>
      <p className="text-sm text-slate-400">Outbound retailer clicks are not sales. Audience rows are not a count of unique listeners.</p>
      <Totals items={[
        ['Referral sessions', metric(discovery.referralSessions)],
        ['Outbound retailer clicks', metric(discovery.outboundRetailerClicks)],
        ['Verified backlinks', metric(discovery.verifiedBacklinks)],
        ['Verified referring domains', metric(discovery.verifiedReferringDomains)],
        ['Audience evidence rows', metric(discovery.audienceMetricRows)],
      ]} />
    </div>
  )
}

type ReadState<T> = { state: 'idle' | 'loading' | 'unavailable' } | { state: 'loaded'; report: T }

function ReportMessage({ state }: { state: ReadState<unknown>['state'] }) {
  if (state === 'loading') return <p role="status" className="text-sm text-slate-300">Loading retained evidence…</p>
  if (state === 'unavailable') return <p role="status" className="text-sm text-amber-200">Retained evidence is unavailable for this report. No zero values have been inferred.</p>
  return <p className="text-sm text-slate-400">Choose a reporting month to view evidence.</p>
}

export function GrowthIntelligencePage() {
  const [month, setMonth] = useState(lastCompletedMonth)
  const [request, setRequest] = useState<{ month: string } | null>(null)
  const [brand, setBrand] = useState<ReadState<BrandReport>>({ state: 'idle' })
  const [commercial, setCommercial] = useState<ReadState<CommercialReport>>({ state: 'idle' })

  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    const query = new URLSearchParams({ month: request.month })
    const read = <T extends { month: string }>(kind: string, update: (value: ReadState<T>) => void) => {
      void apiFetch<{ ok: boolean; report: T; kind: string }>(
        `/v1/system/growth-intelligence/${kind}?${query}`, { signal: controller.signal },
      ).then(response => {
        if (controller.signal.aborted) return
        update(response?.ok === true && response.kind === kind && response.report?.month === request.month
          ? { state: 'loaded', report: response.report } : { state: 'unavailable' })
      }).catch(() => {
        if (!controller.signal.aborted) update({ state: 'unavailable' })
      })
    }
    read<BrandReport>('brand', setBrand)
    read<CommercialReport>('commercial', setCommercial)
    return () => controller.abort()
  }, [request])

  function viewReport(event: FormEvent) {
    event.preventDefault()
    if (!validGrowthMonth(month)) return
    setBrand({ state: 'loading' })
    setCommercial({ state: 'loading' })
    setRequest({ month })
  }

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <PageHeader
        title="Growth intelligence"
        description="Read-only brand, commercial and audience evidence. Opening a report does not collect new data or send anything."
      />
      <form onSubmit={viewReport} className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-sm text-slate-300">
          <span className="block">Reporting month</span>
          <input
            type="month"
            value={month}
            required
            onChange={(event) => setMonth(event.target.value)}
            className="rounded-lg border border-white/15 bg-hive-surface px-3 py-2 text-white"
          />
        </label>
        <button className={buttonClass} disabled={!validGrowthMonth(month)}>View report</button>
        {request && <p className="text-sm text-slate-400">Showing {request.month} (UTC)</p>}
      </form>
      <Card>
        <h3 className="mb-3 font-semibold text-white">Brand intelligence</h3>
        {brand.state === 'loaded' ? <BrandEvidence report={brand.report} /> : <ReportMessage state={brand.state} />}
      </Card>
      <Card>
        <h3 className="mb-3 font-semibold text-white">Commercial intelligence</h3>
        {commercial.state === 'loaded' ? <CommercialEvidence report={commercial.report} /> : <ReportMessage state={commercial.state} />}
      </Card>
    </div>
  )
}
