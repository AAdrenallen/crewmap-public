# Invariants

Implicit invariants of the pure logic. Status words:
- **proven (exhaustive)**: every case of the stated finite model is enumerated by a test; the model and its size are given.
- **property-tested**: random cases with fixed seeds. This is evidence, not a proof, also where a proof sketch is given below.
- **broken**: a counterexample is known and not fixed; it is kept as `it.fails` with the exact input.

Test files: `packages/hazards/src/merge.invariants.property.test.ts`, `packages/shared/test/invariants.fc.property.test.ts`,
`packages/p2p/test/invariants.property.test.ts`, and for the second table `invariants.recent.property.test.ts` in
`packages/p2p/test` and `packages/shared/test`.

| ID | Invariant | Module | Method | Status |
|----|-----------|--------|--------|--------|
| H1 | Merge is order-independent when ids are unique (any permutation gives the same clusters) | hazards/merge | fast-check, 300 cases, up to 12 hazards | held |
| H2 | Partition: every live unique id lands in exactly one cluster; expired ids in none | hazards/merge | fast-check, 300 cases | held |
| H3 | confidence in [0,1], fade in [0.3,1], independent >= 1, sources unique, latestReportAt <= now | hazards/merge | fast-check, 300 cases | held |
| H4 | Idempotent: merging a list concatenated with itself equals merging the list | hazards/merge | fast-check, 300 cases | held |
| H5 | Order-independent when the same id arrives twice with different contents | hazards/merge | deterministic tie-breaker | held (fixed 2026-12-12) |
| S1 | tripScore is an integer in [0,100] for well-formed events (tEnd >= t, value >= 0) | shared/driving/score | fast-check, 2000 cases | held |
| S2 | Adding an event never raises tripScore | shared/driving/score | fast-check, 2000 cases | held |
| S3 | aggregateScore lies between min and max non-passenger score | shared/driving/score | held when checked (2000 cases); the function was then removed as dead code, so the test went with it | retired |
| S4 | tripScore <= 100 for any event | shared/driving/score | clamped duration/value >= 0 | held (fixed 2026-12-12) |
| G1 | Arrival events alternate arrive/leave; arrive >= enterDwellS after leave, leave >= exitDwellS after arrive (monotone time) | shared/places/core ArrivalDetector | fast-check, 1000 random walks up to 120 fixes | held |
| G2 | No flap: once inside, jitter within radius + exitMarginM never emits leave | shared/places/core ArrivalDetector | fast-check, 1000 cases up to 200 fixes | held |
| E1 | ETA-target map never exceeds 20 destinations; ids unique per destination; with strictly increasing time the just-remembered id is retrievable | shared/insight/etaTargets | fast-check, 1000 sequences up to 80 ops | held |
| E2 | The just-remembered id is retrievable even when timestamps tie | shared/insight/etaTargets | insertion-order tie-breaker | held (fixed 2026-12-12) |
| E3 | etaDestKey is a fixed point on its own cell centre (incl. negative-zero) | shared/insight/etaTargets | fast-check, 2000 + 500 global cases + proof | held (fixed 2026-12-12) |
| N1 | remainingM in [0, length]; alongM non-decreasing on forward GPS (1 mm float tolerance); snapped point within lateral offset; arrived sticky; arrivedNow at most once | shared/navigation/progress | fast-check, 300 drives up to 120 fixes | held |
| C1 | All members replay the same head/epoch/key; last epoch key sealed to exactly the current members | p2p/crypto/circle | fast-check, 40 action sequences (add/remove/rotate/rename) | held |
| C2 | Removed members cannot open messages sealed after removal (old state or full new log); current members reject what they seal with old keys | p2p/crypto/circle + envelope (public API) | fast-check, 30 sequences | held |
| C3 | mergeLogs is commutative on forks and prefixes, and idempotent | p2p/crypto/circle | fast-check, 40 cases | held |
| C4 | absorbLog: a suffix chunk starting at or before our head yields the full log; re-absorbing is a no-op; a chunk past the head is 'gap' | p2p/mailbox | fast-check, 40 cases | held |
| Y1 | Yjs updates commute and are idempotent: 3 replicas applying all updates in any order (twice) converge | p2p/sync (Yjs doc) | fast-check, 300 cases up to 30 edits | held |
| Y2 | MemoryPersistence.load() after any append/compact interleaving reproduces the doc | p2p/sync | fast-check, 300 cases | held |
| M1 | DeadReckonGate never triggers on heading drift below 5 m/s or within `minGapMs` | shared/motion | fast-check, 500 cases + proof | held |
| M2 | StrideModel stays in `[strideMinM, strideMaxM]` and inaccurate-only walks never yield NaN | shared/stats/core | fast-check, 600 cases + proof | held |
| P1 | `destination` and `coarsen` always return finite `lat ∈ [-90, 90]`, `lng ∈ [-180, 180)` | shared/geo | fast-check, 500 cases + proof | held |
| P2 | `decodePolyline(encodePolyline(pts))` round-trips within `2e-5°`; truncated inputs never emit NaN | shared/geo | fast-check, 300 cases + proof | held |
| O1 | `placeOverlay` never overlaps any occupied rect or route point (with margin) and stays on screen | shared/emotes | fast-check, 300 cases + proof | held |
| O2 | `fromWire(toWire(m)).preset === m.preset` for every `EmotePreset`; `comboPlan` offsets monotone | shared/emotes, emoteCombo | fast-check, 300 cases + proof | held |
| D1 | `mayRunDashcam` is false iff any safety/battery/thermal/foreground/driving gate fails; debounce ≥ 2 frames | shared/dashcam | fast-check, 600 cases + proof | held |
| D2 | `resolveShare` with `location: 'hidden'` always hides regardless of trip state; wider override clears crew `tripOnly` | p2p/sharing | fast-check, 1000 cases + proof | held |
| U1 | `formatDistance`/`formatKm`/`formatNavDistance`/`formatSpeed`/`formatMinutes` never emit `NaN`, `Infinity`, or `-0.0` | shared/units | fast-check, 500 cases + proof | held (fixed 2026-12-12) |
| F1 | `fuse()` keeps `confidence ∈ [0, 1]` and `fade ∈ [0.3, 1]` even with negative/NaN reliability or clock skew | hazards/confidence | fast-check, 500 cases + proof | held (fixed 2026-12-12) |
| T1 | `thinTrack(track, n)` never emits `undefined` (incl. `n <= 1`), never exceeds `min(n, len)`, preserves endpoints for `n >= 2` | shared/memories/outings | fast-check, 400 cases + proof | held (fixed 2026-12-12) |
| L1 | `LimitCache` rejects corrupt/NaN stored limits, caps size on load, and `recentMiss` never locks out on clock step-back | shared/speedLimits | fast-check, 300 cases + proof | held (fixed 2026-12-12) |
| R1 | `RoadDepartureDetector.fix` never throws or emits non-finite coords on arbitrary/out-of-order fixes | shared/driving/roadDeparture | fast-check, 300 cases + proof | held |
| K1 | `Footprint.covers` covers every route point at any global lat/lng (constant `cosLat0`); `resample` terminates for `stepM <= 0` | shared/navigation/candidates | fast-check, 400 global cases + proof | held (fixed 2026-12-12) |
| K2 | `selectCandidates` never throws on disjoint fast/short routes or `NaN`; fastest valid route always survives | shared/navigation/candidates | counterexample + proof | held (fixed 2026-12-12) |
| K3 | `curveAdvisories` emits strictly non-overlapping ascending zones (`out[i].endAlongM <= out[i+1].startAlongM`) | shared/navigation/advisory | fast-check, 300 cases + proof | held (fixed 2026-12-12) |
| K4 | `SosInbox.apply` never resurrects a stopped session on delayed/replayed `start`/`update`; non-finite `now` is a no-op | shared/safety/sos | counterexample + proof | held (fixed 2026-12-12) |
| K5 | Safety/companion clocks (`CrashAlert`, `CheckInMonitor`, `SmsFallback`, `ArrivalDetector`, `comboPlan`, `ConvoyTracker`, `PickupWatcher`) never fire or emit `NaN` on non-finite inputs | shared/safety, places, emoteCombo, companions, p2p/outbox | counterexamples + proof | held (fixed 2026-12-12) |
| K6 | `PickupWatcher`: leaving `>= rearmM` preserves newer `needRide` requests (`reqAt > prev.at`); dismiss suppresses `dest` auto-send | shared/companions/pickup | fast-check + unit + proof | held (fixed 2026-12-12) |
| K7 | `fairCentre([])` returns finite `{ lat: 0, lng: 0, radiusM: 0 }`; `incidentsAlong([pt], hazards)` checks single-point routes | shared/meetup/fair, hazards/route | counterexamples + proof | held (fixed 2026-12-12) |

