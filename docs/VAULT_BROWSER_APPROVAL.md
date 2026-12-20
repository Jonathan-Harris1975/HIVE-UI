# HIVE-UI browser approval issuance (default off)

This implementation is metadata-only. It does not add a button to the user
experience, accept an upload, read or send a file, invoke a model, consume the
separate D1 export grant, change an existing approval, or create a download.
It prepares a narrowly scoped signature after a protected interaction; the
separate crypto/export worker still must verify the owner session and proof,
consume the exact durable grant once, restore the authorized ciphertext and
recheck its byte length, hash, and expiry before a protected owner handoff.

## Deployment separation

- HIVE-UI verifies its standard authenticated cookie before forwarding to a
  dedicated **private-only Service Binding**, never a public URL. The gateway
  requires a recent HIVE owner session and strict same-origin browser POST
  with Fetch Metadata. The signed UI session alone, its `hive_owner` marker,
  headers, GitHub login name, and password/OTP or chat messages are not proof
  of the numerical GitHub identity. Generic HIVE, AIMS, chat and PR proxies
  cannot call the signer.
- The private signer has separate secrets and is never registered as a public
  or preview endpoint. It must receive its own dedicated Ed25519 PKCS#8
  base64url signing key at `VAULT_APPROVAL_SIGNING_KEY_PKCS8`. Never copy that
  key to HIVE-UI, a Koyeb claimant/transfer service, the browser, the managed
  workflow, GitHub, or test fixtures. Enrol only the corresponding public key
  at the crypto verifier. Pin the unique kid, issuer, audience, and vault
  deployment instance in both services before testing. The docs' signer
  Wrangler file is inactive and lacks the evidence binding.
- Enrol a verifiably separate, interactive vault approval GitHub OAuth
  application with minimal read identity grant, not the existing PR OAuth
  grant or token either directly or as a fallback. Pin this app ID, secret,
  the explicitly disallowed existing PR app ID, and the actual owner's
  **numeric GitHub account ID** in the isolated signer. The signer uses
  [GitHub OAuth token introspection](https://docs.github.com/en/rest/apps/oauth-applications#check-a-token)
  for the dedicated app, and requires the returned `app.client_id`,
  `user.id`, identity-only scopes, and its original issue time within a
  30-second window ending at the trusted step-up event. It rejects remembered
  tokens with older issue times rather than refreshing their timestamps, and
  rejects revoked tokens, another
  token audience, another account with a similar name, and repository scopes.
  Neither OTP nor a reused remembered PR session meets this boundary.
- The **dedicated evidence broker and browser confirmation UI are not
  implemented or provisioned** here. The private evidence Service Binding
  must receive one actual bound confirmation action. It must be able to
  show that its owner step-up event was fresh and purpose-bound to the same
  live signed UI session. Its proof is not a timestamp refreshed from an old
  token, request header, or mere GitHub login state. If the provider flow
  cannot establish the configured interactive authentication evidence, fail
  closed; do not silently use HIVE login, Cloudflare email OTP, or GitHub PR
  approval as a substitute.
- Preserve a private staging boundary. Set `HIVE_VAULT_BROWSER_APPROVAL_ENABLED`
  and `VAULT_BROWSER_SIGNING_ENABLED` only after checking these exact,
  provisioned service bindings, configured owner, origin, app and key.
  No model access, user file bytes, ciphertext, external redirect, permissive
  CORS policy, long-lived signed URL, workers.dev or version URLs. The only
  cross-service output is short-lived metadata proof for the protected flow.

## Exact issuance contract

1. Browser render presents one authentic challenge for the exact manifest:
   show the ciphertext object ID, digest and length from the trusted broker,
   store the exact manifest bytes/hash, and require a distinct owner click.
   Broker mints an opaque fresh 32-byte base64url challenge and a different
   32-byte approval-session nonce on the trusted side. Atomically and durably
   bind owner identity, presentation, expiry and exact record to the challenge
   and to the authenticated UI session. A repeat, mismatched manifest, decline,
   stale session or window, or wrong action must not return evidence.
2. Browser same-origin POST to `/api/v1/vault-approvals/issue` uses the exact
   canonical JSON keys `challenge,confirmation,manifest_sha256`; confirmation
   is `approve-exact-ciphertext` and hash is the lowercase SHA-256 of the
   exact previously presented bytes. No optional whitespace, duplicate keys,
   caller-supplied actor, object descriptors, bearer token, or alternate
   origin. Do not infer a human click solely from the header checks.
3. Gateway forwards the three fields plus server-verified `session_id` and
   pinned `origin` only to `VAULT_BROWSER_APPROVAL_SIGNER`. Signer sends
   the exact metadata to `VAULT_BROWSER_APPROVAL_EVIDENCE` at the private
   consume operation. Authoritative evidence schema is fixed in
   `vault-approval-signer.ts`. It must come only from the dedicated broker
   after atomic once-only consume, and include a separately established
   fresh approval OAuth event and its dedicated app access token. That
   access token is transient within these two isolated services and never
   becomes a certificate, response field, JWT claim, browser value or log.
4. A canonical compact Ed25519 JWS `{alg:"EdDSA",kid:<pin>,typ:"hive-vault-approval+jwt"}`
   attests exact instance, grant, object, ciphertext digest/size and
   manifest hash for action `export-ciphertext`, numeric owner `sub`, exact
   approval-session nonce, pinned `iss` and `aud`, and short time window.
   `iat = nbf`, and `exp` is no later than the manifest expiry, 90 seconds
   from issuance, or 90 seconds from the verified dedicated owner step-up
   event. An uncertain or failed fetch may have consumed the challenge;
   never retry it silently or fall back to a previous proof.

## Verification boundary

Offline tests exercise real ephemeral Ed25519 Web Crypto signing and
verification with a fixture dedicated identity provider and a fixture proof
consumer. This does not verify Cloudflare Worker rollout, actual GitHub
interactive step-up, atomic evidence service, real owner login, access to
the vault or a real ciphertext delivery. First prove missing/foreign and
same-owner wrong-app identities are denied by the deployed route and only
the isolated signer can issue a proof. Then use dummy metadata for an
owner-approved single use, concurrent duplicate, expiry, altered manifest
and signed-out session checks, before attempting an owner-only download.
