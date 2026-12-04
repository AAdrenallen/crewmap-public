#!/usr/bin/env bash
# One-click device test: dev client on the USB phone + all non-destructive Maestro flows. Output: .launch/maestro.log
# Body is inside main() so the whole file is parsed before it runs; edits during a run can't break it.
set -uo pipefail
main() {
  cd "$(dirname "$0")/../.." || exit 1
  source tools/env.sh
  say() { echo; echo "=== $*"; }

  say device
  adb devices -l
  if ! adb devices | grep -qw device$; then echo "FAILED: no authorized phone. Unlock it and tap Allow on the USB debugging prompt."; return 1; fi

  say dev build
  if ! adb shell pm list packages | tr -d '\r' | grep -qx package:app.crewmap; then
    # The flows use dev-only replay links, so they need the dev client (app.crewmap), separate from CrewMap Preview.
    echo "dev client missing: building it (android/ is re-prebuilt without the preview variant)"
    (cd apps/mobile && unset APP_VARIANT && npx expo prebuild --platform android --no-install && npx expo run:android --no-bundler) || { echo "FAILED: dev client build"; return 1; }
  fi

  say metro + relaunch
  bash tools/dev-relaunch.sh || { echo "FAILED: Metro/dev client relaunch (see .cache/metro.log)"; return 1; }

  say prep
  maestro test .launch/maestro-prep.yaml || { echo "FAILED: prep (dev menu / onboarding)"; return 1; }

  say maestro
  # tools/device/run-maestro.sh sets its own output dir and report format.
  bash tools/device/run-maestro.sh
  local R=$?
  say result
  echo "exit=$R  screenshots/logs: .cache/maestro"
  [ $R -eq 0 ] && echo DONE || echo FAILED
  return $R
}
main "$@"; exit $?