## Second pass (2026-12-21, D151)

"Broken before" = the test fails on the code of a99145f; the case is described under Counterexamples.

| ID | Invariant | Module | Method and bound | Status |
|----|-----------|--------|------------------|--------|
| SH1 | A layer that only narrows the location never makes me visible where I was not | p2p/sharing resolveShareChain | exhaustive: crew 4 locations x trips-only or not, All Friends and friend layer 5 x 3 each, on / off trip = 3,600 | proven, broken before |
| SH2 | Drive-along (exact live position) needs a yes at or above the layer that narrowed the location | p2p/sharing | exhaustive: 4 x 5 x 3 x 5 x 3 = 900 | proven, broken before |
| SH3 | Presence plan: nobody can open more than their own view, and everyone who may see me does | p2p/sharing planPresence | exhaustive: crew view x 3 members' views (16 each) x who can read tiers = 524,288. Model: 3 members with resolved views; more members only repeat views | proven |
| SH4 | A sent position holds only what the view allows, never the offline trail | p2p/sharing presenceForView | all 16 views x 200 random points | property-tested, broken before |
| GH1 | After ghost mode is on, no message with a position is handed to a relay | p2p/presence PresencePublisher | held-back relay, one interleaving; by construction: a publish has no `await` before its last send | property-tested, broken before |
| GH2, GH3 | After any on/off sequence with failures and overlaps, friends show me exactly when the last setting allows | p2p/presence | 25 random sequences up to 8 steps, real crypto | property-tested, broken before |
| PB1 | Shown / paused does not depend on the order messages arrive | p2p/presence PresenceBook | 1,000 sequences up to 8, any order | property-tested, broken before |
| PB2 | A corrected sender clock hides neither a pause nor an unpause | p2p/presence | 200 cases, 10 s to 6 h ahead | property-tested |
| DM1 | A viewer whose clock was set back still counts as watching | p2p/demand | examples | tested, broken before |
| SY1 | A document difference split into parts of at most N bytes rebuilds the same document in any order | p2p/sync splitUpdate | 150 documents, 3 authors, deletions, partial receivers | property-tested |
| SY2 | A crewmate who missed any amount of data gets all of it, in events every relay accepts (64 KB) | p2p/sync | 100 KB document, both directions | tested, broken before |
| OR1 | A phone coming online handles its backlog oldest first | p2p/transport/nostr | example (relay answers newest first). Not after a socket the pool re-opens by itself | tested, broken before |
| ML2 | After concurrent changes by three admins, some out of reach, all phones agree; every removal and admission stands | p2p/crypto/circle mergeLogs + reissueLost | 60 histories up to 4 rounds x 3 actions (1,200 in a one-off sweep) | property-tested, broken before |
| ML3 | Whoever left on their own is shut out by the owner's next key change, made as soon as the owner's phone sees it | p2p/crypto/circle needsRekey | example | tested, broken before (up to 7 days) |
| ML5 | A one-time invite answered by two inviters admits one person | p2p/crypto/circle reissueLost | example | tested |
| ML1 | No admin can take the owner's role or keys away, or another admin's | p2p/crypto/circle replay | examples | tested, broken before |
| ML4 | A removed or demoted admin cannot undo it by forking the log, however early | p2p/crypto/circle mergeLogs | examples, every arrival order of 3 branches | tested, broken before |
| ML7 | Only the first op creates a crew; another first op under its id is ignored | p2p/crypto/circle replay, mergeLogs | examples | tested, broken before |
| ML8 | An epoch key sealed wrong to the owner does not cut them off from the crew | p2p/crypto/circle replay, needsRekey | example | tested, broken before |
| ML10 | A forked re-admission cannot swap a crewmate's box key on a phone that has the real one | p2p/crypto/circle mergeLogs, replay | example | tested, broken before |
| ML11 | Removing or demoting an admin voids pending invites, and their old shares stay refused | app core/circle, p2p/crypto/invite | example | tested, broken before |
| ML9 | A mailed crew is adopted only after this phone asked to join it | p2p/mailbox, app core/crews | example (helpers; the wiring has no test) | tested, broken before |
| PB3 | A pause counts after an app restart; heartbeats of a parked friend end a pause whose end was missed | p2p/presence | example | tested |
| ML6 | The owner repeats a removal whose signer lost their role in the same fork; the invite of a removed person stays used | p2p/crypto/circle reissueLost | example | tested |
| PL1 | Whichever of a fix's two relays goes silent, and whenever, a streaming friend's fixes are held within one stall (7.5 s) | p2p/transport/presenceLive | 300 outage histories of 1,300 s | property-tested |
| RE1 | An altered event of our kinds is refused without the Nostr signature | p2p/transport/nostr acceptEvent | 200 alterations of any field | property-tested |
| TD1 | Trips: started, points, then one end or discard; no overlap; points ordered and inside; minimum length kept | shared/driving TripDetector | 500 drives up to 720 fixes with gaps, bad fixes, clock steps, activity noise | property-tested |
| LT1 | Any sequence of retention purges keeps the all-time totals and earned badges | shared/stats/lifetime | 400 histories, up to 5 purges | property-tested |
| LT2 | Restoring an older backup counts nothing twice | shared/stats/lifetime | 400 histories | property-tested |
| MQ1 | Fair queue: while someone waits, no other person plays more than twice; one person's songs keep their order | shared/music/queue | exhaustive: every sequence of 8 steps over 3 people and "next" | proven |
| MQ2 | Host and guests agree after adds, removes, skips, restarts and snapshots in any order; guests remove only their own | shared/music/session | 300 sessions up to 40 steps | property-tested |
| MQ3 | Another recording of a song is never played without asking | shared/music/match | 500 cases | property-tested |

