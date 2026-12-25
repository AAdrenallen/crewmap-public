#!/usr/bin/env bash
# Picks the one Android device the device scripts may touch and exports it as ANDROID_SERIAL (adb and Gradle honour
# it; Maestro is passed --udid). `source` it after env.sh. A TV on the network (wireless debugging auto-connect) is never a target; with
# several phones or emulators the caller must say which. Returns 1 with a message when there is no safe single target.
export ADB_MDNS_AUTO_CONNECT=0
_tg_adb="${ADB:-adb}"
_tg_is_tv() {
  timeout 10 "$_tg_adb" -s "$1" shell getprop ro.build.characteristics </dev/null 2>/dev/null | tr -d '\r' | grep -qw tv
}
_tg_pick() {
  if [ -n "${ANDROID_SERIAL:-}" ]; then
    _tg_is_tv "$ANDROID_SERIAL" && { echo "target-guard: ANDROID_SERIAL is a TV, refusing" >&2; return 1; }
    return 0
  fi
  local s ok=()
  for s in $(timeout 10 "$_tg_adb" devices </dev/null 2>/dev/null | tr -d '\r' | awk -F'\t' 'NR>1 && $2=="device"{print $1}'); do
    _tg_is_tv "$s" || ok+=("$s")
  done
  [ ${#ok[@]} -eq 1 ] && { export ANDROID_SERIAL="${ok[0]}"; return 0; }
  echo "target-guard: ${#ok[@]} usable devices (TVs excluded); connect one or set ANDROID_SERIAL" >&2
  return 1
}
_tg_pick
