import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runPrivateProbe, stop } from "./probe.mjs";

function fake({ sharedKiB = 1048576, statuses = [401, 200], failingDestroy = false } = {}) {
  const history = [];
  let admission = false;
  let alarm = null;
  const container = {
    images: { base: "pinned" }, running: false,
    start(options) { history.push(["start", options]); this.running = true; },
    async setInactivityTimeout(value) { history.push(["timeout", value]); },
    getTcpPort(port) {
      history.push(["port", port]);
      return { fetch: async (url, opts) => {
        history.push(["get", url, Boolean(opts.headers)]);
        return new Response(null, { status: statuses.shift() });
      } };
    },
    async exec(cmd) {
      history.push(["exec", cmd]);
      return { output: async () => ({ stdout: new TextEncoder().encode(String(sharedKiB)), exitCode: 0 }) };
    },
    async destroy() {
      history.push(["destroy"]);
      if (failingDestroy) throw Error("mock");
      this.running = false;
    },
    async inspect() { return this.running ? {} : null; },
  };
  const storage = {
    sql: { exec(_query, expiry) {
      history.push(["admit", expiry]);
      if (admission) return { rowsWritten: 0 };
      admission = true;
      return { rowsWritten: 1 };
    } },
    async setAlarm(expiry) { history.push(["arm", expiry]); alarm = expiry; },
    async deleteAlarm() { history.push(["disarm"]); alarm = null; },
  };
  return { ctx: { container, storage }, history, alarm: () => alarm };
}

test("disabled accepts no operation; checked-in config is unrouted", async () => {
  const { ctx, history } = fake();
  assert.deepEqual(await runPrivateProbe(ctx, "off"), { outcome: "disabled" });
  assert.deepEqual(history, []);
  const config = readFileSync(new URL("wrangler.toml", import.meta.url), "utf8");
  assert.match(config, /workers_dev = false/);
  assert.match(config, /preview_urls = false/);
  assert.match(config, /SELKIES_SYNTHETIC_PROBE = "off"/);
  assert.doesNotMatch(config, /routes|crons|secrets|service_bindings/);
});

test("admission and alarm precede private launch; stop before disarm; repeated call denied", async () => {
  const { ctx, history, alarm } = fake();
  const first = runPrivateProbe(ctx, "on");
  const second = await runPrivateProbe(ctx, "on");
  assert.equal(second.outcome, "already-used");
  assert.deepEqual(await first, { outcome: "synthetic-startup-verified", sharedMemoryMiB: 1024, stopped: true });
  assert.equal(history.filter(([kind]) => kind === "start").length, 1);
  const start = history.findIndex(([kind]) => kind === "start");
  assert.ok(history.findIndex(([kind]) => kind === "arm") < start);
  assert.deepEqual(history[start][1].instance, "standard-1");
  assert.equal(history[start][1].image, "pinned");
  assert.equal(history[start][1].enableInternet, false);
  assert.match(history[start][1].env.PASSWORD, /^[0-9a-f]{48}$/);
  assert.deepEqual(history.filter(([kind]) => kind === "get"), [
    ["get", "http://container/", false], ["get", "http://container/", true],
  ]);
  assert.deepEqual(history.slice(-2), [["destroy"], ["disarm"]]);
  assert.equal(alarm(), null);
  assert.equal((await runPrivateProbe(ctx, "on")).outcome, "already-used");
});

test("small shared memory never proceeds to the viewer; an anonymous 200 never authorises", async () => {
  const small = fake({ sharedKiB: 65536 });
  assert.deepEqual(await runPrivateProbe(small.ctx, "on"), {
    outcome: "shared-memory-too-small", sharedMemoryMiB: 64, stopped: true,
  });
  assert.equal(small.history.some(([kind]) => kind === "port"), false);
  const open = fake({ statuses: [200] });
  assert.equal((await runPrivateProbe(open.ctx, "on")).outcome, "viewer-auth-denial-failed");
  assert.deepEqual(open.history.filter(([kind]) => kind === "get"), [["get", "http://container/", false]]);
});

test("failed destroy preserves alarm and does not approve a second attempt", async () => {
  const { ctx, history, alarm } = fake({ failingDestroy: true });
  assert.deepEqual(await runPrivateProbe(ctx, "on"), {
    outcome: "teardown-unconfirmed", sharedMemoryMiB: 1024, stopped: false,
  });
  assert.equal(history.some(([kind]) => kind === "disarm"), false);
  assert.ok(alarm() > 0);
  assert.equal((await runPrivateProbe(ctx, "on")).outcome, "unavailable");
  await assert.rejects(() => stop(ctx.container));
});

test("Workflow invokes exactly one bounded no-retry step with fixed instance and no payload", async () => {
  const { invokeCompatibilityWorkflow, WORKFLOW_NAME, INSTANCE_ID } = await import("./invoke.mjs");
  const enabled = { SELKIES_SYNTHETIC_PROBE: "on" };
  const event = { workflowName: WORKFLOW_NAME, instanceId: INSTANCE_ID, payload: {} };
  const stepCalls = [];
  const step = { do: async (name, options, run) => { stepCalls.push([name, options]); return await run(); } };
  let probes = 0;
  const probe = () => { probes++; return { outcome: "synthetic-startup-verified", stopped: true }; };
  assert.deepEqual(await invokeCompatibilityWorkflow({}, event, step, probe), { outcome: "disabled" });
  for (const altered of [
    { instanceId: "another" },
    { workflowName: "another" },
    { schedule: { cron: "* * * * *" } },
    { payload: { destination: "ignored" } },
    { payload: [] },
  ]) {
    const denied = await invokeCompatibilityWorkflow(enabled, { ...event, ...altered }, step, probe);
    assert.notEqual(denied.outcome, "synthetic-startup-verified");
  }
  assert.equal(stepCalls.length, 0);
  assert.equal(probes, 0);
  assert.deepEqual(await invokeCompatibilityWorkflow(enabled, event, step, probe), {
    outcome: "synthetic-startup-verified", stopped: true,
  });
  assert.equal(probes, 1);
  assert.equal(stepCalls.length, 1);
  assert.equal(stepCalls[0][1].retries.limit, 0);
  assert.equal(stepCalls[0][1].timeout, "3 minutes");
});