### Counterexamples of the second pass

- **ML1** (fixed, D162): an admin signed `add` for the owner's own device with role `member`; every phone then read the owner
  as a plain member. A re-add can also swap someone's box key, since the device id covers only the signing key.
- **ML4** (fixed, D162): forks were settled by the lower hash alone, which a removed admin reaches in about two tries.
- **ML7** (fixed, D162): a `create` op anywhere in the log made its signer the owner, member or not.
- **ML9** (fixed, D162): anyone who had ever been in a crew with you could mail your phone a new crew listing you; it
  joined and shared your location under the default policy.
- **ML2** (fixed): the owner removes X while an inviter admits Y. Half the time the inviter's branch won and X stayed,
  still receiving everyone's position, with nothing shown.
- **Leaving** (fixed, app wiring, no test): a member who left stays on the crew's member list. Every start of an admin's app
  mailed that list its log, and the phone that had left adopted the crew again, sharing location by the default policy.
- **SY2** (fixed): since a99145f a difference over 40,000 B was not sent at all. A new crewmate joining a crew with a few
  hundred road-knowledge entries never received any profile, place or list.
- **GH1** (fixed): a friend held to "approximate" makes each fix two messages. Ghost mode switched on while the first waited
  for a slow relay (up to 4 s) let the second, exact one out afterwards.
