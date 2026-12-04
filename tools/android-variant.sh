#!/usr/bin/env bash
# Prints which variant apps/mobile/android/ is prebuilt for: preview, dev, release or none.
# `tools/android-variant.sh require <variant>` exits 1 on a mismatch.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
GRADLE=apps/mobile/android/app/build.gradle
MANIFEST=apps/mobile/android/app/src/main/AndroidManifest.xml

variant() {
  [ -f "$GRADLE" ] && [ -f "$MANIFEST" ] || { echo none; return; }
  local id
  id=$(sed -nE "s/^[[:space:]]*applicationId[[:space:]]+['\"]([^'\"]+)['\"].*/\1/p" "$GRADLE" | head -1)
  if [ "$id" = app.crewmap.preview ]; then echo preview
  elif grep -q 'android:scheme="crewmapdev"' "$MANIFEST"; then echo dev
  elif [ -n "$id" ]; then echo release
  else echo none
  fi
}

v=$(variant)
case "${1:-}" in
  "") echo "$v" ;;
  require)
    want="${2:?usage: android-variant.sh require <preview|dev|release>}"
    if [ "$v" != "$want" ]; then
      case "$want" in preview) env='APP_VARIANT=preview';; dev) env='APP_VARIANT=';; *) env="APP_VARIANT=$want";; esac
      echo "android/ is prebuilt for $v; re-prebuild (\`$env npx expo prebuild --platform android\`) first"
      exit 1
    fi ;;
  *) echo "usage: android-variant.sh [require <variant>]" >&2; exit 2 ;;
esac
