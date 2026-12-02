# HIVE-UI privileged operations boundary

HIVE-UI sessions authenticate access to the console, but they do not identify an individual operator or authorise approval, repair, deployment, or destructive data actions. The Worker holds a HIVE admin token for its server-to-server proxy; that token must not turn a browser session into a privileged HIVE actor.

The Worker rejects lifecycle `accept-fix`, database `purge-reset`, generic approval/repair/deployment routes, execution decisions, operational-alert deletion, R2 object deletion, conversation deletion, and model-registry mutations before forwarding them to HIVE. The dedicated `/v1/github-approvals` queue is the only new exception: its read endpoints use a signed HIVE-UI session, and its exact decision endpoint also requires a session-bound encrypted GitHub OAuth token for the configured repository owner. Both HIVE and Worker feature flags default to disabled. The Worker does not expose the ordinary execution-review decision route.

The Ops screen treats failed or malformed reads as unknown, clears a prior snapshot after a failed refresh, marks operational and actionable snapshots unknown after two minutes without a successful read, serialises any review submission in the browser, and requires a current approval record bound to the full 40-character source SHA and proposal revision before attempting an action. This is a display and accidental-repeat safeguard; HIVE must independently enforce authorisation and approval validity.

## HIVE owner prerequisites

Before enabling any GitHub PR review action from HIVE-UI, the HIVE service owner must provide and verify all of the following in a non-production environment:

- An individual authenticated operator identity. The shared `HIVE_UI_ACCESS_KEY` is not an actor identity and must not be used as approval evidence.
- A registered GitHub OAuth App whose callback is the exact HIVE-UI origin plus `/api/auth/github/callback`; request only `public_repo`. Keep the client secret in Cloudflare Worker secrets and set the same expected owner login in Worker and HIVE.
- Live owner identity verification with `GET /user`; deny every account except the configured owner. Never infer identity from the shared UI access key.
- A server-side policy restricted to the eight governed repositories, open PRs targeting `main`, explicit high-risk labels, exact full head SHA and fresh successful exact-head check results. Re-fetch the PR and checks immediately before submitting a GitHub review.
- A durable D1 audit intent written before the review, plus a completed record containing actor, repository, PR, full SHA, decision, result and GitHub review ID. If the final record write fails, return an unknown outcome and require reconciliation rather than retrying.
- A server-side idempotency key bound to the exact repository, PR, SHA, actor and final result. Repeated submissions must return the stored result and must not submit another review.
- Independent post-decision verification against GitHub's review API and audit store. A GitHub error, timeout, stale head, missing check evidence, or identity mismatch must fail closed.

In the review queue, choose **Approve**, inspect the full commit SHA in the confirmation dialog, then choose **Confirm approval**. HIVE sends the displayed standard audit note; no typing is required. **Request changes** uses the same exact-head confirmation with an optional custom reason. A recorded GitHub review does not merge the PR; GitHub admission still decides. If the head changes, refresh and confirm the new commit rather than retrying the old one.

The existing generic approval routes remain blocked in `workers/gateway/proxy-policy.ts`. The dedicated GitHub review route stays disabled until every check below passes in a non-production environment. Do not broaden the HIVE admin token or expose any owner credential to browser JavaScript.

## Cloudflare owner verification

Verify the Production Worker has the existing required `HIVE_UI_SESSION_SECRET`, `HIVE_UI_ACCESS_KEY`, and `HIVE_ADMIN_TOKEN` secrets, the expected HIVE API origin, and the `LOGIN_RATE_LIMITER` Durable Object binding/migration. Keep the HIVE admin token server-side and least-privileged for the proxy’s approved read and routine UI API needs. Confirm Worker logs retain request IDs for denied actions and upstream failures while excluding tokens and action payloads.

The repository’s Kilo workflows also consume the GitHub Actions secret `KILO_REPAIR_TRIGGER_URL`. The repository owner must check that this secret points to the intended Kilo webhook and that the Kilo-side identity/policy permits this repository and workflow. The historical Kilo HTTP 403 is not corrected by these UI changes. Validate the configured endpoint through the existing redacted validator and a controlled non-production handoff; never print or copy the secret into logs, issues, or this repository. The Cloudflare account owner must also verify user MFA and account-level two-factor enforcement; repository code cannot enable either setting.

The GitHub-only OIDC claims self-check was retired in PR #227. It never verified external provider authentication and is not a current readiness gate. Verify the ecosystem's configured non-OIDC provider credentials, scopes and deployment identities independently for each repository. Do not treat historical token evidence or a successful UI deployment as proof of provider access.

## Live verification after owner configuration

Use a non-production HIVE instance and record the tested HIVE-UI commit SHA, HIVE backend revision, request ID, repository, PR head SHA, actor, approval revision, provider response, and post-change health result.

1. Confirm an unauthenticated request and a normal signed HIVE-UI session both receive a Worker `403` for the blocked action routes, and confirm HIVE receives no such request.
2. Confirm stale/changed proposals, expired approvals, missing actor identity, HIVE outage, malformed or partial review responses, and provider `403` all leave the action blocked and status unknown/error.
3. After the backend introduces the verified individual-operator contract, test one authorised non-production action, repeat its idempotency key, and verify exactly one repair handoff with the same correlated result.
4. Change the PR head or proposal revision and let an approval expire; verify both submissions are denied server-side.
5. Verify independent checks, deployment eligibility, post-change service health, alert delivery, and reconciliation against the same exact source revision.
6. Verify the current non-OIDC provider authentication rejects unauthorised identities and scopes, accepts the configured deployment identity and is bound to the intended environment. Do not treat historical GitHub OIDC claims or a successful Worker deployment as authentication evidence.
7. For the GitHub risk-review route, verify OAuth callback state and cookie binding, owner mismatch rejection, absent/expired owner token rejection, disabled-by-default behaviour, exact-head race rejection, pending/failing CI rejection, successful owner review creation, durable audit reconciliation, and idempotent replay. Only then may the owner enable both feature flags.
