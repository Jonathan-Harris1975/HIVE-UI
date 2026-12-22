// Offline preflight only. Run in a private container with enableInternet=false.
// Never use this diagnostic profile for a viewer session or credentials.
export const nativeSandboxCommand = [
  "/bin/sh", "-ec",
  `umask 077
export HOME="$(mktemp -d /tmp/hive-native-check.XXXXXXXX)"
trap 'rm -rf -- "$HOME"' EXIT
/usr/bin/timeout -k 2 20 /usr/lib/chromium/chromium \\
  --headless --disable-dev-shm-usage --disable-gpu --no-first-run \\
  --disable-background-networking --lang=en-US --allow-chrome-scheme-url \\
  --timeout=7000 --user-data-dir="$HOME/profile" --dump-dom chrome://sandbox`,
];

export function classifyNativeSandbox({ exitCode, stdout, stderr }) {
  const text = new TextDecoder().decode(stdout).slice(0, 30000)
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const errors = new TextDecoder().decode(stderr).slice(0, 30000);
  if (exitCode === 0 && /Sandbox Status/i.test(text) &&
      /PID namespaces\s+Yes\b/i.test(text) &&
      /Network namespaces\s+Yes\b/i.test(text) &&
      /Seccomp-BPF sandbox\s+Yes\b/i.test(text) &&
      /You are adequately sandboxed\./i.test(text) &&
      !/You are not adequately sandboxed/i.test(text)) {
    return "renderer-sandbox-verified";
  }
  if (/no usable sandbox|failed to move to new namespace|sandbox.*not permitted/i.test(errors)) {
    return "renderer-sandbox-unavailable";
  }
  if (exitCode === 124) return "renderer-startup-timeout";
  return "renderer-sandbox-unverified";
}
