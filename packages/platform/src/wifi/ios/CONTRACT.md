# iOS: WifiService (D105/D108)
- **Native API:** `NEHotspotNetwork.fetchCurrent()` returns the current SSID only with the Access WiFi Information
  entitlement plus precise location authorization (or an app-configured network). Until that is set up, iOS is a no-op.
- **Mapping:** `available()` → false; `currentSsidHash(salt)` → null (the ghost heartbeat then pings with a coarse fix).
  When implemented: read the SSID in Swift, hash it on the JS side with `ssidHash(name, salt)` from `@crewmap/p2p`,
  never store or send the raw name.
