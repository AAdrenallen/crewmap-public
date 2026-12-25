#!/usr/bin/env bash
# Speed and memory of the on-device voice in the dev app (app.crewmap, Metro running), through crewmapdev://dev/voice.
#   bash tools/device/voice-bench.sh                 the installed pack with the app's own settings
#   bash tools/device/voice-bench.sh 'ep=xnnpack'    another execution provider (needs an engine that has it)
#   PACK_DIR=dir bash tools/device/voice-bench.sh    first installs the pack in dir from this PC (over USB)
# Prints one line per result, then the highest memory (PSS) of the app seen during the run and before it.
set -uo pipefail
source "$(cd "$(dirname "$0")" && pwd)/../env.sh" >/dev/null 2>&1
source "$(cd "$(dirname "$0")" && pwd)/target-guard.sh" || exit 3
APP_ID="${APP_ID:-app.crewmap}"; ADB="${ADB:-adb}"; PORT=8137
link() { "$ADB" shell am start -W -a android.intent.action.VIEW -d "'crewmapdev://dev/voice?$1'" "$APP_ID" >/dev/null 2>&1; }
out() { "$ADB" logcat -d -v raw -s ReactNativeJS:V 2>/dev/null | grep -o 'CMVOICE {.*}'; }
pss() { "$ADB" shell dumpsys meminfo "$APP_ID" 2>/dev/null | awk '/TOTAL PSS:/{print $3; exit}'; }
wait_done() { for _ in $(seq 1 "$1"); do sleep 1; P="$(pss)"; [ "${P:-0}" -gt "$PEAK" ] && PEAK="$P"; out | grep -q '"what":"done"' && return 0; done; echo "voice-bench: timed out" >&2; return 1; }
timeout 10 "$ADB" get-state >/dev/null || { echo "voice-bench: no phone" >&2; exit 3; }
PEAK=0; "$ADB" logcat -c
if [ -n "${PACK_DIR:-}" ]; then
  node "$(cygpath -m "$ROOT/tools/device/serve-dir.mjs")" "$(cygpath -m "$PACK_DIR")" "$PORT" & SRV=$!; trap 'kill $SRV 2>/dev/null; "$ADB" reverse --remove tcp:$PORT >/dev/null 2>&1' EXIT
  "$ADB" reverse "tcp:$PORT" "tcp:$PORT" >/dev/null; link "action=install&url=http://localhost:$PORT"; wait_done 300; out | tail -2; "$ADB" logcat -c
fi
BASE="$(pss)"; PEAK=0; link "action=bench&${1:-}"; wait_done 240; R=$?
out; echo "memory: ${BASE:-?} kB before, $PEAK kB peak"; exit $R
