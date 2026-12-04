# Competitive analysis (2026-12-01)

Full analysis behind the ranked rows in `docs/PRODUCT-GAPS.md`. Facts with a source link were checked on the web on
2026-12-01. `(?)` marks general knowledge that was not re-checked. Constraints for every proposal: no backend of ours,
no paid API, free tiers only, low battery, privacy first, minimal UI copy, Android first.

## 1. Claimed-done audit (code grep, 2026-12-01)
Method: every backticked file path in `DECISIONS.md` and `PRODUCT-GAPS.md` was resolved against `git ls-files` (113
paths, 0 unresolved). Each ✔ row of the comparison table and each DECISIONS entry not marked deferred, in progress or
prototype was then grepped for its main symbol in `apps/mobile/src`, `packages/*/src` and `relay/`. Checked and found:
WebRTC (D3), Nostr (D4), ntfy wake (D5/D18), paid Waze adapter (D11, off by default), relay (D13), phone handling
(D17), MTMD layers (D44), Waze adapter (D62), per-friend sharing (D56), leaderboard (D57), catch-up pings (D58), right
on red (D61), OSM cameras (D61), roughness/stop delays/leave-by (D63), Régie fuel + OCM (D64), convoy (D65), check-in
(D66), parking (D67), memories (D68), road weather (D70), lanes (D71), rural buildings (D72), SOS + hold + recipients
(D73, D77), police fallback + notice (D74, D76), crash countdown wired in `_layout.tsx` (D77), offline regions with a
settings screen (D79), full-screen SOS (`SosAlert.kt`, manifest permission) and DND request (D80), arrival kind in the
protocol (F6), friend battery, audio (expo-audio), backup/restore, GPX, pause sharing.

**Claimed done but missing: none found.** Wording drift that was corrected in PRODUCT-GAPS:
- Multi-stop routes said "waypoint code only". That code is the hand-off to external apps (`ExternalNavButtons.tsx`,
  `discovery.ts`); the router has no multi-leg routes. Now ✘.
- Gap #4 "Leaving now" ignored that a manual ETA share already exists (`friend/[id].tsx` `shareEta`, companion
  `etaShare`). The row is now scoped to the automatic offer.
