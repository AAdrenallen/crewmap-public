#!/usr/bin/env bash
# Fire a dev deep link on the device and print its CMSTATE / CMERRLOG result lines from logcat.
#   bash tools/device/dev-link.sh 'state?action=dump'      -> CMSTATE {"screen":...}
#   bash tools/device/dev-link.sh 'goto?path=/stats'
#   bash tools/device/dev-link.sh 'errors?action=dump'     -> CMERRLOG ... count=N
# Env: APP_ID (default app.crewmap, dev build only), ADB, WAIT (s to wait for output, default 5).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
source "$ROOT/tools/env.sh" >/dev/null 2>&1
source "$ROOT/tools/device/target-guard.sh" || exit 3
APP_ID="${APP_ID:-app.crewmap}"
ADB="${ADB:-adb}"
P="${1:?usage: dev-link.sh <path, e.g. state?action=dump>}"
P="${P#crewmapdev://}"; P="${P#crewmap://}"; P="${P#/}"; P="${P#dev/}"
timeout 10 "$ADB" logcat -c || { echo "dev-link: adb unavailable or hung" >&2; exit 3; }
timeout 15 "$ADB" shell am start -W -a android.intent.action.VIEW -d "'crewmapdev://dev/$P'" "$APP_ID" >/dev/null 2>&1 \
  || { echo "dev-link: am start failed" >&2; exit 2; }
for _ in $(seq 1 "${WAIT:-5}"); do
  sleep 1
  OUT="$(timeout 10 "$ADB" logcat -d -v raw -s ReactNativeJS:V 2>/dev/null | grep -E 'CMSTATE|CMERRLOG')"
  [ -n "$OUT" ] && { printf '%s\n' "$OUT"; exit 0; }
done
echo "dev-link: no CMSTATE/CMERRLOG output (is the dev build running?)" >&2
exit 1