- **GH2** (fixed): ghost mode switched on in a dead zone: "paused" reached nobody, was remembered as sent, and friends kept
  the last position until it went stale.
- **SH1** (fixed): crew "exact, only on trips", All Friends "approximate", friend "approximate": visible all day, although
  either setting alone kept trips-only.
- **SH2** (fixed): All Friends drive-along on, one friend set to hidden: that friend could still be sent the exact live position.
- **SH4** (fixed): points recorded while offline in ghost mode went out as a "trail" after ghost mode was switched off. No
  build ever displayed the trail, so it is no longer sent.
- **PB1** (fixed): a still phone pauses with its last fix, taken before the position it had just sent: friends ignored it.
- **OR1** (fixed): phone off while a friend's check-in alert went out and was answered: on return it showed the alert, and
  the "all fine" had already been thrown away.

## Proof sketches for the first table (not machine-checked)

- **H1–H5 (`mergeHazards`)**: Total strict-weak tie-breaking order `(SOURCE_RANK desc, reliability desc, reportedAt desc, id asc, confirmations desc, expiresAt desc)` makes the sorted input sequence canonical across any permutation, including duplicate IDs with differing confirmations. The integer-keyed spatial hash `(fam, ⌊lat/0.01⌋, ⌊lng/0.015⌋)` probes all 9 neighbor cells covering `|Δlat| ≤ 0.01` and `|Δlng| ≤ 0.015` and selects the minimum matching cluster index, preserving exact equivalence with linear `findIndex`.
- **S1–S2, S4 (`tripScore`)**: Every `eventPenalty(e)` clamps `dur = max(0, (tEnd - t)/1000)` and `phoneHandling.value = max(0, value)`, so `eventPenalty(e) ≥ 0`. Thus `raw = Σ eventPenalty ≥ 0`, `exposure ≥ 1`, `p = max(0, raw)/exposure ≥ 0`, and `exp(-p/decay) ∈ (0, 1]`, proving `tripScore ∈ [0, 100] ∩ ℤ` and monotonicity under event addition (`raw' ≥ raw ⇒ score' ≤ score`).
- **E1–E3 (`etaTargets`)**: Deleting `key` before re-insertion places `key` at the maximum index `n - 1` of `Object.keys(next)`. Sorting by `(at desc, insertionIndex desc)` and deleting `keys.slice(20)` proves `|next| ≤ 20` and guarantees `key` outranks every older entry with `at ≤ now`.
- **P1–P2 (`geo`)**: `destination` clamps the `asin` argument into `[-1, 1]` and wraps longitude modulo `360` into `[-180, 180)`. `coarsen` clamps `cos(lat)` away from `0` (`≥ 1e-6`), clamps `lat` to `[-90, 90]`, and normalizes `lng` into `[-180, 180)`. `encodePolyline` shifts via unsigned `>>>= 5` (terminating in `≤ 7` iterations for any 32-bit int), and `decodePolyline` returns early on incomplete varint chunks.
- **O1–O2 (`emotes`)**: `placeOverlay` rejects any `(x, y)` overlapping an `occupied` rect or any `routePoint` inside `[x - m, x + w + m] × [y - m, y + h + m]` via exact cell-neighborhood bounds `⌊(px0)/64⌋..⌊(px1)/64⌋`, and iterates only over `margin ≤ x ≤ screen.w - margin - size.w`, proving non-overlap and containment by construction. `toWire`/`fromWire` preserves `p2 ∈ EMOTE_PRESETS` bijectively.
- **D1–D2 (`dashcam`, `sharing`)**: `mayRunDashcam` evaluates a conjunction of boolean predicates over `(enabled, foreground, driving, speedKmh, powerSave, charging, batteryPct, thermal)`; any single failed gate short-circuits to `{ run: false }`. `resolveShare` unconditionally overwrites `out.location = ov.location` and deletes `out.tripOnly` whenever `ov.tripOnly === undefined && LOC_RANK[ov.location] >= LOC_RANK[pol.location]`.
- **K1–K7 (`candidates`, `advisory`, `sos`, `safety`, `pickup`, `fair`)**: `Footprint` fixes `cosLat0 = max(1e-6, cos(meanLat))` across all cells, eliminating latitude-dependent `x`-drift so adjacent points within `gridM/2` always fall in the 3×3 neighborhood `x ± 1, y ± 1`. `selectCandidates` falls back to `[fastestOk]` whenever `plausibleRaw` is empty. `curveAdvisories` initializes `zone.start = max(prevEnd, s - chordM)`, guaranteeing `out[i].endAlongM <= out[i+1].startAlongM` by induction. `SosInbox` records stopped `${sender}:${id}` keys until `max(now, until) + grace`, rejecting any delayed/replayed packet for that session. All timer/numeric guards check `Number.isFinite(...)` before any relational comparison (`<` / `>`), preventing IEEE-754 `NaN` comparison bypasses. `etaDestKey` normalizes `-0` via `v === 0 ? 0 : v`, proving idempotency across `[-90, 90] × [-180, 180]`.

