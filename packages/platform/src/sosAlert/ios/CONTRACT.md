# iOS: SosAlertService (D80)
- **Native API:** `UNUserNotificationCenter` local notification for the crewmate's SOS. iOS has no full-screen intent;
  the closest is a **Critical Alert** (`UNNotificationSound.defaultCritical`, `.criticalAlert` authorization option),
  which plays through the mute switch and Focus. It needs the `com.apple.developer.usernotifications.critical-alerts`
  entitlement, which Apple grants only on request for a justified safety use. Until it is granted, use
  `interruptionLevel = .timeSensitive` (Time Sensitive Notifications capability, no Apple approval; breaks through Focus
  if the user allows it, not through the mute switch).
- **Mapping:** `available()` → true; `canFullScreen()` → false (no full-screen UI on iOS); `requestFullScreen()` → false;
  `hasDndAccess()` → critical-alert authorization granted; `requestDndAccess()` → request `.criticalAlert` (only after
  the entitlement exists, else false); `show()` → notification with a category carrying Route / Mute actions (the
  title is the sender, the body the distance); `cancel(key)` → remove the delivered notification with id `sos-<key>`.
- **Limits:** no lock-screen activity; the user taps the notification to open CrewMap on the route.
