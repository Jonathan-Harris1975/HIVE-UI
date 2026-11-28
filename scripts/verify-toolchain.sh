#!/usr/bin/env bash
# Verify the installed Node/npm match the repository-pinned toolchain.
set -euo pipefail

root="${GITHUB_WORKSPACE:-}"
if [ -z "$root" ]; then
  root="$(pwd)"
fi

node_version_file="$root/.node-version"
package_json="$root/package.json"

if [ ! -f "$node_version_file" ]; then
  echo "Missing .node-version at $node_version_file" >&2
  exit 1
fi
if [ ! -f "$package_json" ]; then
  echo "Missing package.json at $package_json" >&2
  exit 1
fi

expected_node="$(tr -d '[:space:]' < "$node_version_file")"
engines_node="$(node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));process.stdout.write(String(p.engines&&p.engines.node||''))" "$package_json")"

if [ "$expected_node" != "$engines_node" ]; then
  echo "Toolchain mismatch: .node-version=$expected_node but package.json engines.node=$engines_node" >&2
  exit 1
fi

actual_node="$(node --version)"
actual_node="${actual_node#v}"
if [ "$actual_node" != "$expected_node" ]; then
  echo "Toolchain mismatch: installed node=$actual_node expected=$expected_node" >&2
  exit 1
fi

# npm pin lives in workflows; verify installed npm is the locked version when provided.
if [ -n "${EXPECTED_NPM_VERSION:-}" ]; then
  actual_npm="$(npm --version)"
  if [ "$actual_npm" != "$EXPECTED_NPM_VERSION" ]; then
    echo "Toolchain mismatch: installed npm=$actual_npm expected=$EXPECTED_NPM_VERSION" >&2
    exit 1
  fi
fi

echo "Toolchain OK: node=$actual_node npm=$(npm --version)"
