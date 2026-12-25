#!/usr/bin/env bash
# Background-power window for CrewMap WITHOUT unplugging the phone (charging stays on).
# NOTE: Android's `dumpsys batterystats` only accounts per-UID drain while `onBattery == true`
# (so while plugged into USB, batterystats reports Time on battery: 0ms). To get REAL measurements
# while charging stays on, this script diffs live kernel/OS counters over the window:
#   - Process CPU time (/proc/<pid>/stat utime+stime delta in ms)
#   - Active location provider requests (dumpsys location active listeners only, not stale event log)
#   - Active wake locks (dumpsys power)
#   - Scheduled alarms (dumpsys alarm)
#
#   bash tools/device/battery-window.sh [minutes=5] [package=app.crewmap]
#
# Safety: any `dumpsys battery` override is reset on exit, error or Ctrl-C (owner rule: charging must never be left off).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
source "$ROOT/tools/env.sh" >/dev/null 2>&1
source "$ROOT/tools/device/target-guard.sh" || exit 3
export MSYS_NO_PATHCONV=1
MIN="${1:-5}"
PKG="${2:-app.crewmap}"
OUT="$ROOT/.cache/battery-window-$(date +%Y%m%d-%H%M).txt"

restore() { adb shell dumpsys battery reset >/dev/null 2>&1 || true; }
trap restore EXIT INT TERM
restore

UID_NUM="$(adb shell dumpsys package "$PKG" | tr -d '\r' | grep -m1 -oE 'userId=[0-9]+' | cut -d= -f2)"
[ -n "$UID_NUM" ] || { echo "package $PKG not installed"; exit 1; }
UIDSTR="u0a$((UID_NUM - 10000))"

cpu_jiffies() {
  local pid
  pid="$(adb shell pidof -s "$PKG" 2>/dev/null | tr -d '\r')"
  [ -n "$pid" ] || { echo 0; return; }
  adb shell "cat /proc/$pid/stat 2>/dev/null" | tr -d '\r' | awk '{print $14 + $15}'
}

active_loc() {
  adb shell dumpsys location | tr -d '\r' | awk '
    /Active Location Requests:|Listeners:/ { on=1 }
    /Historical Locations:|Event Log:/ { on=0 }
    on { print }
  ' | grep -iE "$PKG" | head -5 | sed 's/^ *//'
}

CPU_START="$(cpu_jiffies)"
PID_START="$(adb shell pidof -s "$PKG" 2>/dev/null | tr -d '\r')"
if [ -z "$PID_START" ]; then
  echo "ERROR: $PKG is not running (pid=none). Launch it first (or pass app.crewmap.preview) — refusing to report a fake 0 ms measurement." >&2
  exit 1
fi
adb shell dumpsys batterystats --reset >/dev/null
echo "window: ${MIN} min, package $PKG ($UIDSTR, pid=$PID_START); turning screen off"
adb shell input keyevent 26 >/dev/null 2>&1 || true
sleep "$((MIN * 60))"

CPU_END="$(cpu_jiffies)"
PID_END="$(adb shell pidof -s "$PKG" 2>/dev/null | tr -d '\r')"
CPU_MS=$(( (CPU_END - CPU_START) * 10 ))
[ "$PID_START" = "$PID_END" ] || CPU_MS=-1

adb shell dumpsys batterystats --charged "$PKG" > "$OUT" 2>/dev/null || adb shell dumpsys batterystats "$PKG" > "$OUT"
ON_BAT="$(grep -m1 'Time on battery:' "$OUT" | tr -d '\r' | sed 's/^ *//')"
WAKELOCKS="$(adb shell dumpsys power | tr -d '\r' | grep -iE "$PKG|PARTIAL_WAKE_LOCK" | grep -iE "$PKG" | head -5 | sed 's/^ *//' | tr '\n' ' ')"
ALARMS="$(adb shell dumpsys alarm | tr -d '\r' | grep -iE "$PKG" | head -5 | sed 's/^ *//' | tr '\n' ' ')"
LOC_NOW="$(active_loc | tr '\n' ' ')"

echo "on_battery: ${ON_BAT:-unknown} (note: batterystats per-UID totals require unplugged; using live kernel counters below)"
if [ "$CPU_MS" -ge 0 ]; then
  echo "cpu_delta:  ${CPU_MS} ms over ${MIN}m ($(( CPU_MS / (MIN * 60) )) ms/s avg)"
else
  echo "cpu_delta:  process restarted during window (pid ${PID_START:-none} -> ${PID_END:-none})"
fi
echo "active_loc: ${LOC_NOW:-none}"
echo "wakelocks:  ${WAKELOCKS:-none}"
echo "alarms:     ${ALARMS:-none}"
echo "full dump:  $OUT"
