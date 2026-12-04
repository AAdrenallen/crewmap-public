# iOS: PulseWidgetService (D113)
- **Native API:** WidgetKit (`StaticConfiguration`, `TimelineProvider` with `.never` reload policy) reading the same JSON
  from an App Group `UserDefaults` suite; the app calls `WidgetCenter.shared.reloadTimelines(ofKind:)` after a write.
- **Mapping until ported:** `available()` → false; `set()` → false; `clear()` is a no-op. The app checks `available()`
  first, so the setting row is hidden on iOS.
- **Rules carried over:** names and status words only (lock-screen visible), no coordinates; no timeline refresh of its
  own (updates come only from presence the app already receives).
