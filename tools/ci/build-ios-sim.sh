#!/usr/bin/env bash
# Builds the Release simulator app after prebuild + pod install (.github/workflows/ios-simulator.yml).
#   bash tools/ci/build-ios-sim.sh OUT_DIR      -> OUT_DIR/<App>.app
# This file is part of the app's cache key: changing a build flag here rebuilds the app.
# Signed ad hoc, not CODE_SIGNING_ALLOWED=NO as for the device build: without simulated entitlements the simulator's
# Keychain refuses the app, and the device identity lives there.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="${1:?usage: build-ios-sim.sh OUT_DIR}"; mkdir -p "$OUT"; OUT="$(cd "$OUT" && pwd)"
cd "$ROOT/apps/mobile/ios"
WS="$(ls -d *.xcworkspace | head -1)"
xcodebuild -quiet \
  -workspace "$WS" \
  -scheme "${WS%.xcworkspace}" \
  -configuration Release \
  -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath build \
  ARCHS=arm64 ONLY_ACTIVE_ARCH=NO \
  CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO CODE_SIGNING_ALLOWED=YES DEVELOPMENT_TEAM= \
  build
APP="$(find build/Build/Products/Release-iphonesimulator -maxdepth 1 -name '*.app' | head -1)"
[ -d "$APP" ] || { echo "No .app produced"; exit 1; }
[ -s "$APP/main.jsbundle" ] || { echo "The app has no embedded JS bundle"; exit 1; }
cp -R "$APP" "$OUT/"
