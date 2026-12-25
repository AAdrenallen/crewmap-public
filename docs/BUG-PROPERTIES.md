# Fixed bugs as properties

One row per fixed bug, from git history (every commit whose message mentions a fix), `docs/LEARNINGS.md` and
`docs/DECISIONS.md`. Kind: **P** = fast-check or exhaustive property (fails with the old bug); **E** = pinned by an example
test only (a property would restate the example, or the input space is a handful of cases); **N** = cannot be a property
here (native, build, device, layout, remote service) with the reason. A new pure-logic fix adds a P row in the same commit.

Test files: `S` packages/shared/test, `P` packages/p2p/test, `H` packages/hazards/test, `A` apps/mobile/src,
`L` packages/platform/src. `fx` = `fixes.property.test.ts`, `fr` = `fixes.recent.property.test.ts`, `ir` =
`invariants.recent.property.test.ts`, `au` = `fixes.audit.property.test.ts`.

## Messages, sync, relays

| # | Fix | Bug | Kind | Where |
|---|---|---|---|---|
| 1 | D151 | a crewmate whose missing document part was over 40 KB got nothing, for good (a99145f) | P | P/ir SY1, SY2 |
| 2 | D151 | a local edit over 40 KB was never sent to anyone | P | P/ir SY2 |
| 3 | D151 | 36-40 KB updates exceed 64 KB on the wire (base64 twice): relays refused them | P | P/ir SY2 |
| 4 | D151 | backlog handled newest first (relay order): "all fine" before its alert, "close" before "start" | P | P/ir OR1 |
| 5 | D151 | a viewer whose clock was set back did not count as watching | P | P/ir DM1 |
| 6 | D151 | app-open fetch asked for 2 events: with two or more sharing tiers a friend's own copy could be missing | P | P/au BP5 |
| 7 | 29150cf | outbox sent beacons before older full rows (a stop before its start) | P | P/fx rows go out in order |
| 8 | 29150cf | sockets closed by the relay race were never re-subscribed | N | wiring in core/outbox.ts |
| 9 | a99145f | relay race closed sockets that were already open when the pool spelled the URL differently | P | P/au BP3 |
| 10 | 900e4f2 | a hung relay stalled a background wake | P | P/au BP4 |
| 11 | 900e4f2 | "watching" was not stored: a phone woken seconds later never saw it | E | P/au BP7 |
| 12 | 900e4f2 | last-online advanced while no relay was up, so the gap was never replayed | N | wiring in core/network.ts |
| 13 | f9c51f1 | live events from a sender over 10 min behind were lost | P | P/dataSaving half-open sockets..., P/nostrSkew |
| 14 | 3ea3fc2 | the skew request was sent on every subscribe (more data) | E | P/nostrSkew, sim ratchet |
| 15 | e6d7690 | follower interest / link changes reached the hub late | E | P/hub |
| 16 | e6d7690 | hub did not forward a broadcast it first had directly | E | P/hub |
| 17 | e6d7690 | a member accepted a downlink from a peer that was not its hub | P | P/hub tampered forward |
| 18 | e6d7690 | uplink rejected right after a key rotation | P | P/au BP6 |
| 19 | e6d7690 | bulk catch-up counted as used although it never ran | P | S/linkBoost |
| 20 | 141f23f | one-way live traffic never opened a direct link | E | P/directDial (both orders) |
| 21 | 8e972ef | late events of a replaced connection closed its successor | E | L/rtc/glare |
| 22 | a99145f | offer/answer continued on a connection replaced mid-handshake | N | native WebRTC timing |
| 23 | 68c0f69 | co-pilot sync used the stored, acked kind | E | P/copilotLive |
| 24 | 6ecd4ab | mailbox kept unbounded incomplete batches | P | P/fx never holds more than 16 |
| 25 | 26a7a21 | sleeping peers were woken only after the first ack timeout | E | P/earlyWake |
| 26 | 055634f | four default relays were dead or refused writes | N | remote service |
| 27 | a50bdac | mailbox wake catch-up window too short | N | app wiring |
| 28 | D151 | one dead sentinel relay moved crews to different relays (two sockets), or skipped one | N | wiring in core/network.ts, engine.ts |

