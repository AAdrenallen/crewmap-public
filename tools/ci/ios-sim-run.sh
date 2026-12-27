#!/usr/bin/env bash
# Runs the built simulator app through its Maestro flows (.github/workflows/ios-simulator.yml; macOS runner, bash 3.2).
#   bash tools/ci/ios-sim-run.sh APP_DIR OUT_DIR
# INVITE empty: apps/mobile/.maestro/ios/*.yaml. INVITE = a join code: tools/device/interop/ios_join.yaml only.
# Fails on: a failed flow, a crash report, the app not running after a flow, or a render/JS error in the app's own
# error log (a Release build has no red screen; the recover screen is logged as "render").
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
APP="$(ls -d "${1:?usage: ios-sim-run.sh APP_DIR OUT_DIR}"/*.app | head -1)"
OUT="${2:?usage: ios-sim-run.sh APP_DIR OUT_DIR}"
rm -rf "$OUT"; mkdir -p "$OUT"; OUT="$(cd "$OUT" && pwd)"
REPORT="$ROOT/tools/ci/ios-sim-report.mjs"
CRASHES="$HOME/Library/Logs/DiagnosticReports"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/null}"
FLOW_TIMEOUT="${FLOW_TIMEOUT:-900}"
# Olympic Stadium, Montreal. The Android side of the interop test stands at Notre-Dame Basilica, 5.9 km away.
HERE="45.5579,-73.5519"
export MAESTRO_CLI_NO_ANALYTICS=1 MAESTRO_DISABLE_UPDATE_CHECK=1 MAESTRO_DRIVER_STARTUP_TIMEOUT=300000

INVITE="$(printf '%s' "${INVITE:-}" | tr -d ' \t\r\n-' | tr '[:lower:]' '[:upper:]')"
if [ -n "$INVITE" ] && ! printf '%s' "$INVITE" | grep -qE '^[2-9A-HJKMNP-Z]{6}$'; then
  echo "invite is not a 6-character join code"; exit 2
fi

BUNDLE="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$APP/Info.plist")"
EXE="$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$APP/Info.plist")"
[ "$BUNDLE" = app.crewmap.preview ] || { echo "unexpected app $BUNDLE"; exit 2; }

U="$(xcrun simctl list devices available -j | node "$REPORT" device)" || { echo "no iPhone simulator available"; exit 2; }
set -e
xcrun simctl boot "$U" 2>/dev/null || true
xcrun simctl bootstatus "$U" -b >/dev/null
xcrun simctl install "$U" "$APP"
xcrun simctl privacy "$U" grant location-always "$BUNDLE"
xcrun simctl location "$U" set "$HERE"
set +e
xcrun simctl list devices | grep "$U"

LOGPID=""
finish() {
  [ -n "$LOGPID" ] && kill "$LOGPID" 2>/dev/null
  # Artifacts are public: no IP address (a direct link to the other phone would log its network's) and no map token.
  find "$OUT" -type f \( -name '*.log' -o -name '*.json' -o -name '*.txt' -o -name '*.ips' -o -name '*.xml' \) -print0 |
    LC_ALL=C xargs -0 sed -i '' -E -e 's/pk\.[A-Za-z0-9._-]{12,}/[token]/g' \
      -e 's/([0-9]{1,3}\.){3}[0-9]{1,3}/[ip]/g' -e 's/([0-9a-fA-F]{1,4}:){3,7}(:?[0-9a-fA-F]{1,4})?/[ip]/g' \
      -e 's/([0-9a-fA-F]{1,4}:)+:([0-9a-fA-F]{1,4}:?)+/[ip]/g' ||
    { echo "could not redact the logs: removing them"; find "$OUT" -type f ! -name '*.png' -delete; }
}
trap finish EXIT
# Not in the interop run: the system log is where WebRTC would name the other phone's network.
if [ -z "$INVITE" ]; then
  xcrun simctl spawn "$U" log stream --style compact --predicate "process == \"$EXE\"" >"$OUT/app.log" 2>/dev/null &
  LOGPID=$!
fi
START="$OUT/.start"; touch "$START"

FAILED=""
fail() { echo "FAIL $1"; FAILED="$FAILED
- $1"; }

# Captured first: with pipefail, grep -q ending the pipe early would read as "not running".
app_running() {
  local jobs; jobs="$(xcrun simctl spawn "$U" launchctl list 2>/dev/null)"
  case "$jobs" in *"UIKitApplication:$BUNDLE"*) return 0 ;; esac
  return 1
}

run_flow() { # file [maestro args]; perl's alarm is the hard limit (macOS has no `timeout`)
  local file="$1" name rc; shift
  name="$(basename "$file" .yaml)"
  echo "::group::$name"
  # A position set once at boot ages out of lastKnown (15 min) before the later flows start: set it again.
  xcrun simctl location "$U" set "$HERE"
  perl -e 'alarm shift; exec @ARGV or die' "$FLOW_TIMEOUT" \
    maestro --udid "$U" test --format junit --output "$OUT/$name.xml" --test-output-dir "$OUT/$name" "$@" "$file"
  rc=$?
  xcrun simctl io "$U" screenshot "$OUT/$name-end.png" >/dev/null 2>&1
  echo "::endgroup::"
  app_running || fail "$name: the app is not running any more"
  if [ $rc -ne 0 ]; then fail "$name: flow failed (exit $rc)"; else echo "ok $name"; fi
  return $rc
}

if [ -n "$INVITE" ]; then
  FLOW_TIMEOUT=1800 run_flow "$ROOT/tools/device/interop/ios_join.yaml" -e "INVITE=$INVITE"
else
  for f in "$ROOT"/apps/mobile/.maestro/ios/[0-9]*.yaml; do
    run_flow "$f"; rc=$?
    # Every later flow needs an onboarded app.
    case "$f" in */01_*) [ $rc -eq 0 ] || { fail "later flows skipped (onboarding failed)"; break; } ;; esac
  done
fi

# The app saves its error log a second after an entry; crash reports take a few more.
sleep 10
DATA="$(xcrun simctl get_app_container "$U" "$BUNDLE" data 2>/dev/null)"
if [ -n "$DATA" ] && [ -f "$DATA/Documents/crewmap-errors.json" ]; then
  cp "$DATA/Documents/crewmap-errors.json" "$OUT/app-errors.json"
fi
node "$REPORT" errors "$OUT/app-errors.json" >"$OUT/app-errors.txt" || fail "the app logged render or JS errors (app-errors.txt)"
cat "$OUT/app-errors.txt"
mkdir -p "$OUT/crashes"
find "$CRASHES" -type f -name "$EXE*" -newer "$START" -exec cp {} "$OUT/crashes/" \; 2>/dev/null
[ -z "$(ls -A "$OUT/crashes")" ] || fail "the app crashed (crashes/)"

{
  echo "## iOS simulator: $([ -n "$FAILED" ] && echo FAILED || echo passed)$([ -n "$INVITE" ] && echo ' (interop)')"
  echo "$FAILED"
  echo '```'; cat "$OUT/app-errors.txt"; echo '```'
} >>"$SUMMARY"
[ -z "$FAILED" ] || { echo "ios-sim-run: FAILED$FAILED"; exit 1; }
echo "ios-sim-run: ok"
