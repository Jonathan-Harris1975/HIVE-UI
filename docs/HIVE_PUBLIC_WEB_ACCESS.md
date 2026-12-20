# HIVE operator web access

Public search and a signed-in browser are different trust boundaries. Neither
belongs in redacted analysis, file analysis, or any scheduled production job.
The public-search UI is a separate form, not a tool call or an automatic step
in Chat. Only the visibly entered query can leave the browser. Results are
plain-text previews and user-opened source links. No model, server-side website
fetch, signed-in cookie or attachment is involved.

## Public-search release gate

Keep the Worker switch off. The HIVE API reports unavailable until the provider's actual account is
verified free, has no extra credits or payment fallback, and its capacity is
allocated and atomically reserved alongside other consumers. A local process
counter and a provider balance obtained before a request do not provide shared
quota custody. Verify search with synthetic data first. Every request must be
explicit, no retry on uncertainty, and the quota must fail closed. No query,
snippet, credentials or chat content goes into application logs or history.
Public search terms may still be retained by the search vendor.

## Browserbase pilot acceptance

A Browserbase session is not a private execution environment for secret-bearing
material. Do not open real sign-ins until an approved Free project, no payment
fallback, an independent durable time allowance, and owner-exclusive handoff
have been verified. First pilot using an owned, public, synthetic destination
with no login or sensitive data. Disable Browserbase session recording, raw
logs, automatic CAPTCHA solving, persistent Contexts, uploads and downloads.
Use a short session deadline and explicitly release the session. Do not emit
the live-view URL to any model or log: it is a temporary bearer capability.
Only offer owner-controlled handoff; model-directed writes, form submission and
third-party account mutations are out of scope. If owner-only delivery or
origin restrictions cannot be established, use the operator's normal browser
for sign-in instead.

Browserbase's simple navigation list applies to the main frame, not complete
network egress. Stronger Navigation Policies still do not protect all
subresources or fetch traffic. A real sign-in requires a separately tested
boundary; do not represent a vendor checkbox as that proof.

References: [Browserbase plan limits](https://docs.browserbase.com/account/billing/plans),
[per-session retention controls](https://docs.browserbase.com/account/enterprise/zero-data-retention),
[Live View link expiry](https://docs.browserbase.com/reference/api/session-live-urls),
[Browserbase Navigation Policies](https://docs.browserbase.com/platform/browser/security/navigation-policies),
[SerpApi account API](https://serpapi.com/account-api).
