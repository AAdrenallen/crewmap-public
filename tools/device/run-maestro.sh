#!/usr/bin/env bash
# Standard device test run: adb precheck -> collect start -> Maestro (destructive flows excluded) -> collect end.
# Fails when Maestro fails OR new errors appear in logcat / the app's error log. Prints only failures + a summary.
#   bash tools/device/run-maestro.sh                         all flows, one maestro invocation
#   bash tools/device/run-maestro.sh flow.yaml [maestro args] one flow (extra args go to `maestro test`)
#   bash tools/device/run-maestro.sh --each                  each flow in its own invocation (isolates hangs)
#   bash tools/device/run-maestro.sh --quick 04 08_avatar_editor [flow.yaml ...]
#                                                            only the flows given (number prefix, name or path), each
#                                                            in its own invocation; no other flow runs
# During the run (restored on exit, failure or Ctrl-C): system animations off (window/transition/animator scales 0)
# and screen kept on while on USB (`svc power stayon usb`). Both make Maestro's idle waits far cheaper on a phone in
# battery-saver mode. Animator scale 0 also turns on Android's "remove animations", so the app runs its reduced-motion
# paths; KEEP_ANIMATIONS=1 leaves the phone's animation settings alone.
# Before each flow the screen is woken and a non-secure keyguard dismissed; a secure lock screen fails the run at once
# ("phone is locked") instead of every step timing out on it. On errors the summary prints each distinct message once
# (tools/device/summarize-errors.mjs), so every dev LogBox popup of the run shows in the report.
# Env: FLOW_TIMEOUT (s per flow, default 300; a run of N flows gets N x FLOW_TIMEOUT), ADB_TIMEOUT (default 10),
#      APP_ID (default app.crewmap: flows need the dev build; the preview build has no dev deep links), VERBOSE=1,
#      KEEP_ANIMATIONS=1.
# Outputs: .cache/maestro/report.xml (junit), .cache/maestro/out/ (screenshots, logs), .cache/maestro/maestro.log.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
HERE="$ROOT/tools/device"
FLOWS="$ROOT/apps/mobile/.maestro"
OUTDIR="$ROOT/.cache/maestro"
FLOW_TIMEOUT="${FLOW_TIMEOUT:-300}"
ADB_TIMEOUT="${ADB_TIMEOUT:-10}"
EACH=0
QUICK=0
ARGS=()
for a in "$@"; do
  case "$a" in
    --each) EACH=1 ;;
    --quick) QUICK=1 ;;
    *) ARGS+=("$a") ;;
  esac
done

source "$ROOT/tools/env.sh" >/dev/null 2>&1
ADB="${ADB:-adb}"

