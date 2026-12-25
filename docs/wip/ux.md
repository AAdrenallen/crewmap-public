# UI/UX and abandoned features (D159), agent x-ux
Branch `worktree-agent-ac0ff1f387addb79e`.

## Done
- Audit of every screen, fixes, two adversarial reviews with their findings fixed. Details: DECISIONS D159.
- `main` merged up to d47b140.

## Next
- Lead: `bash tools/agent/land.sh worktree-agent-ac0ff1f387addb79e`, then the "Unverified on a phone: D159" bullets in PROGRESS.md on the emulator.
- Open, not in this branch: `core/musicQueue.ts` `playlists()` hides errors, so a failed playlist load reads "No results".
- Owner: dashcam pothole detection (T4) stays unwired until a model passes its gate.
- Not audited: the D158 screens (`ui/NearbyData.tsx`, `ui/drive/AirLine.tsx`), which arrived by merge afterwards.
- Unchecked: search rows with a star or remove button inside are probably unreachable in VoiceOver; drive pill width at 320 dp with long labels; on iPhone, closing the two stacked windows in `memories/[id]`.
- A started regroup says so without proof that it reached the crew (`regroups.begin`).
- `dashcam.modelNote` (shown in `settings/dashcam.tsx`) is internal text: replace it before T4 ships.
- Removal candidates, left in place: `engine.kvFlag`, `musicQueue.hostAvailability`, `avatarParts.optionLabel`, `poiLabels.maxRankAt`, i18n keys `set.voice`, `set.language`, `common.on` (dynamic use not ruled out); shared exports in `docs/wip/audit.md`.
