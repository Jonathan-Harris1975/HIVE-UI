# Vault-only browser verification: off until separately enrolled and wired

The signed HIVE UI cookie is an outer session boundary, not authorization.
This change reserves `/vault-approval#<opaque-review-id>` and three
metadata-only, same-origin POSTs. The old direct browser proof-issuance path
remains reserved and cannot call the private signer. No raw manifest, credential
secret, delivery locator or proof leaves this page. Only verified encrypted
bytes can be returned by the exact same-origin approval POST. Actual approval is an explicit
confirmation of the displayed single encrypted object, plus a successful
server-verified WebAuthn assertion with user verification required. This
policy is specific to vault exports, not HIVE login MFA.

## Real browser approval sequence

1. An isolated, trusted producer must independently validate the real vault
   manifest/provenance and call the broker's private intake binding. Ingress
   must pin authenticated UI session, exact recipient (the configured
   numerical owner), recent GitHub identity reference, origin, deployment
   instance, exact manifest bytes, and existing authorised workflow. The
   reviewed UI can only locate this previously staged, opaque review ID;
   it cannot create or nominate its own object or recipient.
2. The dedicated GitHub OAuth application is an identity corroborator only.
   Its current numeric owner verification, separate app audience and
   provider token issued-at are verified independently by the private signer.
   A returning GitHub OAuth callback or account-picker action creates no
   approval or signer entitlement. The refresh cannot be substituted by a
   HIVE login boolean, PR token, OTP, username, or remembered OAuth token.
