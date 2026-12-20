# CrewMap iOS + SideStore Setup Guide

CrewMap runs cross-platform across **iOS and Android** using the same E2E libsodium encryption, WebRTC/Nostr P2P routing, Yjs circle state, 3D avatars/postcards, Ghost Rider, and 24 kHz/32 kbps AAC Walkie-Horn.

---

## Important Note on Certificate Expiration
Apple does **not** issue 3-month sideloading certificates:
- **Free Apple ID** certificates expire every **7 days** (not 3 months), which is why SideStore uses a local VPN loopback (`StosVPN`) + daily iOS Shortcuts automation so certs automatically re-sign at **7 days remaining -> reset to 7 days** every night at 3:00 AM without touching a PC again.
- **Paid Apple Developer ($99/yr)** certificates last **1 year** (Ad Hoc / TestFlight).

---

## 1. Automated CI `.ipa` + SideStore Feed
Because Windows cannot compile iOS binaries natively, `.github/workflows/ios-sidestore.yml` runs on `macos-latest` on GitHub Actions to produce:
- Unsigned IPA: `https://github.com/AAdrenallen/crewmap-public/releases/download/ios-preview/CrewMap-iOS.ipa`
- SideStore Source URL (share this URL with iPhone friends too):
  `https://github.com/AAdrenallen/crewmap-public/releases/download/ios-preview/sidestore.json`

When SideStore adds that Source URL, CrewMap updates appear directly inside SideStore's **Sources / Updates** tab automatically.

---

## 2. First-Time Windows -> iPhone Setup (One-Time USB)
1. **Install Apple USB Drivers + iTunes (non-Microsoft Store)** on Windows (Apple Mobile Device Support is required so Windows detects the iPhone over USB).
2. Plug in your iPhone via USB and tap **Trust This Computer** (enter passcode).
3. Install **AltServer** on Windows -> open it -> hold **Shift** (Windows) and click the tray icon -> **Sideload .IPA** / **Install SideStore** (using your downloaded `SideStore.ipa` and the iPhone pairing file).
4. On iPhone:
   - **Settings -> Privacy & Security -> Developer Mode -> ON** (reboot).
   - **Settings -> General -> VPN & Device Management -> Trust** your Apple ID.
   - Install **StosVPN** from the App Store and import the pairing file into SideStore.
5. In **SideStore**:
   - **Sources -> Add Source** -> paste:
     `https://github.com/AAdrenallen/crewmap-public/releases/download/ios-preview/sidestore.json`
   - Install **CrewMap Preview**.

---

## 3. Automatic 3:00 AM Update & Cert Refresh (While Plugged In)
In the Apple **Shortcuts** app on iPhone -> **Automation -> +**:
1. Trigger: **Time of Day -> 3:00 AM -> Daily -> Run Immediately** (disable *Notify When Run*).
2. Action 1: **Get Battery State** -> **If** *Is Charging* (plugged in):
   - Action 2: **StosVPN -> Connect**.
   - Action 3: **SideStore -> Refresh All Apps** (automatically re-signs SideStore + CrewMap before the 7-day cert expires and checks added Sources for updates).
   - Action 4: **StosVPN -> Disconnect**.

---

## 4. iOS vs. Android Parity Summary
- **Identical across iOS & Android:** E2E encrypted P2P location, WebRTC + Nostr fallback, driving detection & safety scoring, Ghost Rider, 3D Avatars/Rides/Postcards (`Three.js`), Crew Music Queue as a guest (an iPhone player opens songs and taps Next; see `docs/IOS-PARITY.md` §2), 1-tap Convoy Walkie-Horn (identical 24 kHz/32 kbps AAC mono), `en`/`fr`/`ru` offline TTS (`AVSpeechSynthesizer`), CoreLocation geofencing (`<=20` regions), `pausesUpdatesAutomatically: true` stationary GNSS sleep.
- **Android-only (cleanly disabled on iOS):** System floating overlay/Co-Pilot bubble (`SYSTEM_ALERT_WINDOW`), Waze/Google Maps notification reader, and third-party music app remote control (blocked by iOS OS sandbox); Android-style DND bypass SOS full-screen intent (falls back to high-priority iOS notification; a free Apple ID has no Time Sensitive or Critical Alerts). Full audit and fix list: `docs/IOS-PARITY.md`.