- D60's heading still says "in progress" though `core/apiBudget.ts` is wired in 13 files. Left for the D60 owner.
- D69 (BLE convoy beacon) is a plan, not a claim: no BLE code exists. It is now a ranked row (#29).

## 2. Big three, 2025–2026 changes
| App | What is new | Source |
|-----|-------------|--------|
| Life360 | Temporary location sharing (Mar 2026): link + timer (1 h, 4 h, 8 h, end of day), recipient needs no app, all plans | [blog](https://www.life360.com/blog/temporary-location-sharing), [plans](https://www.life360.com/family-safety) |
| Life360 | Temporary Circles: a shared map that ends on a timer; creator can close it early | [blog](https://www.life360.com/blog/temporary-circles) |
| Life360 | Place alerts and 24/7 emergency dispatch stay on Gold/Platinum | [plans](https://www.life360.com/family-safety) |
| Life360 | Pet care logs, Weekly Roundup, pet GPS (Aug 2026); ad platform (Nativo) bought Jan 2026 | [TechCrunch](https://techcrunch.com/2026/08/25/life360-expands-pet-tracking-with-new-8-scannable-tags-and-zoomie-alerts/), [ASX filing](https://announcements.asx.com.au/asxpdf/20260417/pdf/06ylc35ntrhctq.pdf) |
| Google Maps | Gemini in navigation (Nov 2025): hands-free questions, landmark-based directions, proactive traffic alerts | [Google blog](https://blog.google/products/maps/gemini-navigation-features-landmark-lens/), [TechCrunch](https://techcrunch.com/2025/11/05/google-maps-bakes-in-gemini-to-improve-navigation-and-hands-free-use) |
| Google Maps | Ask Maps + Immersive Navigation (3D buildings, overpasses) (Mar 2026) | [Google blog](https://blog.google/products-and-platforms/products/maps/ask-maps-immersive-navigation/) |
| Google Maps | Arrival/departure notifications for location sharing (since 2022); live location in Google Messages (Mar 2026) | [MacRumors](https://www.macrumors.com/2022/07/27/google-maps-location-sharing-alerts), [Android Authority](https://www.androidauthority.com/google-messages-location-sharing-march-2026-3645963/) |
| Waze | Conversational (voice) reporting via Gemini (Oct 2025); "less chatty" mode, map-edit suggestions, motorcycle mode (Jul 2026) | [Google blog](https://blog.google/waze/conversational-reporting-waze/), [TechCrunch](https://techcrunch.com/2026/07/13/waze-adds-new-ai-powered-features-and-customization-updates/) |
| Waze | Speed bumps, sharp curves, toll booths, speed-limit drops, stopped emergency vehicles (US/CA/MX/FR), rolling out Jan 2026 | [9to5Google](https://9to5google.com/2026/01/22/waze-speed-bump-new-features-rolling-out/), [Google blog](https://blog.google/waze/6-updates-to-waze-to-help-you-get-around-safely-and-conveniently/) |

Also relevant: Apple Maps (iOS 26) added Visited Places (opt-in, end-to-end encrypted) and Preferred Routes (learned
commutes, on-device) ([MacRumors](https://www.macrumors.com/guide/ios-26-maps/),
[9to5Mac](https://9to5mac.com/2025/09/18/heres-everything-new-for-apple-maps-in-ios-26/)). So "no rival keeps
history private" is no longer true for Apple; CrewMap's edge is that the *sharing* is serverless and E2E, not only the
history.

### Parity table
✔ match · ◐ partial · ✘ missing. Value H/M/L, cost S/M/L under our constraints.

| Feature (who has it) | CrewMap | Value | Cost | Note / row |
|----------------------|---------|-------|------|-----------|
| Live location, per-friend controls, pause | ✔ | — | — | P2P, E2E (D56) |
| Arrival/leave alerts (all three: Life360 paid, Maps free) | ✔ | — | — | F6, free |
| Crash detection + SOS (Life360 paid) | ◐ | — | — | D77/D80 unverified, burn-down #1 |
| Timed share link, recipient needs no app (Life360, Maps, Strava Beacon, Glympse) | ✘ | H | M | #20 |
| Temporary group map (Life360 Temporary Circles) | ✘ | M | M | #22 |
| Speed bumps, tolls, level crossings, limit drop ahead (Waze 2026) | ◐ curves only (`advisory.ts`) | M/H | S | #17 |
| Stopped emergency vehicle alerts (Waze) | ✘ | M | — | no free source; crew reports only (rejected) |
| Voice hazard reports (Waze conversational) | ✘ | M | M | #27, on-device recognizer, fixed grammar |
| Landmark directions (Maps Gemini) | ✘ | M | M | #26, OSM POIs at the maneuver |
| Learned routes, predicted destination (Apple, Maps (?)) | ◐ leave-by (D63) | M/H | M | #21 |
| Daily timeline / visited places (Maps, Apple) | ◐ trips + memories | M | M | #8 |
| Multi-stop routes (Maps, Waze one stop) | ✘ | M | M | #7 |
| Offline maps (Maps) | ◐ regions (D79) | — | — | offline routing #30 |
| Android Auto (Maps, Waze) | ✘ | H | L | #12 |
| Ask Maps / chatbot, Immersive 3D nav | ✘ | L | L | rejected: needs an LLM service or paid data |
| Pet tracking, ads, paid dispatch | ✘ | — | — | rejected: hardware, server, liability |

## 3. Other apps, past and present
| App | Feature Life360/Maps lack | Fit for CrewMap | Row |
|-----|---------------------------|-----------------|-----|
| Strava Beacon | Live link to up to 3 safety contacts, browser only, ends with the activity ([Engadget](https://www.engadget.com/strava-beacon-feature-available-free-users-160045955.html)) | Same shape as a timed viewer link | #20 |
| Glympse (?) | Timed "glympse" link, no account, expires by itself | Same | #20 |
| Zenly (shut down 2023) (?) | Ghost / frozen location, "bump" when friends meet, speed and battery on the avatar, explored-places stats ([TechCrunch](https://techcrunch.com/2022/04/22/how-zenly-made-social-maps-cool-again-and-whats-next)) | Pause, battery, clusters (D55) already done; frozen spot is a small add to pause | #25 |
| Bump (Zenly team) | Scratch map of explored areas, travel notifications, widgets ([App Store](https://apps.apple.com/au/app/bump-by-amo/id6471519217)) | Scratch map from on-device history | #25 |
| Snap Map (?) | Footsteps (explored areas), Actionmoji activity avatars | Avatars on rides done (D48); Footsteps = #25 | #25 |
| Find My (?) | Offline crowd finding, separation alerts | Crowd finding needs Apple's network: rejected | — |
| Apple Maps iOS 26 | Visited Places (E2E), Preferred Routes (on-device) | Daily timeline #8, routines #21 | #8, #21 |
| HERE WeGo, OsmAnd, Organic Maps, CoPilot (?) | Full offline routing on the phone | Rural dead zones; big native job | #30 |
| OsmAnd (?) | GPX track recording, contour lines, trip recording widget | GPX export exists | — |
| Sygic (?) | HUD mirror mode, dashcam with crash save, Real View | HUD mirror is cheap but low value; dashcam costs battery | considered |
| Radarbot (?) | Alerts as an overlay bubble over other nav apps | Users who navigate in Waze/Maps still get crew + hazard alerts | #28 |
| Citymapper (?) | "Get off now" alerts, live ETA share for transit | Transit rejected (no free source) | — |
| Polarsteps (?) | Automatic multi-day travel journal, low-battery tracking, printed book | Extends memories (D68) | #31 |

## 4. Ideas unique to a P2P encrypted crew app
| Idea | Why only we can do it | Value | Cost | Row |
|------|----------------------|-------|------|-----|
| Pickup "I'm outside": when within ~150 m of a crewmate waiting for you, an automatic sealed note + live approach | Crew trust is pre-established; no server sees who picks up whom | M/H | S | #18 |
| Silent SOS: send with no sender sound, vibration or screen change | Same sealed SOS path (D73); no dispatcher to fake a call | H | S | #19 |
| Timed viewer link: page on the existing join site fetches sealed fixes from public Nostr relays, key in the URL fragment | Relays and the page host see only ciphertext; Life360/Glympse see everything | H | M | #20 |
| Temporary crews: a crew whose epoch keys are wiped on a timer | Forgetting is enforced by key deletion, not by a server promise | M | M | #22 |
| Safety numbers: in-person QR check of each member's key | E2E only means something when keys are verified | M | S/M | #23 |
| Fair meeting point: minimise the slowest crewmate's drive time (one Matrix call) | Crew positions are already on the phone | M | S/M | #24 |
| BLE convoy beacon (D69) | Phone-to-phone presence in tunnels with no network | M | M | #29 |
| Private crew road knowledge (roughness, stop delays) | Done (D63) | — | — | — |

## 5. Ranking rule used
Score = value (H 3, M 2, L 1) ÷ cost (S 1, M 2, L 3), then ties go to: safety first, then items that reuse an existing
path (no new network call, no new permission), then lower battery. Items that need a paid API, our own server, or the
owner's reversal of a past "no" (widget, transit, reviews, dispatch) are not ranked. The device burn-down stays first
while the ledger is over ~40 items (IMPROVEMENT-LOOP lesson 15).

Top 10 new items in that order: #17 road-feature warnings, #18 pickup "I'm outside", #19 silent SOS, #20 timed viewer
link, #21 learned routines, #22 temporary crews, #23 safety numbers, #24 fair meeting point, #25 scratch map, #26
landmark guidance.

## 6. Novel ideas, 2026-12-02
Web-checked: [Convoy Tracker](https://apps.apple.com/app/id6753726393), [S2G](https://apps.apple.com/app/id6771064283), [Locwire](https://play.google.com/store/apps/details?id=com.lockwire), [Glympse](https://apps.apple.com/us/app/-/id330316698), [Wi-Fi Aware](https://source.android.com/docs/core/connect/wifi-aware). Not in sections 3 or 4. Constraints held: no backend, no paid API, low battery, sealed, Android first. Order is the section 5 rule; #32-#46 are unranked proposals in PRODUCT-GAPS until a restock promotes them.

| Id | Idea | Value | Cost | Battery / note |
|----|------|-------|------|----------------|
| #32 | Trip-only sharing: location visible to the crew only while a convoy or chosen trip is active, invisible again at the end (S2G, Convoy Tracker) | H | S | none: gates the existing publisher; reuses convoy start/stop (D65) |
| #33 | Watch-me-home deadline: set an arrival deadline; if not arrived or extended, a sealed alert goes to chosen crewmates (Strava Beacon idea, no server) | H | S | none: one timer on the SOS send path (D73); opt-in |
| #34 | Left-behind alert in a convoy: a member beyond a tunable distance or time gap triggers a transient voice note to the lead (Find My separation alerts) | M/H | S | none: presence already held; extends D65 |
| #35 | ETA-slip note: when the shared ETA grows 10 min or more, an opt-in sealed note to the waiting crewmate | M/H | S | none; reuses ETA share and #4 |
| #36 | Weather on route: Open-Meteo (free, no key, non-commercial) freezing-rain/snow/wind advisory for the next 60 min, one call per trip | M/H | S | one small cached HTTP call per trip; needs a fair-use line |
| #37 | Sun-glare warning: compute sun azimuth/elevation on device and warn once when low sun is within ~25 degrees of the heading | M | S | none: pure math, no network; no rival does it |
| #38 | Ring my phone: a sealed, opt-in per-friend ping that plays a loud tone for 20 s on a crewmate's phone (Find My play-sound) | M | S | negligible; reuses emote and alarm channel |
| #39 | Auto-delete retention: per-circle history lifetime (7/30 days) for trips and places (Locwire) | M | S | none; one purge on app open |
| #40 | Rest-stop sync: one-tap 'stopping at X' broadcast with a fuel/coffee POI, crew taps to join | M | S | none; reuses the D86 meetup protocol |
| #41 | Driver-swap nudge: after 2 h at the wheel suggest a break; in a convoy suggest the crewmate with the least driving today | M | S | none: on-device stats, transient voice |
| #42 | Crew coverage-gap map: phones log where cellular dropped, shared via Yjs; warn 5 km before a dead zone and prompt the offline pack | H | M | low: reads signal state already polled; pairs with D79 |
| #43 | Winter-tire date reminder: Québec law requires winter tires 1 Dec to 15 Mar; one transient note on the first drive of the period | L/M | S | none; local relevance, trivial |
| #44 | Crew trip replay: animate a finished convoy with every member's track and speed (Convoy Tracker replay) | M | M | none: on-device tracks, sealed share of one trip; builds on D68 |
| #45 | Shared stop list: Yjs list of candidate stops per trip, crew votes with a tap, the winner becomes a waypoint | M | M | none: Yjs doc exists; no rival does this P2P |
| #46 | Offline phone-to-phone link: BLE advertises, Wi-Fi Aware carries data when no internet (Android 8+) | M | L | BLE duty only while a convoy is on; extends #29, go/no-go first |
