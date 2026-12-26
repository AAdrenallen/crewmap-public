#!/usr/bin/env bash
# Android half of the Android <-> iPhone test (docs/wip/ios-sim.md). EMULATOR ONLY: `create` erases the app's data.
#   bash tools/device/interop/run.sh create --wipe   fresh account + throwaway crew, prints the join code (24 h, one use)
#   bash tools/device/interop/run.sh exchange        waits for the iPhone, chats, checks its position (up to 70 min)
# Env: APP_ID (default app.crewmap = dev client, Metro is started by tools/dev-relaunch.sh; app.crewmap.preview works
# with an installed preview build), ANDROID_SERIAL with several devices. Output: .cache/interop/.
main() {
  set -uo pipefail
  local ROOT OUT CMD rc
  ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
  source "$ROOT/tools/env.sh" >/dev/null 2>&1
  source "$ROOT/tools/device/target-guard.sh" || exit 3
  export APP_ID="${APP_ID:-app.crewmap}"
  OUT="$ROOT/.cache/interop"; mkdir -p "$OUT"
  CMD="${1:-}"
  a() { "$ADB" -s "$ANDROID_SERIAL" "$@"; }

  # The owner's phone holds real crews: refuse anything that is not an emulator, before touching it.
  case "$ANDROID_SERIAL" in emulator-*) ;; *) echo "interop: $ANDROID_SERIAL is not an emulator, refusing" >&2; exit 3 ;; esac
  [ "$(a shell getprop ro.boot.qemu | tr -d '\r')" = 1 ] || [ "$(a shell getprop ro.kernel.qemu | tr -d '\r')" = 1 ] ||
    { echo "interop: $ANDROID_SERIAL is not an emulator, refusing" >&2; exit 3; }
  a shell pm list packages "$APP_ID" | tr -d '\r' | grep -qx "package:$APP_ID" || { echo "interop: $APP_ID is not installed" >&2; exit 3; }

  flow() { maestro --udid "$ANDROID_SERIAL" test -e "APP_ID=$APP_ID" --test-output-dir "$OUT/$1" "$ROOT/tools/device/interop/$1.yaml"; }
  # Notre-Dame Basilica, Montreal (geo fix takes longitude first). The iPhone stands at the Olympic Stadium.
  place() { a emu geo fix -73.5562 45.5046 >/dev/null; }

  case "$CMD" in
    create)
      [ "${2:-}" = --wipe ] || { echo "interop: create erases $APP_ID on $ANDROID_SERIAL; add --wipe" >&2; exit 2; }
      a shell pm clear "$APP_ID" >/dev/null || exit 3
      local p
      for p in ACCESS_FINE_LOCATION ACCESS_COARSE_LOCATION ACCESS_BACKGROUND_LOCATION ACTIVITY_RECOGNITION POST_NOTIFICATIONS; do
        a shell pm grant "$APP_ID" "android.permission.$p" 2>/dev/null
      done
      a shell svc power stayon true
      place
      if [ "$APP_ID" = app.crewmap ]; then bash "$ROOT/tools/dev-relaunch.sh" || exit 3
      else a shell monkey -p "$APP_ID" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; fi
      place
      flow android_create || { echo "interop: FAIL create" >&2; exit 1; }
      local code="" try
      # A dump now and then misses the code card although it is on screen.
      for try in 1 2 3; do
        maestro --udid "$ANDROID_SERIAL" hierarchy >"$OUT/hierarchy.txt" 2>/dev/null
        code="$(node "$ROOT/tools/device/interop/read-code.mjs" "$OUT/hierarchy.txt")" && break
        sleep 5
      done
      [ -n "$code" ] ||
        { echo "interop: could not read the code; it is in the screenshot under $OUT/android_create" >&2; exit 1; }
      echo "join code: $code"
      echo "next, in two shells:"
      echo "  bash tools/device/interop/run.sh exchange"
      echo "  gh workflow run ios-simulator.yml -R AAdrenallen/crewmap-public -f invite=$code"
      ;;
    exchange)
      # The emulator reports a position only when told: keep telling it, so the crew gets a fresh one.
      (while place; do sleep 15; done) &
      local GEO=$!
      trap 'kill '"$GEO"' 2>/dev/null' EXIT
      a logcat -c
      flow android_exchange; rc=$?
      a logcat -d -v brief >"$OUT/logcat.txt" 2>/dev/null
      if grep -qE 'FATAL EXCEPTION|ANR in '"$APP_ID" "$OUT/logcat.txt"; then echo "interop: FAIL crash or ANR ($OUT/logcat.txt)" >&2; rc=1; fi
      [ $rc -eq 0 ] && echo "interop: Android side ok" || echo "interop: FAIL Android side ($OUT/android_exchange)" >&2
      exit $rc
      ;;
    *) sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
  esac
}
main "$@"; exit $?
