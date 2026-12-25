#!/usr/bin/env bash
# Dev loop on Windows: restart Metro with a clean cache (its file watcher misses changes in the Hermes-bytecode
# graph here), then relaunch the dev client on the USB phone.
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
source "$ROOT/tools/env.sh"
source "$ROOT/tools/device/target-guard.sh" || exit 3
powershell -NoProfile -Command "\$p=(Get-NetTCPConnection -LocalPort 8081 -State Listen -ErrorAction SilentlyContinue).OwningProcess|Select-Object -Unique; foreach(\$id in \$p){ if((Get-Process -Id \$id).ProcessName -eq 'node'){ Stop-Process -Id \$id -Force } }" || true
cd "$ROOT/apps/mobile"
unset CI
EXPO_NO_TELEMETRY=1 nohup npx expo start --dev-client --port 8081 --clear < /dev/null > "$ROOT/.cache/metro.log" 2>&1 &
for i in $(seq 1 90); do curl -s -m 2 http://localhost:8081/status | grep -q running && break; sleep 2; done
adb reverse tcp:8081 tcp:8081 > /dev/null
adb shell am force-stop app.crewmap
adb logcat -c
# Dev menu (no rebuild): disableOnboarding / __expo_disable_onboarding persist "onboarding finished" in the dev menu
# prefs (until then the tools sheet reopens at every launch); __expo_disable_auto_launch skips it for this process.
# Quoted for the device shell: an unquoted & would background the command there.
URL='exp+crewmap://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8081&disableOnboarding=1&__expo_disable_onboarding=1&__expo_disable_auto_launch=1'
adb shell "am start -a android.intent.action.VIEW -d '$URL' app.crewmap" > /dev/null
for i in $(seq 1 120); do adb logcat -d | grep -q 'Running "main"' && break; sleep 2; done
echo "relaunched"
