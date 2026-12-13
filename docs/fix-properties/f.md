# Fix properties, chunk f

Seed `20261212`. Each property fails on the pre-fix source (`git checkout <fix>^ -- <file>`) and passes now.

| Fix commit | Bug | Property (test file > name) |
|---|---|---|
| e3209da | friend marker stopped extrapolating at 6 s (`FRIEND_MOTION.maxExtrapolateMs`), so the car froze between late updates | `packages/shared/test/fixes.f.property.test.ts` > a friend driving straight keeps moving 6-10 s after the last presence |
| 0758164 | same fix re-sent by a still phone: an older `seen` copy arriving last replaced the newer check-in | `packages/p2p/test/fixes.f.property.test.ts` > the same fix re-sent keeps the latest check-in, whatever order the copies arrive in |

Skipped (9):
- 237cee5, a2dac15, d60258e, e3d1079: not ancestors of this branch (`fix-properties` sits on b0a88f8); their code (DeadReckonGate heading gate, ArrivalDetector settle, `fuseWalkDistance` cadence, `resolveShare` narrower override, StrideModel) is absent here. Candidates for a follow-up on a branch that contains them.
- 8924334: docs only.
- 18e3446: new dashcam feature with its review fixes folded in; no earlier buggy version to fail on.
- ecc9074: battery/native tracking wiring; `LocationRequestGate.retryDue` is new in this commit (no pre-fix version).
- b9bedce: Mapbox-token scrub in `apps/mobile/src/core/errorScrub.ts` is pure, but apps/mobile has no fast-check dependency and its vitest only includes `src/**` (both files are off-limits); the rest is native/audio/UI/CI.
- e3209da / 0758164 remainder (`nextStay`, road departure, check-in departure link, presence cadence): new code in the same commit, no failing pre-fix input.
