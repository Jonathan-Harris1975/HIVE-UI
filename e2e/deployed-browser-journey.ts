import type { Page } from '@playwright/test'
import { deployedLogin } from './deployed-login'
import { observeOpsEvidence } from './ops-observation'

/** The actual visual and spending journeys share this cleanup boundary. */
export async function runObservedBrowserJourney(
  page: Page, origin: string, accessKey: string, work: () => Promise<void>,
) {
  const finishObservation = observeOpsEvidence(page, origin)
  try {
    await deployedLogin(page.request, origin, accessKey)
    await work()
  } finally {
    // Diagnostics must not mask the original failure or skip logout.
    try {
      await finishObservation()
    } catch {
      console.info('Redacted browser evidence unavailable.')
    } finally {
      await page.request.post(origin + '/api/auth/logout', {
        headers: { origin }, timeout: 10_000, maxRetries: 0,
      }).catch(() => undefined)
    }
  }
}
