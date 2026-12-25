# Product gaps vs Life360, Google Maps, Waze (2026-12-01)

Ranked backlog for `docs/IMPROVEMENT-LOOP.md`. Competitor facts were web-checked on 2026-12-01 (sources and the full
analysis, including other apps and P2P-only ideas: `docs/COMPETITIVE.md`); `(?)` marks unchecked ones. The CrewMap column
comes from the spec, DECISIONS (D32–D80) and a code grep (claimed-done audit: none missing). Nothing was re-checked on the phone.
Constraints: free tiers only, P2P/no backend, battery, privacy, personal use, minimal copy, Android first.

## Feature comparison
Legend: ✔ has it · ◐ partial or unverified on device · ✘ missing.

| Area | Life360 | Google Maps | Waze | CrewMap |
|------|---------|-------------|------|---------|
| Live friend location | ✔ (server) | ✔ (location sharing, basic) | ◐ (ETA share only) | ✔ P2P, E2E, no server |
| Timed share link, viewer needs no app | ✔ (Mar 2026, all plans) | ✔ | ◐ (ETA link) | ✘ (#20) |
| Temporary group map | ✔ (Temporary Circles) | ✘ | ✘ | ✘ (#22) |
| Per-friend sharing controls | ◐ (circle-wide, bubbles) | ✔ | ✘ | ✔ (D56) |
| Arrival/leave alerts (places) | ✔ (paid tiers) | ✔ (since 2022) | ✘ | ✔ F6 |
| Driving reports/score | ✔ (paid tiers) | ✘ | ✘ | ✔ free, per-friend stats |
| Crash detection + emergency dispatch | ✔ (paid, dispatch US-only) | ✘ (Pixel phone feature, not Maps) | ✘ | ◐ opt-in crash countdown → SOS (D77, unverified) |
| SOS / help alert to circle | ✔ | ✘ | ✘ | ◐ 3 s hold SOS + check-in (D66, D73, D77; unverified) |
| Location history/timeline | ✔ (paid for longer) | ✔ Timeline (on-device) | ✘ | ◐ trips + memories (D68), no daily timeline view |
| Battery level of friends | ✔ | ◐ | ✘ | ✔ |
| Emotes/chat/audio | ◐ chat | ✘ | ◐ (beeps) | ✔ (emotes, audio, driver-safe popups) |
| Turn-by-turn, voice, reroute | ✘ | ✔ | ✔ | ✔ (Mapbox free tier) |
| Lane guidance | ✘ | ✔ | ◐ | ◐ (D71, unverified) |
| Live traffic + ETA | ✘ | ✔ best | ✔ | ◐ Mapbox traffic, request budget (D60) |
| Police/hazard alerts | ✘ | ◐ (reports, no API) | ✔ best (crowd) | ✔ Waze live map + Québec feeds + crew reports (adapter fragility) |
| Speed limit + cameras | ✘ | ✔ | ✔ | ✔ (D61) |
| Speed bumps, tolls, curves, limit drop ahead | ✘ | ◐ (?) | ✔ (Jan 2026) | ◐ curve advisories only (#17) |
| Hands-free voice (reports, questions) | ✘ | ✔ (Gemini, Nov 2025) | ✔ (conversational reporting) | ✘ (#27) |
| Learned routes / predicted destination | ✘ | ◐ (?) | ◐ (?) | ◐ leave-by (D63) + learned routines (D82, unverified) (#21) |
| Offline maps | ✘ | ✔ | ✘ | ✔ regions + route corridor (D79, unverified); no offline routing |
| Multi-stop routes | ✘ | ✔ | ◐ (one stop) | ✘ (waypoints only in the external-app hand-off) |
| Search quality (POI, hours, reviews) | ✘ | ✔ best | ◐ | ◐ (free geocoders; no reviews) |
| Transit/walk/bike modes | ✘ | ✔ | ✘ | ◐ walking to car (D67); no transit routing |
| Android Auto / CarPlay | ◐ (?) | ✔ | ✔ | ✘ |
| Fuel prices / EV chargers | ✘ | ✔ | ✔ fuel | ✔ (D64, Québec official prices) |
| Parking memory | ✘ | ✔ | ◐ | ✔ (D67) |
| Convoy / drive together | ✘ | ✘ | ◐ (?) (shared drive ETA) | ✔ (D65) |
| Home-screen widget | ✔ | ✔ | ◐ | ✘ (deferred by owner) |
| Privacy (no server, E2E) | ✘ (ad platform bought Jan 2026) | ✘ | ✘ | ✔ core advantage (Apple Maps now keeps visited places E2E, but its sharing still uses Apple's servers) |
| Cost | Freemium, key features paid | Free | Free | Free, no ads |

## Where CrewMap already wins
1. Privacy: P2P, E2E, no account or server. None of the three can match it.
2. All in one: friends + driving stats + navigation + police alerts in one app. Users of the others need two or three apps.
3. Free features that Life360 charges for (driving reports, long history).
4. Crew features that no rival has: convoy, crew-sensor insights (D63), driver-safe emotes, leaderboard.
5. Local data: Québec fuel prices, MTMD feeds, no right turn on red on the island of Montréal.

## Where it lags
Device verification (most features from D61 onward, including all of today's safety work, are in `docs/UNVERIFIED.md`), offline maps
(in progress), Android Auto, multi-stop routing, search depth, a daily timeline. Police alerts now degrade visibly (D74/D76), but
the crowd-report side is still thin. New since the last check (COMPETITIVE.md): no-app timed share links (Life360,
Strava Beacon), temporary groups, Waze's speed bump/toll/limit-drop warnings, hands-free voice reports, learned routes.

## Ranked backlog (re-ranked 2026-12-01 with owner decisions)
Value: H/M/L. Effort: S/M/L. "Agent-safe" = safe for a low-effort subagent (isolated, test-backed, no device judgement).
Status: `open` (pickable), `in progress`, `done (unverified)` (device checks live in `docs/UNVERIFIED.md` and roll into #1),
`deferred` (owner said not now). `node tools/next-gap.mjs` prints the first `open` row; `pnpm loop` shows it.
`#` is a stable id that other docs cite; the table order is the rank. `tools/check-docs.mjs` fails below 5 `open` rows,
and the loop restocks from `docs/COMPETITIVE.md` (see "Anticipate the owner" in IMPROVEMENT-LOOP.md).

Owner decisions so far: crash crew alert is opt-in; widget not needed now; Waze down/up is a transient voice + toast notice,
never a persistent state; SOS is a compact control with a 3 s hold; offline regions are in progress.

| # | Improvement | User value | Effort | Battery / cost | Files likely touched | Verification | Agent-safe | Status |
|---|-------------|------------|--------|----------------|----------------------|--------------|------------|--------|
| 1 | Burn down `docs/UNVERIFIED.md` (D61–D77) on device; fix flows 03/06. Includes the device checks of D73, D74, D76, D77 | H: features that work only on paper bring no value; the ledger grew by 14 items in one day | M | none | `apps/mobile/.maestro/*`, `docs/PROGRESS.md` (then regenerate the ledger) | `run-maestro.sh` green + `.cache/device-runs.tsv` row | no | open |
| 3 | Crash false-positive set: replay fixtures (pothole, phone drop, speed bump, door slam) asserting the opt-in countdown (D77) never starts | H: an opt-in alert that pages the crew wrongly gets turned off for good | S | none | `tools/replay/fixtures/`, `packages/shared/test/crashAlert.test.ts`, driving thresholds | Vitest with replay fixtures | yes (fixtures + asserts; threshold changes need review) | done (151bb79, crashFalsePositives.test.ts) |
| 17 | Road-feature warnings: speed bumps (`traffic_calming`), toll booths, level crossings from OSM, plus "limit drops ahead" from the route's maxspeed annotations (Waze, Jan 2026) | M/H: Waze parity; curve advisories exist (`navigation/advisory.ts`) | S | none: same Overpass call and cache as D61 cameras | `packages/hazards/src/sources/osm.ts`, `shared/navigation/advisory.ts`, `DrivingHud.tsx` | Vitest with a fixture Overpass response and a route with a limit drop | yes (parsing + advisory logic) | done (unverified, D83) |
| 4 | "Leaving now" auto-offer: when a trip starts toward a saved place, offer the existing ETA share (`friend/[id].tsx` `shareEta`) in one tap to chosen friends | M/H: Waze/Maps ETA share | S | none | `shared/driving/`, `p2p/sharing.ts`, banner UI | Vitest + replay | yes | done D132 |
| 18 | Pickup "I'm outside": within ~150 m of a crewmate who asked for a pickup or is the destination friend, send one sealed note and show the approach | M/H: removes the "here" text while driving | S | none: reuses presence + emote send | `shared/companions/`, `core/companions.ts`, i18n | Vitest (radius, once per pickup, passenger) + replay | yes (logic) | done (unverified, D133) |
| 5 | Low-battery last-known broadcast (phone < 5 % sends a final precise fix) | M: Life360 parity; pairs with SOS | S | negligible | `p2p/presence.ts`, `platform` battery interface | unit test + sim | yes | done (unverified, D134) |
| 19 | Silent SOS: a settings choice so the sender's phone gives no sound, vibration or screen change while the SOS repeats | H: SOS for when being seen is the danger | S | negligible: same SOS path | `shared/safety/sos.ts`, `SosButton.tsx`, `settings/sos.tsx` | Vitest (silent flag carries no sender-side effects, receivers unchanged) + device look | partly (logic yes; UI no) | done (unverified, D109) |
| 6 | Battery budget regression guard: scripted `battery-window.sh` baseline in the run history; fail if > X % over | M (protects trust; SOS repeats and crash sampling add load) | S | none | `tools/device/`, docs | the script itself on device | no (device) | open |
| 9 | Crowd hazard confirmation tuning: "still there?" votes feed confidence decay (`confidence.ts`) shared across the crew | M: matters more now Waze can be down (D74/D76) | S | none | `packages/hazards/src/confidence.ts`, `age.ts` | Vitest | yes | open |
| 20 | Timed viewer link for people without the app (Life360 Mar 2026, Strava Beacon, Glympse): page on the existing join site reads sealed fixes from public Nostr relays; key only in the URL fragment; ends on a timer | H: share with a parent or a ride without making them install | M | low: one extra sealed fix per minute while a link is live; CSP `connect-src` to the relays | `site/join/`, `packages/p2p/` (link key, expiry), share UI | Vitest (seal/open, expiry) + browser check | no (crypto + privacy review) | open |
| 21 | Learned routines: predicted destination + usual route from on-device trips (Apple Preferred Routes); feeds #4 and leave-by (D63) | M/H: the app knows where you go before you ask | M | none: local data | `shared/insight/`, `shared/driving/` | Vitest on a fixture month of trips | yes (prediction logic) | done (unverified, D82: app-open only) |
| 22 | Temporary crews: a crew that ends on a timer, epoch keys wiped at expiry (Life360 Temporary Circles) | M: road trips, events | M | none | `packages/p2p/src/circles`, crew UI | Vitest (expiry, key wipe, late messages dropped) | no (crypto review) | open |
| 23 | Safety numbers: in-person QR check of each member's key, "verified" mark per friend | M: E2E means little without key checks | S/M | none | `packages/p2p/src/crypto`, friend screen | Vitest (fingerprint stable, mismatch shown) | no (crypto review) | open |
| 7 | Multi-stop routes (add stop, reorder) | M | M | +1 Directions call per stop (budget D60) | `shared/navigation/route.ts`, `candidates.ts`, route chooser UI | Vitest on progress across legs + replay | no | open |
| 8 | Daily timeline (places + trips + walks per day, on-device only) | M: Google Timeline parity | M | none (local data) | `shared/stats/`, `places/`, new screen | Vitest on day grouping + Maestro text check | partly (grouping logic yes) | open |
| 24 | Fair meeting point: suggest the spot that minimises the slowest crewmate's drive time | M | S/M | +1 Matrix call per request (budget D60) | `shared/meetup/`, `p2p/meetup.ts`, `app/meetup.tsx` | Vitest with a fixture Matrix response | yes (logic) | done (unverified, D86) |
| 25 | Scratch map: explored-area grid from on-device history (Bump, Snap Footsteps), share a coarse count only | L/M: fun, retention | S/M | none: local data | `shared/stats/`, stats screen | Vitest (grid cells, privacy: no cell list leaves the phone) | yes (grid logic) | partly: Explore map mode (D87), local only; no sharing, no stats yet |
| 10 | Search depth: opening hours + category browse from OSM tags; recent + crew-shared places first | M | M | Overpass/Nominatim fair use | `shared/places/`, `navigation/discovery.ts` | Vitest with fixture responses | yes (parsing) | open |
| 26 | Landmark guidance: name an OSM POI at the maneuver ("after the gas station") (Google Gemini landmarks) | M | M | Overpass fair use, cached per route | `shared/navigation/`, voice prompts | Vitest (POI choice per maneuver) + ride | partly | open |
| 27 | Hands-free hazard report: Android on-device speech recognizer with a fixed grammar (police, accident, hazard) | M: Waze conversational reporting parity, no LLM | M | low: mic only after a wake tap | `packages/platform/` speech interface, `RouteHazards.tsx` | Vitest on grammar + device | no (device) | open |
| 11 | Weekly crew digest (local): distance, safest driver, new places, as one notification | L/M: retention, fun | S | none | `shared/stats/`, `insight/`, notification | Vitest + one device look | yes | open |
| 28 | Overlay bubble with crew and hazard alerts while the user navigates in Waze or Google Maps (Radarbot-style) | M | M | low | `packages/platform/android/`, D25 listener | device | no | done (unverified, D85) |
| 29 | BLE convoy beacon prototype (D69): go/no-go range test | M | M | +0.3–1 %/h during drives | `packages/platform/android/`, `packages/p2p/` | two-phone range test | no (device) | open |
| 30 | Offline routing on the phone (OsmAnd/Organic Maps/HERE style) | H: rural dead zones | L | storage | native router in `packages/platform/` | airplane-mode ride | no | open |
| 12 | Android Auto projection (navigation template) | H for drivers, but a big job | L | none | native module in `packages/platform/android/` | DHU (desktop head unit) + car | no | open |
| 31 | Multi-day trip journal from memories (Polarsteps-style) | L/M | M | none | `shared/memories/`, memories screens | Vitest on day grouping | partly | open |
| 32 | Fix the 3 invariant counterexamples in `docs/INVARIANTS.md`: H5 hazard merge count depends on arrival order for equal keys; S4 score above 100 when a speeding event's `tEnd` < `t`; E2 ETA-target cap evicts the newest entry on equal timestamps (D132). Flip each `it.fails` test to `it` | M: correctness | S | none | `hazards/merge`, `shared/driving/score`, `shared/insight/etaTargets` | the three `it.fails` tests | yes | open |
| 13 | Home-screen widget: crew ETAs/distances + one-tap emote | M/H: Life360-style glanceability | M | low (update on existing wakes only) | `packages/platform/android/`, Expo config plugin | device | no | deferred (owner: not needed now) |
| 2 | Offline map regions: download a Mapbox tile pack for a home area + cached routes | H: dead zones in rural Québec | M | storage; Mapbox offline free-tier tile limit (?) | `packages/platform/` (offline interface + android impl), settings screen | device: airplane mode → map + last route visible | no | done (unverified, D79) |
| 14 | Crash detection → opt-in countdown → SOS path to chosen recipients (D77) | H: Life360's flagship paid safety feature | M | small | `shared/safety/crashAlert.ts`, `core/sos.ts`, `CrashCountdown.tsx` | Vitest done; device checks in the ledger | no | done (unverified) |
| 15 | SOS: compact 48 dp control, 3 s hold, recipient choice, alarm channel (D73, D77) | H | S | negligible | `safety/sos.ts`, `p2p/sos.ts`, `SosButton.tsx`, settings | Vitest done; device + two-phone delivery in the ledger | no | done (unverified) |
| 16 | Police-alert resilience: fallback feeds (D74) + transient "Waze down / back up" toast and voice (D76) | H | S | none | `hazards/src/fallback.ts`, `wazeNotice.ts`, `RouteHazards.tsx` | Vitest done; voice/toast on a ride in the ledger | no | done (unverified) |

Rejected for now: transit routing (no good free P2P-compatible source for the area (?)), reviews/photos (needs a server or paid API),
emergency dispatch (needs a paid service, and liability).

## Unranked proposals (2026-12-02, COMPETITIVE.md section 6)
Not pickable until a restock promotes a row into the ranked backlog; order is value/cost.

| # | Improvement | User value | Effort | Battery / cost | Files likely touched | Verification | Agent-safe | Status |
|---|-------------|------------|--------|----------------|----------------------|--------------|------------|--------|
| 32 | Trip-only sharing: location visible to the crew only while a convoy or chosen trip is active, invisible again at the end (S2G, Convoy Tracker) | H | S | none: gates the existing publisher; reuses convoy start/stop (D65) | tbd | Vitest + device look | partly | proposal (unranked) |
| 33 | Watch-me-home deadline: set an arrival deadline; if not arrived or extended, a sealed alert goes to chosen crewmates (Strava Beacon idea, no server) | H | S | none: one timer on the SOS send path (D73); opt-in | tbd | Vitest + device look | partly | proposal (unranked) |
| 34 | Left-behind alert in a convoy: a member beyond a tunable distance or time gap triggers a transient voice note to the lead (Find My separation alerts) | M/H | S | none: presence already held; extends D65 | tbd | Vitest + device look | partly | done (D96) |
| 35 | ETA-slip note: when the shared ETA grows 10 min or more, an opt-in sealed note to the waiting crewmate | M/H | S | none; reuses ETA share and #4 | tbd | Vitest + device look | partly | proposal (unranked) |
| 36 | Weather on route: Open-Meteo (free, no key, non-commercial) freezing-rain/snow/wind advisory for the next 60 min, one call per trip | M/H | S | one small cached HTTP call per trip; needs a fair-use line | tbd | Vitest + device look | partly | proposal (unranked) |
| 37 | Sun-glare warning: compute sun azimuth/elevation on device and warn once when low sun is within ~25 degrees of the heading | M | S | none: pure math, no network; no rival does it | tbd | Vitest + device look | partly | proposal (unranked) |
| 38 | Ring my phone: a sealed, opt-in per-friend ping that plays a loud tone for 20 s on a crewmate's phone (Find My play-sound) | M | S | negligible; reuses emote and alarm channel | tbd | Vitest + device look | partly | proposal (unranked) |
| 39 | Auto-delete retention: per-circle history lifetime (7/30 days) for trips and places (Locwire) | M | S | none; one purge on app open | tbd | Vitest + device look | partly | proposal (unranked) |
| 40 | Rest-stop sync: one-tap 'stopping at X' broadcast with a fuel/coffee POI, crew taps to join | M | S | none; reuses the D86 meetup protocol | tbd | Vitest + device look | partly | proposal (unranked) |
| 41 | Driver-swap nudge: after 2 h at the wheel suggest a break; in a convoy suggest the crewmate with the least driving today | M | S | none: on-device stats, transient voice | tbd | Vitest + device look | partly | proposal (unranked) |
| 42 | Crew coverage-gap map: phones log where cellular dropped, shared via Yjs; warn 5 km before a dead zone and prompt the offline pack | H | M | low: reads signal state already polled; pairs with D79 | tbd | Vitest + device look | partly | proposal (unranked) |
| 43 | Winter-tire date reminder: Québec law requires winter tires 1 Dec to 15 Mar; one transient note on the first drive of the period | L/M | S | none; local relevance, trivial | tbd | Vitest + device look | partly | proposal (unranked) |
| 44 | Crew trip replay: animate a finished convoy with every member's track and speed (Convoy Tracker replay) | M | M | none: on-device tracks, sealed share of one trip; builds on D68 | tbd | Vitest + device look | partly | proposal (unranked) |
| 45 | Shared stop list: Yjs list of candidate stops per trip, crew votes with a tap, the winner becomes a waypoint | M | M | none: Yjs doc exists; no rival does this P2P | tbd | Vitest + device look | partly | proposal (unranked) |
| 46 | Offline phone-to-phone link: BLE advertises, Wi-Fi Aware carries data when no internet (Android 8+) | M | L | BLE duty only while a convoy is on; extends #29, go/no-go first | tbd | Vitest + device look | partly | proposal (unranked) |

## Re-rank log
Each iteration of `IMPROVEMENT-LOOP.md` appends one line: date, item done or demoted, what moved and why.

- 2026-12-01: initial ranking.
- 2026-12-01 (backfill, iteration 1): #5 police fallback done (unverified, D74); the iteration skipped this log.
- 2026-12-01 (backfill, iteration 2): #3 SOS done (unverified, D73); the iteration skipped this log.
- 2026-12-01 (backfill, iteration 3): Waze down/up transient notice done (unverified, D76); skipped this log.
- 2026-12-01 (backfill, iteration 4): compact 3 s SOS + opt-in crash countdown done (unverified, D77); skipped this log.
- 2026-12-01 (meta-review, iteration 5): added a Status column (parsed by `tools/next-gap.mjs`). Owner decisions applied:
  widget deferred; crash alert opt-in (done via D77, new #3 false-positive fixture set before anyone turns it on); SOS and police
  rows moved to done (unverified) with device checks folded into #1; offline regions in progress. Battery guard up to #6
  because SOS repeats and crash sampling add load; crowd hazard tuning up because Waze can be down.
- 2026-12-01 (iteration 6): #2 offline map regions done (unverified, D79); its device checks (airplane-mode map + last route) join #1. Offline routing is a new gap (Directions has no on-device router; would need the Navigation SDK or an OSM router), not ranked yet.
- 2026-12-01 (iteration 7): SOS receive side done (unverified, D80): full-screen alert, per-sender mute, receiver DND ask; its lock-screen checks join #1.
- 2026-12-01 (iteration 8, competitive research): web-checked Life360/Maps/Waze 2025–2026 and ten other apps
  (`docs/COMPETITIVE.md`); claimed-done audit found nothing missing. Added #17–#31 (top: road-feature warnings, pickup
  "I'm outside", silent SOS, timed viewer link, learned routines). `#` became a stable id; table order is the rank.
  #4 scoped to the automatic offer (manual ETA share exists). Burn-down #1 stays first (lesson 15).
- 2026-12-02: #17 road-feature warnings: crew road knowledge logic done (unverified, D81), wired (unverified).
- 2026-12-02 re-rank: "Close-by ETA notices" (D84, owner request) shipped: 10/5 min "<name> is N min away" to a crewmate near the destination; #4's manual ETA path is unchanged.
- 2026-12-02: #21 learned routines done (unverified, D82): suggestion + leave-now on app open; moved nothing else.
- 2026-12-02 re-rank: #25 first slice shipped as the optional Explore map (D87, owner request); sharing a coarse count and a stats percentage remain open.
- 2026-12-02 (road warnings): #17 done (unverified, D83): bumps, tolls, level crossings, sharp curves and limit drops announced once; its device checks join #1.
- 2026-12-02: #28 alert bubble over other apps done (unverified, D85): opt-in, transient, SOS/hazard/approach/message/emote while driving in another app; its device checks join #1.
- 2026-12-02: #24 fair meeting point done (unverified, D86): opt-in Meet up / Meet halfway, minimax drive-time spot via one Matrix call; its two-phone checks join #1.
- 2026-12-02 (novel-idea research): proposals #32-#46 added unranked (COMPETITIVE.md section 6); top by value/cost: #32 trip-only sharing, #33 watch-me-home, #34 left-behind, #35 ETA-slip, #36 weather on route.
- 2026-12-02 re-rank: #30 first slice: stored-route offline turn-by-turn and GPS-loss dead reckoning (D91, logic only, unwired); a native offline router stays open.
- 2026-12-02: shared editable places and lists done (unverified, D89): share to crew or crewmates, shared edit, last editor, lists; its two-phone checks join #1.
- 2026-12-02: #regroup gate domain + wire done (unverified, D90); UI pending.
- 2026-12-02: ride summary card in chat done (unverified, D88): per-crew and per-friend opt-in, trimmed route thumbnail, D56 stats gate.
- 2026-12-02: route / location chat cards and Follow a drive done (unverified, D93): rides the live ETA share, line resent on reroute; its two-phone checks join #1.
- 2026-12-02: crew music queue done (unverified, D92): fair round-robin, guests queue by text or share link, player phone plays by search in its own app; needs a new dev client; its two-phone checks join #1.
- 2026-12-02: tunnel / GPS-loss positioning done (unverified, D94): route-following dead reckoning with IMU stop-and-go, tunnel pre-arm, puck fade and recovery glide; OfflineNav (D91) uses it; its tunnel drive joins #1.
- 2026-12-02 re-rank: ETA-slip note (D97) shipped on top of D84: automatic "running ~N min late" to the armed crewmate, 10-min steps, max 3 per trip.
- 2026-12-02: weather along the route done (unverified, D95): Open-Meteo, one batched request, corner card + severe voice line, setting on by default.
- 2026-12-02: #32 trip-only sharing done (unverified, D99): location only during a drive or convoy, "Not on a trip" status; ride card route now follows each recipient's location precision (D98).
- 2026-12-02 re-rank: bridge and tunnel crossing briefing (D102) shipped from the already-fetched Québec feed: one spoken line per crossing per trip with the clear parallel crossing.
- 2026-12-02 re-rank: same-side best fuel/EV stop on the route (D104): one tap speaks it, Go hands off to Waze / Google Maps; adding it as a via on our own route stays open.
- 2026-12-02 re-rank: convoy spot-hazard relay (D100) shipped as a convoy-only one-tap brake / pothole / merge warning; persistent shared hazards stay with friend reports.
- 2026-12-02 re-rank: school-zone and conditional speed-limit warnings now follow their tagged hours (D103, unverified): silent outside the window, the conditional limit spoken inside it.
- 2026-12-02 re-rank: parked-car parking-sign guard (D101) shipped for Montréal (keyless signs only; no snow status without a Planif-Neige token).
- 2026-12-02 re-rank: battery-saver ghost heartbeat (D105, unverified): below 18 % or in power-save the phone stops continuous GPS but still pings coarsely every 12 min and on motion flips; the SSID place match waits for a native helper.
- 2026-12-02 re-rank: same-car co-pilot (D107, unverified): two crewmates in one car pair automatically; the passenger borrows the driver's position, voice and API calls; its two-phone check joins #1.
- 2026-12-02 re-rank: dead-zone outbox (D106): SOS / check-in that reached nobody are kept 48 h and re-sent the moment data returns, with a 40-byte beacon and an opt-in SMS fallback; crewmate store-and-forward stays open.
- 2026-12-02 re-rank: native sensors (D108, unverified): batched linear acceleration for driving, Wi-Fi place match for the ghost heartbeat, instant outbox flush on network validation; needs a new dev client, falls back on old ones.
- 2026-12-03 re-rank: ghost rider (D111, unverified): repeated routes replay your personal best as a faded car and an ahead/behind pill, fully local; sharing a ghost with a crewmate stays open.
- 2026-12-03 re-rank: 3D postcard (D112, unverified): any drive or group drive replays as a 10 s tilted, orbiting diorama with each crewmate's ride and the top queued song, shareable as an image; cars in the shared image stay open.
- 2026-12-03 re-rank: convoy topology + walkie-horn (D110, unverified): co-pilot pairings make a shared who-rides-with-whom map so walkie clips, horns, spot hazards and song adds go one per car; group voice chat beyond 4 s clips stays open.
- 2026-12-03 re-rank: crew pulse widget (D113, unverified): an optional home/lock-screen widget shows up to four crewmates as icon, name and status word, fed only by presence the app already receives; iOS WidgetKit stays open.

- 2026-12-08 re-rank: presence cadence v2 (D124, unverified on device): battery publishes only on charger flips and 20/10/5 % lines, stationary-while-driving holds to 30 s, still wakes use free last-known fixes, iOS resumes auto-paused location; next is the on-phone battery-window before/after.
- 2026-12-08 re-rank: tracking parity (D126, unverified on device): crash / hard-brake bursts reach friends within seconds, friends' cars glide through curves instead of freezing, idle friends read "since"; next is a measured battery-window side by side with Life360.
- 2026-12-08 re-rank: road departure + idle check-ins (D128, unverified on device): GPS swerve-and-stop asks the driver after 90 s, friends hear only if unanswered; idle phones check in by charger, battery and place, and a crewmate beside you can carry your check-ins.
- 2026-12-09 re-rank: background profile switches (D129, emulator-verified): a drive that starts with the screen off now gets the driving request without opening the app (patched expo-location); iOS adds an app-refresh wake; road departure ignores GPS glitches. Next: phone check on the OnePlus (OEM kill + activity transition) and a compile-only iOS run.
- 2026-12-09 re-rank: D131 removes Mapbox's 1 Hz GPS request whenever the app is hidden (emulator-verified; the largest background drain found), retries refused background starts on the next fix or transition, and surfaces missing background permissions in Settings. Next: OnePlus battery-window before/after and a real drive with the screen off.
- 2026-12-19 re-rank: home Wi-Fi boost + group relay hub (D135, unverified on device, MODELLED): crewmates in one car or place share one relay connection (car mean −29 % mobile data, sockets 3 → 0.75; the hub phone carries more), housemates at home on Wi-Fi keep instant direct links; next is a two-phone car test and real data counters.

## New candidates (search 2026-12-05)
Not in Life360, Google Maps or Waze; each fits P2P, free tiers and existing modules. Sources checked 2026-12-05 unless marked (?).
1. **Snow-removal tow alert for the parked car** (Montréal Planif-Neige API; free key by email to donneesouvertes@montreal.ca; street-side status). Extends D67 parking + D101 sign guard: "Snow clearing on this side from 19:00, move the car" + a nearby legal side. Needs the owner to request a key.
2. **Power-outage traffic lights** — done as D121 (2026-12-05): Info-pannes points × OSM signals on the route.
3. **Fill up now or later** — done as D117 (2026-12-05): local daily area medians, weekday-dip / low / high advice after 21 days.
4. **Trip fuel cost + split** — done as D119 (2026-12-05): L/100 km presets, area-median price, split 1–5.
5. **Fatigue break nudge** on long drives (> 2 h or late night, from F1): suggests the next same-side rest area / service stop (D104 ranking, MTMD service-area layer (?)). Voice, one tap.
6. **Wildlife crossing warnings** — done as D120 (2026-12-05): OSM animal-crossing signs as a road warning.
7. **Converge on time** — done as D115 (2026-12-05): per-phone traffic-aware leave times, reminders, phase roster; two-phone check open.
8. **Live Update arrival chip** — done as D122 (2026-12-05): ongoing lock-screen arrivals notification from received ETA shares.
- 2026-12-11 re-rank: D132 remembers who I shared my ETA with per destination; the routine suggestion on a trip start adds a one-tap 'go and share ETA with <names>'. Next: phone check of the card and the share on a real trip.

- 2026-12-12 re-rank: cleanup sweep (perf, dead code, property tests, invariants) found 3 counterexamples, now item #32. Next: fix #32, decide on Nostr signing cost (85% of the convoy test), then the phone burn-down (#1).
- 2026-12-19 re-rank: D136 adds the simulator ratchet (no change may make any modelled metric worse) and per-relay replay cursors (mixed crew drive −31 % data, others −4 to −6 %, nothing worse). A single rotating presence copy was withheld for +1 radio wake/h. Next: phone burn-down (#1), including D136 cursor bytes on cellular.
- 2026-12-19 re-rank: D138 turns the dead '—' in crew rows into a presence cue (freshness dot with shape, activity glyph, paused ghost, screen-reader label). Next: phone burn-down (#1), including the D138 row look.
- 2026-12-19 re-rank: D137 fixes the iPhone join loop (silent drop of a reinstalled device, now answered or refused) and lets any inviter answer joins with owner-granted invite permission; tests only. Next: the real iPhone join (#1 phone burn-down).
- 2026-12-19 re-rank: D139 makes Ping crew a real alert (Ring's acked wake path, reply buttons, live 'got it / waiting / not reached' feedback) and pairs chat emotes so each recipient gets one bubble and one effect; chat echoes locally and stops jumping. Next: phone burn-down (#1), including backgrounded ping delivery on the iPhone.
- 2026-12-19 re-rank: D140 makes a crewmate destination Live: the route follows them when they move (thresholded, ≤ 1 Directions call/min, no swap near a turn, stale-safe). Next: phone burn-down (#1), including a real drive to a crewmate who moves.
- 2026-12-19 re-rank: D141 crew music gets a player app picker, pinned playlist shown to the crew, and keyless song search for guests (no app or subscription); Spotify login and iOS library playlists remain owner/native work.
- 2026-12-19 re-rank: D147 adds the iOS local network and Apple Music purpose strings so the home Wi-Fi links and crew music prompt correctly; check on an iPhone after the next IPA.
- 2026-12-19 re-rank: D143 shows a calm 'Some relays down' chip when most relays are down for 30 s and puts relay health in Diagnostics for release builds. Next: phone burn-down (#1).
- 2026-12-19 re-rank: D145 explains the trip score (tap for rules from the real config, points per event), labels passenger trips and confirms the switch; clean streak has one place in stats. Next: phone burn-down (#1).
- 2026-12-19 re-rank: D144 stops the retention purge from shrinking 'All' totals, badges and the score average (lifetime counters folded in the purge transaction, no route data) and says on the privacy screen what the purge deletes. Next: phone burn-down (#1), including a real purge with existing data.
- 2026-12-19 re-rank: D142 friend alerts are no longer lost during a background drive (held, one summary after), arrival/leave collapse per place and open the place, and friend alerts get quiet hours. Next: phone burn-down (#1).
- 2026-12-19 re-rank: D146 friend markers show freshness (faded last-known pin with 'since'), low battery and a fixed ETA chip; paused friends stay hidden by design. Next: phone burn-down (#1), including the D146 marker look.
- 2026-12-20 re-rank: D148 makes crew music work for any guest onto any player: keyless search and song links from every service, play tiers with a visible glyph, no silent wrong songs, Spotify PKCE for allow-listed players (playlists, queue resume), iPhone Apple Music module. Next: native rebuild + phone burn-down of the D148 tiers (#1).
- 2026-12-20 re-rank: D149 removes every music API/login (Spotify PKCE gone); players open from CrewMap and every song adapts to the leader's app by id, session search or app search. Next: phone burn-down of D148/D149 music tiers (#1).
- 2026-12-21 re-rank: D152 regroups the map, settings, crew and friend screens with every feature kept (inventory checked by a test); no gap opened or closed. Next: phone burn-down (#1), including the D152 look on a real map.
- 2026-12-22 re-rank: D150 replaces every character and ride model with a remade kit and a faster runtime (OnePlus 8 budgets, sharp map sprites, no look lost); no gap opened or closed. Next: phone burn-down (#1), including the D150 benchmark with the full set and its look on the map.
- 2026-12-24 re-rank: D158 adds snow-removal parking and BIXI to Search and air quality to the weather card (free, no key). The snow tow alert for the parked car still needs the owner's Planif-Neige key. Next: phone burn-down (#1).
- 2026-12-24 re-rank: D157 adds eye colours (natural, fun, multicolour, two different) and fixes four weak kit parts and cropped hats; no gap opened or closed. Next: phone burn-down (#1), including the D150 benchmark and the D157 editor.
- 2026-12-24 re-rank: D160 stops storage growth (temp photos, old 3D parts, route caches, database file) and cuts map re-renders; no gap opened or closed. Next: phone burn-down (#1), including cache size and map frame time.
- 2026-12-24 re-rank: D159 closes silent failures, blank screens and one-tap deletes, and place lists can be renamed and deleted; no gap opened. Automatic pothole detection stays blocked on a model that passes its gate. Next: phone burn-down (#1), including the D159 route and place sheets.
- 2026-12-24 re-rank: D161 proves both-way interop with the preview friends run, makes Android backups leave the phone and orders iOS sheets; no gap opened. Next: phone burn-down (#1) and a first iOS simulator run.
