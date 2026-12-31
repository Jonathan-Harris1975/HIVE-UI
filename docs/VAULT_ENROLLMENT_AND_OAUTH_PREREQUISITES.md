# Inactive prerequisites for vault export approval

These are server cores, not deployed pages or login endpoints. Both fail closed unless enabled by an isolated deployment adapter. They do not enrol a passkey, approve a file, or activate an export.

## Dedicated GitHub identity

Use a separate, profile-only OAuth application and a fixed callback. S256 PKCE and one-use state are bound to the exact verified HIVE session. GitHub's profile and application token check independently verify the pinned numeric owner and application, narrow scopes, and actual token issue time. A returning OAuth callback or account picker alone is never an approval. A remembered/stale token is refused. The provider may issue a refresh token despite a minimal flow; never retain or use it.

Connect the exact broker interface only via the named restricted private resolve binding. Store current OAuth bearer material only in a distinct encrypted short-lived holder, with matched one-use take and deletion, never in browser storage, approval evidence records, logs or broad databases. Local 90-second deletion is not a claim of upstream revocation. Before activation verify current provider scope, expiry and token type, and verify the actual signed session, same origin, disable callbacks/metrics leakage, absent redirects, safe owner metadata and default-off routing. No shared HIVE/GitHub PR token, app, or auth route.

## Public passkey candidate, not an active credential

The separated admin-stage entrypoint must not be browser-callable. The owner verifies both platform passkey prompts on their own device. A fresh re-assertion is needed to prove possession of the exact public credential, not relying on a WebAuthn none attestation by itself. Record only the proposed public key, RP, origin, exact owner/instance binding, counter and fingerprint. The candidate alone cannot issue a signing proof, change HIVE login or activate any credential.

The independently authenticated administrator must inspect and install only the exact candidate whose SHA-256 fingerprint the owner separately confirms. The code has no activation mutation or endorsement endpoint. Receiving a fingerprint in private correspondence is not an authorization bearer. A separate trust ceremony, private role-bound Worker/DO adapters, actual callback and isolated candidate page, pinned signer/recipient, and verified Android end-to-end use remain gates. No GnuPG owner signing key is required for the browser option.

## Isolated implementation and live gates

The default-off `hive-vault-owner-prerequisites` Worker has no HTTP route or preview. Bind `VaultCandidateIntake` only to separately administered trusted intake; `VaultCandidateGateway` only to a future session-verified exact candidate UI. Bind `VaultIdentityGateway` to a future dedicated identity start/callback gateway (no shared PR app or callback); bind `VaultIdentityResolver` only to the approved evidence broker `VAULT_IDENTITY_OAUTH`. Routes and methods are fixed and handlers refuse browser headers and cookies. Neither default handler will dispatch. The feature flags and bindings in source are off/unbound by design.

The separate `hive-vault-oauth-holder` Worker accepts only its own named `VaultIdentityHolder` binding, pinned from `VAULT_OAUTH_HOLDER` on the prerequisites Worker. Only that holder receives its own AES-GCM wrapping key. OAuth bearer data is held for at most 90 seconds, only as encrypted ciphertext in a single slot, bound to exact instance/owner evidence through worker isolation and verified descriptor, and atomically burned before returning once. On failed cleanup scheduling its ciphertext is immediately burned and the issuance fails. Fixture expiry is not upstream provider revocation or proof of backup erasure.

Still required: isolated gateway callback and owner-authenticated exact review page for the candidate, admin candidate pin activation by verified matching owner fingerprint, identity-only GitHub app credentials, separately approved workers/bindings, exact signed browser/CSP checks, and an Android end-to-end synthetic flow. Browser UI and API paths are not opened here. A privately completed Android passkey gesture must not be simulated by workstation or remote computer control.

## Bounded exact-fingerprint administration

The owner-facing candidate response contains only its SHA-256 fingerprint. The isolated candidate store retains the public record for at most ten minutes, with a disposal alarm and a minimal limited administrative-read audit receipt (count and last UTC read). The separate named `VaultCandidateAdminRead` binding allows only `POST /v1/candidate-by-fingerprint` with the exact fingerprint the owner confirmed through their separate verified channel. No browsing/listing, activation, rotation, alternate selector, or retrieval by OAuth/HIVE session is provided. The public proposal is not an active credential. Installing the exact owner-confirmed public pin requires separate trusted admin deployment. The default HTTP handler remains closed and no admin route or real credential is provisioned.

## Owner-confirmed administrative reader

The account-admin-only, route-less `VaultConfirmedCandidateReader` Workflow is disabled in source. It uses only the existing named `VaultCandidateAdminRead` role, not the browser, candidate intake, or release signer. Configure one independently confirmed exact fingerprint, approved Workflow instance ID and deadline (inside the candidate lifetime), and the pinned owner, instance and origin. No retry. It validates the exact public candidate and recomputes the canonical fingerprint before returning that public record solely to account administration. No activation. Delete the exact Workflow instance after verified pin installation or expiry; no permanent copies of uninstalled public proposals. No raw private key, session, OAuth token, code or file data may enter the Workflow.

The gateway and old-date Vault Workers explicitly enable `fetch_redirect_error` to support fail-closed redirects across both sides of a named binding. Older HIVE-UI also explicitly enables `enable_request_signal`; Dec 20 Vault roles already enable it by date. Existing one-use authorization, candidate-only controls and out-of-band fingerprint confirmation remain mandatory regardless of disconnect notification.
