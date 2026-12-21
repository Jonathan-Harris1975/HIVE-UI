# HIVE operator web access

Public search and a signed-in browser are different trust boundaries. Neither
belongs in redacted analysis, file analysis, or any scheduled production job.
The public-search UI is a separate form, not a tool call or an automatic step
in Chat. Only the visibly entered query can leave the browser. Results are
plain-text previews and user-opened source links. No model, server-side website
fetch, signed-in cookie or attachment is involved.

## Public-search release gate

Keep both switches off until the dedicated Tavily key and its small vendor
limit have been verified in an actual Free/no-payment account with room for
other users. Do not reuse the AIMS research key. Tavily warns that requests
already in flight can exceed a key limit slightly, so treat it as a usage
guard rather than an exact billing cap; the no-payment plan is the cost
boundary. Use only the fixed basic-search endpoint, never retry an uncertain
call, and keep the key out of the browser, chat and logs. Public search
terms may still be retained by the provider. SerpApi remains dormant: it
would need an independent allocation or a shared atomic quota across all
existing callers.

[Tavily credit limits](https://docs.tavily.com/documentation/platform/managing-organizations).

The separate [private browser fixture](HIVE_PRIVATE_BROWSER_CONTROL.md) does not
call search, transmit credentials, or open a real site. Public search does not
enable live sign-in.
