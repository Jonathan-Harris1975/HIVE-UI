export type GrowthKind = 'brand' | 'commercial'
export type EvidenceStatus = 'available' | 'complete' | 'partial' | 'unavailable' | 'invalid'
export type MetricValue = number | null

export interface BrandMetric {
  id: string
  label: string
  status: EvidenceStatus
  metric: string | null
  value: MetricValue
  previousValue: MetricValue
  delta: MetricValue
  unit: string | null
}

export interface BrandReport {
  month: string
  status: EvidenceStatus
  collection?: { status: EvidenceStatus; observedAt: string | null }
  handoff?: {
    status: EvidenceStatus
    observedAt: string | null
    pendingReview: MetricValue
    alreadyQueued: MetricValue
    held: MetricValue
  }
  brands: { id: string; label: string; sources: BrandMetric[] }[]
  opportunities: {
    status: EvidenceStatus
    qualifiedForReview: MetricValue
    corroborated: MetricValue
    outcomes: { replied: MetricValue; accepted: MetricValue; published: MetricValue; earnedBacklinks: MetricValue }
  }
  facebookGroups: { status: EvidenceStatus; posted: MetricValue; engaged: MetricValue; moderationActions: MetricValue }
  sources: { id: string; label: string; status: EvidenceStatus }[]
}

export interface CommercialReport {
  month: string
  status: EvidenceStatus
  coverage: Record<'kdp' | 'affiliate' | 'costs' | 'discovery', EvidenceStatus>
  earnings: { kdpRoyaltyMinor: MetricValue; affiliateLockedMinor: MetricValue; totalMinor: MetricValue }
  cash: { kdpPaidMinor: MetricValue; affiliatePaidMinor: MetricValue }
  affiliate: { pendingMinor: MetricValue; reversedMinor: MetricValue }
  costs: { totalMinor: MetricValue; byCategory: Record<'hosting' | 'model' | 'api' | 'subscription', MetricValue> }
  economics: { surplusMinor: MetricValue; breakEvenRevenueMinor: MetricValue; costRecoveryBps: MetricValue }
  discovery: { referralSessions: MetricValue; outboundRetailerClicks: MetricValue; verifiedBacklinks: MetricValue; verifiedReferringDomains: MetricValue; audienceMetricRows: MetricValue }
}

export function validGrowthMonth(value: string): boolean {
  return /^20\d{2}-(0[1-9]|1[0-2])$/.test(value)
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

const statuses = new Set<string>(['available', 'complete', 'partial', 'unavailable', 'invalid'])

function evidenceStatus(value: unknown): EvidenceStatus {
  return typeof value === 'string' && statuses.has(value) ? value as EvidenceStatus : 'invalid'
}

function hasEvidence(status: EvidenceStatus): boolean {
  return status === 'available' || status === 'complete' || status === 'partial'
}

function safeText(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 90 && /^[\p{L}\p{N} ._()/+%&'–-]+$/u.test(value) ? value : null
}

function count(value: unknown): MetricValue {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : null
}

function signed(value: unknown): MetricValue {
  return Number.isSafeInteger(value) ? value as number : null
}

function metricValue(value: unknown, allowNegative: boolean): MetricValue {
  return typeof value === 'number' && Number.isFinite(value) && Number.isSafeInteger(value)
    && (allowNegative || value >= 0) ? value : null
}

function aggregateRows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.slice(0, 36).map(object) : []
}

function labelRow(row: Record<string, unknown>) {
  const id = safeText(row.id)
  const label = safeText(row.label)
  return id && label ? { id, label, status: evidenceStatus(row.status) } : null
}

function evidencedObservation(row: Record<string, unknown>) {
  const status = evidenceStatus(row.status)
  const timestamp = row.observedAt
  if (!hasEvidence(status)) return { status, observedAt: null }
  if (typeof timestamp !== 'string' || !/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(timestamp)) {
    return { status: 'invalid' as const, observedAt: null }
  }
  const parsed = new Date(timestamp)
  const normalised = timestamp.replace(/(?:\.(\d{1,3}))?Z$/, (_whole, ms?: string) => '.' + (ms ?? '').padEnd(3, '0') + 'Z')
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== normalised || parsed.getTime() > Date.now() + 60_000) {
    return { status: 'invalid' as const, observedAt: null }
  }
  return { status, observedAt: parsed.toISOString() }
}