3. The reviewed page presents the exact opaque object ID, ciphertext
   digest, bytes and manifest hash. The owner clicks the distinct approval
   action, then personally completes the operating system or security-key
   passkey verification prompt. Browser headers do not prove a user action.
   The broker binds one newly generated request challenge to the previously
   presented metadata and exact signed session, requests `userVerification:
   "required"`, and verifies origin, RP ID, pre-enrolled credential, exact
   challenge, signed authenticator user-verification flags and counter with
   [SimpleWebAuthn](https://simplewebauthn.dev/docs/packages/server).
   The challenge is durably burned before verification, never reusable.
4. Only a successful verified assertion lets the isolated signer consume
   the exact evidence. GitHub identity event precedes display, and actual
   WebAuthn verification follows it. The proof is retained server-side before
   contacting the optional isolated release relay. No compact JWS or delivery
   ID is exposed to the browser. A signed approval is not a download or proof
   of delivery. If the gateway receives ciphertext, it checks actual size and
   SHA-256 against the exact staged proof before returning a fixed-size
   attachment named `vault-<opaque-object-id>.gpg`. The browser rechecks the
   actual bytes against the displayed values before offering a local Save
   link; no provider URL, no cache, and the tab's Blob URL is revoked after
   the save request, page hide or 60 seconds. Unknown errors refuse and
   require a fresh owner confirmation; never reissue the same POST.
5. The authenticated private release boundary can consume one opaque
   `delivery_id` for an exact approved manifest/proof and bound owner context.
   Measure separate independent verified custody provenance, exact grant
   consumption and owner-authenticated download delivery in the HIVE runtime.
   Manifest/signature checks and replay protection in that runtime still apply.
   The broker does not trust its own storage to replace them. No direct
   download endpoint, provider file URL, or proof file is added.

## Explicitly unprovisioned dependencies

- The separate actual GitHub OAuth identity issuer and pinned vault-only
  OAuth application. It must supply and independently resolve the short-lived
  `identity_ref` bound to the same verified numerical GitHub owner and exact
  gateway session, and make no approval-side effect on an OAuth callback.
  The identity token never enters DO state, browser JavaScript, chat or logs.
  Its values must not be supplied through browser request input.
- The owner must personally complete a separately secured credential
  enrolment ceremony. No public self-enrolment, weak OAuth bootstrap, operator
  impersonation, or synthetic registered credential is included here. A
  controlled out-of-band enrolment must verify that ceremony and the actual
  owner, dedicated RP ID and origin before provisioning the pinned **public**
  WebAuthn record (`id, public_key, user_handle, initial_counter`) into the
  isolated broker config and testing the exact credential. Only the actual
  owner controls the device's passkey private material.
- Review exact bindings before any staging: `VaultEvidenceIntake` only for
  the trusted producer, `VaultEvidenceGateway` only for the authenticated
  HIVE-UI gateway, `VaultEvidenceSigner` only for the separately provisioned
  existing private signer, `VaultEvidenceRelay` only for the isolated relay's
  read-only owner/session check, and `VaultEvidenceRelease` only for the
  isolated release boundary. Broker's default fetch handler denies all. `VaultOwnerStore`
  transaction serializes the pinned owner credential counters and lifecycle.
  Keep the Worker route-less with workers.dev/version URLs disabled.
- Provision only after review: HIVE-UI's optional
  `VAULT_OWNER_DOWNLOAD_GATEWAY` binding to the standalone route-less relay's
  `VaultOwnerDownloadGateway` entry point. The relay's
  `VAULT_BROWSER_DELIVERY_EVIDENCE` must use the dedicated private
  `VaultEvidenceRelay` entry point; it checks the opaque delivery's fresh and
  still-unleased record against the already authenticated exact UI session and
  origin. The relay then calls only `VAULT_CRYPTO_RELEASE_VPC` with the
  provisioned **single scoped private VPC Service** receiver, not a generic VPC
  network or public fallback. Pin the sole private host
  `hive-vault-crypto.hive-vault.internal:8000` and route in `relay.mjs`.
  `VAULT_CRYPTO_RELEASE_CALLER_TOKEN` must match the runtime's dedicated
  `HIVE_VAULT_OWNER_DELIVERY_CALLER_TOKEN` without sharing it with HIVE Chat,
  the public gateway, browsers, or transport. Initial maximum is **9 MiB
  ciphertext** (encryption overhead over the 8 MiB plaintext cap).
- Still required: actual custody and grant claims, approved release-worker
  ingress, and real approved end-to-end acceptance on the user's own browser.
  For the runtime's protected adapter, an authenticated
  `POST /v1/owner-delivery-evidence/consume` with canonical JSON
  `{delivery_id,instance}` is the exact private binding contract. Success
  returns `{delivery_id,manifest_b64,approval_proof,context,custody}`,
  with the proof retained server side. The exact reverse
  bridge source is `delivery-access.mjs` and ship template
  `wrangler.delivery-access.jsonc` (default off, no route). To provision the
  already approved separate metadata hostname, verify Cloudflare Access
  Service Auth requires the exact tracked Koyeb token, pinned team issuer and
  exact application audience. The Worker independently verifies RS256 using
  [Access's key distribution](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/),
  exact service-token `common_name`, and a separate
  `VAULT_DELIVERY_RUNTIME_CALLER_TOKEN` matching only Koyeb
  `HIVE_VAULT_DELIVERY_EVIDENCE_TOKEN`. Pin instance, numerical owner and
  actual UI HTTPS origin. Reject browser cookies, public HIVE routes and
  unrelated tokens. The template attaches no hostname, app, Access policy,
  binding or secret. This bridge returns only owner-approval metadata to the
  authorised Koyeb role, never file bytes.

Every activation flag defaults off (`HIVE_VAULT_BROWSER_UV_ENABLED`,
`HIVE_VAULT_BROWSER_APPROVAL_ENABLED`, `VAULT_OWNER_EVIDENCE_ENABLED`,
`VAULT_BROWSER_SIGNING_ENABLED`, and `VAULT_OWNER_RELAY_ENABLED`).
The dedicated identity issue time is corroborated within 30 seconds ending
at the verified identity event (not the duration allowed for the passkey).
The WebAuthn challenge permits at most 45 seconds and cannot exceed the
90-second identity window or the original manifest lifetime. A person
who takes longer must restart explicitly; account selection does not count
as verification, and the page never silently refreshes an expired event. Runtime credential/public pin, identity
issuer, wrong-origin denial, real owner verified click, one-use replay/counter
proof, exact ciphertext provenance and authenticated same-owner download
delivery must all be evidenced before changing flags. There is no OTP or
GitHub-only fallback.

## Offline checks

From the isolated broker package run `npm ci --ignore-scripts` and `npm test`.
The tests generate disposable P-256 WebAuthn authenticator keys and RS256
Access keys, exercise exact UV/RP/origin and Access audience/service identity
checks using established libraries, and use an in-memory atomic-store
fixture instead of real Cloudflare. The isolated relay/browser fixtures
test a real 9 MiB ciphertext-shaped payload boundary, truncated responses and
the exact fixed-size digest/attachment contract. Run the
HIVE-UI security command for the browser component and dedicated signer tests.
These checks do not attest the production browser, WebAuthn enrollment,
Cloudflare Durable Object, GitHub identity issuer or recipient delivery.
