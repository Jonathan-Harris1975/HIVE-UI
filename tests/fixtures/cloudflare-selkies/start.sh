#!/bin/sh
set -eu
[ "$(id -u)" = 1000 ] && [ "$(id -g)" = 1000 ] || exit 70
umask 077
mkdir -m 700 "$HOME"
test -n "${PASSWORD:-}" || exit 71
printf '%s\n' "$PASSWORD" > "$HOME/.fixture-password"
unset PASSWORD
export SELKIES_ENABLE_BASIC_AUTH=true
export SELKIES_BASIC_AUTH_USER=fixture
export SELKIES_BASIC_AUTH_PASSWORD_FILE="$HOME/.fixture-password"
# Native session launcher manages its own desktop, display and bus as UID 1000.
# The outer lease alarm destroys the Container; this timer is an independent stop.
exec timeout -s TERM -k 5s 110s selkies session --public --port=3000 \
  --session=/opt/hive-synthetic/start-chromium.sh \
  --wayland-session=/opt/hive-synthetic/start-chromium.sh