export function projectBrandReport(payload: unknown, month: string): BrandReport | null {
  const report = object(payload)
  if (report.schemaVersion !== 1 || report.month !== month || !statuses.has(String(report.status))) return null
  const status = evidenceStatus(report.status)
  const available = hasEvidence(status)
  const opportunities = object(report.opportunities)
  const outcomes = object(opportunities.outcomes)
  const facebook = object(report.facebookGroups)
  const opportunityStatus = available ? evidenceStatus(opportunities.status) : status
  const facebookStatus = available ? evidenceStatus(facebook.status) : status
  const handoffRow = object(report.handoff)
  const handoff = evidencedObservation(handoffRow)
  const handoffObserved = hasEvidence(handoff.status)
  return {
    month,
    status,
    ...(report.collection !== undefined ? { collection: evidencedObservation(object(report.collection)) } : {}),
    ...(report.handoff !== undefined ? { handoff: {
      ...handoff,
      pendingReview: handoffObserved ? count(handoffRow.pendingReview) : null,
      alreadyQueued: handoffObserved ? count(handoffRow.alreadyQueued) : null,
      held: handoffObserved ? count(handoffRow.held) : null,
    } } : {}),
    brands: available ? aggregateRows(report.brands).flatMap(brand => {
      const label = labelRow(brand)
      return label ? [{
        id: label.id,
        label: label.label,
        sources: aggregateRows(brand.sources).flatMap(source => {
          const entry = labelRow(source)
          if (!entry) return []
          const usable = hasEvidence(entry.status)
          return [{
            ...entry,
            metric: safeText(source.metric),
            value: usable ? metricValue(source.value, false) : null,
            previousValue: usable ? metricValue(source.previousValue, false) : null,
            delta: usable ? metricValue(source.delta, true) : null,
            unit: safeText(source.unit),
          }]
        }),
      }] : []
    }) : [],
    opportunities: {
      status: opportunityStatus,
      qualifiedForReview: hasEvidence(opportunityStatus) ? count(opportunities.qualifiedForReview) : null,
      corroborated: hasEvidence(opportunityStatus) ? count(opportunities.corroborated) : null,
      outcomes: {
        replied: hasEvidence(opportunityStatus) ? count(outcomes.reply_received) : null,
        accepted: hasEvidence(opportunityStatus) ? count(outcomes.accepted) : null,
        published: hasEvidence(opportunityStatus) ? count(outcomes.published) : null,
        earnedBacklinks: hasEvidence(opportunityStatus) ? count(outcomes.earned_backlink_observed) : null,
      },
    },
    facebookGroups: {
      status: facebookStatus,
      posted: hasEvidence(facebookStatus) ? count(facebook.posted) : null,
      engaged: hasEvidence(facebookStatus) ? count(facebook.engaged) : null,
      moderationActions: hasEvidence(facebookStatus) ? count(facebook.moderationActions) : null,
    },
    sources: aggregateRows(report.sources).flatMap(source => labelRow(source) ?? []),
  }
}

export function projectCommercialReport(payload: unknown, month: string): CommercialReport | null {
  const response = object(payload)
  const report = object(response.report)
  if (response.ok !== true || report.month !== month || report.currency !== 'GBP' || !statuses.has(String(report.status))) return null
  const status = evidenceStatus(report.status)
  const sourceCoverage = object(report.coverage)
  const coverage = {
    kdp: evidenceStatus(sourceCoverage.kdp),
    affiliate: evidenceStatus(sourceCoverage.affiliate),
    costs: evidenceStatus(sourceCoverage.costs),
    discovery: evidenceStatus(sourceCoverage.discovery),
  }
  const kdp = hasEvidence(status) && hasEvidence(coverage.kdp)
  const affiliate = hasEvidence(status) && hasEvidence(coverage.affiliate)
  const costs = hasEvidence(status) && hasEvidence(coverage.costs)
  const discovery = hasEvidence(status) && hasEvidence(coverage.discovery)
  const components = object(report.components)
  const earnedComplete = kdp && affiliate
    && evidenceStatus(components.kdpEarned) === 'complete'
    && evidenceStatus(components.affiliateActions) === 'complete'
  const fullyComparable = earnedComplete && coverage.costs === 'complete'
  const earnings = object(report.earnings)
  const cash = object(report.cash)
  const commissions = object(report.affiliate)
  const cost = object(report.costs)
  const byCategory = object(cost.byCategory)
  const economics = object(report.economics)
  const discoveryRows = object(report.discovery)
  return {
    month, status, coverage,
    earnings: {
      kdpRoyaltyMinor: kdp ? signed(earnings.kdpRoyaltyMinor) : null,
      affiliateLockedMinor: affiliate ? signed(earnings.affiliateLockedMinor) : null,
      totalMinor: earnedComplete ? signed(earnings.totalMinor) : null,
    },
    cash: { kdpPaidMinor: kdp ? signed(cash.kdpPaidMinor) : null, affiliatePaidMinor: affiliate ? signed(cash.affiliatePaidMinor) : null },
    affiliate: { pendingMinor: affiliate ? signed(commissions.pendingMinor) : null, reversedMinor: affiliate ? signed(commissions.reversedMinor) : null },
    costs: {
      totalMinor: costs ? signed(cost.totalMinor) : null,
      byCategory: {
        hosting: costs ? signed(byCategory.hosting) : null,
        model: costs ? signed(byCategory.model) : null,
        api: costs ? signed(byCategory.api) : null,
        subscription: costs ? signed(byCategory.subscription) : null,
      },
    },
    economics: {
      surplusMinor: fullyComparable ? signed(economics.surplusMinor) : null,
      breakEvenRevenueMinor: fullyComparable ? count(economics.breakEvenRevenueMinor) : null,
      costRecoveryBps: fullyComparable ? signed(economics.costRecoveryBps) : null,
    },
    discovery: {
      referralSessions: discovery ? count(discoveryRows.referralSessions) : null,
      outboundRetailerClicks: discovery ? count(discoveryRows.outboundRetailerClicks) : null,
      verifiedBacklinks: discovery ? count(discoveryRows.verifiedBacklinks) : null,
      verifiedReferringDomains: discovery ? count(discoveryRows.verifiedReferringDomains) : null,
      audienceMetricRows: discovery && Array.isArray(discoveryRows.audienceMetricRows)
        ? discoveryRows.audienceMetricRows.length : null,
    },
  }
}
