# Invariants

Implicit invariants of the pure logic, checked with deterministic fast-check properties (fixed seeds). These are
tests, not proofs: each row says how many generated cases it was tested over. Counterexamples are kept as `it.fails`
with the exact input; production code was not changed.

Test files: `packages/hazards/src/merge.invariants.property.test.ts`, `packages/shared/test/invariants.fc.property.test.ts`,
`packages/p2p/test/invariants.property.test.ts`.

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
| E3 | etaDestKey is a fixed point on its own cell centre | shared/insight/etaTargets | fast-check, 2000 cases | held |
| N1 | remainingM in [0, length]; alongM non-decreasing on forward GPS (1 mm float tolerance); snapped point within lateral offset; arrived sticky; arrivedNow at most once | shared/navigation/progress | fast-check, 300 drives up to 120 fixes | held |
| C1 | All members replay the same head/epoch/key; last epoch key sealed to exactly the current members | p2p/crypto/circle | fast-check, 40 action sequences (add/remove/rotate/rename) | held |
| C2 | Removed members cannot open messages sealed after removal (old state or full new log); current members reject what they seal with old keys | p2p/crypto/circle + envelope (public API) | fast-check, 30 sequences | held |
| C3 | mergeLogs is commutative on forks and prefixes, and idempotent | p2p/crypto/circle | fast-check, 40 cases | held |
| C4 | absorbLog: a suffix chunk starting at or before our head yields the full log; re-absorbing is a no-op; a chunk past the head is 'gap' | p2p/mailbox | fast-check, 40 cases | held |
| Y1 | Yjs updates commute and are idempotent: 3 replicas applying all updates in any order (twice) converge | p2p/sync (Yjs doc) | fast-check, 300 cases up to 30 edits | held |
| Y2 | MemoryPersistence.load() after any append/compact interleaving reproduces the doc | p2p/sync | fast-check, 300 cases | held |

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
