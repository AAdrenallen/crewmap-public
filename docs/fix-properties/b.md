# Fix properties: chunk b

Seed `20261212`. Each property fails on the pre-fix source and passes now.

| Fix commit | Bug | Test file > name |
|---|---|---|
| 5b1e85c | `sunTimes` used the UTC day, so far from Greenwich solar noon could be ~a day away from `t` | `packages/shared/test/fixes.b.property.test.ts` > solar noon lies within half a day of t at any longitude |
| 6ef1d13 | current-lane estimate assumed a symmetric two-way road without OSM layout (wrong on divided boulevards) | `packages/shared/test/fixes.b.property.test.ts` > an ordinary street without OSM layout never gets a lane estimate, whatever the sideways offset |

Skipped (13):
- bd3f691 avatars on vehicles, lighter models, lane strip: UI/assets/Maestro only.
- 561bed2 release crash (R8 keep rules), bake fallbacks, keyboard-safe forms: native/build/UI.
- b2bbfee release signing key: build config.
- 30622c5 big feature update (parts, join code, sharing, location churn): new features; churn fix lives in app wiring.
- ef8b1f7, 9d1c25a, e9eef7f: privacy scrubs of fixtures/docs, no logic.
- e588adc stats leaderboard (D57): new feature, no prior wrong output.
- 4248b97 emotes picker scroll fix: UI; the rest are new features.
- 4f13f6e OSM cameras, no right-on-red in Montréal (D61): new features.
- 22c62e6 safety check-in (D66): new feature.
- 5b1e85c other fixes: `projectOnPolyline`/`polylineChunks`/`dedupeNearby`/`formatClock`/mailbox are perf rewrites with same output; `streakPop` volume is a tuning change; remaining fixes are app/UI wiring.
- 6ef1d13 `laneWaysQuery` regex widened to `turn:lanes`: data-source change, already pinned by an example test.