# --quick: resolve each given flow (path, file name, name without .yaml, or number prefix like 04) before touching the phone.
QFLOWS=()
if [ $QUICK -eq 1 ]; then
  for a in ${ARGS[@]+"${ARGS[@]}"}; do
    if [ -f "$a" ]; then QFLOWS+=("$a"); continue; fi
    m=""
    for c in "$FLOWS/$a" "$FLOWS/$a.yaml"; do [ -f "$c" ] && { m="$c"; break; }; done
    if [ -z "$m" ]; then
      cands=("$FLOWS/$a"_*.yaml)
      [ -f "${cands[0]}" ] && [ ${#cands[@]} -eq 1 ] && m="${cands[0]}"
    fi
    [ -n "$m" ] || { echo "run-maestro: FAIL --quick: no single flow matches '$a' in $FLOWS"; exit 2; }
    QFLOWS+=("$m")
  done
  [ ${#QFLOWS[@]} -gt 0 ] || { echo "run-maestro: FAIL --quick needs at least one flow"; exit 2; }
fi

# Precheck: fail fast when adb hangs or no device is attached.
DEVS="$(timeout "$ADB_TIMEOUT" "$ADB" devices 2>&1)"
RC=$?
if [ $RC -eq 124 ]; then
  echo "run-maestro: FAIL adb devices hung for ${ADB_TIMEOUT}s (try: $ADB kill-server, replug USB)"; exit 3
elif [ $RC -ne 0 ]; then
  echo "run-maestro: FAIL adb devices exited $RC: $DEVS"; exit 3
fi
# adb often drops a plugged-in phone: restart its server once before giving up (tools/device/adb-heal.sh).
if ! printf '%s\n' "$DEVS" | grep -qE $'\tdevice$'; then
  if bash "$(dirname "$0")/adb-heal.sh" >&2; then DEVS="$(timeout "$ADB_TIMEOUT" "$ADB" devices 2>&1)"; fi
fi
if ! printf '%s\n' "$DEVS" | grep -qE $'\tdevice$'; then
  echo "run-maestro: FAIL no device in 'adb devices' (unauthorized/offline or unplugged):"
  printf '%s\n' "$DEVS" | sed 1d; exit 3
fi
source "$ROOT/tools/device/target-guard.sh" || exit 3
# Network precheck: relay/demo flows and map tiles fail on a bad link, which looks like an app bug.
PING=$("$ADB" shell ping -c 3 -W 3 1.1.1.1 2>/dev/null | grep -oE '[0-9]+% packet loss|= [0-9.]+/[0-9.]+' | tr '\n' ' ')
LOSS=$(printf '%s' "$PING" | grep -oE '^[0-9]+'); AVG=$(printf '%s' "$PING" | grep -oE '/[0-9.]+' | head -1 | tr -d '/' | cut -d. -f1)
if [ -z "$LOSS" ] || [ "$LOSS" -gt 0 ] || [ "${AVG:-9999}" -gt 300 ]; then
  echo "run-maestro: WARN phone network poor ($PING): relay/demo flows (09) and map tiles may fail for network reasons"
fi

rm -rf "$OUTDIR"; mkdir -p "$OUTDIR/out"

# Bootstrap: a fresh dev install (or wiped data) sits on the onboarding screen, so every flow that opens a demo link
# loops there. Only when the app itself reports onboarded:false AND no crew, nothing real can be lost: run the
# onboarding flow once (it is tagged destructive, so the normal run excludes it). An onboarded app is never touched.
if [ -z "${SKIP_BOOTSTRAP:-}" ] && "$ADB" shell pm list packages 2>/dev/null | grep -q 'package:app.crewmap\r\?$'; then
  ST="$(bash "$ROOT/tools/device/dev-link.sh" 'state?action=dump' 2>/dev/null | tail -n 1)"
  if printf '%s' "$ST" | grep -q '"onboarded":false' && printf '%s' "$ST" | grep -q '"crew":null'; then
    echo "run-maestro: app not onboarded (fresh install): running 01_onboarding first"
    # No clearState: the app is already empty, and OnePlus denies `pm clear` without the security-debugging toggle.
    sed -e '/clearState: true/d' -e '0,/- launchApp:/s//- launchApp/' "$FLOWS/01_onboarding.yaml" >"$FLOWS/.bootstrap_onboarding.yaml"
    timeout -k 10 300 maestro --udid "$ANDROID_SERIAL" test "$FLOWS/.bootstrap_onboarding.yaml" >"$OUTDIR/bootstrap.log" 2>&1 \
      || { rm -f "$FLOWS/.bootstrap_onboarding.yaml"; echo "run-maestro: FAIL bootstrap 01_onboarding (see $OUTDIR/bootstrap.log)"; tail -n 5 "$OUTDIR/bootstrap.log"; exit 4; }
    rm -f "$FLOWS/.bootstrap_onboarding.yaml"
  fi
fi

# Phone settings changed for the run: snapshot first, then restore exactly those values on any exit.
gset() { timeout "$ADB_TIMEOUT" "$ADB" shell settings get global "$1" 2>/dev/null | tr -d '\r'; }
PHONE_KEYS=(window_animation_scale transition_animation_scale animator_duration_scale stay_on_while_plugged_in)
declare -A ORIG=()
for k in "${PHONE_KEYS[@]}"; do ORIG[$k]="$(gset "$k")"; done
CHANGED=()
RESTORED=0
restore_phone() {
  [ $RESTORED -eq 1 ] && return
  RESTORED=1
  local k v
  for k in ${CHANGED[@]+"${CHANGED[@]}"}; do
    v="${ORIG[$k]}"
    # Unset before the run ("null"): delete the key so the system default applies again.
    if [ "$v" = "null" ]; then
      timeout "$ADB_TIMEOUT" "$ADB" shell settings delete global "$k" >/dev/null 2>&1
    else
      timeout "$ADB_TIMEOUT" "$ADB" shell settings put global "$k" "$v" >/dev/null 2>&1
    fi
  done
}
# Maestro runs as a background job the script waits on: `wait` returns at once on a signal (a foreground child would
# defer the trap until maestro exits), and `timeout` passes the TERM on to maestro.
TPID=""
on_sig() {
  [ -n "$TPID" ] && kill -TERM "$TPID" 2>/dev/null
  exit "$1"
}
trap 'stop_watchdog; restore_phone' EXIT
trap 'on_sig 130' INT
trap 'on_sig 143' TERM
# A key whose snapshot failed (empty) is left alone: it could not be restored exactly.
if [ "${KEEP_ANIMATIONS:-0}" != 1 ]; then
  for k in window_animation_scale transition_animation_scale animator_duration_scale; do
    [ -n "${ORIG[$k]}" ] || continue
    CHANGED+=("$k")
    timeout "$ADB_TIMEOUT" "$ADB" shell settings put global "$k" 0 >/dev/null 2>&1
  done
fi
if [ -n "${ORIG[stay_on_while_plugged_in]}" ]; then
  CHANGED+=(stay_on_while_plugged_in)
  timeout "$ADB_TIMEOUT" "$ADB" shell svc power stayon usb >/dev/null 2>&1
fi

# Owner's phone settings must survive a run (Maestro's UiAutomation driver has cleared the floating a11y button before).
snap() { for k in accessibility_button_targets enabled_accessibility_services accessibility_shortcut_target_service; do
  echo "$k=$(timeout "$ADB_TIMEOUT" "$ADB" shell settings get secure "$k" | tr -d '\r')"; done; }
BEFORE="$(snap)"
bash "$HERE/collect-errors.sh" start >/dev/null || { echo "run-maestro: FAIL collect-errors start"; exit 2; }

# Watchdog (maestro-watchdog.mjs): fatal app/Metro/driver states abort the flow at once instead of waiting out
# extendedWaitUntil; the reason + matching lines go to abort.txt, then a self-heal and ONE retry of that flow.
WPID=""
WREASON="$OUTDIR/watchdog-reason.txt"
stop_watchdog() { [ -n "$WPID" ] && kill "$WPID" 2>/dev/null; WPID=""; }
heal() {
  case "$1" in
    maestro) timeout 20 "$ADB" shell am force-stop dev.mobile.maestro >/dev/null 2>&1
             timeout 20 "$ADB" shell am force-stop dev.mobile.maestro.test >/dev/null 2>&1
             timeout 20 "$ADB" forward --remove-all >/dev/null 2>&1 ;;
    bundle)  timeout 300 bash "$ROOT/tools/dev-relaunch.sh" >/dev/null 2>&1 ;;
    locked)  ensure_unlocked ;;
    *)       timeout 20 "$ADB" shell am force-stop "${APP_ID:-app.crewmap}" >/dev/null 2>&1
             timeout 20 "$ADB" reverse tcp:8081 tcp:8081 >/dev/null 2>&1
             timeout 20 "$ADB" shell "am start -a android.intent.action.VIEW -d 'exp+crewmap://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8081&disableOnboarding=1&__expo_disable_onboarding=1&__expo_disable_auto_launch=1' ${APP_ID:-app.crewmap}" >/dev/null 2>&1
             sleep 15 ;;
  esac
}

