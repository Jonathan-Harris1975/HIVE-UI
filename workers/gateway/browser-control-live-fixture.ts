import { createPrivateBrowserFixture, fixtureRoot } from './browser-control-custody'
import { readCookie, SESSION_COOKIE_NAME, verifySessionToken } from './security'

export const fixtureOrigin = 'https://hive.jonathan-harris.online'
export const fixtureInternalRevoke = fixtureOrigin + fixtureRoot + '/internal-revoke'
type FixtureEnv = { HIVE_UI_SESSION_SECRET?: string }

// This binding is internal only. Restarting the object drops all synthetic
// leases; it has no disk or vendor access, and never opens Browserbase.
export class PrivateBrowserTest {
  private readonly secret: string
  private readonly control: ReturnType<typeof createPrivateBrowserFixture>

  constructor(_state: DurableObjectState, env: FixtureEnv) {
    this.secret = env.HIVE_UI_SESSION_SECRET?.trim() ?? ''
    this.control = createPrivateBrowserFixture(this.secret)
  }

  async fetch(request: Request): Promise<Response> {
    if (request.url !== fixtureInternalRevoke) return this.control(request)
    if (request.method !== 'POST' || this.secret.length < 24) return new Response(null, { status: 403 })
    const session = await verifySessionToken(readCookie(request, SESSION_COOKIE_NAME), this.secret, Math.floor(Date.now() / 1000), true)
    if (session?.browser_fixture_operator !== true) return new Response(null, { status: 403 })
    this.control.revoke(session.sid, session.exp)
    return new Response(null, { status: 204 })
  }
}