## Sharing and privacy

| # | Fix | Bug | Kind | Where |
|---|---|---|---|---|
| 29 | D151 | ghost mode on while a slow relay was still answering: the exact position went out after it | P | P/ir GH1, GH3 |
| 30 | D151 | "paused" that reached no relay was never repeated: friends kept my last position | P | P/ir GH2, GH3 |
| 31 | D151 | "paused" with an old fix time (still phone) was ignored by friends | P | P/ir PB1, PB2 |
| 32 | D151 | All Friends "approx" + friend "approx" dropped the crew's trips-only | P | P/ir SH1 |
| 33 | D151 | All Friends drive-along "yes" survived a friend set to approx / hidden | P | P/ir SH2 |
| 34 | D151 | the offline trail carried points recorded in ghost mode or before a trip | P | P/ir SH4 |
| 35 | 055634f | an out-of-order pause / fix flipped shown and paused | P | P/ir PB1 |
| 36 | 4e065ad | hidden to one crewmate broadcast "paused" to the whole crew | P | P/ir SH3, P/overrides |
| 37 | 4e065ad | a per-crewmate location was narrowed by the crew's trips-only | P | P/fr per-crewmate location |
| 38 | 4e065ad | a tier update that arrived before its key was dropped | E | P/overrides |
| 39 | e3d1079 | a hidden crewmate could time my trips from repeated "paused" | E | P/overrides |
| 40 | e3d1079 | hidden left drive-along / check-in on | P | P/fr hidden override |
| 41 | 35ca416 | All Friends check-in leaked to a friend set hidden | P | P/ir SH2, P/allFriendsSharing |
| 42 | 35ca416 | crew document stats ignored a member's stats-off | E | P/allFriendsSharing |
| 43 | 35ca416 | (0,0) published before the first fix | E | P/allFriendsSharing onlyHidden |
| 44 | bef11c1 | opening a custom setting pinned every field | N | screen state |
| 45 | a50bdac | tokens written to the error log | P | A/core/errorScrub.property |
| 46 | b9bedce | Mapbox token in logged URLs | P | A/core/errorScrub.property |
| 47 | 87cbe81 | low-battery last fix sent more than once per discharge | P | P/batteryChanged |
| 48 | 0758164 | an older "still here" replaced a newer one | P | P/fixes.f |
| 49 | ef8b1f7, 9d1c25a, e9eef7f | real places in fixtures | N | content; tools/privacy/check.mjs guards it |

## Crew, join, membership

| # | Fix | Bug | Kind | Where |
|---|---|---|---|---|
| 50 | D151 | a removal (or admission) that raced another admin's change was silently undone | P | P/ir ML2, ML5 |
| 51 | D151 | an admin who left could read the crew for up to a week (no key change) | P | P/ir ML3 |
| 52 | 1f2b24d | join request of a device already in, or removed from, the crew got silence | P | P/au BP1 |
| 53 | 1f2b24d | invite listeners never closed at expiry | N | timers in core/circle.ts |
| 54 | 1f2b24d | inviter toggle demoted full admins | N | wiring in core/circle.ts |
| 55 | 055634f | a code failed near bucket borders or with a skewed clock | P | P/au BP2 |
| 56 | 055634f | an expired-now code still admitted | N | storage wiring in core/circle.ts |
| 57 | cc31fbf | an invite was lost when the app restarted during onboarding | E | A/core/inviteStash |
| 58 | c0e871a | iPhone never adopted a crew it was added to | N | adoption wiring in core/crews.ts |
| 59a | D151 | leaving a crew did not last: an admin's start-up mail of the member log brought it (and location sharing) back | N | kv + mailbox wiring in core/crews.ts (`leftCrews.v1`) |
| 59b | D151 | a removal was lost when its signer lost their role in the same fork | P | P/ir ML6 |
| 59 | 35ca416 | screen races in Add friend / join link switch | N | screen state |

## Safety

