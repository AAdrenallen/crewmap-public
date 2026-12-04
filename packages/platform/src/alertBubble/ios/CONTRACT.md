# iOS: AlertBubbleService (D85)
- **Native API:** none. iOS does not let apps draw over other apps; there is no equivalent of `SYSTEM_ALERT_WINDOW`.
- **Mapping:** `available()` → false; `canDraw()` → false; `requestPermission()` → false; `show()` → false; `hide()` and
  `onEnd()` are no-ops (`onEnd` returns a no-op unsubscribe). The app controller checks `available()` first, so no
  bubble alert is ever queued on iOS.
- **Instead:** the same alerts already reach the user as notifications (SOS as a Time Sensitive / Critical Alert per
  D80); a Live Activity (see `navOverlay/ios/CONTRACT.md`) can carry the latest one while another app navigates.
