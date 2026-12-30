# Selected independent Vault owner receipts (staged, default off)

No new service or public route. Coordinate exact private HIVE role image, SAGE
and these existing HIVE-UI Workers before activation. Keep all owner release
flags off until the exact end-to-end fixtures and real synthetic operator
acceptance pass. No browser/role can mark a provider power action safe.

- Existing authenticated numeric owner + signed fresh prepare capability
  still checks exact SAGE ready status. With
  HIVE_VAULT_OWNER_RECEIPTS_ENABLED=true, **every** existing owner gateway
  entry, review, grant/release and receipt also requires the common pair demand
  permit via fixed body-free POST on the existing private wake binding,
  /_sage/vault/wake/<requestId>/demand. No permit means no evidence/provider
  request. No status mutation or extra user action is introduced in legacy mode.
- VAULT_OWNER_CUSTODY_ENABLED=true is separately selected in the already
  existing release relay, direct owner download and owner evidence services.
  Outbound control advertises offer-v1; only a nonmutating offer may be
  sent before independently verified exact durable runtime admission. The
  accepted identity contains no payload; SAGE verifies and binds it before
  the relay commits its one-use delivery dispatch and sends one ticket.
  The inbound runtime binds the opaque delivery before consuming its grant.
  Its trusted gateway receives exact internal role work identity. Both paths
  independently verify the complete ciphertext size and SHA before SAGE
  handoff; the outbound relay also persists exact dispatch/handoff metadata.
  No raw file, provider credential, owner OAuth token, boot ID or work ID
  reaches the browser. No timeout/disconnect/ACK alone can finish a work item.
- The trusted gateway computes SHA-256(random 32-byte challenge || exact
  ciphertext) and arms the expected proof under the same verified signed
  session in the existing private evidence store before delivering any bytes.
  The browser independently verifies the ciphertext size and SHA, then must
  demonstrate possession of the actual bytes using that challenge. It submits
  a same-origin signed-session POST at the protected receipt route, before
  Save becomes available. This proves verified browser possession, **not**
  the OS/device saving the file. No server retains ciphertext or raw challenge.
- Separate SAGE bind and finish tokens are strictly scoped:
  VAULT_OWNER_CUSTODY_BIND_TOKEN (trusted relay/gateway verify, bind, handoff),
  VAULT_OWNER_CUSTODY_FINISH_TOKEN (only the independent owner evidence broker,
  after exact browser proof). Never share the runtime workspace, lifecycle or
  consent credentials. Fixed TLS SAGE endpoint, no redirect, one request, exact
  bounded canonical metadata reply. Unknown response, any mismatched identity,
  provider failure or browser abandonment remains pinned for independent
  reconciliation. No automatic retry.
- The private read-only named entrypoint VaultEvidenceHistory accepts only
  GET https://vault-approval-evidence.internal/v1/history-aggregate via the
  SAGE VAULT_OWNER_HISTORY_READER binding. It queries the existing scoped
  Vault owner store and the existing relay's named VaultRelayHistory endpoint
  GET https://vault-release-relay-history.internal/v1/status via private
  VAULT_RECEIPT_RELAY_HISTORY service binding. The exact aggregate returns only
  version, scope, observedAt, revision, complete, active, unresolved,
  coverageSince, lastActivityAt, no file data or identifiers. Receipt records
  retain unresolved selected owner leases, armed and claimed outcomes;
  the selected relay has exact durable dispatch and handoff rows with one-row
  revision/count/last-activity watermark (no full history scan).
  Legacy expired grant/relay metadata was not retained, so this source reports
  complete=false, coverageSince=null. It is not a historical baseline or
  automatic-power authority. A separately reviewed immutable legacy baseline
  tied to real prior disabled routes and exact coverage is required before
  SAGE can establish complete history. Never substitute age for absence.

Default-off fallback preserves existing source behavior but is not an adequate
basis for automated Vault idle/pause. Role image activation and owner/pair
receipt acceptance are independently guarded.

### Independently reviewed historical coverage

Default selected history is incomplete until SAGE independently validates the
immutable reviewed historical baseline (10 exact owner-path Workers, 19 exact
deployed versions, all relevant paths continuously disabled) and passes its
canonical exact baseline projection to the existing private named
`VaultEvidenceHistory` entrypoint at `POST /v1/history-coverage`.
The evidence Worker must have its own exact current Cloudflare version metadata
and selected source SHA; it delegates only the same baseline projection via the
private named `VaultRelayHistory` binding at `POST /v1/coverage`, which
independently requires its own current version metadata and selected source SHA.
Each existing DO records an immutable exact marker atomically; identical
readback is allowed, conflicting replacement is refused. No raw flag or expiry
establishes coverage. A failed second marker write leaves aggregate incomplete;
only identical marker readback can recover. A changed Worker version/source
fails closed until independently reviewed successor continuity is implemented.
Selected evidence and relay actions require an exact current marker before any
grant, offer, dispatch or delivery. The fixed private GET aggregate reports
complete only when both current markers match, including the same reviewed
coverage start. It retains active/unresolved counts and a marker-bound semantic
revision, without ciphertext, credentials, session identity or grant details.

Source templates declare `CF_VERSION_METADATA`; actual named bindings,
`VAULT_OWNER_CUSTODY_SOURCE_SHA`, exact version IDs, SAGE independently verified
baseline and all selected protocol flags still require guarded deployment and
readback. Only the existing private named history service bindings can record
these exact markers; neither default HTTP route nor role credentials can set
them. No production value is included here.
