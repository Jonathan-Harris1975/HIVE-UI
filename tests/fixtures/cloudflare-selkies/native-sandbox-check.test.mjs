import assert from "node:assert/strict";
import test from "node:test";
import { classifyNativeSandbox, nativeSandboxCommand } from "./native-sandbox-check.mjs";

const bytes = (value = "") => new TextEncoder().encode(value);
const html = `<title>Sandbox Status</title><table>
<tr><td>PID namespaces</td><td>Yes</td></tr>
<tr><td>Network namespaces</td><td>Yes</td></tr>
<tr><td>Seccomp-BPF sandbox</td><td>Yes</td></tr></table>
<p>You are adequately sandboxed.</p>`;
const classify = (exitCode, stdout, stderr) =>
  classifyNativeSandbox({ exitCode, stdout: bytes(stdout), stderr: bytes(stderr) });

test("native Chromium has no sandbox-disable flag and uses only the internal page", () => {
  const argv = nativeSandboxCommand.at(-1);
  assert.match(argv, /--allow-chrome-scheme-url/);
  assert.match(argv, /--dump-dom chrome:\/\/sandbox$/);
  assert.doesNotMatch(argv, /--(?:no-sandbox|disable-(?:setuid|seccomp-filter|namespace)-sandbox)|https?:\/\//);
});

test("requires both namespaces and syscall filtering", () => {
  assert.equal(classify(0, html), "renderer-sandbox-verified");
  assert.equal(classify(0, html.replace("Network namespaces</td><td>Yes", "Network namespaces</td><td>No")),
    "renderer-sandbox-unverified");
  assert.equal(classify(0, html.replace("Seccomp-BPF sandbox</td><td>Yes", "Seccomp-BPF sandbox</td><td>No")),
    "renderer-sandbox-unverified");
});

test("diagnostics cannot pass on timeout, error or ambiguous HTML", () => {
  assert.equal(classify(124, html), "renderer-startup-timeout");
  assert.equal(classify(1, "", "No usable sandbox"), "renderer-sandbox-unavailable");
  assert.equal(classify(0, "<title>Blank</title>"), "renderer-sandbox-unverified");
});
