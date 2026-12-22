const MINIMUM_SHM_KIB = 1048576;
const MAX_LEASE_MS = 120000;
const PORT = 3000;
const ORIGIN = "http://container/";
const PROBES = [
  ["sh", "-ec", "df -Pk /dev/shm | awk 'NR == 2 {print $2}'"],
  ["sh", "-ec", "ps -A -o comm= | grep -Fx chromium >/dev/null"],
];

export async function stop(container) {
  if (!container) return;
  if (container.running) await container.destroy();
  if (await container.inspect() !== null) throw new Error("Container cleanup unconfirmed");
}

async function status(port, headers) {
  const response = await port.fetch(ORIGIN, { headers, redirect: "manual", signal: AbortSignal.timeout(1500) });
  await response.body?.cancel();
  return response.status;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Single-use per isolated Durable Object namespace, across concurrent requests,
// reconnects and deploys. A new compatibility run needs a new reviewed namespace.
export async function runPrivateProbe(ctx, enabled) {
  if (enabled !== "on") return { outcome: "disabled" };
  const container = ctx.container;
  if (!container?.images.base || container.running) return { outcome: "unavailable" };
  const deadline = Date.now() + MAX_LEASE_MS;
  const claim = ctx.storage.sql.exec("INSERT OR IGNORE INTO probe VALUES (1, ?)", deadline);
  if (claim.rowsWritten !== 1) return { outcome: "already-used" };
  await ctx.storage.setAlarm(deadline);

  const random = crypto.getRandomValues(new Uint8Array(24));
  const password = Array.from(random, b => b.toString(16).padStart(2, "0")).join("");
  const gate = () => {
    if (Date.now() >= deadline) throw new Error("deadline");
  };
  let outcome = "startup-unverified";
  let sharedMemoryMiB = null;
  try {
    gate();
    container.start({
      image: container.images.base,
      instance: "standard-1",
      enableInternet: false,
      env: { CUSTOM_USER: "fixture", PASSWORD: password },
    });
    await container.setInactivityTimeout(30000);
    const memory = await container.exec(PROBES[0], {
      signal: AbortSignal.timeout(30000), stderr: "ignore",
    });
    const output = await memory.output();
    const available = new TextDecoder().decode(output.stdout).trim();
    if (output.exitCode !== 0 || !/^\d{1,10}$/.test(available)) {
      outcome = "shared-memory-unverified";
    } else {
      sharedMemoryMiB = Math.floor(Number(available) / 1024);
      if (Number(available) < MINIMUM_SHM_KIB) {
        outcome = "shared-memory-too-small";
      } else {
        const port = container.getTcpPort(PORT);
        const auth = { Authorization: "Basic " + btoa("fixture:" + password) };
        for (let attempt = 0; attempt < 20; attempt++) {
          gate();
          if (!container.running) break;
          let anonymous;
          try { anonymous = await status(port); } catch { await wait(500); continue; }
          if (anonymous !== 401) { outcome = "viewer-auth-denial-failed"; break; }
          if (await status(port, auth) !== 200) { outcome = "viewer-auth-probe-failed"; break; }
          const browser = await container.exec(PROBES[1], {
            signal: AbortSignal.timeout(3000), stdout: "ignore", stderr: "ignore",
          });
          if ((await browser.output()).exitCode === 0) { gate(); outcome = "synthetic-startup-verified"; break; }
          outcome = "chromium-process-unverified";
          await wait(500);
        }
      }
    }
  } catch {
    if (Date.now() >= deadline) outcome = "deadline-exceeded";
  } finally {
    // A failed destroy leaves the durable alarm armed so the platform can retry.
    try {
      await stop(container);
      await ctx.storage.deleteAlarm();
    } catch {
      return { outcome: "teardown-unconfirmed", sharedMemoryMiB, stopped: false };
    }
  }
  return { outcome, sharedMemoryMiB, stopped: true };
}
