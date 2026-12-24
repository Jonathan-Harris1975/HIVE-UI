# Redacted text analysis

This is a separate, single-pass tool in HIVE-UI. It is off by default and does not change ordinary HIVE Chat, the disabled unredacted workspace, or any ecosystem production route. It accepts only manually redacted text, up to 4,096 UTF-8 bytes in an 8,192-byte JSON envelope. URLs, file entry and recognised credentials are refused. The recogniser is a safety net, not proof that text was redacted.

The browser uses the existing signed HIVE console session. It has no model credentials or destination override. The gateway sends requests only to the configured primary HIVE backend, using its existing server-side admin authentication. Browser cookies and other submitted headers are never forwarded, and neither the HIVE bearer nor the provider key is returned to the browser. Only HIVE talks to AIMS over its private service path; there is no direct public analysis endpoint on AIMS. Before enabling entry and again before a submission, the gateway requires exact, affirmative processor readiness. It submits no more than once and never falls back. The UI, gateway and page do not save submissions or results to chat history or browser storage. UI copies are in memory and cleared when leaving the page; infrastructure can still retain content-free invocation metadata.

The versioned operator bridge contract is:

- GET /v1/system/redacted-analysis/readiness -> {"schema":"redacted-analysis/v1","enabled":true,"mode":"redacted_only","reason":"ready"} to report exact readiness. Every other response holds the interface off.
- POST /v1/system/redacted-analysis/analyse takes {"schema":"redacted-analysis/v1","acknowledged":true,"text":"..."}; successful output is {"schema":"redacted-analysis/v1","ok":true,"result":"..."}.
- Fixed errors are disabled, unverified, invalid, secret_detected, quota_exhausted and processor_unavailable. Raw provider errors, response headers and redirects are never surfaced by the gateway.

Activation is a separate operational change. Leave HIVE_REDACTED_ANALYSIS_ENABLED unset unless the exact HIVE operator routes, HIVE-to-AIMS private transport, provider free-only entitlement, fail-closed shared budget, and no-fallback/retention controls have been verified. Do not add another backend origin, expose a public AIMS processor route, reuse the HIVE gateway bearer for HIVE-to-AIMS traffic or install any model credential in HIVE-UI. If the private transport is absent or policy is uncertain, keep the feature off. This path is never for keys, unredacted files, or production traffic.

## Paid zero-data-retention option

The optional paid selection is scoped to one submission and resets immediately.
It is hidden unless the gateway's separate
`HIVE_REDACTED_ANALYSIS_PAID_ENABLED` runtime flag is exactly `true`. Leave that
flag unset until the isolated private route and spend authority pass live
acceptance. Availability only permits the operator to make the explicit
selection, not to bypass server-side readiness or to claim the provider is live.
The gateway supplies only the exact private HIVE operator contract. The HIVE
relay and AIMS authority remain independently fail-closed. There is no fallback
to paid processing, auto-retry, file access, chat history, or production
publishing through HIVE. The US$1 monthly allowance uses existing credits only.


## Isolated Workers Free alternative

The same exact HIVE gateway contract can instead use the approved dedicated
Cloudflare Workers Free account in the HIVE backend. Before setting the gateway
flag, verify HIVE's isolated Free account, no payment method, account-scoped
inference credential, pinned stateless provider, synthetic owner acceptance
and no paid fallback. No provider token is installed in this Worker. Keep the
separate paid flag unset. Existing account services and ordinary chat remain
unchanged. The reviewed-text analysis POST has a dedicated bounded deadline so
that HIVE's bounded provider preflight and inference can complete without
raising the timeout for other pages. This source change does not enable either
gateway flag or authorize inference.