| # | Fix | Bug | Kind | Where |
|---|---|---|---|---|
| 60 | D151 | "OK" answered while the alert was still going out reached nobody: friends kept a false alarm | N | sending loop in core/checkIn.ts (native imports) |
| 61 | 1a88ce4 | "I'm OK" on the crash notice before the ask was ignored | P | S/fx answering before the ask |
| 62 | 151bb79 | a pothole before a normal stop confirmed a crash | P | S/fx spike followed by a stop |
| 63 | 8445219 | road departure fired on a held GPS fix | P | S/fx swerve-and-stop |
| 64 | 7ba5338 | a stopped SOS came back on a delayed update (K4) | P | S/fr K4 |
| 65 | 7ba5338 | safety clocks fired on NaN (K5) | P | S/fr K5 |
| 66 | 29150cf, c0e871a | SMS fallback: dangling colon; iOS body separator | P | P/fx (2 properties) |
| 67 | 0758164 | bend braking, vague fixes and unarmed fences confirmed a departure / stay | E | S/checkIn, tools/replay departureChain |
| 68 | 900e4f2 | check-in could not be turned off | N | settings wiring |

## Driving, trips, stats, places

| # | Fix | Bug | Kind | Where |
|---|---|---|---|---|
| 69 | 51967d0 | interrupted replays spliced trips | P | S/ir TD1, A/core/replayTimeline |
| 70 | d3fc10c | negative episodes pushed the score over 100 (S4) | P | S/invariants.fc S4 |
| 71 | a2dac15, d60258e | heading noise sent at 1 Hz in slow traffic | P | S/fr DeadReckonGate |
| 72 | d60258e | one coarse fix completed an arrival | P | S/fr ArrivalDetector.tick |
| 73 | e3d1079 | NaN walks; doubled steps on batches | P | S/fr StrideModel |
| 74 | 9c4d558 | `thinTrack` returned undefined points | P | S/fr T1 |
| 75 | 7ba5338 | pickup banner lost a newer request (K6) | P | S/fr K6 |
| 76 | 389b9f2 | the retention purge shrank "All" totals and badges | P | S/ir LT1, LT2 |
| 77 | fe92f2f | purge aborted on wrong column names | N | SQLite on device |
| 78 | 1a9e2fc | backgrounded drivers froze in minimal mode | N | OS location request |
| 79 | fc8f0c5 | speed jitter at rest | N | display rounding in the HUD |
| 80 | f1e1ce8 | postcard bounds cropped the drive | P | S/fx inscribed circle |
| 81 | a2ff06d, b0a88f8 | `coarsen` grid drift; NaN / out of range | P | S/fixes.a, S/fx, S/fr |
| 82 | b0a88f8 | `destination`, `polylineChunks`, polyline codec (4 bugs) | P | S/fx |
| 83 | 5b1e85c | sun times off by a day far from Greenwich | P | S/fixes.b |

## Navigation and hazards

| # | Fix | Bug | Kind | Where |
|---|---|---|---|---|
| 84 | 7ba5338 | route footprint missed its own points at some latitudes (K1) | P | S/fr K1 |
| 85 | 7ba5338 | route choice threw when fast and short disagreed (K2) | P | S/fr K2 |
| 86 | 7ba5338 | curve zones overlapped (K3) | P | S/fr K3 |
| 87 | d3fc10c | ETA memory dropped the newest on a time tie; negative zero (E2, E3) | P | S/invariants.fc |
| 88 | 9c4d558 | corrupt cached speed limits; lock-out after a clock step (L1) | P | S/fr L1 |
| 89 | 6ef1d13 | lane guessed on divided roads | P | S/fixes.b |
| 90 | d5e5cf3 | short crossing alias; comma-space time ranges (2 bugs) | P | S/fx |
| 91 | d5e5cf3 | one failed slice dropped the whole parking-sign guard | P | H/fx |
| 92 | d3fc10c | hazard merge depended on arrival order (H5) | P | H/merge.invariants |
| 93 | 398bbd7 | hazard confidence below 0 (F1) | P | H/merge.invariants F1 |
| 94 | 65d5782 | "still there" did not restart the decay | E | packages/hazards/src/stillThere.test.ts |
| 95 | 63d61db | feed area spanned all friends; wildfire cache lost on an error | E | H/wildfires (area: app wiring) |
| 96 | e0578ab | fuel feed refused on Android 13 (certificate) | N | OS trust store |
| 97 | 398bbd7 | "-0.0 km", "NaN" (U1) | P | S/fr U1 |
| 98 | a9f3d6b, 395f968 | grey map / crash without an embedded token | N | build; tools/release/check-embedded-config.mjs |
| 99 | 0c88cd9 | stored route restored in the background | N | app lifecycle |

