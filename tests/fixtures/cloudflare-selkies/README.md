# Cloudflare Selkies compatibility probe (off by default)

This is a separate, unrouted Cloudflare Worker and Durable Object Container for
**one synthetic compatibility run only**. It is not HIVE sign-in or a hosted
viewer. No external website, managed credential, model, public Worker/preview
URL, cookie, dashboard streaming, screenshot, or persistent browser profile is
available through this Worker. The only invocation is a prespecified Cloudflare
Workflow instance started from the authenticated control plane when explicitly
authorised. The Workflow has no schedule, HTTP request path, input or automatic
retry. No production HIVE or vault binding. The Docker source is the same immutable OCI index used in the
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
Worker using the repo's existing isolated Wrangler flow. Stage
with workers.dev and previews disabled and confirm zero routes and idle against
the dashboard. Verify the exact deployed Workflow export and active two-minute lease guard,
enable only this probe for the approved window, and invoke it once. From an
existing authenticated Cloudflare control plane with appropriate authority, use
`POST /accounts/{account_id}/workflows/hive-selkies-offline-compatibility/instances`
with body `{"instance_id":"selkies-compatibility-v1"}`. Do not include params,
secret material or real site information. The Workflow ignores scheduled,
unexpected IDs or supplied input before touching the Durable Object. API
creation requires Workers Scripts Write; the registry-only credential cannot
invoke it. Do not add a broad CI token, send credentials in chat or route this
through HIVE/vault. Query the same instance for the content-free receipt; confirm
the Cloudflare Container is stopped, then disable the probe. Do not retry a
consumed lease.

One two-minute `standard-1` slot at maximum published overage rates is roughly
US$0.0025 for container resources, before Worker/DO or incidental metering and
before included allocation. The two-minute timer is a software guard, not a
provider-level hard spend cap. A failed teardown requires immediate runtime
cleanup; do not retry the launch. 
[Cloudflare limits](https://developers.cloudflare.com/containers/platform/limits/) ·
[Pricing](https://developers.cloudflare.com/containers/platform/pricing/) ·
[Native API](https://developers.cloudflare.com/containers/api/durable-object-container/).
