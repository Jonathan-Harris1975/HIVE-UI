# Inactive prerequisites for vault export approval

These are server cores, not deployed pages or login endpoints. Both fail closed unless enabled by an isolated deployment adapter. They do not enrol a passkey, approve a file, or activate an export.

## Dedicated GitHub identity

Use a separate, profile-only OAuth application and a fixed callback. S256 PKCE and one-use state are bound to the exact verified HIVE session. GitHub's profile and application token check independently verify the pinned numeric owner and application, narrow scopes, and actual token issue time. A returning OAuth callback or account picker alone is never an approval. A remembered/stale token is refused. The provider may issue a refresh token despite a minimal flow; never retain or use it.

Connect the exact broker interface only via the named restricted private resolve binding. Store current OAuth bearer material only in a distinct encrypted short-lived holder, with matched one-use take and deletion, never in browser storage, approval evidence records, logs or broad databases. Local 90-second deletion is not a claim of upstream revocation. Before activation verify current provider scope, expiry and token type, and verify the actual signed session, same origin, disable callbacks/metrics leakage, absent redirects, safe owner metadata and default-off routing. No shared HIVE/GitHub PR token, app, or auth route.

## Public passkey candidate, not an active credential

The separated admin-stage entrypoint must not be browser-callable. The owner verifies both platform passkey prompts on their own device. A fresh re-assertion is needed to prove possession of the exact public credential, not relying on a WebAuthn none attestation by itself. Record only the proposed public key, RP, origin, exact owner/instance binding, counter and fingerprint. The candidate alone cannot issue a signing proof, change HIVE login or activate any credential.

The independently authenticated administrator must inspect and install only the exact candidate whose SHA-256 fingerprint the owner separately confirms. The code has no activation mutation or endorsement endpoint. Receiving a fingerprint in private correspondence is not an authorization bearer. A separate trust ceremony, private role-bound Worker/DO adapters, actual callback and isolated candidate page, pinned signer/recipient, and verified Android end-to-end use remain gates. No GnuPG owner signing key is required for the browser option.
