# P2P cross-version compatibility (D137)

Builds in the wild: 2026-11-24 (first shipped), 2026-12-06, 2026-12-13 (the published iOS IPA), 2026-12-19+ (protocol 17, D135/D136/D137).
Contract tests: `packages/p2p/test/crossVersion.test.ts` (frozen era code in `packages/p2p/test/eras/`, wire fixtures `eras/fixtures-e1213.json`), `packages/p2p/test/compat.test.ts` (router, presence, caps, Yjs), `pnpm sim:ratchet` (mixed crew with old builds).

| Wire element | Changed since 2026-11-24 | Old build reading new | New build reading old | Test |
|---|---|---|---|---|
| Invite link (`crewmap://join#`, token v1) | D137: `b` = per-invite box key (shape same) | seals to `b`: works | old `b` = issuer key: issuer answers | crossVersion, joinFlow |
| Join request / reply (kind 1420, `t` = invite topic, NIP-40) | no (bytes identical) | — | — | crossVersion (old joiner ↔ new inviter, new joiner ↔ old issuer) |
| Join refusal (`{refused, c}` sealed) | D137 new | fails to parse, ignored; times out as before | — | crossVersion |
| "Already a member" answer | D137: log re-sent | completes the join | — | joinFlow |
| Membership log ops (create/add/remove/role/rename/epoch) | D137: optional `scope` on `role` | extra field ignored, signature valid; plain admin | — | crossVersion (old replay accepts every new log) |
| Inviter-signed `add` | wire role stays `admin` | accepted | — | crossVersion |
| Two inviters admitting at once | fork | same `mergeLogs` branch as new builds | — | crossVersion, joinFlow |
| Leaving admin (remove only) | D137 | accepted | — | crossVersion |
| Mailbox `log` / `log-request` | no | — | — | mailbox.test |
| Mailbox `invite-share` | D137 new (carries an empty log chunk) | read as an empty log: no-op | — | crossVersion (11-24 and 12-13 mailboxes) |
| Envelope v1, circle/unicast topics, kinds 1420/21420 | no | — | — | crossVersion fixtures |
| Presence `pv`/`cp`, presence topic (protocol 16) | caps-gated | older builds keep the circle topic | absent caps = baseline | compat.test, sim ratchet |
| Group hub `hub-beat`/`hub-ev` (protocol 17) | caps-gated, direct links only | never sent to them | — | hub.test, sim ratchet |
| Replay cursors (D136) | subscription only | ordinary REQs | — | replayCursors.test |
| Presence without trail (D161 base a99145f) | trail no longer sent | field was optional | an old trail is ignored | previewInterop |
| Presence pause/resume with the same fix time | receiver logic only | read as before | read as before | previewInterop |
| Document update over 40 KB | sent in parts | applied in any order | the preview never sends it; a crewmate on this build passes it on | previewInterop |
| Change re-signed after a lost fork | sender only | ordinary ops | an old admin's lost change stays lost | previewInterop |
| Avatar `eyes` (D157) | new optional field | brown eyes, field kept in the document | brown | previewInterop (shared) |
| Place list delete mark `lx/` (D159) | new key | ignored; the list itself is gone | — | previewInterop (shared) |

Rules: never add a role value, op type or envelope byte an older `replay`/`open` would throw on; gate new message kinds by capability or make them parse as a no-op on older readers; a new build's `replay` must accept exactly what older builds accept (otherwise logs fork by build).

Exceptions (D162, security): a new build refuses a `create` after the first op, an `add` with another role, and ignores a re-add of a member; no build emits any of these. On a fork after an owner removed or demoted an admin, new builds pick the sanctioning branch while older builds still pick by hash.
