#!/usr/bin/env bash
set -euo pipefail

image="$(cat "$1")"
fixture="hive-cf-selkies-ci-$(openssl rand -hex 6)"
PASSWORD="$(openssl rand -hex 24)"
export PASSWORD
cleanup() {
  docker rm -fv "$fixture" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker run -d --pull=never --name "$fixture" --network none --shm-size=64m \
  --tmpfs /tmp:rw,exec,nosuid,nodev,size=512m --cap-drop ALL \
  --security-opt no-new-privileges --memory=2g --cpus=2 --pids-limit=512 \
  --env PASSWORD "$image" >/dev/null

test "$(docker exec "$fixture" id -u)" = 1000
shm_kib="$(docker exec "$fixture" sh -ec "df -Pk /dev/shm | awk 'NR == 2 {print \$2}'")"
test "$shm_kib" = 65536
echo "PASS: exact 64 MiB /dev/shm quota measured"
test "$(docker inspect --format '{{.HostConfig.NetworkMode}}' "$fixture")" = none
case "$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$fixture")" in
  '{}'|null) ;;
  *) echo 'Unexpected published port'; exit 1 ;;
esac
for _ in $(seq 1 30); do
  if test "$(docker inspect --format '{{.State.Running}}' "$fixture")" != true; then
    echo "Native Selkies stopped before readiness"
    exit 1
  fi
  anonymous="$(docker exec "$fixture" curl --max-time 1 --silent --output /dev/null \
    --write-out '%{http_code}' http://127.0.0.1:3000/ || true)"
  case "$anonymous" in
    000|"") ;;
    401)
      docker exec -e PASSWORD "$fixture" sh -ec '
        test "$(curl --max-time 2 --silent --output /dev/null --write-out "%{http_code}"           -u "fixture:$PASSWORD" http://127.0.0.1:3000/)" = 200
      '
      if docker exec "$fixture" sh -ec "ps -A -o comm= | grep -Fx chromium >/dev/null"; then
        echo "PASS: true non-root Selkies and Chromium booted on offline network with safe viewer auth"
        docker rm -fv "$fixture" >/dev/null
        ! docker container inspect "$fixture" >/dev/null 2>&1
        echo "PASS: exact rootless fixture stopped and removed"
        npm ci --ignore-scripts --no-audit --no-fund
        npx --no-install playwright install chromium
        python3 -B tests/fixtures/cloudflare-selkies/viewer-64m.py "$1"
        exit 0
      fi
      ;;
    *) echo "Anonymous viewer returned unexpected status"; exit 1 ;;
  esac
  sleep 1
done
echo "Native Chromium or viewer readiness not observed"
exit 1