## Friends, convoy, music, emotes, voice

| # | Fix | Bug | Kind | Where |
|---|---|---|---|---|
| 100 | e3209da | a friend's car froze between updates | P | S/fixes.f |
| 101 | fa94844 | convoy member never "caught up"; anyone could remove a shared place (2 bugs) | P | S/fx |
| 102 | 35dd459 | declined / left crewmates could not be invited again | P | S/ir DA1 |
| 103 | 2b98fb8 | a coarse fix unpaired co-pilot | P | S/fx |
| 104 | 68c0f69 | driver kept streaming after the passenger went silent | P | S/fx |
| 105 | e03f8c0 | convoy spot lost its car; walkie played in my own car | P | S/fx parseOp round-trips |
| 106 | abc6134 | no personal best from several unclean drives | P | S/fx |
| 107 | f4312a9 | another version of a song played as a sure match | P | S/ir MQ3 |
| 108 | f4312a9 | restored host was ignored by guests; a guest removed someone else's song | P | S/ir MQ2 |
| 109 | f4312a9, 42800fd | late play requests, stale picker, player opened with the overlay | N | OS media apps |
| 110 | da7955e, baf509c | wrong media session controlled | N | Kotlin MediaBridge |
| 111 | b71dec9 | shuffle ignored new hairstyles | P | S/ir AV1 (round trip), S/avatar-assets |
| 112 | cc31fbf | ages in English in every language | P | S/fixes.a |
| 113 | d9c0b38 | a dead-key sweep removed keys built at run time | E | packages/shared/src/i18n/parity.test.ts |
| 114 | 4e5dad4 | releasing during the mic prompt sent a full clip | E | A/ui/emotes/holdRecord |
| 115 | 141f23f, 8e972ef | stitched voice skipped words | E | packages/shared/src/voiceClip.test.ts |
| 116 | 94490a3, 02ed34a, 0c88cd9 | voice model loading, crash and battery guard | N | native ONNX |
| 117 | 237cee5 | pings used another ping's voice line | N | the clip table is typed `Record<EmotePreset, …>`: a missing line does not compile |
| 118 | 3740e4c | turn arrow clipped | E | A/ui/drive/maneuverGeom |
| 119 | d60258e | one throwing marker stopped the map clock | N | untested (UI folder belonged to another agent when this was written) |

## Not logic (N, one line each)

Native or build: 98f1d0a, dcc8a85, 63ec440, 561bed2 (R8), 5cab9cb, ee429ba, 7b1d443, 6dd9233, fb41275, 190d169, c48bdd2,
ffc6d8c, 2163213, 3df1e32, 2712008, ca3a9f9, db70c3a. Layout and theme: be8e67f, e020d16, f1243dc, 5387d36, 561f755,
bf558f6, d68997b, 243dc51 (also teardown), f0ae515. Tooling: fe05729, 70f70a0, f5a2620, 652f4c7. They are covered by CI
builds, `tools/loop/perf-hygiene.mjs`, `pnpm test:tools` and the Maestro flows.

Totals: 121 rows: 74 P, 20 E, 27 N, plus the 30 commits above that hold no logic bug. Rows 1-6, 29-34, 50, 51, 59b (P) and 28, 59a, 60
(N) were found on 2026-12-21 by the invariant audit, not reported by anyone. Rows 1-5, 29-34, 50 and 51 were run against
the code before the fix and failed there; so did the 28 older properties when they were written.