# Screen off or lock screen up: every step then fails on the keyguard (and the app, backgrounded, cannot start its
# location service). Wake the screen and dismiss a non-secure keyguard; a secure lock (PIN/pattern) needs the owner.
keyguard_up() { timeout "$ADB_TIMEOUT" "$ADB" shell "dumpsys window | grep -E 'isKeyguardShowing=true|mDreamingLockscreen=true'" >/dev/null 2>&1; }
ensure_unlocked() {
  timeout "$ADB_TIMEOUT" "$ADB" shell input keyevent KEYCODE_WAKEUP >/dev/null 2>&1
  keyguard_up || return 0
  timeout "$ADB_TIMEOUT" "$ADB" shell wm dismiss-keyguard >/dev/null 2>&1
  sleep 2
  ! keyguard_up
}
LOCKED=0

# maestro_once <label> <target> [args]: one maestro invocation under the watchdog, hard-killed after its timeout.
# Returns maestro's rc, or 200 when the watchdog aborted it (kind/reason in $WREASON).
maestro_once() {
  local label="$1" target="$2"; shift 2
  local n=1
  [ -d "$target" ] && n=$(ls "$target"/*.yaml 2>/dev/null | grep -vc '/config\.yaml$')
  local limit=$((n * FLOW_TIMEOUT)) report="$OUTDIR/report-$label.xml"
  [ $LOCKED -eq 1 ] && return 201
  ensure_unlocked || { LOCKED=1; return 201; }
  rm -f "$WREASON"
  node "$HERE/maestro-watchdog.mjs" --out "$WREASON" --maestro-log "$OUTDIR/maestro.log" --app "${APP_ID:-app.crewmap}" &
  WPID=$!
  timeout -k 10 "$limit" maestro --udid "$ANDROID_SERIAL" test --exclude-tags destructive --format junit --output "$report" \
    --test-output-dir "$OUTDIR/out" "$target" "$@" >>"$OUTDIR/maestro.log" 2>&1 &
  TPID=$!
  # Poll instead of `wait`: a signal still interrupts sleep, and the watchdog's verdict is seen within a second.
  while kill -0 "$TPID" 2>/dev/null; do
    if [ -s "$WREASON" ]; then kill -TERM "$TPID" 2>/dev/null; sleep 2; kill -KILL "$TPID" 2>/dev/null; break; fi
    sleep 1
  done
  wait "$TPID" 2>/dev/null
  local rc=$?
  TPID=""
  stop_watchdog
  [ -s "$WREASON" ] && return 200
  return $rc
}

# run_maestro <label> <target> [args]: maestro_once, plus abort logging, self-heal and one retry on a watchdog hit.
M=0
run_maestro() {
  local label="$1" target="$2" try rc kind reason
  for try in 1 2; do
    maestro_once "$@"; rc=$?
    [ $rc -eq 201 ] && { echo "run-maestro: FAIL $label not run: phone is locked (secure lock screen; unlock it and re-run)" | tee -a "$OUTDIR/abort.txt"; M=1; return; }
    [ $rc -ne 200 ] && break
    kind=$(head -1 "$WREASON" | cut -f1); reason=$(head -1 "$WREASON" | cut -f2)
    echo "run-maestro: ABORT $label $reason" | tee -a "$OUTDIR/abort.txt"
    sed 1d "$WREASON" | head -n 20 >>"$OUTDIR/abort.txt"
    [ $try -eq 2 ] && { echo "run-maestro: FAIL $label aborted twice: $reason"; M=1; return; }
    heal "$kind"
  done
  if [ $rc -eq 124 ] || [ $rc -eq 137 ]; then echo "run-maestro: FAIL $label timed out"; M=1
  elif [ $rc -ne 0 ]; then M=1; fi
}

if [ $QUICK -eq 1 ]; then
  for f in "${QFLOWS[@]}"; do run_maestro "$(basename "$f" .yaml)" "$f"; done
elif [ $EACH -eq 1 ]; then
  for f in "$FLOWS"/[0-9]*.yaml; do grep -q '^\s*- destructive' "$f" && continue; run_maestro "$(basename "$f" .yaml)" "$f" ${ARGS[@]+"${ARGS[@]}"}; done
elif [ ${#ARGS[@]} -eq 0 ] || [[ "${ARGS[0]}" == -* ]]; then
  run_maestro all "$FLOWS" ${ARGS[@]+"${ARGS[@]}"}
else
  run_maestro "$(basename "${ARGS[0]}" .yaml)" "${ARGS[@]}"
fi

# Failures only: failed junit cases with their message, then failure screenshots.
TOTAL=0; FAILED=0
for r in "$OUTDIR"/report-*.xml; do
  [ -f "$r" ] || continue
  TOTAL=$((TOTAL + $(grep -c '<testcase' "$r")))
  FAILED=$((FAILED + $(grep -c '<failure' "$r")))
  awk '/<testcase/ { match($0, /name="[^"]*"/); name=substr($0, RSTART+6, RLENGTH-7) }
       /<failure/ { msg=$0; sub(/.*<failure[^>]*>/, "", msg); sub(/<\/failure>.*/, "", msg);
                    if (msg == "") { match($0, /message="[^"]*"/); msg=substr($0, RSTART+9, RLENGTH-10) }
                    print "FAIL " name ": " msg }' "$r"
done
find "$OUTDIR/out" -name 'screenshot-*.png' 2>/dev/null | grep -E '❌|fail' | sed 's/^/  screenshot: /'
if [ $M -ne 0 ] && [ $FAILED -eq 0 ]; then echo "run-maestro: maestro failed without junit failures; see $OUTDIR/maestro.log"; tail -n 15 "$OUTDIR/maestro.log"; fi
[ "${VERBOSE:-0}" = 1 ] && cat "$OUTDIR/maestro.log"

bash "$HERE/collect-errors.sh" end >/dev/null
E=$?
[ $E -ne 0 ] && { echo "run-maestro: new errors (see .cache/test-errors.txt):"; node "$HERE/summarize-errors.mjs" "$ROOT/.cache/test-errors.txt"; }
AFTER="$(snap)"
if [ "$BEFORE" != "$AFTER" ]; then
  echo "run-maestro: WARNING phone accessibility settings changed during the run:"
  diff <(echo "$BEFORE") <(echo "$AFTER")
fi
# Failure-signature memory: one signature per failure, "seen before" count and the known fix (known-fixes.tsv).
[ $M -ne 0 ] && node "$HERE/failure-sig.mjs" --outdir "$OUTDIR" --errors "$ROOT/.cache/test-errors.txt"
echo "run-maestro: flows=$TOTAL failed=$FAILED maestro=$M errors=$E"
[ $M -eq 0 ] && [ $E -eq 0 ]
