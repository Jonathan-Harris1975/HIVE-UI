# Cloudflare Selkies compatibility probe (off by default)

This is a separate, unrouted Cloudflare Worker and Durable Object Container for
**one synthetic compatibility run only**. It is not HIVE sign-in or a hosted
viewer. No external website, managed credential, model, public Worker/preview
URL, cookie, dashboard streaming, screenshot, or persistent browser profile is
available through this Worker. The only invocation is a private service binding
that deliberately exposes the no-argument `runSyntheticProbe()` RPC after
authorisation. There is no recurring trigger and no production HIVE or vault
binding. The Docker source is the same immutable OCI index used in the
[offline Selkies acceptance](../selkies/README.md) with the same synthetic page.

- Untrusted input cannot choose a URL, image, instance, shell command or lease.
- One stored admission per isolated namespace prevents retry/refresh/reconnect
  from starting another container. Save the absolute two-minute deadline as a
  Durable Object alarm before startup; set 30-second platform inactivity cleanup
  and destroy/inspect on all exit paths. Alarm cleanup retries on failure.
- Cloudflare-native `enableInternet: false` with no outbound intercepts denies
  public egress. A 401/200 check uses only a per-run synthetic local viewer
  credential that is never returned. Shared memory and Chromium process
  receipts are content-free. A successful process/port receipt is
  **not** a test of rendered Cloudflare video or a production isolation claim.
- The local fixture requires 1 GiB /dev/shm. Cloudflare does not document a
  configurable Docker `--shm-size`; the probe reports a small/unknown amount
  and stops rather than changing isolation or claiming compatibility.
  The fixture uses upstream's native Selkies session launcher under UID 1000,
  not LinuxServer's root s6 boot. It still uses the existing Chromium wrapper,
  valid for the offline fixed page only. Cloudflare's native scheduling capabilities
  mean UID alone does not establish a browser protection boundary. A local stand-in cannot establish Cloudflare compatibility.

`node --test tests/fixtures/cloudflare-selkies/probe.test.mjs` exercises the
safety contract without starting a container.

The isolated build check uses the explicitly pinned Wrangler 4.176.0 and checks
bundling, a local image build and a non-root Docker startup/auth/shutdown check.
It does not upload an image or validate the Cloudflare runtime. From the repository root, the equivalent local preparation is:

```sh
npm exec --yes --package=wrangler@4.176.0 --   wrangler deploy --config tests/fixtures/cloudflare-selkies/wrangler.toml --dry-run
docker build --platform=linux/amd64 --network=none   --file tests/fixtures/cloudflare-selkies/Dockerfile tests/fixtures
```

Do not deploy or flip the checked-in default. For the separately approved
compatibility run, first review the image and plan, then stage the isolated
Worker using the repo's existing Wrangler flow and a new private invoker. Stage
with workers.dev and previews disabled and confirm zero routes and idle against
the dashboard. Turn on only the exact one-shot effective config, invoke once,
verify cleanup and usage through Cloudflare, disable the probe and remove its
temporary caller binding. Never use the production HIVE/vault as that caller.

One two-minute `standard-1` slot at maximum published overage rates is roughly
US$0.0025 for container resources, before Worker/DO or incidental metering and
before included allocation. The two-minute timer is a software guard, not a
provider-level hard spend cap. A failed teardown requires immediate runtime
cleanup; do not retry the launch. 
[Cloudflare limits](https://developers.cloudflare.com/containers/platform/limits/) ·
[Pricing](https://developers.cloudflare.com/containers/platform/pricing/) ·
[Native API](https://developers.cloudflare.com/containers/api/durable-object-container/).


## Native Chromium preflight

The bundled Selkies Chromium wrapper disables Chromium's sandbox. Keep that
wrapper limited to the disconnected fixture. Use the separately defined
`nativeSandboxCommand` only inside a private disposable Cloudflare Container
with internet access off. Its only destination is Chromium's own sandbox
diagnostics page. The check reports fixed outcomes, never dumps the page or
browser diagnostics to telemetry, and does not grant viewer access.

The Chromium DevTools team documents that headless Chromium 123 and later
needs `--allow-chrome-scheme-url` to read its own `chrome://` pages. A timeout
without that flag isn't evidence the sandbox failed. Cloudflare confirmed PID
and network namespaces and seccomp for a headless test against the pinned
Chromium image. This doesn't approve a display session, real sites, or
production HIVE access.


## Chromium-native interactive alternative

`headless-display-check.py` is a private Cloudflare Containers acceptance
fixture for replacing the Linux graphical desktop. The pinned Chromium image
must run as UID 1000 with internet disabled, no public port and a short
container watchdog. The script starts native Chromium with its sandbox
enabled. It creates a fresh profile, sends click and keyboard input to a
fixed data URL, verifies the resulting field on the page and captures a PNG.
It then confirms renderer namespaces and seccomp on Chromium's internal
diagnostics page. DevTools uses two inherited pipes; no network socket is
opened for browser control. The script returns only a fixed result string;
frames, page contents and diagnostics are never shared or stored.

The private Cloudflare workflow completed with
`headless-sandboxed-screen-input-verified` and confirmed teardown. This is a
working renderer and input path, not a production browser endpoint. Do not
connect it to live accounts until owner-only access, revocation, destination
network enforcement and a disposable session have passed end-to-end testing.
