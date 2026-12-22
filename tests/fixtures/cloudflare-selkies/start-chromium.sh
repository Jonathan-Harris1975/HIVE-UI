#!/bin/sh
set -eu
# The upstream single-app fixture used this wrapper. It is for this fixed,
# disconnected synthetic page only, not a proof of Chromium's live-site sandbox.
exec wrapped-chromium --kiosk file:///opt/hive-synthetic/index.html
