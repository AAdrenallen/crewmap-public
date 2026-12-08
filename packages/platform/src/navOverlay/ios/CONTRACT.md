# iOS: NavOverlayService
- **Native API:** none. iOS does not let apps draw over other apps; there is no equivalent of `SYSTEM_ALERT_WINDOW`.
- **Implementation (`navOverlay/ios.ts`):** `canDraw()`/`requestPermission()` → true (only notification permission is
  needed); `show()` arms one passive (`interruptionLevel: 'passive'`, silent) notification `nav:overlay`, `update()`
  re-posts it in place from `NavOverlaySnapshot.text` (built by `core/overlayText.ts`: next instruction or speed,
  remaining time, nearest three friends' ETAs, last emote) at most every 10 s and only when the text changed;
  `hide()` removes it. Same trigger as Android: after a Waze / Google Maps / Apple Maps handoff once CrewMap is backgrounded.
- **Gap:** a Live Activity (ActivityKit, Lock Screen + Dynamic Island) needs a Widget Extension target built in Xcode;
  until then the notification is the surface. No 1-tap close (swipe the notification away; there is no dismiss event,
  so `onHide` is not provided).
