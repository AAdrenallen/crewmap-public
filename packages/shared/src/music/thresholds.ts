/** Crew music queue tunables (D92). One place for every knob; tested in `shared/test/music.test.ts`. */
export const MUSIC = {
  /** Pending songs one person may have queued at once. */
  maxPerUser: 10,
  /** Pending songs in the whole queue. */
  maxItems: 60,
  /** Title / artist length kept (characters). */
  textMax: 100,
  /** Share link length kept (characters). */
  urlMax: 300,
  /** Adds one person may make per minute (host-side rate limit). */
  addsPerMin: 6,
  /** Subscribed guests per session (the host seals one snapshot per guest). */
  maxGuests: 12,
  /** The host coalesces queue changes into one snapshot per this window. */
  snapshotDebounceMs: 700,
  /** Without a snapshot for this long, a guest treats the session as gone. */
  guestStaleMs: 45 * 60_000,
  /** The host re-sends its snapshot this often while guests are subscribed (catches lost messages). */
  heartbeatMs: 10 * 60_000,
  /** An open announcement stays joinable this long without a refresh. */
  openTtlMs: 3 * 3_600_000,
  /** After firing a song, metadata changes inside this window are the old track winding down. */
  identifyGraceMs: 1_500,
  /** If the session still shows the same track as before the request, accept it as ours after this (same song twice). */
  sameTrackMs: 8_000,
  /** No track identified this long after firing: the host is asked to tap Next when the song ends. */
  unconfirmedMs: 30_000,
  /** Playback stopped within this much of the track duration counts as finished. */
  endTolMs: 2_500,
} as const;
