#!/usr/bin/env bash
# Makes sure `adb devices` lists a ready phone. adb on Windows loses a plugged-in phone ("no devices/emulators
# found") after the server idles or Gradle/Expo restarts it; kill-server + start-server brings it straight back.
# Exit 0 when a device is ready, 1 when still none after healing (then it is the cable, the lock screen or USB debugging).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
source "$ROOT/tools/env.sh" >/dev/null 2>&1
ready() { timeout 15 adb devices 2>/dev/null | grep -qE $'\tdevice\r?$'; }
ready && exit 0
for _ in 1 2; do
  echo "adb-heal: no device listed, restarting the adb server" >&2
  adb kill-server >/dev/null 2>&1; adb start-server >/dev/null 2>&1
  for _ in 1 2 3 4 5 6; do sleep 1; ready && { echo "adb-heal: device is back" >&2; exit 0; }; done
done
echo "adb-heal: still no device (check the cable, unlock the phone, USB debugging authorisation)" >&2
exit 1
