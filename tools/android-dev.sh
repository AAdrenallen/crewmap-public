#!/usr/bin/env bash
# Builds the DEBUG dev client (package app.crewmap) and launches exactly that app. `expo run:android` opens its dev-client
# link without a package, so Android asks "CrewMap or CrewMap preview?" (both register exp+crewmap); this builds with
# Gradle and launches through tools/dev-relaunch.sh, which names the package. Needs android/ prebuilt for the dev variant
# (`unset APP_VARIANT; cd apps/mobile && npx expo prebuild --platform android --clean`; see tools/android-variant.sh).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
source "$ROOT/tools/env.sh"
unset APP_VARIANT
bash "$ROOT/tools/android-variant.sh" require dev || { echo "android-dev: android/ is not prebuilt for the dev variant (see the header of this script)"; exit 1; }
bash "$ROOT/tools/device/adb-heal.sh"
source "$ROOT/tools/device/target-guard.sh" || exit 3
(cd "$ROOT/apps/mobile/android" && ./gradlew :app:installDebug -x lint --console=plain)
bash "$ROOT/tools/dev-relaunch.sh"
