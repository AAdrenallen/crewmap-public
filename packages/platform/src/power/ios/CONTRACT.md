# iOS: PowerService
- **Native API:** no battery-optimisation exemption exists on iOS: `isIgnoringBatteryOptimizations` → true, `request…`/`openOem…` open the app's Settings page (`UIApplication.openSettingsURLString`). Battery via `expo-battery`, network via `expo-network` (both cross-platform). `deviceInfo` via `UIDevice`.
- **Connectivity (D108):** Android uses a `ConnectivityManager` default-network callback for `onNetwork`. iOS: keep
  `expo-network` (no-op for the native callback); a later port can use `NWPathMonitor` (`path.status == .satisfied`,
  `usesInterfaceType`), which has no signal strength.
- **Limits:** Low Power Mode reduces background refresh; surface it in onboarding.