## Counterexamples

- **H5** `mergeHazards`: two hazards with the same id `waze:x`, source `waze`, type `police`, same position,
  `reportedAt = expiresAt - 60000 = NOW`, reliability 5, confirmations 0 vs 3. `mergeHazards([a, b])` keeps 0
  confirmations, `mergeHazards([b, a])` keeps 3. The sort ties on every key (id included) and the first copy wins.
  Realistic: the same alert relayed by two friends' phones with different confirmation counts.
- **S4** `tripScore([{ kind: 'speeding', severity: 0, t: 600000, tEnd: 0, value: 20 }], 1000, false)` is > 100:
  a negative episode duration gives a negative penalty. Requires `tEnd < t` (clock step back during an episode).
  Same for `phoneHandling` with a negative `value`.
- **E2** `rememberEtaTarget` 21 times with distinct destinations `{ lat: 45 + i/100, lng: -73 }` (i = 0..20), id `'a'`,
  all at `now = 1000`: the 21st destination is evicted immediately, so `etaTargetsFor` for it returns `[]`.
  The LRU sort ties on `at` and the stable sort drops the newest insertion. A non-monotonic clock (`now` older than
  all 20 entries) does the same.

## Observations (not invariant violations)

- Y1: `Y.Map.toJSON()` key order depends on update application order; contents converge. Anything that hashes or
  compares `toJSON()` output byte-for-byte must sort keys first.
- N1: `alongM` can step back by ~1e-5 m between fixes at the same spot (projection float noise).
