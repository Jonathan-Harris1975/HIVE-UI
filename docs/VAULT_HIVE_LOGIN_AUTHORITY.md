# HIVE-login-only Vault authority (default off)

The sole operator's existing HIVE-UI access-key login establishes Vault usage authority.
There is no separate account, GitHub OAuth, enrollment, device passkey, or extra
Vault cookie in this selected mode. The existing HIVE session cookie is the
ordinary login session, not a Vault credential. No local file is stored without
the explicit approve-exact-file and Save action.

The gateway checks the signed-in, current HIVE-access-key session and existing
authoritative session custody. The private prepare state uses one dedicated
opaque server-side SQLite object per recent session, not browser state. It
atomically reserves the exact attempt before calling SAGE, holds uncertainty,
never repeats the wake POST, and verifies the exact private pair readiness.
The existing warm demand and owner receipt gates remain mandatory for export.
No ordinary login automatically wakes either Vault runtime.

The named login-intent role only accepts a short-lived Ed25519 assertion issued
by the checked HIVE-UI gateway for a particular session, owner, instance, origin,
operation and object or review/hash. A distinct server-side signing key lives
only in HIVE-UI; the producer and evidence verify its exact public key. The
producer reads verified ciphertext provenance; no browser-provided digest or
manifest is trusted. The owner reviews the exact server manifest, explicitly
selects approval, and receives a separate signed one-use release proof. The
gateway rechecks current session custody before signing and before ciphertext
delivery. A login alone does not authorize release to the device. No clear
file is retrieved or downloaded by this path. The encrypted file is only
saved after the separate explicit Save click; possession is not proof of
operating-system save. Browser memory/temporary Blob is cleared on expiry or
page exit. The UI does not write local/session storage, IndexedDB or passkeys.

The opt-in flags are independent and default off: HIVE_VAULT_LOGIN_OWNER_ENABLED,
VAULT_REVIEW_LOGIN_ENABLED, VAULT_LOGIN_OWNER_EVIDENCE_ENABLED and
VAULT_LOGIN_OWNER_SIGNING_ENABLED. Existing common wake, evidence, signer,
browser approval and owner receipt flags must also have verified private
dependencies. Keep the old browser UV, candidate/identity and legacy review
paths closed. Do not share the login attestation key with the release signer or
with Koyeb. New key lives only in the existing Cloudflare account. Bind
VAULT_LOGIN_REVIEW_PRODUCER only to VaultReviewLoginIntake, with existing exact
provenance/evidence named roles; existing approval signer and owner-download
must remain isolated. Stage privately, no new public origin or route, no extra
cost. Do not enable automatically from source merge.

A deployment must show a full actual synthetic seal/store/review/explicit
approve/receipt and both guarded pause/wake cycles. The historical closed
baseline and current distinct role versions must be independently reconciled
before custody or power authority selection. Current legacy WebAuthn protocol
is not silently weakened, and no old credential or authorization is migrated.

The original v1 closed-history contract is preserved exactly (10 classic owner
paths and 19 historical deployments). A new v2 reviewed inventory includes the
four later closed private roles, 14 exact Workers in total, all prior coverage,
a canonical per-worker deployment inventory hash and a full provider evidence
hash. The selected evidence and relay versions independently require the exact
owner-pinned baseline digest, inventory digest, provider evidence digest and
deployment count. No count alone proves completeness; a missing or differing
pin, selected source or provider version denies. An already recorded marker
cannot be overwritten by another one.

Version 3 coverage retains the independently pinned fourteen-role historical
inventory and exact selected source/provider IDs, but uses a detached Ed25519
signature from SAGE over the entire verified projection including the full
owner-approved baseline hash. Cloudflare assigns selected version IDs only
after upload; pinning that same full-body hash inside those versions would be
self-referential. Evidence and relay pin only the distinct coverage public key
and key ID plus exact independent inventory, provider history and count before
upload. After the actual versions are issued, SAGE pins the complete approved
baseline and signs its projection. Both private roles authenticate that
signature on record and read, with immutable marker and exact current version
checks. A configured v3 key rejects older unsigned markers. The SAGE signing
key is separate from both HIVE-login intent and file release credentials.
